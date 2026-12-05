import type { FastifyInstance, FastifyReply } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { containsObviousSensitiveData } from "./rag-sensitive.js";
import { authenticatedUserId } from "./admin-auth.js";

const textField = (max: number) => z.string().trim().min(1).max(max)
  .refine(value => !value.includes("\0"));
const fields = {
  title: textField(250),
  content: textField(20000),
  category: textField(100),
};
const version = z.number().int().min(1).max(2147483646);
const uuid = z.uuid().transform(value => value.toLowerCase());
const createBody = z.strictObject({ id: uuid, ...fields });
const editBody = z.strictObject({ expectedVersion: version, ...fields });
const archiveBody = z.strictObject({ expectedVersion: version });
const indexBody = z.strictObject({
  expectedVersion: version, requestId: uuid, syntheticApproved: z.literal(true),
});
const idSchema = z.strictObject({ id: uuid });

const draftResult = z.object({
  outcome: z.enum(["created", "already_created", "updated"]),
  id: z.uuid(), version: z.number().int().positive(),
  status: z.enum(["draft", "archived"]),
});
const queueResult = z.object({
  outcome: z.enum(["queued", "already_queued"]),
  id: z.uuid(), version: z.number().int().positive(), job_id: z.uuid(),
  job_status: z.enum(["pending", "processing", "retry", "completed", "failed", "cancelled"]),
});
const failures: Record<string, { status: number; code: string }> = {
  not_found: { status: 404, code: "DOCUMENT_NOT_FOUND" },
  protected: { status: 403, code: "DOCUMENT_PROTECTED" },
  approval_required: { status: 400, code: "INDEX_APPROVAL_REQUIRED" },
  conflict: { status: 409, code: "DOCUMENT_CONFLICT" },
  version_conflict: { status: 409, code: "VERSION_CONFLICT" },
  archived: { status: 409, code: "DOCUMENT_ARCHIVED" },
  busy: { status: 409, code: "DOCUMENT_BUSY" },
  request_conflict: { status: 409, code: "REQUEST_CONFLICT" },
  invalid_state: { status: 409, code: "INVALID_DOCUMENT_STATE" },
};

function respond(reply: FastifyReply, raw: unknown, operation: "create" | "edit" | "archive" | "index", id: string, requestId?: string) {
  const outcome = z.object({outcome: z.string()}).safeParse(raw);
  if (!outcome.success) throw new Error("INVALID_DATABASE_RESULT");
  const key = outcome.data.outcome;
  if (Object.hasOwn(failures, key)) {
    const failure = failures[key]!;
    return reply.code(failure.status).send({code: failure.code});
  }
  if (operation === "index") {
    const result = queueResult.parse(raw);
    if (result.id !== id || result.job_id !== requestId) throw new Error("INVALID_DATABASE_RESULT");
    return reply.code(result.outcome === "queued" ? 202 : 200).send(result);
  }
  const result = draftResult.parse(raw);
  const expectedStatus = operation === "archive" ? "archived" : "draft";
  if (result.id !== id || result.status !== expectedStatus ||
      (operation === "create" ? !["created", "already_created"].includes(result.outcome) : result.outcome !== "updated")) {
    throw new Error("INVALID_DATABASE_RESULT");
  }
  return reply.code(result.outcome === "created" ? 201 : 200).send(result);
}

export function registerKnowledgeWriteRoutes(
  app: FastifyInstance, pool: Pick<Pool, "query">, indexingEnabled = false,
) {
  // Must be registered inside the authenticated admin scope.
  const rate = { config: { rateLimit: { max: 15, timeWindow: "1 minute" } }, bodyLimit: 128 * 1024 };
  const path = "/knowledge/documents";
  async function invoke(reply: FastifyReply, sql: string, values: unknown[], operation: "create" | "edit" | "archive" | "index", id: string, requestId?: string) {
    try {
      const result = await pool.query<{ result: unknown }>(sql, values);
      return respond(reply, result.rows[0]?.result, operation, id, requestId);
    } catch {
      return reply.code(500).send({ code: "KNOWLEDGE_UNAVAILABLE" });
    }
  }

  app.post(path, rate, async (request, reply) => {
    if (!authenticatedUserId(request)) return reply.code(401).send({code: "UNAUTHORIZED"});
    const body = createBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send({code: "INVALID_DOCUMENT"});
    const {id, title, content, category} = body.data;
    if ([title, content, category].some(containsObviousSensitiveData)) return reply.code(400).send({code: "SENSITIVE_DOCUMENT"});
    return invoke(reply, "SELECT leadflow_knowledge.create_admin_draft($1::uuid,$2::text,$3::text,$4::text) AS result",
      [id,title,content,category], "create", id);
  });

  app.patch(path + "/:id", rate, async (request, reply) => {
    if (!authenticatedUserId(request)) return reply.code(401).send({code: "UNAUTHORIZED"});
    const params = idSchema.safeParse(request.params);
    const body = editBody.safeParse(request.body);
    if (!params.success || !body.success) return reply.code(400).send({code: "INVALID_DOCUMENT"});
    const {id} = params.data;
    const {expectedVersion,title,content,category} = body.data;
    if ([title, content, category].some(containsObviousSensitiveData)) return reply.code(400).send({code: "SENSITIVE_DOCUMENT"});
    return invoke(reply, "SELECT leadflow_knowledge.change_admin_draft($1::uuid,$2::integer,$3::text,$4::text,$5::text,$6::text) AS result",
      [id,expectedVersion,"edit",title,content,category], "edit", id);
  });

  app.post(path + "/:id/archive", rate, async (request, reply) => {
    if (!authenticatedUserId(request)) return reply.code(401).send({code: "UNAUTHORIZED"});
    const params = idSchema.safeParse(request.params);
    const body = archiveBody.safeParse(request.body);
    if (!params.success || !body.success) return reply.code(400).send({code: "INVALID_DOCUMENT"});
    const {id} = params.data;
    return invoke(reply, "SELECT leadflow_knowledge.change_admin_draft($1::uuid,$2::integer,$3::text,$4::text,$5::text,$6::text) AS result",
      [id,body.data.expectedVersion,"archive",null,null,null], "archive", id);
  });

  app.post(path + "/:id/index", rate, async (request, reply) => {
    const actor = authenticatedUserId(request);
    if (!actor) return reply.code(401).send({code: "UNAUTHORIZED"});
    if (!indexingEnabled) return reply.code(503).send({code: "INDEXING_DISABLED"});
    const params = idSchema.safeParse(request.params);
    const body = indexBody.safeParse(request.body);
    if (!params.success || !body.success) return reply.code(400).send({code: "INVALID_INDEX_REQUEST"});
    const {id} = params.data;
    const {expectedVersion,requestId,syntheticApproved} = body.data;
    return invoke(reply, "SELECT leadflow_knowledge.queue_admin_ingestion($1::uuid,$2::integer,$3::uuid,$4::uuid,$5::boolean) AS result",
      [id,expectedVersion,requestId,actor,syntheticApproved], "index", id, requestId);
  });
}
