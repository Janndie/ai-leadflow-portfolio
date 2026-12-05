ALTER TABLE leadflow_rag_review.runs ADD COLUMN telegram_chat_id bigint CHECK(telegram_chat_id>0);
CREATE OR REPLACE FUNCTION leadflow_rag_review.claim_notification()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
 UPDATE leadflow_rag_review.runs SET delivery='sending',telegram_chat_id=c.chat_id,delivery_token=v_token,delivery_started_at=clock_timestamp(),updated_at=clock_timestamp() WHERE id=r.id;
 RETURN jsonb_build_object('id',r.id,'token',v_token,'chat_id',c.chat_id::text,'version',r.version,
 'message',r.snapshot->>'message','classification',r.snapshot->'classification','rag_status',r.snapshot->'rag'->>'status',
 'draft',r.draft,'evidence',r.snapshot->'rag'->'evidence');
END $function$;
CREATE OR REPLACE FUNCTION leadflow_rag_review.manager_action(p_chat bigint, p_user bigint, p_message_id bigint, p_event text, p_id uuid, p_version integer, p_action text, p_draft text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
 IF NOT FOUND OR r.delivery<>'sent' OR r.telegram_chat_id IS DISTINCT FROM p_chat OR r.telegram_message_id IS DISTINCT FROM p_message_id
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
END $function$;
CREATE OR REPLACE FUNCTION leadflow_rag_review.save_run(p_actor uuid, p_snapshot jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE v_id uuid; v_draft text;
BEGIN
  IF p_actor IS NULL OR p_snapshot->>'mode' IS DISTINCT FROM 'synthetic-lead-v1'
     OR p_snapshot->'auto_send' IS DISTINCT FROM 'false'::jsonb
     OR p_snapshot->'requires_review' IS DISTINCT FROM 'true'::jsonb
     OR p_snapshot->>'scenario' IS NULL OR p_snapshot->>'scenario' NOT IN ('consultation','crm','unknown')
     OR p_snapshot->>'decision' IS DISTINCT FROM 'pending'
     OR p_snapshot->>'delivery' IS DISTINCT FROM 'preview_only' THEN RAISE EXCEPTION 'INVALID_TEST_RUN'; END IF;
  v_id:=(p_snapshot->>'run_id')::uuid;
  v_draft:=p_snapshot->>'draft_response';
  INSERT INTO leadflow_rag_review.runs(id,actor,snapshot,draft) VALUES(v_id,p_actor,p_snapshot,v_draft)
  ON CONFLICT(id) DO NOTHING;
  IF NOT EXISTS(SELECT 1 FROM leadflow_rag_review.runs r WHERE r.id=v_id AND r.actor=p_actor AND r.snapshot=p_snapshot)
    THEN RAISE EXCEPTION 'TEST_RUN_CONFLICT'; END IF;
  RETURN jsonb_build_object('id',v_id,'saved',true);
END $function$;
CREATE FUNCTION leadflow_rag_review.manager_card(p_chat bigint,p_user bigint,p_message_id bigint,p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT jsonb_build_object('id',r.id,'chat_id',r.telegram_chat_id::text,'message_id',r.telegram_message_id::text,
 'version',r.version,'decision',r.decision,'message',r.snapshot->>'message','classification',r.snapshot->'classification',
 'rag_status',r.snapshot->'rag'->>'status','draft',r.draft,'evidence',r.snapshot->'rag'->'evidence')
 FROM leadflow_rag_review.runs r JOIN leadflow_rag_review.manager_config c ON c.chat_id=p_chat AND c.user_id=p_user
 WHERE r.id=p_id AND r.delivery='sent' AND r.telegram_chat_id=p_chat AND r.telegram_message_id=p_message_id
$$;
REVOKE ALL ON FUNCTION leadflow_rag_review.manager_card(bigint,bigint,bigint,uuid) FROM PUBLIC,anon,authenticated,service_role,ai_leadflow_api,ai_leadflow_worker,ai_leadflow_rag_bot;
GRANT EXECUTE ON FUNCTION leadflow_rag_review.manager_card(bigint,bigint,bigint,uuid) TO ai_leadflow_rag_bot;
