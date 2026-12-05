import type { EvaluationCase } from "./rag-evaluation.js";

const sample = (key: string, query: string, ...docs: number[]): EvaluationCase => ({
  id: "holdout-" + key,
  query,
  relevant: docs.map(n => "a1000000-0000-4000-8000-" + String(n).padStart(12, "0")),
});

// Fixed before evaluating. Same synthetic corpus, new queries.
// Labels mean that a document explicitly supports the answer.
export const HOLDOUT_CASES: readonly EvaluationCase[] = [
  sample("crm-deals", "Можете автоматически создавать сделки и контакты из формы сайта?", 2),
  sample("crm-funnels", "Входит ли настройка воронки продаж в пакет внедрения CRM?", 2),
  sample("bot-approval", "Нужен бот для согласования документов сотрудниками, вы делаете такое?", 3),
  sample("bot-notifications", "Разрабатываете ботов, которые присылают уведомления?", 3),
  sample("rag-sources", "Может ли ваш помощник указывать, откуда взял сведения?", 4),
  sample("rag-classification", "Можно ли поручить ИИ распределение обращений по категориям?", 4),
  sample("n8n-webhook", "Подключаете ли webhook и сторонние API к n8n?", 5),
  sample("n8n-cloud", "Предлагаете облачный вариант размещения автоматизаций?", 5),
  sample("support-bugs", "Исправляете ли ошибки уже внедренного функционала в рамках поддержки?", 6),
  sample("support-new", "Будет ли добавление новой функции бесплатным по гарантии?", 6),
  sample("billing-balance", "Когда перечислять вторую половину суммы?", 7),
  sample("billing-contract", "На основании чего фиксируется объем работ по договору?", 7),
  sample("consultation-budget", "Обсуждается ли предварительный бюджет на первой встрече?", 8),
  sample("security-admin", "Кому открыт административный раздел системы?", 9),
  sample("security-encryption", "Шифруются ли соединения и ведутся ли журналы операций?", 9),
  sample("process-acceptance", "Покажете ли результат перед приемкой проекта?", 10),
  sample("negative-vat", "Включен ли НДС в стоимость интеграции Bitrix24?"),
  sample("negative-sla", "Гарантируете ли время реакции поддержки не более двух часов?"),
  sample("negative-legal", "Какой суд рассматривает споры по договору?"),
  sample("negative-bot-platform", "Поддерживается ли WhatsApp Business в стандартном пакете разработки бота?"),
  sample("negative-hosting-price", "Сколько стоит ежемесячный облачный хостинг n8n?"),
  sample("negative-refund-policy", "Можно ли получить полный возврат денег после приемки?"),
  sample("negative-restaurant", "Как испечь хлеб без дрожжей?"),
  sample("negative-geography", "Какая столица Исландии?"),
];
