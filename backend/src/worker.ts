import { setTimeout as sleep } from "node:timers/promises";
import { createRuntimePool } from "./db.js";
import { dispatchNextTestEmail } from "./email-delivery.js";
import { DispatchError, parseN8nWebhook, requestN8nAnalysis, requestN8nIntegration } from "./n8n-client.js";

type AnalysisJob = { run_id: string; lead_id: string; lease_token: string; scenario: "intake" | "notifications" };
type IntegrationJob = {
  id: string;
  lead_id: string;
  run_id: string | null;
  kind: "publish" | "crm_sync";
  lease_token: string;
  payload: unknown;
};

if (process.env.LEADFLOW_RUNTIME !== "connected" || process.env.LEADFLOW_WORKER_ENABLED !== "true") {
  throw new Error("Фоновый обработчик требует явного включения");
}
const pool = createRuntimePool("worker");
const webhookUrl = parseN8nWebhook(process.env.N8N_WEBHOOK_URL);
const webhookToken = process.env.N8N_WEBHOOK_TOKEN;
const modelName = process.env.GEMINI_MODEL;
if (!webhookToken || webhookToken.length < 32 || !modelName) {
  throw new Error("Не заданы параметры n8n и модели");
}

function safeError(error: unknown) {
  return error instanceof DispatchError ? error.message : "DISPATCH_FAILED";
}

async function analyseNext(token: string, model: string) {
  const { rows: [job] } = await pool.query<AnalysisJob>("SELECT * FROM leadflow_internal.claim_analysis()");
  if (!job) return;
  let analysis: unknown = null;
  let errorCode: string | null = null;
  try {
    const { leadId: _leadId, workflowRunId: _runId, ...result } = await requestN8nAnalysis(webhookUrl, token, {
      event: "lead.analyse",
      leadId: job.lead_id,
      workflowRunId: job.run_id,
      leaseToken: job.lease_token,
      scenario: job.scenario,
    });
    analysis = result;
  } catch (error) {
    errorCode = safeError(error);
    console.error(`Сбой анализа: ${errorCode}`);
  }
  await pool.query("SELECT leadflow_internal.finish_analysis($1, $2, $3, $4, $5)",
    [job.run_id, job.lease_token, model, analysis === null ? null : JSON.stringify(analysis), errorCode]);
}

async function integrateNext(token: string) {
  const { rows: [job] } = await pool.query<IntegrationJob>("SELECT * FROM leadflow_internal.claim_integration()");
  if (!job) return;
  let status: "sent" | "reconcile" | "retry" = "retry";
  try {
    status = await requestN8nIntegration(webhookUrl, token, {
      event: job.kind === "publish" ? "lead.publish" : "lead.crm_sync",
      jobId: job.id,
      leadId: job.lead_id,
      workflowRunId: job.run_id,
      leaseToken: job.lease_token,
      payload: job.payload,
    });
  } catch (error) {
    console.error(`Сбой синхронизации: ${safeError(error)}`);
  }
  await pool.query("SELECT leadflow_internal.finish_integration($1, $2, $3)", [job.id, job.lease_token, status]);
}

let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => { stopping = true; });
}

try {
  while (!stopping) {
    for (const step of [
      () => analyseNext(webhookToken, modelName),
      () => integrateNext(webhookToken),
      () => dispatchNextTestEmail(pool),
    ]) {
      if (stopping) break;
      try {
        await step();
      } catch {
        console.error("Не удалось выполнить этап очереди");
      }
    }
    if (!stopping) await sleep(5000);
  }
} finally {
  await pool.end();
}
