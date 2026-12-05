-- Test-only email outbox, using the existing local Worker and Supabase.
-- No historical approvals are enqueued by this migration.
-- Apply AFTER telegram_decisions, telegram_draft_revisions, and lead_ai_analyses.
BEGIN;

CREATE TABLE IF NOT EXISTS leadflow_internal.email_outbox (
    lead_id uuid PRIMARY KEY REFERENCES public.leads(id),
    recipient_email text NOT NULL,
    response_text text,
    status text NOT NULL CHECK (
        status IN ('queued', 'sending', 'sent', 'failed', 'uncertain', 'blocked')
    ),
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    next_attempt_at timestamptz NOT NULL DEFAULT now(),
    last_attempt_at timestamptz,
    lease_token uuid,
    lease_expires_at timestamptz,
    resend_email_id text,
    error_message text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    sent_at timestamptz,
    CONSTRAINT email_outbox_response_check CHECK (
        response_text IS NULL OR length(btrim(response_text)) BETWEEN 1 AND 5000
    )
);

CREATE INDEX IF NOT EXISTS idx_email_outbox_ready
    ON leadflow_internal.email_outbox(next_attempt_at, created_at)
    WHERE status IN ('queued', 'sending');

ALTER TABLE leadflow_internal.email_outbox ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE leadflow_internal.email_outbox FROM PUBLIC;

-- Trigger runs in the same transaction as the first manager decision.
-- Snapshot the confirmed final text; never use an unconfirmed edit.
CREATE OR REPLACE FUNCTION leadflow_internal.enqueue_email_after_approval()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_email text;
    v_answer text;
BEGIN
    IF NEW.action <> 'approve' THEN
        RETURN NEW;
    END IF;

    SELECT l.email INTO v_email
    FROM public.leads l WHERE l.id = NEW.lead_id;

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
        lower(v_email),
        CASE WHEN length(btrim(COALESCE(v_answer, ''))) > 0 THEN v_answer ELSE NULL END,
        CASE WHEN length(btrim(COALESCE(v_answer, ''))) > 0 THEN 'queued' ELSE 'blocked' END,
        CASE WHEN length(btrim(COALESCE(v_answer, ''))) > 0 THEN NULL ELSE 'NO_CONFIRMED_DRAFT' END
    ) ON CONFLICT (lead_id) DO NOTHING;

    RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_enqueue_email_after_approval
    ON leadflow_internal.telegram_decisions;
CREATE TRIGGER trg_enqueue_email_after_approval
    AFTER INSERT ON leadflow_internal.telegram_decisions
    FOR EACH ROW
    EXECUTE FUNCTION leadflow_internal.enqueue_email_after_approval();

-- Resend keeps idempotency keys for only 24h. Unknown deliveries that
-- exceeded a safe retry window require review; do not send them twice.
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
            AND (e.last_attempt_at < now() - interval '23 hours' OR e.attempts >= 5))
       OR (e.status = 'queued'
           AND e.attempts > 0
           AND e.last_attempt_at < now() - interval '23 hours');

    RETURN QUERY
    WITH candidate AS (
        SELECT q.lead_id
        FROM leadflow_internal.email_outbox q
        WHERE (q.status = 'queued' AND q.next_attempt_at <= now())
           OR (q.status = 'sending'
               AND q.lease_expires_at < now()
               AND q.last_attempt_at >= now() - interval '23 hours'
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
            updated_at = now()
        FROM candidate c
        WHERE q.lead_id = c.lead_id
        RETURNING q.lead_id, q.response_text, q.lease_token
    )
    SELECT c.lead_id, c.response_text, c.lease_token
    FROM claimed c;
END;
$function$;

CREATE OR REPLACE FUNCTION leadflow_internal.finish_email_test_claim(
    p_lead_id uuid,
    p_lease_token uuid,
    p_success boolean,
    p_resend_email_id text,
    p_retryable boolean,
    p_error_code text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_changed integer;
BEGIN
    IF p_success IS NULL OR p_retryable IS NULL
       OR (p_success AND NULLIF(btrim(COALESCE(p_resend_email_id, '')), '') IS NULL)
    THEN
        RAISE EXCEPTION 'Invalid email completion' USING ERRCODE = '22023';
    END IF;

    UPDATE leadflow_internal.email_outbox q
    SET status = CASE
            WHEN p_success THEN 'sent'
            WHEN NOT p_retryable THEN 'failed'
            WHEN q.attempts >= 5 THEN 'uncertain'
            ELSE 'queued'
        END,
        resend_email_id = CASE WHEN p_success THEN p_resend_email_id ELSE NULL END,
        error_message = CASE WHEN p_success THEN NULL ELSE left(COALESCE(p_error_code, 'UNKNOWN'), 120) END,
        sent_at = CASE WHEN p_success THEN now() ELSE q.sent_at END,
        next_attempt_at = CASE
            WHEN p_success OR NOT p_retryable THEN q.next_attempt_at
            ELSE now() + (least(3600, (30 * power(2, least(q.attempts, 6)))::integer) * interval '1 second')
        END,
        lease_token = NULL,
        lease_expires_at = NULL,
        updated_at = now()
    WHERE q.lead_id = p_lead_id
      AND q.lease_token = p_lease_token
      AND q.status = 'sending';

    GET DIAGNOSTICS v_changed = ROW_COUNT;
    RETURN v_changed = 1;
END;
$function$;

REVOKE ALL ON FUNCTION leadflow_internal.enqueue_email_after_approval() FROM PUBLIC;
REVOKE ALL ON FUNCTION leadflow_internal.claim_next_email_test() FROM PUBLIC;
REVOKE ALL ON FUNCTION leadflow_internal.finish_email_test_claim(uuid, uuid, boolean, text, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION leadflow_internal.claim_next_email_test() TO ai_leadflow_api;
GRANT EXECUTE ON FUNCTION leadflow_internal.finish_email_test_claim(uuid, uuid, boolean, text, boolean, text) TO ai_leadflow_api;

COMMIT;
