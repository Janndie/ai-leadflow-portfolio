-- Сохраняет подтверждённую в Supabase версию карточки заявки (шаг 147).
-- Возвращает исходный ответ Gemini, подтверждённую правку, итоговый ответ
-- и решение Telegram отдельно от lead.status.
-- Контроль административной авторизации выполняет Fastify (/api/admin/leads/:id).
-- Применять после создания public.leads, public.lead_ai_analyses,
-- public.workflow_runs, public.lead_events,
-- leadflow_internal.telegram_decisions и telegram_draft_revisions.
BEGIN;

CREATE OR REPLACE FUNCTION leadflow_internal.get_admin_lead_details(
    p_lead_id uuid
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
    SELECT jsonb_build_object(
        'lead', jsonb_build_object(
            'id', l.id,
            'full_name', l.full_name,
            'email', l.email,
            'phone', l.phone,
            'company', l.company,
            'message', l.message,
            'source', l.source,
            'status', l.status,
            'created_at', l.created_at,
            'updated_at', l.updated_at
        ),
        'analysis', (
            SELECT jsonb_build_object(
                'model_name', a.model_name,
                'category', a.category,
                'score', a.score,
                'priority', a.priority,
                'summary', a.summary,
                'recommended_action', a.recommended_action,
                'needs_review', a.needs_review,
                'tags', a.tags,
                'created_at', a.created_at
            )
            FROM public.lead_ai_analyses a
            WHERE a.lead_id = l.id
            ORDER BY a.created_at DESC, a.id DESC
            LIMIT 1
        ),
        'response', (
            SELECT jsonb_build_object(
                'originalResponse', a.draft_response,
                'editedResponse', r.edited_response,
                'finalResponse', COALESCE(
                    r.edited_response,
                    a.draft_response
                ),
                'editedAt', r.confirmed_at
            )
            FROM public.lead_ai_analyses a
            LEFT JOIN leadflow_internal.telegram_draft_revisions r
                ON r.lead_id = a.lead_id
            WHERE a.lead_id = l.id
            ORDER BY a.created_at DESC, a.id DESC
            LIMIT 1
        ),
        'managerDecision', (
            SELECT jsonb_build_object(
                'action', d.action,
                'decidedAt', d.decided_at
            )
            FROM leadflow_internal.telegram_decisions d
            WHERE d.lead_id = l.id
            ORDER BY d.decided_at DESC
            LIMIT 1
        ),
        'workflowRuns', COALESCE((
            SELECT jsonb_agg(to_jsonb(r))
            FROM (
                SELECT
                    w.id,
                    w.workflow_name,
                    w.status,
                    w.attempt,
                    w.started_at,
                    w.dispatched_at,
                    w.completed_at,
                    w.error_code,
                    w.error_message,
                    w.created_at
                FROM public.workflow_runs w
                WHERE w.lead_id = l.id
                ORDER BY w.created_at DESC
                LIMIT 30
            ) r
        ), '[]'::jsonb),
        'events', COALESCE((
            SELECT jsonb_agg(to_jsonb(e))
            FROM (
                SELECT
                    ev.id,
                    ev.event_type,
                    ev.actor_type,
                    ev.from_status,
                    ev.to_status,
                    ev.metadata,
                    ev.created_at
                FROM public.lead_events ev
                WHERE ev.lead_id = l.id
                ORDER BY ev.created_at DESC
                LIMIT 100
            ) e
        ), '[]'::jsonb)
    )
    FROM public.leads l
    WHERE l.id = p_lead_id;
$function$;

-- Функция отдаёт персональные данные: запретить вызов PUBLIC.
-- Право выполнения выдаётся backend-ролью, а не анонимным клиентам.
REVOKE ALL ON FUNCTION leadflow_internal.get_admin_lead_details(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION leadflow_internal.get_admin_lead_details(uuid) TO ai_leadflow_api;

COMMIT;
