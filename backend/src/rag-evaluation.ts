export type EvaluationCase = {
  id: string;
  query: string;
  relevant: readonly string[];
};

export type EvaluationResult = {
  id: string;
  relevant: readonly string[];
  ranked: readonly string[];
  latencyMs: number;
};

const id = (n: number) => "a1000000-0000-4000-8000-" + String(n).padStart(12, "0");
const sample = (key: string, query: string, ...docs: number[]): EvaluationCase =>
  ({ id: key, query, relevant: docs.map(id) });

// Fixed synthetic corpus. Relevance means the document contains an answer,
// not merely that the document discusses a similar subject.
export const EVALUATION_CASES: readonly EvaluationCase[] = [
  sample("crm-price", "Сколько стоит интеграция Bitrix24?", 1, 2),
  sample("crm-time", "За сколько рабочих дней внедряется Битрикс24?", 1, 2),
  sample("crm-migration", "Включен ли перенос исторических данных в базовую стоимость CRM?", 2),
  sample("telegram-price", "Какова минимальная цена разработки Telegram-бота?", 1, 3),
  sample("telegram-payment", "Входит ли подключение платежных систем в цену бота?", 3),
  sample("ai-price", "Сколько стоит AI-ассистент с базой знаний?", 1, 4),
  sample("ai-provider", "Включены ли расходы на языковые модели в цену разработки AI-ассистента?", 4),
  sample("n8n-price", "Минимальная стоимость автоматизации через n8n", 1, 5),
  sample("n8n-hosting", "Можно ли установить n8n на сервере заказчика?", 5),
  sample("support-duration", "Сколько дней длится бесплатная поддержка после запуска?", 1, 6),
  sample("support-monthly", "Сколько стоит ежемесячное расширенное сопровождение?", 6),
  sample("billing-prepay", "Какой процент нужно внести до начала работ?", 7),
  sample("billing-method", "Можно ли оплатить услуги безналичным способом?", 7),
  sample("consultation-free", "Бесплатна ли первая консультация?", 1, 8),
  sample("consultation-time", "Сколько минут занимает первичная консультация?", 8),
  sample("security-keys", "Где хранятся API-ключи?", 9),
  sample("security-provider", "Можно ли передавать конфиденциальные документы внешним AI без разрешения?", 9),
  sample("process-stages", "Какие этапы идут после согласования технического задания?", 10),
  sample("negative-cooking", "Как приготовить картофельный суп?"),
  sample("negative-weather", "Какой прогноз погоды на завтра?"),
  sample("negative-car", "Как заменить тормозные колодки автомобиля?"),
  sample("negative-travel", "Сколько стоит билет на поезд до Казани?"),
  sample("negative-refund", "Каков срок возврата предоплаты при расторжении договора?"),
  sample("negative-discount", "Какую скидку получает постоянный клиент при повторном заказе?"),
];

export function summarizeEvaluation(results: readonly EvaluationResult[]) {
  if (!results.length) throw new Error("EMPTY_EVALUATION");
  let positives = 0, negatives = 0, hit = 0, precision = 0, recall = 0, rr = 0, rejected = 0;
  let latency = 0, precisionCeiling = 0;
  for (const result of results) {
    if (!Number.isFinite(result.latencyMs) || result.latencyMs < 0) throw new Error("INVALID_LATENCY");
    latency += result.latencyMs;
    const relevant = new Set(result.relevant);
    const ranked = [...new Set(result.ranked)].slice(0, 5);
    if (!relevant.size) {
      negatives++;
      if (!ranked.length) rejected++;
      continue;
    }
    positives++;
    const top3 = ranked.slice(0, 3).filter(doc => relevant.has(doc)).length;
    const top5 = ranked.filter(doc => relevant.has(doc)).length;
    hit += Number(top3 > 0);
    precision += top3 / 3;
    precisionCeiling += Math.min(relevant.size, 3) / 3;
    recall += top5 / relevant.size;
    const first = ranked.findIndex(doc => relevant.has(doc));
    rr += first < 0 ? 0 : 1 / (first + 1);
  }
  return {
    queries: results.length,
    positive_queries: positives,
    negative_queries: negatives,
    hit_rate_at_3: positives ? hit / positives : null,
    precision_at_3: positives ? precision / positives : null,
    precision_at_3_ceiling: positives ? precisionCeiling / positives : null,
    recall_at_5: positives ? recall / positives : null,
    mrr_at_5: positives ? rr / positives : null,
    rejection_rate: negatives ? rejected / negatives : null,
    mean_search_latency_ms: latency / results.length,
  };
}
