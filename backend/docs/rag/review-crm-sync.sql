CREATE TABLE leadflow_rag_review.crm_sync (
 run_id uuid PRIMARY KEY REFERENCES leadflow_rag_review.runs(id),
 deal_id bigint UNIQUE CHECK(deal_id>0),
 category_id integer CHECK(category_id>0),
 synced_version integer NOT NULL DEFAULT 0 CHECK(synced_version>=0),
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','syncing','synced','blocked')),
 claim_token uuid,
 claim_version integer,
 locked_until timestamptz,
 last_error text CHECK(last_error IN ('CRM_UNCERTAIN','CRM_CONFLICT','CRM_UNAVAILABLE')),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK((status='syncing')=(claim_token IS NOT NULL AND claim_version IS NOT NULL AND locked_until IS NOT NULL))
);
ALTER TABLE leadflow_rag_review.crm_sync ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON leadflow_rag_review.crm_sync FROM PUBLIC,anon,authenticated,service_role,ai_leadflow_api,ai_leadflow_worker,ai_leadflow_rag_bot;
CREATE FUNCTION leadflow_rag_review.enqueue_crm_run() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF TG_OP='INSERT' THEN
   INSERT INTO leadflow_rag_review.crm_sync(run_id) VALUES(NEW.id) ON CONFLICT DO NOTHING;
 ELSIF NEW.version<>OLD.version THEN
   UPDATE leadflow_rag_review.crm_sync SET status='pending',updated_at=clock_timestamp()
   WHERE run_id=NEW.id AND status='synced';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER rag_crm_enqueue AFTER INSERT OR UPDATE OF version ON leadflow_rag_review.runs
FOR EACH ROW EXECUTE FUNCTION leadflow_rag_review.enqueue_crm_run();

CREATE FUNCTION leadflow_rag_review.claim_crm_sync(p_category integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE j leadflow_rag_review.crm_sync%ROWTYPE; r leadflow_rag_review.runs%ROWTYPE; t uuid;
BEGIN
 IF p_category IS NULL OR p_category<=0 THEN RAISE EXCEPTION 'INVALID_CRM_CATEGORY'; END IF;
 UPDATE leadflow_rag_review.crm_sync SET status='blocked',claim_token=NULL,claim_version=NULL,locked_until=NULL,last_error='CRM_UNCERTAIN',updated_at=clock_timestamp()
 WHERE status='syncing' AND locked_until<=clock_timestamp();
 -- Only the newest version is copied; never claim an already blocked ambiguous write.
 SELECT * INTO j FROM leadflow_rag_review.crm_sync
 WHERE status='pending' AND (category_id IS NULL OR category_id=p_category)
 ORDER BY updated_at,run_id LIMIT 1 FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO r FROM leadflow_rag_review.runs WHERE id=j.run_id;
 IF NOT FOUND OR r.snapshot->>'mode' IS DISTINCT FROM 'synthetic-lead-v1' THEN RAISE EXCEPTION 'INVALID_CRM_RUN'; END IF;
 t:=gen_random_uuid();
 UPDATE leadflow_rag_review.crm_sync SET category_id=p_category,status='syncing',claim_token=t,claim_version=r.version,
 locked_until=clock_timestamp()+interval '5 minutes',updated_at=clock_timestamp()
 WHERE run_id=j.run_id;
 RETURN jsonb_build_object('id',r.id,'token',t,'version',r.version,'deal_id',j.deal_id::text,'category_id',p_category,
 'decision',r.decision,'message',r.snapshot->>'message','classification',r.snapshot->'classification','rag_status',r.snapshot->'rag'->>'status',
 'draft',r.draft,'evidence',r.snapshot->'rag'->'evidence');
END $$;

CREATE FUNCTION leadflow_rag_review.finish_crm_sync(p_id uuid,p_token uuid,p_version integer,p_deal bigint,p_error text DEFAULT NULL) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE j leadflow_rag_review.crm_sync%ROWTYPE; v_current integer;
BEGIN
 -- Lock run before job, matching the version update trigger's lock order.
 SELECT version INTO v_current FROM leadflow_rag_review.runs WHERE id=p_id FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT * INTO j FROM leadflow_rag_review.crm_sync WHERE run_id=p_id FOR UPDATE;
 IF NOT FOUND OR j.status<>'syncing' OR j.claim_token IS DISTINCT FROM p_token OR j.claim_version IS DISTINCT FROM p_version OR j.locked_until<=clock_timestamp() THEN RETURN false; END IF;
 IF p_error IS NOT NULL THEN
   IF p_error NOT IN ('CRM_UNCERTAIN','CRM_CONFLICT','CRM_UNAVAILABLE') THEN RETURN false; END IF;
   UPDATE leadflow_rag_review.crm_sync SET status='blocked',last_error=p_error,claim_token=NULL,claim_version=NULL,locked_until=NULL,updated_at=clock_timestamp() WHERE run_id=p_id;
 ELSE
   IF p_deal IS NULL OR p_deal<=0 OR (j.deal_id IS NOT NULL AND j.deal_id<>p_deal) THEN RETURN false; END IF;
   UPDATE leadflow_rag_review.crm_sync SET deal_id=p_deal,synced_version=p_version,status=CASE WHEN v_current=p_version THEN 'synced' ELSE 'pending' END,
   last_error=NULL,claim_token=NULL,claim_version=NULL,locked_until=NULL,updated_at=clock_timestamp() WHERE run_id=p_id;
 END IF;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION leadflow_rag_review.enqueue_crm_run(),leadflow_rag_review.claim_crm_sync(integer),leadflow_rag_review.finish_crm_sync(uuid,uuid,integer,bigint,text) FROM PUBLIC,anon,authenticated,service_role,ai_leadflow_api,ai_leadflow_worker,ai_leadflow_rag_bot;
GRANT EXECUTE ON FUNCTION leadflow_rag_review.claim_crm_sync(integer),leadflow_rag_review.finish_crm_sync(uuid,uuid,integer,bigint,text) TO ai_leadflow_rag_bot;
