import { z } from "zod";

export function parseN8nWebhook(address: string | undefined) {
  const url = address ? URL.parse(address) : null;
  if (!url || url.protocol !== "https:" || url.username || url.password) {
    throw new Error("The n8n webhook requires an HTTPS URL without user info");
  }
  return url;
}

export class DispatchError extends Error {}

async function readResponse<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
  if (!response.ok) {
    await response.body?.cancel();
    throw new DispatchError(`N8N_HTTP_${response.status}`);
  }
  if (!response.body) throw new DispatchError("N8N_EMPTY_RESPONSE");

  const reader = response.body.getReader();
  const maxBytes = 256 * 1024;
  const decoder = new TextDecoder();
  let bytes = 0;
  let json = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel();
        throw new DispatchError("N8N_RESPONSE_TOO_LARGE");
      }
      json += decoder.decode(value, { stream: true });
    }
    return schema.parse(JSON.parse(json + decoder.decode()));
  } catch (error) {
    if (error instanceof DispatchError) throw error;
    throw new DispatchError("N8N_INVALID_RESPONSE");
  } finally {
    reader.releaseLock();
  }
}

const analysisText = (limit: number) => z.string().trim().min(1).max(limit)
  .refine(text => !/[<>@]|https?:|www\.|(?:\d[ ().-]?){8}/iu.test(text) &&
    ![...text].some(character => character.charCodeAt(0) < 32 && !['\t', '\n', '\r'].includes(character)) && Buffer.from(text, "utf8").toString("utf8") === text);

const analysisSchema = z.object({
  leadId: z.uuid(),
  workflowRunId: z.uuid(),
  category: analysisText(200),
  score: z.number().int().min(0).max(100),
  priority: z.enum(["low", "medium", "high"]),
  summary: analysisText(800),
  recommended_action: analysisText(400),
  needs_review: z.boolean(),
  tags: z.array(analysisText(100)).max(30),
  // Необязательное поле для совместимости при поэтапном обновлении n8n.
  draft_response: analysisText(1500),
});

type AnalysisRequest = {
  event: "lead.analyse";
  leadId: string;
  workflowRunId: string;
  leaseToken: string;
  scenario: "intake" | "notifications";
};

type IntegrationRequest = {
  event: "lead.publish" | "lead.crm_sync";
  jobId: string;
  leadId: string;
  workflowRunId: string | null;
  leaseToken: string;
  payload: unknown;
};

function postN8n(webhookUrl: URL, webhookToken: string, payload: AnalysisRequest | IntegrationRequest, fetcher: typeof fetch) {
  return fetcher(webhookUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-LeadFlow-Token": webhookToken },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(90_000),
    redirect: "error",
  });
}

export async function requestN8nAnalysis(webhookUrl: URL, webhookToken: string, payload: AnalysisRequest, fetcher: typeof fetch = fetch) {
  const response = await postN8n(webhookUrl, webhookToken, payload, fetcher);
  const analysis = await readResponse(response, analysisSchema);
  if (analysis.leadId !== payload.leadId || analysis.workflowRunId !== payload.workflowRunId) {
    throw new DispatchError("N8N_RESPONSE_ID_MISMATCH");
  }
  return analysis;
}

const integrationReceipt = z.strictObject({
  jobId: z.uuid(),
  outcome: z.enum(["sent", "reconcile"]),
});

export async function requestN8nIntegration(webhookUrl: URL, webhookToken: string, payload: IntegrationRequest, fetcher: typeof fetch = fetch) {
  const response = await postN8n(webhookUrl, webhookToken, payload, fetcher);
  const receipt = await readResponse(response, integrationReceipt);
  if (receipt.jobId !== payload.jobId) throw new DispatchError("N8N_RESPONSE_ID_MISMATCH");
  return receipt.outcome;
}
