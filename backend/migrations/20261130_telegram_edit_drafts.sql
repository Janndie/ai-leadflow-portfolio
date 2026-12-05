-- Состояния редактирования ответа клиенту через Telegram.
-- Применить в Supabase SQL Editor до объединения PR с Backend.
-- Редактирование не означает одобрение и не отправляет сообщение клиенту.
BEGIN;

CREATE TABLE IF NOT EXISTS leadflow_internal.telegram_edit_sessions (
    session_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    lead_id uuid NOT NULL REFERENCES public.leads(id),
    telegram_user_id bigint NOT NULL UNIQUE CHECK (telegram_user_id > 0),
    chat_id bigint NOT NULL CHECK (chat_id > 0),
    callback_query_id text NOT NULL CHECK (length(callback_query_id) BETWEEN 1 AND 128),
    state text NOT NULL CHECK (
        state IN ('awaiting_text', 'awaiting_confirmation', 'confirmed', 'cancelled')
    ),
    proposed_response text CHECK (
        proposed_response IS NULL
        OR length(btrim(proposed_response)) BETWEEN 1 AND 5000
    ),
    expires_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS leadflow_internal.telegram_draft_revisions (
    lead_id uuid PRIMARY KEY REFERENCES public.leads(id),
    edited_response text NOT NULL CHECK (length(btrim(edited_response)) BETWEEN 1 AND 5000),
    telegram_user_id bigint NOT NULL CHECK (telegram_user_id > 0),
    confirmed_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE leadflow_internal.telegram_edit_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE leadflow_internal.telegram_draft_revisions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE leadflow_internal.telegram_edit_sessions FROM PUBLIC;
REVOKE ALL ON TABLE leadflow_internal.telegram_draft_revisions FROM PUBLIC;

-- Одновременно может быть только одно активное редактирование на менеджера.
-- Повторное нажатие «Изменить» переключает его на новую заявку.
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

-- Текст сохраняется временно; исходный AI-черновик не перезаписывается.
CREATE OR REPLACE FUNCTION leadflow_internal.stage_telegram_edit(
    p_session_id uuid,
    p_telegram_user_id bigint,
    p_chat_id bigint,
    p_text text
)
RETURNS TABLE (outcome text, edited_lead_id uuid, edited_session_id uuid, edited_text text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_session leadflow_internal.telegram_edit_sessions%ROWTYPE;
BEGIN
    IF p_telegram_user_id IS NULL OR p_telegram_user_id <= 0
       OR p_chat_id IS NULL OR p_chat_id <> p_telegram_user_id
       OR NULLIF(btrim(p_text), '') IS NULL OR length(btrim(p_text)) > 5000
    THEN
        RAISE EXCEPTION 'Invalid Telegram edit text' USING ERRCODE = '22023';
    END IF;

    SELECT s.* INTO v_session
    FROM leadflow_internal.telegram_edit_sessions AS s
    WHERE s.session_id = p_session_id
      AND s.telegram_user_id = p_telegram_user_id
      AND s.chat_id = p_chat_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::uuid, NULL::text;
        RETURN;
    END IF;

    IF v_session.state = 'awaiting_confirmation' THEN
        RETURN QUERY SELECT 'already_staged'::text, v_session.lead_id,
            v_session.session_id, v_session.proposed_response;
        RETURN;
    END IF;

    IF v_session.state <> 'awaiting_text' THEN
        RETURN QUERY SELECT 'invalid_state'::text, NULL::uuid, NULL::uuid, NULL::text;
        RETURN;
    END IF;

    IF now() >= v_session.expires_at THEN
        RETURN QUERY SELECT 'expired'::text, NULL::uuid, NULL::uuid, NULL::text;
        RETURN;
    END IF;

    IF EXISTS (
        SELECT 1 FROM leadflow_internal.telegram_decisions AS d
        WHERE d.lead_id = v_session.lead_id
    ) THEN
        RETURN QUERY SELECT 'already_decided'::text, NULL::uuid, NULL::uuid, NULL::text;
        RETURN;
    END IF;

    UPDATE leadflow_internal.telegram_edit_sessions AS s
    SET proposed_response = btrim(p_text),
        state = 'awaiting_confirmation',
        updated_at = now()
    WHERE s.session_id = v_session.session_id;

    RETURN QUERY SELECT 'staged'::text, v_session.lead_id,
        v_session.session_id, btrim(p_text);
END;
$function$;

-- Подтверждение сохраняет версию менеджера отдельно от исходного AI-черновика.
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

REVOKE ALL ON FUNCTION leadflow_internal.start_telegram_edit(uuid,bigint,bigint,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION leadflow_internal.stage_telegram_edit(uuid,bigint,bigint,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION leadflow_internal.finish_telegram_edit(uuid,bigint,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION leadflow_internal.start_telegram_edit(uuid,bigint,bigint,text) TO ai_leadflow_api;
GRANT EXECUTE ON FUNCTION leadflow_internal.stage_telegram_edit(uuid,bigint,bigint,text) TO ai_leadflow_api;
GRANT EXECUTE ON FUNCTION leadflow_internal.finish_telegram_edit(uuid,bigint,text) TO ai_leadflow_api;

COMMIT;
