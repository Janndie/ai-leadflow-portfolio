CREATE FUNCTION leadflow_rag_review.claim_notification_for_run(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE r leadflow_rag_review.runs%ROWTYPE; c leadflow_rag_review.manager_config%ROWTYPE; v_token uuid;
BEGIN
 IF p_id IS NULL THEN RETURN NULL; END IF;
 SELECT * INTO c FROM leadflow_rag_review.manager_config WHERE singleton;
 IF NOT FOUND THEN RETURN NULL; END IF;
 UPDATE leadflow_rag_review.runs SET delivery='uncertain',delivery_token=NULL,updated_at=clock_timestamp()
 WHERE id=p_id AND delivery='sending' AND delivery_started_at<clock_timestamp()-interval '5 minutes';
 SELECT * INTO r FROM leadflow_rag_review.runs WHERE id=p_id AND delivery='queued' AND decision='pending' FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL; END IF;
 v_token:=gen_random_uuid();
 UPDATE leadflow_rag_review.runs SET delivery='sending',telegram_chat_id=c.chat_id,delivery_token=v_token,delivery_started_at=clock_timestamp(),updated_at=clock_timestamp() WHERE id=r.id;
 RETURN jsonb_build_object('id',r.id,'token',v_token,'chat_id',c.chat_id::text,'version',r.version,
 'message',r.snapshot->>'message','classification',r.snapshot->'classification','rag_status',r.snapshot->'rag'->>'status',
 'draft',r.draft,'evidence',r.snapshot->'rag'->'evidence');
END $$;
REVOKE ALL ON FUNCTION leadflow_rag_review.claim_notification_for_run(uuid) FROM PUBLIC,anon,authenticated,service_role,ai_leadflow_api,ai_leadflow_worker,ai_leadflow_rag_bot;
GRANT EXECUTE ON FUNCTION leadflow_rag_review.claim_notification_for_run(uuid) TO ai_leadflow_rag_bot;
