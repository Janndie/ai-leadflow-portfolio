-- Применить в Supabase SQL Editor до развёртывания нового Backend.
-- Решение менеджера хранится отдельно от статуса обработки заявки.
BEGIN;

CREATE TABLE IF NOT EXISTS leadflow_internal.telegram_decisions (
    lead_id uuid PRIMARY KEY REFERENCES public.leads(id),
    action text NOT NULL CHECK (action IN ('approve', 'reject')),
    telegram_user_id bigint NOT NULL CHECK (telegram_user_id > 0),
    callback_query_id text NOT NULL CHECK (length(callback_query_id) BETWEEN 1 AND 128),
    decided_at timestamptz NOT NULL DEFAULT now()
);

-- Таблица находится во внутренней схеме; прямой доступ приложения запрещён.
ALTER TABLE leadflow_internal.telegram_decisions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE leadflow_internal.telegram_decisions FROM PUBLIC;

CREATE OR REPLACE FUNCTION leadflow_internal.record_telegram_decision(
    p_lead_id uuid,
    p_action text,
    p_telegram_user_id bigint,
    p_callback_query_id text
)
RETURNS TABLE (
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
BEGIN
    IF p_action IS NULL OR p_action NOT IN ('approve', 'reject')
       OR p_telegram_user_id IS NULL OR p_telegram_user_id <= 0
       OR p_callback_query_id IS NULL OR length(p_callback_query_id) NOT BETWEEN 1 AND 128 THEN
        RAISE EXCEPTION 'Некорректное решение Telegram' USING ERRCODE = '22023';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM public.leads WHERE id = p_lead_id) THEN
        RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::timestamptz;
        RETURN;
    END IF;

    -- Первое решение выигрывает даже при одновременных запросах.
    INSERT INTO leadflow_internal.telegram_decisions (
        lead_id, action, telegram_user_id, callback_query_id
    ) VALUES (
        p_lead_id, p_action, p_telegram_user_id, p_callback_query_id
    )
    ON CONFLICT (lead_id) DO NOTHING;

    GET DIAGNOSTICS v_inserted = ROW_COUNT;

    SELECT t.* INTO v_decision
    FROM leadflow_internal.telegram_decisions AS t
    WHERE t.lead_id = p_lead_id;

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

-- Новые функции PostgreSQL по умолчанию доступны PUBLIC.
REVOKE ALL ON FUNCTION leadflow_internal.record_telegram_decision(uuid, text, bigint, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION leadflow_internal.record_telegram_decision(uuid, text, bigint, text) TO ai_leadflow_api;

COMMIT;
