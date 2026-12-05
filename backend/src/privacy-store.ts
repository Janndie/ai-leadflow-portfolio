import type { Pool, PoolClient } from "pg";
import { consentDocument } from "./privacy-config.js";

export type PrivacyPool = Pick<Pool, "connect" | "query">;
export type Subject = { userId: string; leadId: null } | { userId: null; leadId: string };

export const requestTypes = ["access", "correction", "restriction", "erasure", "withdrawal"] as const;
export const statuses = ["new", "review", "in_progress", "awaiting_information", "completed", "rejected"] as const;
export type Status = typeof statuses[number];

const transitions: Record<Status, readonly Status[]> = {
  new: ["review", "awaiting_information"],
  review: ["in_progress", "awaiting_information", "rejected"],
  in_progress: ["awaiting_information", "completed", "rejected"],
  awaiting_information: ["review", "in_progress", "rejected"],
  completed: [],
  rejected: [],
};

const requestFields = `
  r.id, r.type, r.status, r.created_at AS "createdAt", r.completed_at AS "completedAt",
  CASE WHEN r.identity_verified_at IS NOT NULL AND r.status IN ('awaiting_information', 'completed', 'rejected')
    THEN r.response END AS response,
  r.rejection_reason AS "rejectionReason"`;
const adminFields = `
  ${requestFields}, r.details, r.assigned_to AS "assignedTo", r.user_id AS "userId",
  r.lead_id AS "leadId", r.identity_verified_at AS "identityVerifiedAt",
  r.response AS "draftResponse", r.revision`;
const subjectFilter = "(($1::uuid IS NOT NULL AND r.user_id = $1) OR ($2::uuid IS NOT NULL AND r.lead_id = $2))";

async function transaction<T>(pool: PrivacyPool, operation: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query("BEGIN");
    const result = await operation(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => { discard = true; });
    throw error;
  } finally {
    client.release(discard);
  }
}

export async function registerLeadConsent(
  client: PoolClient, leadId: string, userId: string | null, accessDigest: string | null,
) {
  await client.query(
    `INSERT INTO leadflow_privacy.privacy_consents
       (lead_id, user_id, access_digest, purpose, basis, document_version, text_version, source)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'website')`,
    [leadId, userId, accessDigest, consentDocument.purpose, consentDocument.basis,
      consentDocument.documentVersion, consentDocument.textVersion],
  );
}

export async function useGuestAccess(pool: PrivacyPool, leadId: string, digest: string, replacement: string | null = null) {
  const result = await pool.query<{ allowed: boolean }>(
    "SELECT leadflow_privacy.use_guest_code($1, $2, $3) AS allowed",
    [leadId, digest, replacement],
  );
  return result.rows[0]?.allowed === true;
}

export async function listConsents(pool: PrivacyPool, subject: Subject, limit: number, offset: number) {
  const result = await pool.query(
    `SELECT r.id, r.lead_id AS "leadId", r.purpose, r.basis, r.source,
        r.document_version AS "documentVersion", r.text_version AS "textVersion",
        v.title, v.body AS text, v.published_at::text AS "publishedAt",
        r.granted_at AS "grantedAt", r.withdrawn_at AS "withdrawnAt",
        r.withdrawal_reason AS "withdrawalReason",
        CASE WHEN r.withdrawn_at IS NULL THEN 'active' ELSE 'withdrawn' END AS status
      FROM leadflow_privacy.privacy_consents r
      JOIN leadflow_privacy.privacy_consent_versions v USING (purpose, document_version, text_version)
      WHERE ${subjectFilter}
      ORDER BY r.granted_at DESC, r.id DESC LIMIT $3 OFFSET $4`,
    [subject.userId, subject.leadId, limit, offset],
  );
  return result.rows;
}

export async function listRequests(pool: PrivacyPool, subject: Subject, limit: number, offset: number) {
  const result = await pool.query(
    `SELECT ${requestFields} FROM leadflow_privacy.privacy_requests r
      WHERE ${subjectFilter} ORDER BY r.created_at DESC, r.id DESC LIMIT $3 OFFSET $4`,
    [subject.userId, subject.leadId, limit, offset],
  );
  return result.rows;
}

async function insertRequest(client: PoolClient, subject: Subject, type: typeof requestTypes[number], details: string | null, clientRequestId: string | null = null) {
  const result = await client.query<{ id: string; createdAt: Date }>(
    `INSERT INTO leadflow_privacy.privacy_requests (user_id, lead_id, type, details, client_request_id)
      VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING RETURNING id, created_at AS "createdAt"`,
    [subject.userId, subject.leadId, type, details, clientRequestId],
  );
  const item = result.rows[0];
  if (!item) {
    const existing = (await client.query(
      `SELECT ${requestFields}, r.details FROM leadflow_privacy.privacy_requests r
        WHERE ${subjectFilter} AND r.client_request_id = $3`, [subject.userId, subject.leadId, clientRequestId],
    )).rows[0];
    if (!existing || existing.type !== type || existing.details !== details) return null;
    const { details: _details, ...receipt } = existing;
    return receipt;
  }
  await client.query(
    `INSERT INTO leadflow_privacy.privacy_request_events (request_id, actor_id, action, to_status)
      VALUES ($1, $2, $3, 'new')`,
    [item.id, subject.userId, type === "withdrawal" ? "withdrawn" : "created"],
  );
  return { ...item, type, status: "new", completedAt: null, response: null, rejectionReason: null };
}

export function createRequest(
  pool: PrivacyPool, subject: Subject, type: typeof requestTypes[number], details: string | null, clientRequestId: string,
) {
  return transaction(pool, client => insertRequest(client, subject, type, details, clientRequestId));
}

export function withdrawConsent(pool: PrivacyPool, subject: Subject, id: string, reason: string | null) {
  return transaction(pool, async client => {
    const changed = await client.query<{ lead_id: string }>(
      `UPDATE leadflow_privacy.privacy_consents AS r
        SET withdrawn_at = now(), withdrawal_reason = $4
        WHERE ${subjectFilter} AND r.id = $3 AND r.withdrawn_at IS NULL RETURNING r.lead_id`,
      [subject.userId, subject.leadId, id, reason],
    );
    if (!changed.rows[0]) {
      const owned = await client.query(
        `SELECT 1 FROM leadflow_privacy.privacy_consents r WHERE ${subjectFilter} AND r.id = $3`,
        [subject.userId, subject.leadId, id],
      );
      return owned.rowCount ? "already_withdrawn" as const : "not_found" as const;
    }
    await insertRequest(client, { userId: null, leadId: changed.rows[0].lead_id }, "withdrawal", reason);
    return "withdrawn" as const;
  });
}

// Account holders see lead-scoped withdrawal cases, while guest credentials remain lead-scoped.
export async function listSubjectRequests(pool: PrivacyPool, subject: Subject, limit: number, offset: number) {
  if (!subject.userId) return listRequests(pool, subject, limit, offset);
  const result = await pool.query(
    `SELECT ${requestFields} FROM leadflow_privacy.privacy_requests r
      WHERE r.user_id = $1 OR EXISTS (
        SELECT 1 FROM leadflow_privacy.privacy_consents c WHERE c.user_id = $1 AND c.lead_id = r.lead_id
      )
      ORDER BY r.created_at DESC, r.id DESC LIMIT $2 OFFSET $3`,
    [subject.userId, limit, offset],
  );
  return result.rows;
}

export async function listAdminRequests(pool: PrivacyPool, status: string | null, type: string | null, limit: number, offset: number) {
  const result = await pool.query(
    `SELECT r.id, r.type, r.status, r.created_at AS "createdAt", r.assigned_to AS "assignedTo"
      FROM leadflow_privacy.privacy_requests r
      WHERE ($1::text IS NULL OR r.status = $1) AND ($2::text IS NULL OR r.type = $2)
      ORDER BY r.created_at DESC, r.id DESC LIMIT $3 OFFSET $4`,
    [status, type, limit, offset],
  );
  return result.rows;
}

export async function getAdminRequest(pool: PrivacyPool, id: string) {
  const request = (await pool.query(
    `SELECT ${adminFields} FROM leadflow_privacy.privacy_requests r WHERE r.id = $1`, [id],
  )).rows[0];
  if (!request) return null;
  const [consents, events] = await Promise.all([
    listConsents(pool, { userId: request.userId, leadId: request.leadId } as Subject, 100, 0),
    pool.query(
      `SELECT id, actor_id AS "actorId", action, from_status AS "fromStatus", to_status AS "toStatus",
          assigned_to AS "assignedTo", response_updated AS "responseUpdated",
          identity_verified AS "identityVerified", created_at AS "createdAt"
        FROM leadflow_privacy.privacy_request_events WHERE request_id = $1 ORDER BY created_at, id`, [id],
    ),
  ]);
  return { request, consents, events: events.rows };
}

type RequestUpdate = {
  revision: number;
  status: Status;
  assignedTo?: string | null;
  response?: string | null;
  rejectionReason?: string;
  verifyIdentity?: boolean;
};

export function updateRequest(pool: PrivacyPool, id: string, actor: string, data: RequestUpdate) {
  return transaction(pool, async client => {
    const result = await client.query<{
      revision: number; status: Status; assigned_to: string | null;
      response: string | null; identity_verified_at: Date | null;
    }>(
      `SELECT revision, status, assigned_to, response, identity_verified_at
        FROM leadflow_privacy.privacy_requests WHERE id = $1 FOR UPDATE`, [id],
    );
    const before = result.rows[0];
    if (!before) return "not_found";
    if (before.revision !== data.revision) return "conflict";
    const terminal = data.status === "completed" || data.status === "rejected";
    if (["completed", "rejected"].includes(before.status)
        || (data.status !== before.status && !transitions[before.status].includes(data.status))) return "transition";
    const verify = Boolean(data.verifyIdentity && !before.identity_verified_at);
    const verifiedAt = before.identity_verified_at ?? (verify ? new Date() : null);
    const response = data.response === undefined ? before.response : data.response;
    if (data.status === "completed" && (!response || !verifiedAt)) return "verification";
    if (data.status === "rejected" && !response) return "verification";
    if (data.status === "rejected" && !data.rejectionReason) return "reason";
    const assignee = data.assignedTo === undefined ? before.assigned_to : data.assignedTo;
    if (before.status === data.status && response === before.response && assignee === before.assigned_to && !verify) return "unchanged";

    await client.query(
      `UPDATE leadflow_privacy.privacy_requests
        SET status = $2, assigned_to = $3, response = $4, rejection_reason = $5,
          identity_verified_at = $6, completed_at = CASE WHEN $7 THEN now() END, revision = revision + 1
        WHERE id = $1`,
      [id, data.status, assignee, response, data.rejectionReason ?? null, verifiedAt, terminal],
    );
    await client.query(
      `INSERT INTO leadflow_privacy.privacy_request_events
          (request_id, actor_id, action, from_status, to_status, assigned_to, response_updated, identity_verified)
        VALUES ($1, $2, 'updated', $3, $4, $5, $6, $7)`,
      [id, actor, before.status, data.status, assignee, response !== before.response, verify],
    );
    return "updated";
  });
}
