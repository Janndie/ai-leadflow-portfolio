import type { Pool } from 'pg';
import { ResendSendError, sendResendTestEmail } from './email-provider.js';

type EmailClaim = {
  claimed_lead_id: string;
  claimed_lease_token: string;
};

// Fail closed: no sending unless explicitly enabled as TEST.
const emailMode = process.env.EMAIL_DELIVERY_MODE ?? 'disabled';
const apiKey = process.env.RESEND_API_KEY ?? '';
let reportedMisconfiguration = false;

export async function dispatchNextTestEmail(pool: Pick<Pool, "query">): Promise<void> {
  if (emailMode !== 'test') return;
  if (!apiKey) {
    if (!reportedMisconfiguration) {
      console.error('Email delivery disabled: RESEND_API_KEY is missing');
      reportedMisconfiguration = true;
    }
    return;
  }

  const claimed = await pool.query<EmailClaim>(
    'SELECT claimed_lead_id, claimed_lease_token FROM leadflow_internal.claim_next_email_test()'
  );
  const job = claimed.rows[0];
  if (!job) return;

  try {
    const id = await sendResendTestEmail(job.claimed_lead_id, apiKey);

    const result = await pool.query<{ accepted: boolean }>(
      `SELECT leadflow_internal.finish_email_test_claim(
          $1::uuid, $2::uuid, true, $3::text, false, NULL
        ) AS accepted`,
      [job.claimed_lead_id, job.claimed_lease_token, id]
    );
    if (!result.rows[0]?.accepted) console.warn("Email claim expired");
  } catch (error) {
    const retryable = error instanceof ResendSendError ? error.retryable : true;
    const code = error instanceof ResendSendError ? error.errorCode : 'RESEND_NETWORK_OR_DB_ERROR';
    try {
      await pool.query(
        `SELECT leadflow_internal.finish_email_test_claim(
            $1::uuid, $2::uuid, false, NULL, $3::boolean, $4::text
          )`,
        [job.claimed_lead_id, job.claimed_lease_token, retryable, code]
      );
    } catch {
      console.error('Failed to persist email delivery failure');
    }
    console.error(`Resend test failed (${code})`);
  }
}
