-- Apply after the existing Telegram and Resend migrations.
BEGIN;

CREATE TABLE IF NOT EXISTS leadflow_internal.telegram_callbacks (
    callback_query_id text PRIMARY KEY CHECK (length(callback_query_id) BETWEEN 1 AND 128),
    action text NOT NULL CHECK (action IN ('approve', 'reject', 'edit', 'confirm', 'cancel')),
    target_id uuid NOT NULL,
    telegram_user_id bigint NOT NULL CHECK (telegram_user_id > 0),
    recorded_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE leadflow_internal.telegram_callbacks ENABLE ROW LEVEL SECURITY;

-- Keep pre-migration decisions and active edit callbacks replay-safe.
INSERT INTO leadflow_internal.telegram_callbacks (callback_query_id, action, target_id, telegram_user_id)
SELECT d.callback_query_id, d.action, d.lead_id, d.telegram_user_id
FROM leadflow_internal.telegram_decisions d
ORDER BY d.decided_at, d.lead_id
ON CONFLICT (callback_query_id) DO NOTHING;
INSERT INTO leadflow_internal.telegram_callbacks (callback_query_id, action, target_id, telegram_user_id)
SELECT s.callback_query_id, 'edit', s.lead_id, s.telegram_user_id
FROM leadflow_internal.telegram_edit_sessions s
ORDER BY s.updated_at, s.session_id
ON CONFLICT (callback_query_id) DO NOTHING;

-- Invoked only by the SECURITY DEFINER entry points below.
CREATE OR REPLACE FUNCTION leadflow_internal.register_telegram_callback(
    p_callback_query_id text, p_action text, p_target_id uuid, p_telegram_user_id bigint
)
RETURNS text
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
BEGIN
    INSERT INTO leadflow_internal.telegram_callbacks (callback_query_id, action, target_id, telegram_user_id)
    VALUES (p_callback_query_id, p_action, p_target_id, p_telegram_user_id)
    ON CONFLICT (callback_query_id) DO NOTHING;

    IF FOUND THEN
        RETURN 'new';
    END IF;
    IF EXISTS (
        SELECT 1 FROM leadflow_internal.telegram_callbacks c
        WHERE c.callback_query_id = p_callback_query_id AND c.action = p_action
          AND c.target_id = p_target_id AND c.telegram_user_id = p_telegram_user_id
    ) THEN
        RETURN 'replay';
    END IF;
    RETURN 'conflict';
END;
$function$;

CREATE OR REPLACE FUNCTION leadflow_internal.record_telegram_decision(
    p_lead_id uuid,
    p_action text,
    p_telegram_user_id bigint,
    p_callback_query_id text
)
RETURNS TABLE(
    outcome text,
    saved_action text,
    decided_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_decision leadflow_internal.telegram_decisions%ROWTYPE;
    v_inserted integer := 0;
    v_old_status text;
    v_new_status text;
    v_callback text;
BEGIN
    IF p_action IS NULL
       OR p_action NOT IN ('approve', 'reject')
       OR p_telegram_user_id IS NULL
       OR p_telegram_user_id <= 0
       OR p_callback_query_id IS NULL
       OR length(p_callback_query_id) NOT BETWEEN 1 AND 128
    THEN
        RAISE EXCEPTION 'Некорректное решение Telegram'
            USING ERRCODE = '22023';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM public.leads l WHERE l.id = p_lead_id) THEN
        RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::timestamptz;
        RETURN;
    END IF;

    -- Lock callback first across all callback entry points, then serialize per lead.
    v_callback := leadflow_internal.register_telegram_callback(
        p_callback_query_id, p_action, p_lead_id, p_telegram_user_id
    );
    IF v_callback = 'conflict' THEN
        RETURN QUERY SELECT 'callback_conflict'::text, NULL::text, NULL::timestamptz;
        RETURN;
    END IF;

    -- Сериализуем решения для одной заявки.
    SELECT l.status INTO v_old_status
    FROM public.leads l
    WHERE l.id = p_lead_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN QUERY SELECT
            'not_found'::text,
            NULL::text,
            NULL::timestamptz;
        RETURN;
    END IF;

    -- A new decision may only follow a persisted AI result. Historical decisions
    -- are still returned with the established idempotent response.
    IF NOT EXISTS (
        SELECT 1 FROM leadflow_internal.telegram_decisions d WHERE d.lead_id = p_lead_id
    ) AND (
        v_old_status NOT IN ('needs_review', 'qualified', 'synced', 'rejected')
        OR NOT EXISTS (SELECT 1 FROM public.lead_ai_analyses a WHERE a.lead_id = p_lead_id)
    ) THEN
        RETURN QUERY SELECT 'invalid_state'::text, NULL::text, NULL::timestamptz;
        RETURN;
    END IF;

    INSERT INTO leadflow_internal.telegram_decisions (
        lead_id,
        action,
        telegram_user_id,
        callback_query_id
    )
    VALUES (
        p_lead_id,
        p_action,
        p_telegram_user_id,
        p_callback_query_id
    )
    ON CONFLICT (lead_id) DO NOTHING;

    GET DIAGNOSTICS v_inserted = ROW_COUNT;

    SELECT d.* INTO v_decision
    FROM leadflow_internal.telegram_decisions d
    WHERE d.lead_id = p_lead_id;

    -- Только первое решение меняет статус и создаёт событие.
    IF v_inserted = 1 THEN
        v_new_status := CASE
            WHEN p_action = 'approve' THEN 'qualified'
            ELSE 'rejected'
        END;

        IF v_old_status IS DISTINCT FROM v_new_status THEN
            UPDATE public.leads
            SET status = v_new_status
            WHERE id = p_lead_id;
        END IF;

        INSERT INTO public.lead_events (
            lead_id,
            event_type,
            actor_type,
            from_status,
            to_status,
            metadata
        )
        VALUES (
            p_lead_id,
            'telegram_decision_recorded',
            'admin',
            v_old_status,
            v_new_status,
            jsonb_build_object(
                'action', p_action,
                'channel', 'telegram'
            )
        );
    END IF;

    RETURN QUERY SELECT
        CASE
            WHEN v_inserted = 1 THEN 'recorded'::text
            WHEN v_decision.action = p_action THEN 'already_recorded'::text
            ELSE 'conflict'::text
        END,
        v_decision.action,
        v_decision.decided_at;
END;
$function$;

CREATE OR REPLACE FUNCTION leadflow_internal.start_telegram_edit(
    p_lead_id uuid,
    p_telegram_user_id bigint,
    p_chat_id bigint,
    p_callback_query_id text
)
RETURNS TABLE (outcome text, edit_session_id uuid, edit_expires_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_session_id uuid;
    v_expires_at timestamptz;
    v_callback text;
BEGIN
    IF p_telegram_user_id IS NULL OR p_telegram_user_id <= 0
       OR p_chat_id IS NULL OR p_chat_id <> p_telegram_user_id
       OR p_callback_query_id IS NULL
       OR length(p_callback_query_id) NOT BETWEEN 1 AND 128
    THEN
        RAISE EXCEPTION 'Invalid Telegram edit request' USING ERRCODE = '22023';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM public.leads AS l WHERE l.id = p_lead_id) THEN
        RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::timestamptz;
        RETURN;
    END IF;

    IF EXISTS (
        SELECT 1 FROM leadflow_internal.telegram_decisions AS d
        WHERE d.lead_id = p_lead_id
    ) THEN
        RETURN QUERY SELECT 'already_decided'::text, NULL::uuid, NULL::timestamptz;
        RETURN;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.lead_ai_analyses AS a
        WHERE a.lead_id = p_lead_id
          AND NULLIF(btrim(a.draft_response), '') IS NOT NULL
    ) THEN
        RETURN QUERY SELECT 'draft_missing'::text, NULL::uuid, NULL::timestamptz;
        RETURN;
    END IF;

    v_callback := leadflow_internal.register_telegram_callback(
        p_callback_query_id, 'edit', p_lead_id, p_telegram_user_id
    );
    IF v_callback <> 'new' THEN
        IF v_callback = 'replay' THEN
            SELECT s.session_id, s.expires_at INTO v_session_id, v_expires_at
            FROM leadflow_internal.telegram_edit_sessions s
            WHERE s.telegram_user_id = p_telegram_user_id AND s.lead_id = p_lead_id
              AND s.callback_query_id = p_callback_query_id AND s.expires_at > now();
            IF FOUND THEN
                RETURN QUERY SELECT 'started'::text, v_session_id, v_expires_at;
                RETURN;
            END IF;
        END IF;
        RETURN QUERY SELECT 'callback_conflict'::text, NULL::uuid, NULL::timestamptz;
        RETURN;
    END IF;

    INSERT INTO leadflow_internal.telegram_edit_sessions (
        lead_id, telegram_user_id, chat_id, callback_query_id,
        state, proposed_response, expires_at
    )
    VALUES (
        p_lead_id, p_telegram_user_id, p_chat_id, p_callback_query_id,
        'awaiting_text', NULL, now() + interval '20 minutes'
    )
    ON CONFLICT (telegram_user_id) DO UPDATE
    SET session_id = excluded.session_id,
        lead_id = excluded.lead_id,
        chat_id = excluded.chat_id,
        callback_query_id = excluded.callback_query_id,
        state = 'awaiting_text',
        proposed_response = NULL,
        expires_at = excluded.expires_at,
        updated_at = now()
    RETURNING telegram_edit_sessions.session_id, telegram_edit_sessions.expires_at
    INTO v_session_id, v_expires_at;

    RETURN QUERY SELECT 'started'::text, v_session_id, v_expires_at;
END;
$function$;

CREATE OR REPLACE FUNCTION leadflow_internal.finish_telegram_edit(
    p_session_id uuid,
    p_telegram_user_id bigint,
    p_action text
)
RETURNS TABLE (outcome text, edited_lead_id uuid, edited_text text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_session leadflow_internal.telegram_edit_sessions%ROWTYPE;
BEGIN
    IF p_telegram_user_id IS NULL OR p_telegram_user_id <= 0
       OR p_action IS NULL OR p_action NOT IN ('confirm', 'cancel')
    THEN
        RAISE EXCEPTION 'Invalid Telegram edit action' USING ERRCODE = '22023';
    END IF;

    SELECT s.* INTO v_session
    FROM leadflow_internal.telegram_edit_sessions AS s
    WHERE s.session_id = p_session_id
      AND s.telegram_user_id = p_telegram_user_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::text;
        RETURN;
    END IF;

    IF v_session.state = 'confirmed' AND p_action = 'confirm' THEN
        RETURN QUERY SELECT 'already_confirmed'::text, v_session.lead_id,
            v_session.proposed_response;
        RETURN;
    END IF;

    IF v_session.state = 'cancelled' AND p_action = 'cancel' THEN
        RETURN QUERY SELECT 'already_cancelled'::text, v_session.lead_id, NULL::text;
        RETURN;
    END IF;

    IF now() >= v_session.expires_at THEN
        RETURN QUERY SELECT 'expired'::text, NULL::uuid, NULL::text;
        RETURN;
    END IF;

    IF p_action = 'cancel' AND v_session.state IN ('awaiting_text', 'awaiting_confirmation') THEN
        UPDATE leadflow_internal.telegram_edit_sessions AS s
        SET state = 'cancelled', proposed_response = NULL, updated_at = now()
        WHERE s.session_id = p_session_id;
        RETURN QUERY SELECT 'cancelled'::text, v_session.lead_id, NULL::text;
        RETURN;
    END IF;

    IF p_action = 'confirm' AND v_session.state = 'awaiting_confirmation' THEN
        -- Approval also locks this row, so the final text and approval snapshot agree.
        PERFORM 1 FROM public.leads l WHERE l.id = v_session.lead_id FOR UPDATE;
        IF EXISTS (
            SELECT 1 FROM leadflow_internal.telegram_decisions AS d
            WHERE d.lead_id = v_session.lead_id
        ) THEN
            RETURN QUERY SELECT 'already_decided'::text, NULL::uuid, NULL::text;
            RETURN;
        END IF;

        INSERT INTO leadflow_internal.telegram_draft_revisions (
            lead_id, edited_response, telegram_user_id, confirmed_at
        )
        VALUES (
            v_session.lead_id, v_session.proposed_response,
            p_telegram_user_id, now()
        )
        ON CONFLICT (lead_id) DO UPDATE
        SET edited_response = excluded.edited_response,
            telegram_user_id = excluded.telegram_user_id,
            confirmed_at = excluded.confirmed_at;

        UPDATE leadflow_internal.telegram_edit_sessions AS s
        SET state = 'confirmed', updated_at = now()
        WHERE s.session_id = p_session_id;

        RETURN QUERY SELECT 'confirmed'::text, v_session.lead_id,
            v_session.proposed_response;
        RETURN;
    END IF;

    RETURN QUERY SELECT 'invalid_state'::text, NULL::uuid, NULL::text;
END;
$function$;

-- Keep the earlier signature for rolling updates. New callers bind the callback ID.
CREATE OR REPLACE FUNCTION leadflow_internal.finish_telegram_edit_callback(
    p_session_id uuid, p_telegram_user_id bigint, p_action text, p_callback_query_id text
)
RETURNS TABLE (outcome text, edited_lead_id uuid, edited_text text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
    IF p_telegram_user_id IS NULL OR p_telegram_user_id <= 0
       OR p_action IS NULL OR p_action NOT IN ('confirm', 'cancel')
       OR p_callback_query_id IS NULL OR length(p_callback_query_id) NOT BETWEEN 1 AND 128
    THEN
        RAISE EXCEPTION 'Invalid Telegram edit action' USING ERRCODE = '22023';
    END IF;
    -- Unauthorized or stale sessions cannot consume a callback ID.
    IF NOT EXISTS (
        SELECT 1 FROM leadflow_internal.telegram_edit_sessions s
        WHERE s.session_id = p_session_id AND s.telegram_user_id = p_telegram_user_id
    ) THEN
        RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::text;
        RETURN;
    END IF;

    IF leadflow_internal.register_telegram_callback(
        p_callback_query_id, p_action, p_session_id, p_telegram_user_id
    ) = 'conflict' THEN
        RETURN QUERY SELECT 'callback_conflict'::text, NULL::uuid, NULL::text;
        RETURN;
    END IF;

    RETURN QUERY SELECT * FROM leadflow_internal.finish_telegram_edit(p_session_id, p_telegram_user_id, p_action);
END;
$function$;

-- Direct Supabase browser roles use Auth only. PostgreSQL application grants stay in place.
REVOKE ALL ON SCHEMA leadflow_internal FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL TABLES IN SCHEMA leadflow_internal FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA leadflow_internal FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA leadflow_internal FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.leads, public.workflow_runs, public.lead_ai_analyses, public.lead_events
    FROM PUBLIC, anon, authenticated;

-- Keep explicit grants for all live API and Worker functions, including base
-- schema functions whose original migrations are outside this repository.
GRANT USAGE ON SCHEMA leadflow_internal TO ai_leadflow_api;
GRANT INSERT (id, full_name, email, phone, company, message, source, consent,
              created_at, idempotency_key, request_fingerprint)
    ON public.leads TO ai_leadflow_api;
GRANT INSERT (lead_id) ON public.workflow_runs TO ai_leadflow_api;
GRANT EXECUTE ON FUNCTION
    leadflow_internal.get_admin_monitoring(),
    leadflow_internal.list_admin_leads(integer, integer),
    leadflow_internal.claim_next_run_v2(),
    leadflow_internal.complete_ai_analysis_claimed(uuid, uuid, uuid, text, jsonb),
    leadflow_internal.finish_dispatch_claimed(uuid, uuid, text),
    leadflow_internal.finish_telegram_edit_callback(uuid, bigint, text, text)
TO ai_leadflow_api;

DO $grants$
DECLARE
    idempotency_lookup regprocedure := COALESCE(
        to_regprocedure('leadflow_internal.find_lead_by_idempotency_key(uuid)'),
        to_regprocedure('leadflow_internal.find_lead_by_idempotency_key(text)')
    );
BEGIN
    IF idempotency_lookup IS NULL THEN
        RAISE EXCEPTION 'Missing base idempotency lookup';
    END IF;
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO ai_leadflow_api', idempotency_lookup);
END;
$grants$;

COMMIT;
