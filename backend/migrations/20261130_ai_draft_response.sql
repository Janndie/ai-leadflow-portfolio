-- Добавление черновика ответа Gemini без нарушения существующих обработок.
-- Порядок: сначала выполнить SQL в Supabase, затем обновить Worker,
-- после этого опубликовать обновлённый основной workflow n8n.
BEGIN;

ALTER TABLE public.lead_ai_analyses
    ADD COLUMN IF NOT EXISTS draft_response text;

-- Поле остаётся NULL для исторических анализов и старого n8n.
DO $migration$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_catalog.pg_constraint AS c
        WHERE c.conrelid = 'public.lead_ai_analyses'::regclass
          AND c.conname = 'lead_ai_analyses_draft_response_check'
    ) THEN
        ALTER TABLE public.lead_ai_analyses
            ADD CONSTRAINT lead_ai_analyses_draft_response_check
            CHECK (
                draft_response IS NULL
                OR length(btrim(draft_response)) BETWEEN 1 AND 5000
            );
    END IF;
END;
$migration$;

-- Сохраняем существующую логику статусов и защиты от повторной обработки.
-- Дополнительное поле проверяется только если оно присутствует в JSON.
CREATE OR REPLACE FUNCTION leadflow_internal.complete_ai_analysis(
    p_run_id uuid,
    p_lead_id uuid,
    p_model_name text,
    p_analysis jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_old_status text;
    v_new_status text;
BEGIN
    -- Проверяем AI-результат.
    IF NULLIF(btrim(p_model_name), '') IS NULL
       OR jsonb_typeof(p_analysis)
          IS DISTINCT FROM 'object'
       OR jsonb_typeof(p_analysis->'score') <> 'number'
       OR jsonb_typeof(p_analysis->'needs_review') <> 'boolean'
       OR jsonb_typeof(p_analysis->'tags') <> 'array'
       OR NULLIF(btrim(p_analysis->>'category'), '') IS NULL
       OR NULLIF(btrim(p_analysis->>'summary'), '') IS NULL
       OR NULLIF(btrim(p_analysis->>'recommended_action'), '') IS NULL
       OR p_analysis->>'priority'
          NOT IN ('low', 'medium', 'high')
       OR (
            p_analysis ? 'draft_response'
            AND (
                jsonb_typeof(p_analysis->'draft_response')
                    IS DISTINCT FROM 'string'
                OR NULLIF(btrim(p_analysis->>'draft_response'), '') IS NULL
                OR length(btrim(p_analysis->>'draft_response')) > 5000
            )
       )
    THEN
        RAISE EXCEPTION 'Invalid AI analysis';
    END IF;

    IF (p_analysis->>'score')::numeric NOT BETWEEN 0 AND 100
       OR (p_analysis->>'score')::numeric <>
          trunc((p_analysis->>'score')::numeric)
    THEN
        RAISE EXCEPTION 'Invalid AI score';
    END IF;

    -- Блокируем задание.
    PERFORM 1
    FROM public.workflow_runs
    WHERE id = p_run_id
      AND lead_id = p_lead_id
      AND status = 'running'
      AND dispatched_at IS NULL
    FOR UPDATE;

    IF NOT FOUND THEN
        -- Повторное сохранение игнорируем.
        IF EXISTS (
            SELECT 1 FROM public.workflow_runs
            WHERE id = p_run_id
              AND lead_id = p_lead_id
              AND status = 'succeeded'
        ) THEN
            RETURN;
        END IF;

        RAISE EXCEPTION 'Workflow run not available';
    END IF;

    SELECT status INTO v_old_status
    FROM public.leads
    WHERE id = p_lead_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Lead not found';
    END IF;

    v_new_status := CASE
        WHEN (p_analysis->>'needs_review')::boolean
            THEN 'needs_review'
        ELSE 'qualified'
    END;

    -- Сохраняем анализ и необязательный черновик ответа.
    INSERT INTO public.lead_ai_analyses (
        lead_id, workflow_run_id, model_name,
        category, score, priority, summary,
        recommended_action, needs_review, tags,
        draft_response
    )
    VALUES (
        p_lead_id,
        p_run_id,
        p_model_name,
        p_analysis->>'category',
        (p_analysis->>'score')::smallint,
        p_analysis->>'priority',
        p_analysis->>'summary',
        p_analysis->>'recommended_action',
        (p_analysis->>'needs_review')::boolean,
        ARRAY(
            SELECT jsonb_array_elements_text(
                p_analysis->'tags'
            )
        ),
        NULLIF(btrim(p_analysis->>'draft_response'), '')
    );

    -- Обновляем заявку.
    UPDATE public.leads
    SET status = v_new_status
    WHERE id = p_lead_id;

    -- Завершаем автоматизацию.
    UPDATE public.workflow_runs
    SET status = 'succeeded',
        dispatched_at = NOW(),
        completed_at = NOW(),
        error_code = NULL,
        error_message = NULL
    WHERE id = p_run_id;

    -- Записываем событие.
    INSERT INTO public.lead_events (
        lead_id, workflow_run_id, event_type,
        actor_type, from_status, to_status, metadata
    )
    VALUES (
        p_lead_id,
        p_run_id,
        'ai_analysis_completed',
        'ai',
        v_old_status,
        v_new_status,
        jsonb_build_object(
            'model', p_model_name,
            'score', p_analysis->'score'
        )
    );
END;
$function$;

COMMIT;
