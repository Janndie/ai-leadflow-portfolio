-- Сохраняет подтверждённую в Supabase версию функции (шаг 155).
-- Применять после migrations/20261130_telegram_decisions.sql.
-- Решение менеджера синхронизирует ТОЛЬКО public.leads.status и lead_events.
-- Стадию сделки в Bitrix24 эта функция не изменяет.
-- Для исторических решений нужна отдельная однократная синхронизация данных.
BEGIN;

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

-- Не расширяем публичный доступ к SECURITY DEFINER.
REVOKE ALL ON FUNCTION leadflow_internal.record_telegram_decision(uuid, text, bigint, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION leadflow_internal.record_telegram_decision(uuid, text, bigint, text) TO ai_leadflow_api;

COMMIT;
