-- Run in the Supabase SQL Editor before deploying the Worker code.
-- Keep the existing function unchanged for rollback compatibility.
BEGIN;

CREATE OR REPLACE FUNCTION leadflow_internal.get_lead_for_processing_v2(p_run_id uuid)
RETURNS TABLE (
    lead_id uuid,
    full_name text,
    email text,
    phone text,
    company text,
    message text
)
LANGUAGE sql
SECURITY DEFINER
SET search_path TO ''
AS $function$
    SELECT
        l.id,
        l.full_name,
        l.email,
        l.phone,
        l.company,
        l.message
    FROM public.workflow_runs AS w
    JOIN public.leads AS l
        ON l.id = w.lead_id
    WHERE w.id = p_run_id
      AND w.status = 'running'
      AND w.dispatched_at IS NULL
    LIMIT 1;
$function$;

-- PostgreSQL defaults to PUBLIC EXECUTE on new functions.
-- Explicitly restrict access to the backend's database role.
REVOKE ALL ON FUNCTION leadflow_internal.get_lead_for_processing_v2(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION leadflow_internal.get_lead_for_processing_v2(uuid) TO ai_leadflow_api;

COMMIT;
