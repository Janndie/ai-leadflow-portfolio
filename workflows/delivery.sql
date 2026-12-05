-- Применить в базе подключённого стенда после миграций backend.
BEGIN;
DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'ai_leadflow_delivery') THEN
        CREATE ROLE ai_leadflow_delivery NOLOGIN;
    END IF;
END;
$$;

CREATE SCHEMA IF NOT EXISTS leadflow_delivery;
CREATE TABLE leadflow_delivery.model_receipts (
    run_id uuid PRIMARY KEY,
    lead_id uuid NOT NULL,
    lease_token uuid NOT NULL,
    lease_until timestamptz NOT NULL,
    analysis jsonb
);
CREATE TABLE leadflow_delivery.effects (
    job_id uuid NOT NULL,
    step text NOT NULL CHECK (step IN ('contact', 'deal', 'telegram')),
    started_at timestamptz NOT NULL DEFAULT now(),
    external_id bigint,
    PRIMARY KEY (job_id, step)
);
ALTER TABLE leadflow_delivery.model_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE leadflow_delivery.effects ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION leadflow_delivery.reserve_model(p_run uuid, p_lead uuid, p_lease uuid)
RETURNS TABLE (acquired boolean, analysis jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
BEGIN
    IF NOT leadflow_internal.integration_allowed(p_lead) OR NOT EXISTS (
        SELECT FROM public.workflow_runs
        WHERE id = p_run AND lead_id = p_lead AND status = 'running'
          AND portfolio_lease_token = p_lease AND portfolio_lease_until > statement_timestamp()
    ) THEN
        RETURN QUERY SELECT false, NULL::jsonb;
        RETURN;
    END IF;
    INSERT INTO leadflow_delivery.model_receipts AS receipt (run_id, lead_id, lease_token, lease_until)
    VALUES (p_run, p_lead, p_lease, now() + interval '120 seconds')
    ON CONFLICT (run_id) DO UPDATE SET lease_token = p_lease, lease_until = now() + interval '120 seconds'
        WHERE receipt.lead_id = p_lead AND receipt.analysis IS NULL
          AND receipt.lease_until <= statement_timestamp();
    IF FOUND THEN
        RETURN QUERY SELECT true, NULL::jsonb;
    ELSE
        RETURN QUERY SELECT false, r.analysis FROM leadflow_delivery.model_receipts r
        WHERE r.run_id = p_run AND r.lead_id = p_lead;
    END IF;
END;
$$;

CREATE FUNCTION leadflow_delivery.record_model(p_run uuid, p_lead uuid, p_lease uuid, p_analysis jsonb)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path TO '' AS $$
    UPDATE leadflow_delivery.model_receipts
    SET analysis = p_analysis
    WHERE run_id = p_run AND lead_id = p_lead AND lease_token = p_lease
      AND analysis IS NULL AND leadflow_internal.integration_allowed(p_lead)
    RETURNING analysis
$$;

CREATE FUNCTION leadflow_delivery.begin_effect(p_job uuid, p_lead uuid, p_lease uuid, p_step text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
BEGIN
    IF NOT leadflow_internal.allow_integration_step(p_job, p_lead, p_lease) THEN RETURN 'blocked'; END IF;
    INSERT INTO leadflow_delivery.effects (job_id, step) VALUES (p_job, p_step) ON CONFLICT DO NOTHING;
    IF FOUND THEN RETURN 'acquired'; END IF;
    IF EXISTS (SELECT FROM leadflow_delivery.effects WHERE job_id = p_job AND step = p_step AND external_id IS NOT NULL) THEN
        RETURN 'confirmed';
    END IF;
    RETURN 'reconcile';
END;
$$;

CREATE FUNCTION leadflow_delivery.record_effect(p_job uuid, p_lead uuid, p_lease uuid, p_step text, p_id bigint, p_chat bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
BEGIN
    -- Сохраняем подтверждённый внешний ID даже при отзыве согласия во время запроса.
    IF p_id <= 0 OR NOT EXISTS (
        SELECT FROM leadflow_internal.integration_outbox
        WHERE id = p_job AND lead_id = p_lead AND lease_token = p_lease AND status = 'queued'
    ) THEN RETURN false; END IF;
    INSERT INTO leadflow_delivery.effects AS effect (job_id, step, external_id)
    VALUES (p_job, p_step, p_id)
    ON CONFLICT (job_id, step) DO UPDATE SET external_id = EXCLUDED.external_id
    WHERE effect.external_id IS NULL OR effect.external_id = EXCLUDED.external_id;
    IF NOT FOUND THEN RETURN false; END IF;
    IF p_step = 'telegram' THEN
        INSERT INTO leadflow_internal.telegram_cards (lead_id, chat_id, message_id)
        VALUES (p_lead, p_chat, p_id::integer)
        ON CONFLICT (lead_id) DO UPDATE SET message_id = EXCLUDED.message_id
        WHERE telegram_cards.chat_id = EXCLUDED.chat_id AND telegram_cards.message_id = EXCLUDED.message_id;
        IF NOT FOUND THEN RAISE EXCEPTION 'Telegram receipt conflict'; END IF;
    END IF;
    RETURN true;
END;
$$;

CREATE TABLE leadflow_delivery.reconciliation_log (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    job_id uuid NOT NULL REFERENCES leadflow_internal.integration_outbox(id),
    resolution text NOT NULL CHECK (resolution IN ('retry', 'sent', 'cancelled')),
    resolved_at timestamptz NOT NULL DEFAULT now(),
    resolved_by name NOT NULL
);
ALTER TABLE leadflow_delivery.reconciliation_log ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION leadflow_delivery.resolve_integration(p_job uuid, p_resolution text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE
    job leadflow_internal.integration_outbox%ROWTYPE;
BEGIN
    SELECT * INTO job FROM leadflow_internal.integration_outbox
    WHERE id = p_job AND status = 'reconcile' FOR UPDATE;
    IF NOT FOUND OR p_resolution IS NULL OR p_resolution NOT IN ('retry', 'sent', 'cancelled') THEN RETURN false; END IF;
    IF p_resolution = 'retry' THEN
        IF NOT leadflow_internal.integration_allowed(job.lead_id) THEN RETURN false; END IF;
        -- Оператор подтверждает отсутствие эффекта у провайдера перед освобождением неопределённой стадии.
        DELETE FROM leadflow_delivery.effects WHERE job_id = p_job AND external_id IS NULL;
    ELSIF p_resolution = 'sent' AND job.kind = 'publish' AND NOT EXISTS (
        SELECT FROM leadflow_delivery.effects
        WHERE job_id = p_job AND step = 'telegram' AND external_id IS NOT NULL
    ) THEN RETURN false;
    END IF;
    UPDATE leadflow_internal.integration_outbox SET
        status = CASE WHEN p_resolution = 'retry' THEN 'queued' ELSE p_resolution END,
        attempt = CASE WHEN p_resolution = 'retry' THEN 0 ELSE attempt END,
        retry_at = now(), lease_token = NULL, lease_until = NULL,
        finished_at = CASE WHEN p_resolution <> 'retry' THEN now() END
    WHERE id = p_job;
    INSERT INTO leadflow_delivery.reconciliation_log (job_id, resolution, resolved_by)
    VALUES (p_job, p_resolution, session_user);
    RETURN true;
END;
$$;

REVOKE ALL ON SCHEMA leadflow_delivery FROM PUBLIC, anon, authenticated, ai_leadflow_api, ai_leadflow_worker;
REVOKE ALL ON ALL TABLES IN SCHEMA leadflow_delivery FROM PUBLIC, anon, authenticated, ai_leadflow_api, ai_leadflow_worker, ai_leadflow_delivery;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA leadflow_delivery FROM PUBLIC, anon, authenticated, ai_leadflow_api, ai_leadflow_worker, ai_leadflow_delivery;
GRANT USAGE ON SCHEMA leadflow_delivery, leadflow_internal TO ai_leadflow_delivery;
GRANT EXECUTE ON FUNCTION leadflow_delivery.reserve_model(uuid, uuid, uuid),
    leadflow_delivery.record_model(uuid, uuid, uuid, jsonb),
    leadflow_delivery.begin_effect(uuid, uuid, uuid, text),
    leadflow_delivery.record_effect(uuid, uuid, uuid, text, bigint, bigint),
    leadflow_internal.allow_integration_step(uuid, uuid, uuid) TO ai_leadflow_delivery;
COMMIT;
