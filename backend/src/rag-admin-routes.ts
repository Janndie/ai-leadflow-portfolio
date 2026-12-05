import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";

const pagination = z.strictObject({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  offset: z.coerce.number().int().min(0).max(10000).default(0),
});
const idSchema = z.strictObject({ id: z.uuid() });

export function registerKnowledgeReadRoutes(app: FastifyInstance, pool: Pick<Pool, "query">) {
  // Register only inside the existing authenticated admin scope.
  const rate = { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } };
  app.get("/knowledge/documents", rate, async (request, reply) => {
    const parsed = pagination.safeParse(request.query);
    if (!parsed.success) return reply.code(400).send({ code: "INVALID_QUERY" });
    const { limit, offset } = parsed.data;
    try {
      const result = await pool.query(
        "SELECT * FROM leadflow_knowledge.list_admin_documents($1::integer,$2::integer)",
        [limit, offset],
      );
      return { items: result.rows, limit, offset };
    } catch {
      request.log.error("Knowledge list unavailable");
      return reply.code(500).send({ code: "KNOWLEDGE_UNAVAILABLE" });
    }
  });

  app.get("/knowledge/documents/:id", rate, async (request, reply) => {
    const parsed = idSchema.safeParse(request.params);
    if (!parsed.success) return reply.code(400).send({ code: "INVALID_DOCUMENT_ID" });
    try {
      const result = await pool.query<{ document: Record<string, unknown> | null }>(
        "SELECT leadflow_knowledge.get_admin_document($1::uuid) AS document",
        [parsed.data.id],
      );
      const document = result.rows[0]?.document;
      if (!document) return reply.code(404).send({ code: "DOCUMENT_NOT_FOUND" });
      return { document };
    } catch {
      request.log.error("Knowledge document unavailable");
      return reply.code(500).send({ code: "KNOWLEDGE_UNAVAILABLE" });
    }
  });
}
