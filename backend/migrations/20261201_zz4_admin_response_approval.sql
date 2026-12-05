-- Итоговый текст доступен после одобрения. Очередь хранит снимок текста
-- на момент решения. Для старых заявок без очереди используем историю до решения.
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
                'finalResponse', CASE
                    WHEN d.action IS DISTINCT FROM 'approve' THEN NULL
                    WHEN q.lead_id IS NOT NULL THEN q.response_text
                    ELSE (
                        SELECT COALESCE(
                            CASE WHEN r.confirmed_at <= d.decided_at
                                      AND length(btrim(r.edited_response)) > 0
                                 THEN r.edited_response END,
                            CASE WHEN length(btrim(approved.draft_response)) > 0
                                 THEN approved.draft_response END
                        )
                        FROM public.lead_ai_analyses approved
                        WHERE approved.lead_id = l.id AND approved.created_at <= d.decided_at
                        ORDER BY approved.created_at DESC, approved.id DESC
                        LIMIT 1
                    )
                END,
                'editedAt', r.confirmed_at
            )
            FROM public.lead_ai_analyses a
            LEFT JOIN leadflow_internal.telegram_draft_revisions r
                ON r.lead_id = a.lead_id AND r.confirmed_at IS NOT NULL
            WHERE a.lead_id = l.id
            ORDER BY a.created_at DESC, a.id DESC
            LIMIT 1
        ),
        'managerDecision', CASE WHEN d.lead_id IS NOT NULL THEN jsonb_build_object(
            'action', d.action,
            'decidedAt', d.decided_at
        ) END,
        'testEmailDelivery', CASE WHEN d.action = 'approve' AND q.lead_id IS NOT NULL THEN jsonb_build_object(
            'status', q.status,
            'sentAt', q.sent_at
        ) END,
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
    LEFT JOIN leadflow_internal.telegram_decisions d ON d.lead_id = l.id
    LEFT JOIN leadflow_internal.email_outbox q ON q.lead_id = l.id
    WHERE l.id = p_lead_id;
$function$;

REVOKE ALL ON FUNCTION leadflow_internal.get_admin_lead_details(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION leadflow_internal.get_admin_lead_details(uuid) TO ai_leadflow_api;

COMMIT;
