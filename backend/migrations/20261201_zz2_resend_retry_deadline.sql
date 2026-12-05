-- Apply after the original outbox migration. The provider key expires 24h after
-- its first use. A 23h deadline fixed at the first claim keeps a safety margin.
BEGIN;

ALTER TABLE leadflow_internal.email_outbox
    ADD COLUMN IF NOT EXISTS retry_deadline_at timestamptz;

-- Older claims have no first-attempt timestamp. Creation is a conservative lower
-- bound, so an ambiguous delivery may move to review earlier than necessary.
UPDATE leadflow_internal.email_outbox
SET retry_deadline_at = created_at + interval '23 hours'
WHERE attempts > 0 AND retry_deadline_at IS NULL AND status IN ('queued', 'sending');

CREATE OR REPLACE FUNCTION leadflow_internal.claim_next_email_test()
RETURNS TABLE (
    claimed_lead_id uuid,
    claimed_response_text text,
    claimed_lease_token uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
    UPDATE leadflow_internal.email_outbox e
    SET status = 'uncertain',
        error_message = 'DELIVERY_RESULT_UNKNOWN_REQUIRES_REVIEW',
        lease_token = NULL,
        lease_expires_at = NULL,
        updated_at = now()
    WHERE (e.status = 'sending'
            AND e.lease_expires_at < now()
            AND (e.retry_deadline_at <= now() OR e.attempts >= 5))
       OR (e.status = 'queued'
           AND e.attempts > 0
           AND e.retry_deadline_at <= now());

    RETURN QUERY
    WITH candidate AS (
        SELECT q.lead_id
        FROM leadflow_internal.email_outbox q
        WHERE (q.status = 'queued' AND q.next_attempt_at <= now()
                AND (q.retry_deadline_at IS NULL OR q.retry_deadline_at > now()))
           OR (q.status = 'sending'
               AND q.lease_expires_at < now()
               AND q.retry_deadline_at > now()
               AND q.attempts < 5)
        ORDER BY q.next_attempt_at, q.created_at
        FOR UPDATE SKIP LOCKED
        LIMIT 1
    ), claimed AS (
        UPDATE leadflow_internal.email_outbox q
        SET status = 'sending',
            attempts = q.attempts + 1,
            lease_token = gen_random_uuid(),
            lease_expires_at = now() + interval '2 minutes',
            last_attempt_at = now(),
            retry_deadline_at = COALESCE(q.retry_deadline_at, now() + interval '23 hours'),
            updated_at = now()
        FROM candidate c
        WHERE q.lead_id = c.lead_id
        RETURNING q.lead_id, q.response_text, q.lease_token
    )
    SELECT c.lead_id, c.response_text, c.lease_token
    FROM claimed c;
END;
$function$;

CREATE OR REPLACE FUNCTION leadflow_internal.enqueue_email_after_approval()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_answer text;
BEGIN
    IF NEW.action <> 'approve' THEN
        RETURN NEW;
    END IF;

    SELECT COALESCE(r.edited_response, a.draft_response)
    INTO v_answer
    FROM public.lead_ai_analyses a
    LEFT JOIN leadflow_internal.telegram_draft_revisions r
        ON r.lead_id = a.lead_id
       AND r.confirmed_at IS NOT NULL
    WHERE a.lead_id = NEW.lead_id
    ORDER BY a.created_at DESC, a.id DESC
    LIMIT 1;

    INSERT INTO leadflow_internal.email_outbox (
        lead_id, recipient_email, response_text, status, error_message
    ) VALUES (
        NEW.lead_id,
        'delivered@resend.dev',
        CASE WHEN length(btrim(COALESCE(v_answer, ''))) > 0 THEN v_answer ELSE NULL END,
        CASE WHEN length(btrim(COALESCE(v_answer, ''))) > 0 THEN 'queued' ELSE 'blocked' END,
        CASE WHEN length(btrim(COALESCE(v_answer, ''))) > 0 THEN NULL ELSE 'NO_CONFIRMED_DRAFT' END
    ) ON CONFLICT (lead_id) DO NOTHING;

    RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION leadflow_internal.claim_next_email_test() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION leadflow_internal.enqueue_email_after_approval() FROM PUBLIC, anon, authenticated;

COMMIT;
