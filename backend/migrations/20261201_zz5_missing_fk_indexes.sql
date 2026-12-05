-- Индексы по внешним ключам, обнаруженным Supabase Database Advisor.
-- Не изменяют содержимое таблиц, RLS или права доступа.
-- Применять после 20261201_zz4_admin_response_approval.sql.
BEGIN;

CREATE INDEX IF NOT EXISTS idx_telegram_edit_sessions_lead_id
    ON leadflow_internal.telegram_edit_sessions (lead_id);

CREATE INDEX IF NOT EXISTS idx_lead_events_workflow_run_id
    ON public.lead_events (workflow_run_id);

COMMIT;
