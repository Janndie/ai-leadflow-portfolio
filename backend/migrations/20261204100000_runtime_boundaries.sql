BEGIN;

DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'ai_leadflow_worker') THEN
        CREATE ROLE ai_leadflow_worker NOLOGIN;
    END IF;
    IF pg_has_role('ai_leadflow_api', 'ai_leadflow_worker', 'MEMBER')
        OR pg_has_role('ai_leadflow_worker', 'ai_leadflow_api', 'MEMBER') THEN
        RAISE EXCEPTION 'Runtime roles must be independent';
    END IF;
    IF EXISTS (
        SELECT FROM pg_roles
        WHERE rolname IN ('ai_leadflow_api', 'ai_leadflow_worker')
          AND (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)
    ) THEN
        RAISE EXCEPTION 'Runtime roles must not have administrative privileges';
    END IF;
END;
$$;

ALTER ROLE ai_leadflow_api SET statement_timeout = '12s';
ALTER ROLE ai_leadflow_worker SET statement_timeout = '12s';

REVOKE ALL ON SCHEMA leadflow_internal FROM ai_leadflow_worker;
GRANT USAGE ON SCHEMA leadflow_internal TO ai_leadflow_worker;
REVOKE ALL ON ALL TABLES IN SCHEMA leadflow_internal, leadflow_privacy FROM ai_leadflow_worker;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA leadflow_internal, leadflow_privacy FROM ai_leadflow_worker;
REVOKE ALL ON SCHEMA leadflow_privacy FROM ai_leadflow_worker;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA leadflow_internal, leadflow_privacy FROM ai_leadflow_worker;
REVOKE ALL ON TABLE public.leads, public.workflow_runs, public.lead_ai_analyses, public.lead_events
    FROM ai_leadflow_worker;

REVOKE ALL ON FUNCTION
    leadflow_internal.claim_next_run_v2(),
    leadflow_internal.get_lead_for_processing_v2(uuid),
    leadflow_internal.complete_ai_analysis_claimed(uuid, uuid, uuid, text, jsonb),
    leadflow_internal.finish_dispatch_claimed(uuid, uuid, text),
    leadflow_internal.claim_next_email_test(),
    leadflow_internal.finish_email_test_claim(uuid, uuid, boolean, text, boolean, text)
FROM ai_leadflow_api, PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
    leadflow_internal.claim_next_email_test(),
    leadflow_internal.finish_email_test_claim(uuid, uuid, boolean, text, boolean, text)
TO ai_leadflow_worker;

CREATE TABLE leadflow_internal.runtime_limits (
    budget text NOT NULL,
    window_start timestamptz NOT NULL,
    used integer NOT NULL CHECK (used > 0),
    PRIMARY KEY (budget, window_start)
);
ALTER TABLE leadflow_internal.runtime_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE leadflow_internal.runtime_limits FROM PUBLIC, anon, authenticated, ai_leadflow_api, ai_leadflow_worker;

CREATE FUNCTION leadflow_internal.consume_budget(p_budget text, p_bucket timestamptz, p_max integer)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path TO '' AS $$
    WITH allowed AS (
        INSERT INTO leadflow_internal.runtime_limits AS existing VALUES (p_budget, p_bucket, 1)
        ON CONFLICT (budget, window_start) DO UPDATE SET used = existing.used + 1
        WHERE existing.used < p_max
        RETURNING 1
    )
    SELECT EXISTS (SELECT FROM allowed)
$$;

CREATE FUNCTION leadflow_internal.reserve_intake(p_key uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
BEGIN
    -- Сериализуем проверку глубины очереди между экземплярами API до конца транзакции.
    PERFORM pg_advisory_xact_lock(480419, 1);
    IF p_key IS NOT NULL AND EXISTS (SELECT FROM public.leads WHERE idempotency_key = p_key) THEN
        RETURN true;
    END IF;
    IF (SELECT count(*) FROM (
        SELECT 1 FROM public.workflow_runs WHERE status IN ('pending', 'running') LIMIT 100
    ) AS pending) >= 100 THEN
        RETURN false;
    END IF;
    RETURN leadflow_internal.consume_budget('intake', date_trunc('minute', statement_timestamp()), 20);
END;
$$;

REVOKE ALL ON FUNCTION leadflow_internal.reserve_intake(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION leadflow_internal.consume_budget(text, timestamptz, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION leadflow_internal.reserve_intake(uuid) TO ai_leadflow_api;

COMMIT;
