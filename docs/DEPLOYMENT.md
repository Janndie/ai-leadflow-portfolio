# Развёртывание

## Публичное портфолио

Для просмотра используйте [локальное демо](DEMO.md). Для статического хостинга выберите корень `frontend/`, Node.js 24, установку `npm ci --ignore-scripts --no-fund`, команду `npm run build:demo` и выход `dist`. В репозитории закреплена локальная и CI-версия Node.js 24.22.3. На Vercel правила SPA и CSP заданы в `frontend/vercel.json`. В опубликованной конфигурации `connect-src 'none'` и `form-action 'none'`. Хост обслуживает статические ресурсы и маршруты приложения.

## Закрытый стенд

Используйте отдельные базу PostgreSQL, Supabase Auth, Telegram-бота и учётные данные провайдеров. Для серверного стенда нужна базовая схема из существующей установки. Временная база для CI создаётся из `backend/tests/fixtures/security-base.sql`. [Схема и роли](DATABASE.md)

1. Примените миграции по имени файла, затем `workflows/delivery.sql`. На стенде настройте вход отдельных PostgreSQL-ролей `ai_leadflow_api`, `ai_leadflow_worker` и `ai_leadflow_delivery`, каждый со своим секретом. Проверки ролей выполняйте на новых соединениях.
2. Для API и worker используйте `npm ci --ignore-scripts --no-fund`, затем `npm run build` в `backend/`. Запуск API — `npm start`, запуск воркера — `npm run start:worker`. Выставьте `LEADFLOW_RUNTIME=connected`, включите воркер через `LEADFLOW_WORKER_ENABLED=true`. API слушает loopback. При запуске сервиса за контролируемым ingress задайте нужный `LEADFLOW_BIND_HOST`. `npm run db:check` и `npm run db:check -- worker` проверяют SQL timeout на каждом соединении.
3. Используйте `npm run dev:connected` или `npm run build:connected` для frontend стенда. Локальный прокси обслуживает `/api/*` на `127.0.0.1:3001`. На тестовом хосте настройте отдельные SPA-правила, HTTPS Auth и API с точным списком origin. Секреты PostgreSQL и интеграций хранятся на серверной стороне. Для проверки MFA заранее подключите администратору подтверждённый TOTP.
4. Установите credentials n8n и проверьте обе интеграции по [инструкции](INTEGRATIONS.md). После проверки включите `LEAD_INTAKE_ENABLED=true` и отправьте готовый пример на тестовом стенде.

## Тесты PostgreSQL

```sh
docker run --rm -d --name leadflow-test-db -e POSTGRES_PASSWORD=local-test-only -e POSTGRES_DB=leadflow_test -p 127.0.0.1:55432:5432 postgres:17.12-alpine@sha256:f9cf3e1f0066f0eb0c48707d864f0ac5941e9ff454a072077d97a4d278d07d73
docker exec leadflow-test-db pg_isready -U postgres -d leadflow_test
npm --prefix backend ci --ignore-scripts --no-fund
LEADFLOW_TEST_DB_URL=postgres://postgres:local-test-only@127.0.0.1:55432/leadflow_test npm --prefix backend test
docker stop leadflow-test-db
```

Для каждого прогона используйте новую одноразовую тестовую БД.
