-- Local website acceptance flow. Real public.leads/workflow_runs are not used.
CREATE TABLE leadflow_rag_review.website_intake (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 actor uuid NOT NULL,
 request_key uuid NOT NULL,
 scenario text NOT NULL CHECK(scenario IN ('consultation','crm','unknown')),
 status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','processing','completed','failed')),
 attempts integer NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 3),
 token uuid, locked_until timestamptz,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 dispatch_count integer NOT NULL DEFAULT 0 CHECK(dispatch_count BETWEEN 0 AND 3),
 next_dispatch_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(actor,request_key),
 CHECK((status='processing')=(token IS NOT NULL AND locked_until IS NOT NULL)),
 CHECK((token IS NULL)=(locked_until IS NULL))
);
ALTER TABLE leadflow_rag_review.website_intake ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON leadflow_rag_review.website_intake FROM PUBLIC,anon,authenticated,service_role,ai_leadflow_api,ai_leadflow_worker,ai_leadflow_rag_bot;
CREATE FUNCTION leadflow_rag_review.accept_website_intake(p_actor uuid,p_key uuid,p_scenario text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE j leadflow_rag_review.website_intake%ROWTYPE;
BEGIN
 IF p_actor IS NULL OR p_key IS NULL OR p_scenario IS NULL OR p_scenario NOT IN ('consultation','crm','unknown') THEN RAISE EXCEPTION 'INVALID_WEBSITE_INTAKE'; END IF;
 -- Serialize per actor; bound outstanding requests before inserting.
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('rag-website:'||p_actor::text,0));
 SELECT * INTO j FROM leadflow_rag_review.website_intake WHERE actor=p_actor AND request_key=p_key;
 IF FOUND THEN
  IF j.scenario<>p_scenario THEN RETURN jsonb_build_object('outcome','conflict'); END IF;
 ELSE
  IF (SELECT count(*) FROM leadflow_rag_review.website_intake WHERE actor=p_actor AND status IN ('queued','processing'))>=5 THEN
   RETURN jsonb_build_object('outcome','busy');
  END IF;
  INSERT INTO leadflow_rag_review.website_intake(actor,request_key,scenario) VALUES(p_actor,p_key,p_scenario) RETURNING * INTO j;
 END IF;
 RETURN jsonb_build_object('outcome','accepted','id',j.id,'status','received','createdAt',j.created_at);
END $$;
CREATE FUNCTION leadflow_rag_review.get_website_intake(p_actor uuid,p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT jsonb_build_object('id',j.id,'scenario',j.scenario,'status',j.status,'attempts',j.attempts,'createdAt',j.created_at,
 'review_ready',r.id IS NOT NULL,'delivery',r.delivery,'decision',r.decision,'crm',leadflow_rag_review.crm_run_summary(j.id))
 FROM leadflow_rag_review.website_intake j LEFT JOIN leadflow_rag_review.runs r ON r.id=j.id AND r.actor=j.actor
 WHERE j.id=p_id AND j.actor=p_actor
$$;
CREATE FUNCTION leadflow_rag_review.claim_website_intake() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE j leadflow_rag_review.website_intake%ROWTYPE; t uuid;
BEGIN
 UPDATE leadflow_rag_review.website_intake SET status=CASE WHEN attempts>=3 THEN 'failed' ELSE 'queued' END,
 token=NULL,locked_until=NULL,updated_at=clock_timestamp()
 WHERE status='processing' AND locked_until<=clock_timestamp();
 SELECT * INTO j FROM leadflow_rag_review.website_intake WHERE status='queued' AND attempts<3
 ORDER BY created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL; END IF;
 t:=gen_random_uuid();
 UPDATE leadflow_rag_review.website_intake SET status='processing',attempts=attempts+1,token=t,locked_until=clock_timestamp()+interval '5 minutes',updated_at=clock_timestamp() WHERE id=j.id;
 RETURN jsonb_build_object('id',j.id,'actor',j.actor,'scenario',j.scenario,'token',t);
END $$;
CREATE FUNCTION leadflow_rag_review.finish_website_intake(p_id uuid,p_token uuid,p_snapshot jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE j leadflow_rag_review.website_intake%ROWTYPE; result jsonb;
BEGIN
 SELECT * INTO j FROM leadflow_rag_review.website_intake WHERE id=p_id FOR UPDATE;
 IF NOT FOUND OR j.status<>'processing' OR j.token IS DISTINCT FROM p_token OR j.locked_until<=clock_timestamp() THEN RETURN false; END IF;
 IF p_snapshot IS NULL THEN
  UPDATE leadflow_rag_review.website_intake SET status='failed',token=NULL,locked_until=NULL,updated_at=clock_timestamp() WHERE id=p_id;
  RETURN true;
 END IF;
 IF p_snapshot->>'run_id' IS DISTINCT FROM j.id::text OR p_snapshot->>'scenario' IS DISTINCT FROM j.scenario OR
 p_snapshot->>'source' IS DISTINCT FROM 'website' OR p_snapshot->>'mode' IS DISTINCT FROM 'synthetic-lead-v1' THEN RAISE EXCEPTION 'INVALID_WEBSITE_SNAPSHOT'; END IF;
 -- The original review/CRM queue and website job are committed atomically. No external writes here.
 result:=leadflow_rag_review.save_run(j.actor,p_snapshot);
 IF result->'saved' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'WEBSITE_REVIEW_SAVE_FAILED'; END IF;
 PERFORM leadflow_rag_review.queue_notification(j.actor,j.id);
 UPDATE leadflow_rag_review.website_intake SET status='completed',token=NULL,locked_until=NULL,updated_at=clock_timestamp() WHERE id=p_id;
 RETURN true;
END $$;
CREATE FUNCTION leadflow_rag_review.next_website_notification() RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE i uuid;
BEGIN
 SELECT j.id INTO i FROM leadflow_rag_review.website_intake j JOIN leadflow_rag_review.runs r ON r.id=j.id AND r.actor=j.actor
 WHERE j.status='completed' AND r.delivery='queued' AND r.decision='pending' AND j.dispatch_count<3 AND j.next_dispatch_at<=clock_timestamp()
 ORDER BY j.next_dispatch_at,j.id LIMIT 1 FOR UPDATE OF j SKIP LOCKED;
 IF i IS NULL THEN RETURN NULL; END IF;
 UPDATE leadflow_rag_review.website_intake SET dispatch_count=dispatch_count+1,next_dispatch_at=clock_timestamp()+interval '30 seconds' WHERE id=i;
 RETURN i;
END $$;
REVOKE ALL ON FUNCTION leadflow_rag_review.accept_website_intake(uuid,uuid,text),leadflow_rag_review.get_website_intake(uuid,uuid),leadflow_rag_review.claim_website_intake(),leadflow_rag_review.finish_website_intake(uuid,uuid,jsonb),leadflow_rag_review.next_website_notification() FROM PUBLIC,anon,authenticated,service_role,ai_leadflow_api,ai_leadflow_worker,ai_leadflow_rag_bot;
GRANT EXECUTE ON FUNCTION leadflow_rag_review.accept_website_intake(uuid,uuid,text),leadflow_rag_review.get_website_intake(uuid,uuid),leadflow_rag_review.claim_website_intake(),leadflow_rag_review.finish_website_intake(uuid,uuid,jsonb),leadflow_rag_review.next_website_notification() TO ai_leadflow_api;
