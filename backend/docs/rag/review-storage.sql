-- Separate synthetic review storage. No foreign keys to real leads or CRM.
CREATE SCHEMA IF NOT EXISTS leadflow_rag_review;
REVOKE ALL ON SCHEMA leadflow_rag_review FROM PUBLIC, anon, authenticated, service_role, ai_leadflow_api, ai_leadflow_worker;
DO $$ BEGIN
  IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='ai_leadflow_rag_bot') THEN
    CREATE ROLE ai_leadflow_rag_bot NOLOGIN NOINHERIT NOBYPASSRLS;
  END IF;
END $$;
GRANT USAGE ON SCHEMA leadflow_rag_review TO ai_leadflow_api,ai_leadflow_rag_bot;
CREATE TABLE leadflow_rag_review.runs(
  id uuid PRIMARY KEY,
  actor uuid NOT NULL,
  snapshot jsonb NOT NULL CHECK(jsonb_typeof(snapshot)='object' AND pg_column_size(snapshot)<=131072),
  draft text NOT NULL CHECK(length(draft) BETWEEN 1 AND 10100),
  version integer NOT NULL DEFAULT 1 CHECK(version>0),
  decision text NOT NULL DEFAULT 'pending' CHECK(decision IN ('pending','approved','rejected')),
  delivery text NOT NULL DEFAULT 'not_requested' CHECK(delivery IN ('not_requested','queued','sending','sent','uncertain')),
  telegram_message_id bigint CHECK(telegram_message_id>0),
  delivery_token uuid,
  delivery_started_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((delivery='sending')=(delivery_token IS NOT NULL))
);
CREATE TABLE leadflow_rag_review.manager_config(
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  chat_id bigint NOT NULL CHECK(chat_id>0),
  user_id bigint NOT NULL CHECK(user_id>0)
);
CREATE TABLE leadflow_rag_review.actions(
  event_id text PRIMARY KEY CHECK(length(event_id) BETWEEN 1 AND 128),
  run_id uuid NOT NULL REFERENCES leadflow_rag_review.runs(id),
  expected_version integer NOT NULL,
  action text NOT NULL CHECK(action IN ('approve','reject','edit')),
  edited_draft text,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE leadflow_rag_review.runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE leadflow_rag_review.manager_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE leadflow_rag_review.actions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA leadflow_rag_review FROM PUBLIC,anon,authenticated,service_role,ai_leadflow_api,ai_leadflow_worker,ai_leadflow_rag_bot;
CREATE INDEX rag_review_queue_idx ON leadflow_rag_review.runs(created_at,id) WHERE delivery='queued';

CREATE FUNCTION leadflow_rag_review.save_run(p_actor uuid,p_snapshot jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_id uuid; v_draft text;
BEGIN
  IF p_actor IS NULL OR p_snapshot->>'mode' IS DISTINCT FROM 'synthetic-lead-v1'
     OR p_snapshot->'auto_send' IS DISTINCT FROM 'false'::jsonb
     OR p_snapshot->'requires_review' IS DISTINCT FROM 'true'::jsonb
     OR p_snapshot->>'scenario' NOT IN ('consultation','crm','unknown')
     OR p_snapshot->>'decision' IS DISTINCT FROM 'pending'
     OR p_snapshot->>'delivery' IS DISTINCT FROM 'preview_only' THEN RAISE EXCEPTION 'INVALID_TEST_RUN'; END IF;
  v_id:=(p_snapshot->>'run_id')::uuid;
  v_draft:=p_snapshot->>'draft_response';
  INSERT INTO leadflow_rag_review.runs(id,actor,snapshot,draft) VALUES(v_id,p_actor,p_snapshot,v_draft)
  ON CONFLICT(id) DO NOTHING;
  IF NOT EXISTS(SELECT 1 FROM leadflow_rag_review.runs r WHERE r.id=v_id AND r.actor=p_actor AND r.snapshot=p_snapshot)
    THEN RAISE EXCEPTION 'TEST_RUN_CONFLICT'; END IF;
  RETURN jsonb_build_object('id',v_id,'saved',true);
END $$;

CREATE FUNCTION leadflow_rag_review.get_run(p_actor uuid,p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT jsonb_build_object('id',r.id,'snapshot',r.snapshot,'draft',r.draft,'version',r.version,
 'decision',r.decision,'delivery',CASE WHEN r.delivery='sending' AND r.delivery_started_at<clock_timestamp()-interval '5 minutes' THEN 'uncertain' ELSE r.delivery END,
 'updated_at',r.updated_at)
 FROM leadflow_rag_review.runs r WHERE r.id=p_id AND r.actor=p_actor
$$;

CREATE FUNCTION leadflow_rag_review.queue_notification(p_actor uuid,p_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE r leadflow_rag_review.runs%ROWTYPE;
BEGIN
 SELECT * INTO r FROM leadflow_rag_review.runs WHERE id=p_id AND actor=p_actor FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('outcome','not_found'); END IF;
 IF NOT EXISTS(SELECT 1 FROM leadflow_rag_review.manager_config) THEN RETURN jsonb_build_object('outcome','not_configured'); END IF;
 IF r.decision<>'pending' THEN RETURN jsonb_build_object('outcome','decided'); END IF;
 IF r.delivery='not_requested' THEN
   UPDATE leadflow_rag_review.runs SET delivery='queued',updated_at=clock_timestamp() WHERE id=p_id;
 END IF;
 RETURN jsonb_build_object('outcome','accepted','id',p_id);
END $$;

CREATE FUNCTION leadflow_rag_review.claim_notification() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE r leadflow_rag_review.runs%ROWTYPE; c leadflow_rag_review.manager_config%ROWTYPE; v_token uuid;
BEGIN
 SELECT * INTO c FROM leadflow_rag_review.manager_config WHERE singleton;
 IF NOT FOUND THEN RETURN NULL; END IF;
 -- Never blindly retry a send with an ambiguous remote outcome.
 UPDATE leadflow_rag_review.runs SET delivery='uncertain',delivery_token=NULL,updated_at=clock_timestamp()
 WHERE delivery='sending' AND delivery_started_at<clock_timestamp()-interval '5 minutes';
 SELECT * INTO r FROM leadflow_rag_review.runs WHERE delivery='queued' AND decision='pending'
 ORDER BY created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL; END IF;
 v_token:=gen_random_uuid();
 UPDATE leadflow_rag_review.runs SET delivery='sending',delivery_token=v_token,delivery_started_at=clock_timestamp(),updated_at=clock_timestamp() WHERE id=r.id;
 RETURN jsonb_build_object('id',r.id,'token',v_token,'chat_id',c.chat_id::text,'version',r.version,
 'message',r.snapshot->>'message','classification',r.snapshot->'classification','rag_status',r.snapshot->'rag'->>'status',
 'draft',r.draft,'evidence',r.snapshot->'rag'->'evidence');
END $$;

CREATE FUNCTION leadflow_rag_review.finish_notification(p_id uuid,p_token uuid,p_message_id bigint) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF p_message_id IS NULL OR p_message_id<=0 THEN RETURN false; END IF;
 UPDATE leadflow_rag_review.runs SET delivery='sent',telegram_message_id=p_message_id,delivery_token=NULL,updated_at=clock_timestamp()
 WHERE id=p_id AND delivery='sending' AND delivery_token=p_token;
 RETURN FOUND;
END $$;

CREATE FUNCTION leadflow_rag_review.manager_action(p_chat bigint,p_user bigint,p_message_id bigint,p_event text,p_id uuid,p_version integer,p_action text,p_draft text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE r leadflow_rag_review.runs%ROWTYPE; a leadflow_rag_review.actions%ROWTYPE; v_result jsonb;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM leadflow_rag_review.manager_config c WHERE c.chat_id=p_chat AND c.user_id=p_user)
 THEN RETURN jsonb_build_object('outcome','forbidden'); END IF;
 IF p_event IS NULL OR length(p_event) NOT BETWEEN 1 AND 128 OR p_id IS NULL OR p_version IS NULL OR p_version<1
 OR p_action IS NULL OR p_action NOT IN ('approve','reject','edit')
 OR (p_action='edit' AND (p_draft IS NULL OR length(trim(p_draft)) NOT BETWEEN 1 AND 3000))
 OR (p_action<>'edit' AND p_draft IS NOT NULL)
 THEN RETURN jsonb_build_object('outcome','invalid'); END IF;
 SELECT * INTO r FROM leadflow_rag_review.runs WHERE id=p_id FOR UPDATE;
 IF NOT FOUND OR r.delivery<>'sent' OR r.telegram_message_id IS DISTINCT FROM p_message_id
 THEN RETURN jsonb_build_object('outcome','not_found'); END IF;
 SELECT * INTO a FROM leadflow_rag_review.actions WHERE event_id=p_event;
 IF FOUND THEN
   IF a.run_id=p_id AND a.expected_version=p_version AND a.action=p_action AND a.edited_draft IS NOT DISTINCT FROM p_draft THEN RETURN a.result; END IF;
   RETURN jsonb_build_object('outcome','conflict');
 END IF;
 IF r.decision<>'pending' THEN RETURN jsonb_build_object('outcome','decided'); END IF;
 IF r.version<>p_version THEN RETURN jsonb_build_object('outcome','version_conflict'); END IF;
 IF p_action='approve' AND (r.snapshot->'classification' IS NULL OR r.snapshot->'classification'='null'::jsonb OR r.snapshot->'rag'->>'status'='unavailable')
 THEN RETURN jsonb_build_object('outcome','review_unavailable'); END IF;
 v_result:=jsonb_build_object('outcome','accepted','id',p_id,'version',r.version+1,
 'decision',CASE p_action WHEN 'approve' THEN 'approved' WHEN 'reject' THEN 'rejected' ELSE 'pending' END);
 INSERT INTO leadflow_rag_review.actions(event_id,run_id,expected_version,action,edited_draft,result)
 VALUES(p_event,p_id,p_version,p_action,p_draft,v_result) ON CONFLICT DO NOTHING;
 IF NOT FOUND THEN RETURN jsonb_build_object('outcome','conflict'); END IF;
 UPDATE leadflow_rag_review.runs SET version=version+1,decision=v_result->>'decision',
 draft=CASE WHEN p_action='edit' THEN trim(p_draft) ELSE draft END,updated_at=clock_timestamp() WHERE id=p_id;
 RETURN v_result;
END $$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA leadflow_rag_review FROM PUBLIC,anon,authenticated,service_role,ai_leadflow_api,ai_leadflow_worker,ai_leadflow_rag_bot;
GRANT EXECUTE ON FUNCTION leadflow_rag_review.save_run(uuid,jsonb),leadflow_rag_review.get_run(uuid,uuid),leadflow_rag_review.queue_notification(uuid,uuid) TO ai_leadflow_api;
GRANT EXECUTE ON FUNCTION leadflow_rag_review.claim_notification(),leadflow_rag_review.finish_notification(uuid,uuid,bigint),leadflow_rag_review.manager_action(bigint,bigint,bigint,text,uuid,integer,text,text) TO ai_leadflow_rag_bot;
