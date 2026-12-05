BEGIN;

CREATE SCHEMA leadflow_privacy;
REVOKE ALL ON SCHEMA leadflow_privacy FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA leadflow_privacy TO ai_leadflow_api;

CREATE TABLE leadflow_privacy.privacy_consent_versions (
    purpose text NOT NULL,
    document_version text NOT NULL,
    text_version text NOT NULL,
    title text NOT NULL,
    body text NOT NULL,
    published_at date NOT NULL,
    PRIMARY KEY (purpose, document_version, text_version)
);

CREATE TABLE leadflow_privacy.privacy_consents (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    lead_id uuid NOT NULL UNIQUE REFERENCES public.leads(id),
    user_id uuid,
    access_digest text,
    purpose text NOT NULL,
    basis text NOT NULL CHECK (basis = 'consent'),
    document_version text NOT NULL,
    text_version text NOT NULL,
    source text NOT NULL CHECK (source = 'website'),
    granted_at timestamptz NOT NULL DEFAULT now(),
    withdrawn_at timestamptz,
    withdrawal_reason text,
    CHECK (num_nonnulls(user_id, access_digest) = 1),
    CHECK (access_digest ~ '^[0-9a-f]{64}$'),
    CHECK (withdrawn_at IS NULL OR withdrawn_at >= granted_at),
    CHECK (withdrawal_reason IS NULL OR withdrawn_at IS NOT NULL),
    FOREIGN KEY (purpose, document_version, text_version)
        REFERENCES leadflow_privacy.privacy_consent_versions (purpose, document_version, text_version)
);

CREATE TABLE leadflow_privacy.cookie_preferences (
    user_id uuid PRIMARY KEY,
    policy_version text NOT NULL,
    functional boolean NOT NULL,
    analytics boolean NOT NULL,
    marketing boolean NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE leadflow_privacy.privacy_requests (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid,
    lead_id uuid REFERENCES leadflow_privacy.privacy_consents(lead_id),
    type text NOT NULL CHECK (type IN ('access', 'correction', 'restriction', 'erasure', 'withdrawal')),
    status text NOT NULL DEFAULT 'new'
        CHECK (status IN ('new', 'review', 'in_progress', 'awaiting_information', 'completed', 'rejected')),
    details text,
    client_request_id uuid,
    response text,
    rejection_reason text,
    assigned_to uuid,
    identity_verified_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    completed_at timestamptz,
    revision integer NOT NULL DEFAULT 0,
    CHECK (num_nonnulls(user_id, lead_id) = 1),
    CHECK ((status IN ('completed', 'rejected')) = (completed_at IS NOT NULL)),
    CHECK (status NOT IN ('completed', 'rejected') OR response IS NOT NULL),
    CHECK (status <> 'completed' OR identity_verified_at IS NOT NULL),
    CHECK ((status = 'rejected') = (rejection_reason IS NOT NULL))
);

CREATE TABLE leadflow_privacy.privacy_request_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    request_id uuid NOT NULL REFERENCES leadflow_privacy.privacy_requests(id),
    actor_id uuid,
    action text NOT NULL CHECK (action IN ('created', 'withdrawn', 'updated')),
    from_status text,
    to_status text NOT NULL,
    assigned_to uuid,
    response_updated boolean NOT NULL DEFAULT false,
    identity_verified boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX privacy_consents_subject ON leadflow_privacy.privacy_consents(user_id, granted_at DESC);
CREATE INDEX privacy_consents_version ON leadflow_privacy.privacy_consents(purpose, document_version, text_version);
CREATE UNIQUE INDEX privacy_requests_account_retry
    ON leadflow_privacy.privacy_requests(user_id, client_request_id) WHERE client_request_id IS NOT NULL AND user_id IS NOT NULL;
CREATE UNIQUE INDEX privacy_requests_guest_retry
    ON leadflow_privacy.privacy_requests(lead_id, client_request_id) WHERE client_request_id IS NOT NULL AND lead_id IS NOT NULL;
CREATE INDEX privacy_requests_subject ON leadflow_privacy.privacy_requests(user_id, created_at DESC);
CREATE INDEX privacy_requests_lead ON leadflow_privacy.privacy_requests(lead_id, created_at DESC);
CREATE INDEX privacy_requests_queue ON leadflow_privacy.privacy_requests(status, type, created_at DESC);
CREATE INDEX privacy_events_request ON leadflow_privacy.privacy_request_events(request_id, created_at, id);

DO $$
DECLARE relation_name text;
BEGIN
    FOREACH relation_name IN ARRAY ARRAY[
        'privacy_consent_versions', 'privacy_consents', 'cookie_preferences', 'privacy_requests', 'privacy_request_events'
    ] LOOP
        EXECUTE format('ALTER TABLE leadflow_privacy.%I ENABLE ROW LEVEL SECURITY', relation_name);
        EXECUTE format('REVOKE ALL ON leadflow_privacy.%I FROM PUBLIC, anon, authenticated', relation_name);
        EXECUTE format(
            'CREATE POLICY api_only ON leadflow_privacy.%I TO ai_leadflow_api USING (true) WITH CHECK (true)', relation_name
        );
    END LOOP;
END $$;

GRANT SELECT ON ALL TABLES IN SCHEMA leadflow_privacy TO ai_leadflow_api;
GRANT INSERT ON leadflow_privacy.privacy_consents, leadflow_privacy.cookie_preferences,
    leadflow_privacy.privacy_requests, leadflow_privacy.privacy_request_events TO ai_leadflow_api;
GRANT UPDATE (withdrawn_at, withdrawal_reason) ON leadflow_privacy.privacy_consents TO ai_leadflow_api;
GRANT UPDATE (policy_version, functional, analytics, marketing, updated_at)
    ON leadflow_privacy.cookie_preferences TO ai_leadflow_api;
GRANT UPDATE (status, response, rejection_reason, assigned_to, identity_verified_at, completed_at, revision)
    ON leadflow_privacy.privacy_requests TO ai_leadflow_api;

INSERT INTO leadflow_privacy.privacy_consent_versions
    (purpose, document_version, text_version, published_at, title, body)
VALUES (
    'lead_intake', 'demo-1', 'demo-1', '2026-12-02',
    'Согласие на обработку данных тестовой заявки',
    'Я соглашаюсь на обработку данных тестовой заявки для её рассмотрения и подготовки ответа. Использую только вымышленные имя, контактные данные, компанию и описание задачи. В рамках демонстрации данные записываются в базу, анализируются средствами Gemini через n8n и могут передаваться в Bitrix24, Telegram и Resend для проверки сценария. Отозвать согласие можно в центре приватности по номеру заявки и коду доступа или из аккаунта, использованного при отправке. Реквизиты оператора и сроки хранения для работы с реальными данными подлежат утверждению.'
);

-- Honor withdrawals before selecting newly dispatched leads or test emails.
-- Legacy consent flags have no versioned evidence and are not backfilled.
CREATE FUNCTION leadflow_privacy.intake_consent_withdrawn(p_lead_id uuid)
RETURNS boolean
LANGUAGE sql STABLE
SET search_path TO ''
AS $$
    SELECT EXISTS (
        SELECT 1 FROM leadflow_privacy.privacy_consents c
        WHERE c.lead_id = p_lead_id AND c.withdrawn_at IS NOT NULL
    );
$$;

REVOKE ALL ON FUNCTION leadflow_privacy.intake_consent_withdrawn(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION leadflow_privacy.intake_consent_withdrawn(uuid) TO ai_leadflow_api;

CREATE OR REPLACE FUNCTION leadflow_internal.get_lead_for_processing_v2(p_run_id uuid)
RETURNS TABLE (
    lead_id uuid,
    full_name text,
    email text,
    phone text,
    company text,
    message text
)
LANGUAGE sql
SECURITY DEFINER
SET search_path TO ''
AS $function$
    SELECT
        l.id,
        l.full_name,
        l.email,
        l.phone,
        l.company,
        l.message
    FROM public.workflow_runs AS w
    JOIN public.leads AS l
        ON l.id = w.lead_id
    WHERE w.id = p_run_id
      AND w.status = 'running'
      AND w.dispatched_at IS NULL
      AND NOT leadflow_privacy.intake_consent_withdrawn(l.id)
    LIMIT 1;
$function$;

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
        WHERE NOT leadflow_privacy.intake_consent_withdrawn(q.lead_id)
          AND ((q.status = 'queued' AND q.next_attempt_at <= now()
                AND (q.retry_deadline_at IS NULL OR q.retry_deadline_at > now()))
           OR (q.status = 'sending'
               AND q.lease_expires_at < now()
               AND q.retry_deadline_at > now()
               AND q.attempts < 5))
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
    IF NEW.action <> 'approve' OR leadflow_privacy.intake_consent_withdrawn(NEW.lead_id) THEN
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

COMMIT;
