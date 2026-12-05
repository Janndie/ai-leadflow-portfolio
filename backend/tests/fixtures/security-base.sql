-- Minimal base schema for disposable integration tests. Production's base schema
-- predates the migrations tracked in this repository.
CREATE SCHEMA leadflow_internal;
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE ai_leadflow_api;
GRANT USAGE ON SCHEMA leadflow_internal TO ai_leadflow_api, anon, authenticated;

CREATE TABLE public.leads (
    id uuid PRIMARY KEY,
    full_name text NOT NULL,
    email text NOT NULL,
    phone text,
    company text,
    message text NOT NULL,
    source text NOT NULL,
    consent boolean NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    status text NOT NULL DEFAULT 'received',
    idempotency_key uuid UNIQUE,
    request_fingerprint text
);

CREATE TABLE public.workflow_runs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    lead_id uuid NOT NULL REFERENCES public.leads(id),
    workflow_name text,
    status text NOT NULL DEFAULT 'pending',
    attempt integer NOT NULL DEFAULT 0,
    started_at timestamptz,
    dispatched_at timestamptz,
    completed_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    error_code text,
    error_message text
);

CREATE TABLE public.lead_ai_analyses (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    lead_id uuid NOT NULL REFERENCES public.leads(id),
    workflow_run_id uuid REFERENCES public.workflow_runs(id),
    model_name text,
    category text,
    score smallint,
    priority text,
    summary text,
    recommended_action text,
    needs_review boolean,
    tags text[],
    created_at timestamptz DEFAULT now()
);

CREATE TABLE public.lead_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    lead_id uuid REFERENCES public.leads(id),
    workflow_run_id uuid REFERENCES public.workflow_runs(id),
    event_type text,
    actor_type text,
    from_status text,
    to_status text,
    metadata jsonb,
    created_at timestamptz DEFAULT now()
);

GRANT INSERT ON public.leads, public.workflow_runs TO ai_leadflow_api;
GRANT SELECT ON public.leads TO anon, authenticated;

CREATE FUNCTION leadflow_internal.find_lead_by_idempotency_key(p_key uuid)
RETURNS TABLE (id uuid, created_at timestamptz, request_fingerprint text)
LANGUAGE sql SECURITY DEFINER SET search_path TO '' AS $$
    SELECT l.id, l.created_at, l.request_fingerprint FROM public.leads l WHERE l.idempotency_key = p_key
$$;
GRANT EXECUTE ON FUNCTION leadflow_internal.find_lead_by_idempotency_key(uuid) TO ai_leadflow_api;

-- Base entry point signatures for ACL tests. Runtime behavior of the original
-- workflow queue functions is verified on a staging database with the full schema.
CREATE FUNCTION leadflow_internal.get_admin_monitoring() RETURNS jsonb
LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;
CREATE FUNCTION leadflow_internal.list_admin_leads(integer, integer) RETURNS SETOF public.leads
LANGUAGE sql AS $$ SELECT * FROM public.leads LIMIT $1 OFFSET $2 $$;
CREATE FUNCTION leadflow_internal.claim_next_run_v2() RETURNS boolean
LANGUAGE sql AS $$ SELECT false $$;
CREATE FUNCTION leadflow_internal.complete_ai_analysis_claimed(uuid, uuid, uuid, text, jsonb) RETURNS boolean
LANGUAGE sql AS $$ SELECT false $$;
CREATE FUNCTION leadflow_internal.finish_dispatch_claimed(uuid, uuid, text) RETURNS boolean
LANGUAGE sql AS $$ SELECT false $$;
