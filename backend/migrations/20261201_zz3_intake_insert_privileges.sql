BEGIN;

-- A column GRANT does not narrow an existing table-level INSERT grant.
REVOKE INSERT ON TABLE public.leads, public.workflow_runs FROM ai_leadflow_api;
GRANT INSERT (id, full_name, email, phone, company, message, source, consent,
              created_at, idempotency_key, request_fingerprint)
    ON public.leads TO ai_leadflow_api;
GRANT INSERT (lead_id) ON public.workflow_runs TO ai_leadflow_api;

COMMIT;
