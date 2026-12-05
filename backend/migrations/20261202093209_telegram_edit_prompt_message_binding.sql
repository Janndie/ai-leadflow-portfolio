-- Связывает ответ Telegram Reply с активной сессией без UUID в видимом сообщении.
BEGIN;

ALTER TABLE leadflow_internal.telegram_edit_sessions
    ADD COLUMN IF NOT EXISTS prompt_message_id integer;

DO $constraints$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'leadflow_internal.telegram_edit_sessions'::regclass
          AND conname = 'telegram_edit_sessions_prompt_message_id_check'
    ) THEN
        ALTER TABLE leadflow_internal.telegram_edit_sessions
            ADD CONSTRAINT telegram_edit_sessions_prompt_message_id_check
            CHECK (prompt_message_id IS NULL OR prompt_message_id > 0);
    END IF;
END;
$constraints$;

CREATE UNIQUE INDEX IF NOT EXISTS telegram_edit_sessions_prompt_message_uidx
    ON leadflow_internal.telegram_edit_sessions (chat_id, prompt_message_id)
    WHERE prompt_message_id IS NOT NULL;

CREATE OR REPLACE FUNCTION leadflow_internal.clear_telegram_edit_message_context()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
BEGIN
    IF NEW.session_id IS DISTINCT FROM OLD.session_id THEN
        NEW.source_message_id := NULL;
        NEW.source_message_text := NULL;
        NEW.prompt_message_id := NULL;
    END IF;
    RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION leadflow_internal.attach_telegram_edit_prompt_message(
    p_session_id uuid,
    p_telegram_user_id bigint,
    p_chat_id bigint,
    p_prompt_message_id integer
)
RETURNS TABLE (outcome text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_session leadflow_internal.telegram_edit_sessions%ROWTYPE;
BEGIN
    IF p_session_id IS NULL
       OR p_telegram_user_id IS NULL OR p_telegram_user_id <= 0
       OR p_chat_id IS NULL OR p_chat_id <> p_telegram_user_id
       OR p_prompt_message_id IS NULL OR p_prompt_message_id <= 0
    THEN
        RAISE EXCEPTION 'Invalid Telegram edit prompt context'
            USING ERRCODE = '22023';
    END IF;

    SELECT s.* INTO v_session
    FROM leadflow_internal.telegram_edit_sessions AS s
    WHERE s.session_id = p_session_id
      AND s.telegram_user_id = p_telegram_user_id
      AND s.chat_id = p_chat_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN QUERY SELECT 'not_found'::text;
        RETURN;
    END IF;

    IF v_session.prompt_message_id IS NOT NULL THEN
        IF v_session.prompt_message_id = p_prompt_message_id THEN
            RETURN QUERY SELECT 'already_attached'::text;
        ELSE
            RETURN QUERY SELECT 'conflict'::text;
        END IF;
        RETURN;
    END IF;

    IF v_session.state <> 'awaiting_text' THEN
        RETURN QUERY SELECT 'invalid_state'::text;
        RETURN;
    END IF;

    IF now() >= v_session.expires_at THEN
        RETURN QUERY SELECT 'expired'::text;
        RETURN;
    END IF;

    IF EXISTS (
        SELECT 1 FROM leadflow_internal.telegram_decisions AS d
        WHERE d.lead_id = v_session.lead_id
    ) THEN
        RETURN QUERY SELECT 'already_decided'::text;
        RETURN;
    END IF;

    UPDATE leadflow_internal.telegram_edit_sessions AS s
    SET prompt_message_id = p_prompt_message_id,
        updated_at = now()
    WHERE s.session_id = p_session_id;

    RETURN QUERY SELECT 'attached'::text;
EXCEPTION
    WHEN unique_violation THEN
        RETURN QUERY SELECT 'conflict'::text;
END;
$function$;

CREATE OR REPLACE FUNCTION leadflow_internal.stage_telegram_edit_by_prompt_message(
    p_prompt_message_id integer,
    p_telegram_user_id bigint,
    p_chat_id bigint,
    p_text text
)
RETURNS TABLE (
    outcome text,
    edited_lead_id uuid,
    edited_session_id uuid,
    edited_text text,
    source_message_id integer,
    source_message_text text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_session_id uuid;
BEGIN
    IF p_prompt_message_id IS NULL OR p_prompt_message_id <= 0
       OR p_telegram_user_id IS NULL OR p_telegram_user_id <= 0
       OR p_chat_id IS NULL OR p_chat_id <> p_telegram_user_id
    THEN
        RAISE EXCEPTION 'Invalid Telegram edit reply context'
            USING ERRCODE = '22023';
    END IF;

    SELECT s.session_id INTO v_session_id
    FROM leadflow_internal.telegram_edit_sessions AS s
    WHERE s.prompt_message_id = p_prompt_message_id
      AND s.telegram_user_id = p_telegram_user_id
      AND s.chat_id = p_chat_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN QUERY SELECT
            'not_found'::text, NULL::uuid, NULL::uuid, NULL::text, NULL::integer, NULL::text;
        RETURN;
    END IF;

    RETURN QUERY
    SELECT *
    FROM leadflow_internal.stage_telegram_edit_with_context(
        v_session_id, p_telegram_user_id, p_chat_id, p_text
    );
END;
$function$;

REVOKE ALL ON FUNCTION leadflow_internal.attach_telegram_edit_prompt_message(uuid,bigint,bigint,integer)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION leadflow_internal.stage_telegram_edit_by_prompt_message(integer,bigint,bigint,text)
    FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION leadflow_internal.attach_telegram_edit_prompt_message(uuid,bigint,bigint,integer)
    TO ai_leadflow_api;
GRANT EXECUTE ON FUNCTION leadflow_internal.stage_telegram_edit_by_prompt_message(integer,bigint,bigint,text)
    TO ai_leadflow_api;

COMMIT;
