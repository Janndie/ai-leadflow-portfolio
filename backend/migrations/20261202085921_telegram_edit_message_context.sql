-- Сохраняет контекст исходной Telegram-карточки в течение сессии редактирования.
-- Применять после migrations/20261201_zz1_telegram_callback_security.sql.
BEGIN;

ALTER TABLE leadflow_internal.telegram_edit_sessions
    ADD COLUMN IF NOT EXISTS source_message_id integer,
    ADD COLUMN IF NOT EXISTS source_message_text text;

DO $constraints$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conrelid = 'leadflow_internal.telegram_edit_sessions'::regclass
          AND conname = 'telegram_edit_sessions_source_message_context_check'
    ) THEN
        ALTER TABLE leadflow_internal.telegram_edit_sessions
            ADD CONSTRAINT telegram_edit_sessions_source_message_context_check
            CHECK (
                (source_message_id IS NULL AND source_message_text IS NULL)
                OR (
                    source_message_id > 0
                    AND source_message_text IS NOT NULL
                    AND length(source_message_text) BETWEEN 1 AND 4096
                )
            );
    END IF;
END;
$constraints$;

-- Старые клиенты API могут продолжать вызывать 4-аргументную функцию.
-- При создании нового сеанса контекст предыдущей Telegram-карточки сбрасывается.
CREATE OR REPLACE FUNCTION leadflow_internal.clear_telegram_edit_message_context()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
BEGIN
    IF NEW.session_id IS DISTINCT FROM OLD.session_id THEN
        NEW.source_message_id := NULL;
        NEW.source_message_text := NULL;
    END IF;
    RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS telegram_edit_session_reset_message_context
    ON leadflow_internal.telegram_edit_sessions;

CREATE TRIGGER telegram_edit_session_reset_message_context
BEFORE UPDATE OF session_id ON leadflow_internal.telegram_edit_sessions
FOR EACH ROW
EXECUTE FUNCTION leadflow_internal.clear_telegram_edit_message_context();

-- Расширенная точка входа: сохраняет ID и текст исходной карточки,
-- не меняя существующий контракт start_telegram_edit для старых клиентов.
CREATE OR REPLACE FUNCTION leadflow_internal.start_telegram_edit_with_context(
    p_lead_id uuid,
    p_telegram_user_id bigint,
    p_chat_id bigint,
    p_callback_query_id text,
    p_source_message_id integer,
    p_source_message_text text
)
RETURNS TABLE (outcome text, edit_session_id uuid, edit_expires_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_started record;
BEGIN
    IF (p_source_message_id IS NULL) <> (p_source_message_text IS NULL)
       OR (p_source_message_id IS NOT NULL AND (
           p_source_message_id <= 0
           OR length(p_source_message_text) NOT BETWEEN 1 AND 4096
       ))
    THEN
        RAISE EXCEPTION 'Invalid Telegram source message context'
            USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_started
    FROM leadflow_internal.start_telegram_edit(
        p_lead_id, p_telegram_user_id, p_chat_id, p_callback_query_id
    );

    IF v_started.edit_session_id IS NOT NULL THEN
        UPDATE leadflow_internal.telegram_edit_sessions AS s
        SET source_message_id = p_source_message_id,
            source_message_text = p_source_message_text
        WHERE s.session_id = v_started.edit_session_id
          AND s.telegram_user_id = p_telegram_user_id;
    END IF;

    RETURN QUERY SELECT
        v_started.outcome,
        v_started.edit_session_id,
        v_started.edit_expires_at;
END;
$function$;

-- Возвращает исходную карточку вместе с результатом сохранения текста.
CREATE OR REPLACE FUNCTION leadflow_internal.stage_telegram_edit_with_context(
    p_session_id uuid,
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
    v_staged record;
    v_source_message_id integer;
    v_source_message_text text;
BEGIN
    SELECT * INTO v_staged
    FROM leadflow_internal.stage_telegram_edit(
        p_session_id, p_telegram_user_id, p_chat_id, p_text
    );

    SELECT s.source_message_id, s.source_message_text
    INTO v_source_message_id, v_source_message_text
    FROM leadflow_internal.telegram_edit_sessions AS s
    WHERE s.session_id = p_session_id
      AND s.telegram_user_id = p_telegram_user_id
      AND s.chat_id = p_chat_id;

    RETURN QUERY SELECT
        v_staged.outcome,
        v_staged.edited_lead_id,
        v_staged.edited_session_id,
        v_staged.edited_text,
        v_source_message_id,
        v_source_message_text;
END;
$function$;

-- Возвращает исходную карточку после подтверждения, отмены или безопасного отказа.
CREATE OR REPLACE FUNCTION leadflow_internal.finish_telegram_edit_callback_with_context(
    p_session_id uuid,
    p_telegram_user_id bigint,
    p_action text,
    p_callback_query_id text
)
RETURNS TABLE (
    outcome text,
    edited_lead_id uuid,
    edited_text text,
    source_message_id integer,
    source_message_text text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_finished record;
    v_source_message_id integer;
    v_source_message_text text;
BEGIN
    SELECT * INTO v_finished
    FROM leadflow_internal.finish_telegram_edit_callback(
        p_session_id, p_telegram_user_id, p_action, p_callback_query_id
    );

    SELECT s.source_message_id, s.source_message_text
    INTO v_source_message_id, v_source_message_text
    FROM leadflow_internal.telegram_edit_sessions AS s
    WHERE s.session_id = p_session_id
      AND s.telegram_user_id = p_telegram_user_id;

    RETURN QUERY SELECT
        v_finished.outcome,
        v_finished.edited_lead_id,
        v_finished.edited_text,
        v_source_message_id,
        v_source_message_text;
END;
$function$;

REVOKE ALL ON FUNCTION leadflow_internal.clear_telegram_edit_message_context() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION leadflow_internal.start_telegram_edit_with_context(uuid,bigint,bigint,text,integer,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION leadflow_internal.stage_telegram_edit_with_context(uuid,bigint,bigint,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION leadflow_internal.finish_telegram_edit_callback_with_context(uuid,bigint,text,text) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION leadflow_internal.start_telegram_edit_with_context(uuid,bigint,bigint,text,integer,text) TO ai_leadflow_api;
GRANT EXECUTE ON FUNCTION leadflow_internal.stage_telegram_edit_with_context(uuid,bigint,bigint,text) TO ai_leadflow_api;
GRANT EXECUTE ON FUNCTION leadflow_internal.finish_telegram_edit_callback_with_context(uuid,bigint,text,text) TO ai_leadflow_api;

COMMIT;
