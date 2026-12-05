BEGIN;

ALTER TABLE public.workflow_runs
    ADD COLUMN portfolio_lease_token uuid,
    ADD COLUMN portfolio_lease_until timestamptz,
    ADD COLUMN portfolio_retry_at timestamptz;
CREATE INDEX portfolio_workflow_ready ON public.workflow_runs (created_at, id)
    WHERE status IN ('pending', 'running');

CREATE TABLE leadflow_internal.integration_outbox (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    seq bigint GENERATED ALWAYS AS IDENTITY,
    lead_id uuid NOT NULL REFERENCES public.leads(id),
    run_id uuid,
    kind text NOT NULL CHECK (kind IN ('publish', 'crm_sync')),
    snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
    attempt integer NOT NULL DEFAULT 0,
    lease_token uuid,
    lease_until timestamptz,
    retry_at timestamptz NOT NULL DEFAULT now(),
    status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'cancelled', 'reconcile')),
    finished_at timestamptz
);
CREATE UNIQUE INDEX portfolio_outbox_publish_once ON leadflow_internal.integration_outbox (run_id) WHERE kind = 'publish';
CREATE INDEX portfolio_outbox_order ON leadflow_internal.integration_outbox (lead_id, seq) WHERE status = 'queued';
ALTER TABLE leadflow_internal.integration_outbox ENABLE ROW LEVEL SECURITY;

CREATE TABLE leadflow_privacy.external_cleanup (
    lead_id uuid PRIMARY KEY REFERENCES public.leads(id),
    requested_at timestamptz NOT NULL DEFAULT now(),
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed')),
    confirmed_at timestamptz
);
ALTER TABLE leadflow_privacy.external_cleanup ENABLE ROW LEVEL SECURITY;

CREATE TABLE leadflow_privacy.external_cleanup_checkpoints (
    lead_id uuid NOT NULL REFERENCES leadflow_privacy.external_cleanup(lead_id),
    recipient text NOT NULL CHECK (recipient IN ('n8n', 'gemini', 'bitrix24', 'telegram', 'resend')),
    checked_at timestamptz,
    outcome text CHECK (outcome IN ('removed', 'absent', 'retention_expiry')),
    PRIMARY KEY (lead_id, recipient),
    CHECK ((checked_at IS NULL) = (outcome IS NULL))
);
ALTER TABLE leadflow_privacy.external_cleanup_checkpoints ENABLE ROW LEVEL SECURITY;


CREATE FUNCTION leadflow_internal.integration_allowed(p_lead uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $$
    SELECT EXISTS (
        SELECT FROM leadflow_privacy.privacy_consents
        WHERE lead_id = p_lead AND purpose = 'lead_intake' AND withdrawn_at IS NULL
    ) AND NOT leadflow_privacy.intake_consent_withdrawn(p_lead)
$$;

CREATE FUNCTION leadflow_internal.claim_analysis()
RETURNS TABLE (run_id uuid, lead_id uuid, lease_token uuid, scenario text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE
    selected public.workflow_runs%ROWTYPE;
    source_message text;
BEGIN
    SELECT w.* INTO selected FROM public.workflow_runs w
    WHERE (w.status = 'pending' OR
          (w.status = 'running' AND w.portfolio_lease_until <= statement_timestamp()))
      AND coalesce(w.portfolio_retry_at, '-infinity') <= statement_timestamp()
    ORDER BY w.created_at, w.id LIMIT 1 FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN RETURN; END IF;
    SELECT l.message INTO source_message FROM public.leads l WHERE l.id = selected.lead_id;
    scenario := CASE source_message
        WHEN 'Настроить автоматизацию входящих заявок' THEN 'intake'
        WHEN 'Подключить уведомления о новых заявках' THEN 'notifications'
    END;
    IF scenario IS NULL OR NOT leadflow_internal.integration_allowed(selected.lead_id) OR selected.attempt >= 5 THEN
        UPDATE public.workflow_runs SET status = 'failed', completed_at = now(),
            error_code = 'LEAD_DATA_UNAVAILABLE' WHERE id = selected.id;
        RETURN;
    END IF;
    IF NOT leadflow_internal.consume_budget('gemini', (date_trunc('day', statement_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'), 100) THEN
        UPDATE public.workflow_runs SET portfolio_retry_at = now() + interval '5 minutes'
        WHERE id = selected.id;
        RETURN;
    END IF;
    lease_token := gen_random_uuid();
    UPDATE public.workflow_runs SET status = 'running', started_at = coalesce(started_at, now()),
        attempt = attempt + 1, portfolio_lease_token = claim_analysis.lease_token,
        portfolio_lease_until = now() + interval '120 seconds' WHERE id = selected.id;
    run_id := selected.id;
    lead_id := selected.lead_id;
    RETURN NEXT;
END;
$$;

CREATE FUNCTION leadflow_internal.finish_analysis(p_run uuid, p_token uuid, p_model text, p_analysis jsonb, p_error text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE
    job public.workflow_runs%ROWTYPE;
BEGIN
    SELECT * INTO job FROM public.workflow_runs
    WHERE id = p_run AND status = 'running' AND portfolio_lease_token = p_token
      AND portfolio_lease_until > statement_timestamp() FOR UPDATE;
    IF NOT FOUND THEN RETURN false; END IF;
    IF p_analysis IS NULL OR NOT leadflow_internal.integration_allowed(job.lead_id) THEN
        UPDATE public.workflow_runs SET
            status = CASE WHEN job.attempt >= 5 OR p_analysis IS NOT NULL THEN 'failed' ELSE 'pending' END,
            portfolio_retry_at = now() + make_interval(secs => 15 * job.attempt),
            portfolio_lease_token = NULL, portfolio_lease_until = NULL,
            error_code = coalesce(p_error, 'LEAD_DATA_UNAVAILABLE') WHERE id = p_run;
        RETURN true;
    END IF;
    PERFORM leadflow_internal.complete_ai_analysis(p_run, job.lead_id, p_model, p_analysis || '{"needs_review":true}'::jsonb);
    INSERT INTO leadflow_internal.integration_outbox (lead_id, run_id, kind)
    VALUES (job.lead_id, p_run, 'publish') ON CONFLICT DO NOTHING;
    RETURN true;
END;
$$;

CREATE FUNCTION leadflow_internal.queue_crm_sync()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE
    fields jsonb;
BEGIN
    IF NOT leadflow_internal.integration_allowed(NEW.lead_id) THEN RETURN NEW; END IF;
    IF TG_TABLE_NAME = 'telegram_decisions' THEN
        fields := jsonb_build_object('action', NEW.action, 'response',
            leadflow_internal.get_admin_lead_details(NEW.lead_id) #>> '{response,finalResponse}');
    ELSE
        fields := jsonb_build_object('action', 'draft', 'response', NEW.edited_response);
    END IF;
    INSERT INTO leadflow_internal.integration_outbox (lead_id, kind, snapshot)
    VALUES (NEW.lead_id, 'crm_sync', fields);
    RETURN NEW;
END;
$$;
-- Решение и снимок очереди фиксируются в одной транзакции.
CREATE TRIGGER portfolio_crm_decision AFTER INSERT ON leadflow_internal.telegram_decisions
FOR EACH ROW EXECUTE FUNCTION leadflow_internal.queue_crm_sync();
CREATE TRIGGER portfolio_crm_draft AFTER INSERT OR UPDATE ON leadflow_internal.telegram_draft_revisions
FOR EACH ROW EXECUTE FUNCTION leadflow_internal.queue_crm_sync();

CREATE FUNCTION leadflow_internal.claim_integration()
RETURNS TABLE (id uuid, lead_id uuid, run_id uuid, kind text, lease_token uuid, payload jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE
    job leadflow_internal.integration_outbox%ROWTYPE;
BEGIN
    UPDATE leadflow_internal.integration_outbox o SET status = 'reconcile', finished_at = now()
    WHERE o.status = 'queued' AND o.attempt >= 5 AND o.lease_until <= statement_timestamp();
    SELECT o.* INTO job FROM leadflow_internal.integration_outbox o
    WHERE o.status = 'queued' AND o.retry_at <= statement_timestamp()
      AND (o.lease_until IS NULL OR o.lease_until <= statement_timestamp())
      AND NOT EXISTS (
          SELECT FROM leadflow_internal.integration_outbox previous
          WHERE previous.lead_id = o.lead_id AND previous.seq < o.seq
            AND previous.status IN ('queued', 'reconcile')
      )
    ORDER BY o.seq LIMIT 1 FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN RETURN; END IF;
    IF NOT leadflow_internal.integration_allowed(job.lead_id) THEN
        UPDATE leadflow_internal.integration_outbox o SET status = 'cancelled', finished_at = now()
        WHERE o.id = job.id;
        RETURN;
    END IF;
    lease_token := gen_random_uuid();
    UPDATE leadflow_internal.integration_outbox o SET attempt = attempt + 1,
        lease_token = claim_integration.lease_token, lease_until = now() + interval '120 seconds'
        WHERE o.id = job.id;
    id := job.id;
    lead_id := job.lead_id;
    run_id := job.run_id;
    kind := job.kind;
    payload := job.snapshot;
    IF job.kind = 'publish' THEN
        SELECT jsonb_build_object(
            'lead', jsonb_build_object('fullName', l.full_name, 'email', l.email, 'phone', l.phone,
                'company', l.company, 'message', l.message),
            'analysis', jsonb_build_object('leadId', l.id, 'workflowRunId', a.workflow_run_id,
                'category', a.category, 'score', a.score, 'priority', a.priority, 'summary', a.summary,
                'recommended_action', a.recommended_action, 'draft_response', a.draft_response,
                'needs_review', true, 'tags', a.tags)
        ) INTO payload
        FROM public.leads l JOIN public.lead_ai_analyses a ON a.lead_id = l.id AND a.workflow_run_id = job.run_id
        WHERE l.id = job.lead_id;
    END IF;
    RETURN NEXT;
END;
$$;

CREATE FUNCTION leadflow_internal.finish_integration(p_id uuid, p_lease uuid, p_result text)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path TO '' AS $$
    WITH updated AS (
        UPDATE leadflow_internal.integration_outbox
        SET status = CASE WHEN NOT leadflow_internal.integration_allowed(lead_id) THEN 'cancelled'
                          WHEN p_result = 'sent' THEN 'sent'
                          WHEN p_result = 'reconcile' OR attempt >= 5 THEN 'reconcile'
                          ELSE 'queued' END,
            retry_at = now() + make_interval(secs => 20 * attempt),
            finished_at = CASE WHEN p_result IN ('sent', 'reconcile') OR attempt >= 5 THEN now() END,
            lease_token = NULL, lease_until = NULL
        WHERE id = p_id AND status = 'queued' AND lease_token = p_lease AND lease_until > statement_timestamp()
        RETURNING 1
    )
    SELECT EXISTS (SELECT FROM updated)
$$;

CREATE FUNCTION leadflow_internal.allow_integration_step(p_id uuid, p_lead uuid, p_token uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $$
    SELECT leadflow_internal.integration_allowed(p_lead) AND EXISTS (
        SELECT FROM leadflow_internal.integration_outbox
        WHERE id = p_id AND lead_id = p_lead AND status = 'queued'
          AND lease_token = p_token AND lease_until > statement_timestamp()
    )
$$;

CREATE FUNCTION leadflow_privacy.mark_external_cleanup()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
BEGIN
    IF OLD.withdrawn_at IS NULL AND NEW.withdrawn_at IS NOT NULL THEN
        INSERT INTO leadflow_privacy.external_cleanup (lead_id) VALUES (NEW.lead_id)
        ON CONFLICT DO NOTHING;
        INSERT INTO leadflow_privacy.external_cleanup_checkpoints (lead_id, recipient)
        SELECT NEW.lead_id, recipient FROM unnest(ARRAY['n8n', 'gemini', 'bitrix24', 'telegram', 'resend']) AS u(recipient)
        ON CONFLICT DO NOTHING;
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER portfolio_external_cleanup AFTER UPDATE OF withdrawn_at ON leadflow_privacy.privacy_consents
FOR EACH ROW EXECUTE FUNCTION leadflow_privacy.mark_external_cleanup();

REVOKE ALL ON TABLE leadflow_internal.integration_outbox, leadflow_privacy.external_cleanup, leadflow_privacy.external_cleanup_checkpoints
    FROM PUBLIC, anon, authenticated, ai_leadflow_api, ai_leadflow_worker;
REVOKE ALL ON FUNCTION leadflow_internal.integration_allowed(uuid), leadflow_internal.claim_analysis(),
    leadflow_internal.finish_analysis(uuid, uuid, text, jsonb, text), leadflow_internal.queue_crm_sync(),
    leadflow_internal.claim_integration(), leadflow_internal.finish_integration(uuid, uuid, text),
    leadflow_internal.allow_integration_step(uuid, uuid, uuid), leadflow_privacy.mark_external_cleanup()
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION leadflow_internal.claim_analysis(),
    leadflow_internal.finish_analysis(uuid, uuid, text, jsonb, text), leadflow_internal.claim_integration(),
    leadflow_internal.finish_integration(uuid, uuid, text) TO ai_leadflow_worker;

COMMIT;
