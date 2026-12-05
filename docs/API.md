# HTTP API

JSON через HTTPS. Fastify возвращает `Cache-Control: no-store`. Лимит тела — 16 КиБ, таймаут получения запроса — 15 секунд. Возврат ошибки содержит машинный `code` и, для части маршрутов, русскоязычное `message`.

## Публичные маршруты

| Метод и путь | Назначение |
| --- | --- |
| `GET /health` | Доступность процесса API. Состояние очереди и базы проверяется отдельно |
| `POST /api/leads` | Приём заявки и создание задания. До 5 запросов в минуту с IP |
| `GET /api/privacy/documents/lead-consent` | Текущая версия согласия, если подключён модуль пользовательской авторизации |

Тело `POST /api/leads`:

```json
{
  "fullName": "Тестовый клиент",
  "email": "lead@example.test",
  "company": "Демо-компания",
  "message": "Настроить автоматизацию входящих заявок",
  "source": "website",
  "consent": true,
  "privacy": { "documentVersion": "из документа", "textVersion": "из документа" }
}
```

Приём включается явно. Тело соответствует опубликованному синтетическому примеру. Передавайте версии `privacy.documentVersion` и `privacy.textVersion` из опубликованного документа. Гость вкладывает `accessDigest` (SHA-256 случайного 32-байтного кода, хеш в hex). Клиент аккаунта передаёт Bearer-токен без `accessDigest`.

Обязательный заголовок `Idempotency-Key` содержит UUID. Повтор с тем же телом и ключом возвращает исходный ответ HTTP 202 `{id, status: "received", createdAt}`. Изменённое тело с уже использованным ключом получает `409 IDEMPOTENCY_CONFLICT`. Другие типичные ответы — 400 при валидации, 409 при смене версии согласия, 413 при превышении лимита тела, 422 для данных вне синтетических примеров, 429 при исчерпании лимита или ёмкости очереди и 503 при отключённом приёме.

## Административные маршруты

Каждый маршрут требует действующий Supabase Bearer-токен с подтверждённым `aal2` и UID в `ADMIN_USER_IDS`. Ошибки доступа — 401, 403, 503 при недоступности Auth. Основные маршруты ограничены 60 запросами в минуту с IP.

| Метод и путь | Ответ |
| --- | --- |
| `GET /api/admin/me` | `{authenticated: true, role: "admin"}` |
| `GET /api/admin/leads?limit=20&offset=0` | `{items, limit, offset}`, до 50 строк с краткими данными и AI-анализом, offset до 10000 |
| `GET /api/admin/leads/:id` | Карточка UUID, анализ, история, решение, версии ответа и статус тестовой очереди. 404 для отсутствующей заявки |
| `GET /api/admin/monitoring` | Состояние очереди и последние задания |
| `GET /api/admin/privacy/assignees` | Допустимые ответственные |
| `GET /api/admin/privacy/requests` | Страница обращений с фильтрами `status`, `type`, `limit`, `offset` |
| `GET /api/admin/privacy/requests/:id` | Карточка, версии согласия и журнал действий |
| `PATCH /api/admin/privacy/requests/:id` | `revision`, новый `status` и необязательные поля `assignedTo`, `response`, `rejectionReason`, `verifyIdentity`. 409 при конфликте ревизии или перехода |

## Центр приватности

`Authorization: Bearer <JWT>` для аккаунта. Для гостя используется `Authorization: Privacy <leadId>.<code>`. Сервер связывает запросы с субъектом, проверяет хеш кода и срок действия 30 дней. Передавать креденшел в URL нельзя.

| Метод и путь под `/api/privacy` | Назначение |
| --- | --- |
| `POST /guest-code/rotation` | Замена гостевого кода. Клиент создаёт случайный 32-байтный `replacement` в hex, а прежний код перестаёт действовать после записи |
| `GET /consents` | Пагинированный список согласий субъекта |
| `POST /consents/:id/withdrawal` | Идемпотентный отзыв, необязательное поле `reason` |
| `GET /requests` | Пагинированные обращения субъекта |
| `POST /requests` | `type` из `access/correction/restriction/erasure`, UUID `clientRequestId` и необязательное описание. Для исправления описание обязательно |
| `GET /cookie-preferences` | Текущие предпочтения для аккаунта |
| `PUT /cookie-preferences` | `policyVersion`, `functional`, `analytics`, `marketing`. Доступно аккаунту |

## Telegram callbacks

Все вызовы — `POST` под `/api/integrations/telegram` с `X-LeadFlow-Telegram-Token`. Для решений и правок используются отдельные credentials. Лимит 30 запросов в минуту с IP на маршрут. `telegramUserId` и `chatId` принимают целое число в безопасном диапазоне JavaScript или десятичную строку в диапазоне PostgreSQL `bigint`.

| Путь | Поля |
| --- | --- |
| `/decisions` | `leadId`, `action` (`approve/reject`), `telegramUserId`, `chatId`, `messageId`, `callbackQueryId` |
| `/edits/start` | `leadId`, `telegramUserId`, `chatId`, `callbackQueryId`. `sourceMessageId` и `sourceMessageText` передаются парой |
| `/edits/prompt` | `sessionId`, `telegramUserId`, `chatId`, `promptMessageId` |
| `/edits/message` | `telegramUserId`, `chatId`, `text`, `replyFromBot: true`, `replyToMessageId`. |
| `/edits/finish` | `sessionId`, `telegramUserId`, `action` (`confirm/cancel`), `callbackQueryId` |

200 подтверждает допустимое действие или его повтор. 401 означает неверный токен, 403 — отсутствие полномочий, 404 — отсутствие объекта, 409 — конфликт или недопустимое состояние. 503 указывает на отсутствие конфигурации согласований. Workflow должен менять исходную карточку после проверки HTTP-статуса и `outcome`. [Сценарий Telegram](INTEGRATIONS.md#telegram)
