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
 'draft',r.draft,'evidence',r.snapshot->'rag'->'evidence','crm',leadflow_rag_review.crm_run_summary(r.id));
END $function$;

CREATE OR REPLACE FUNCTION leadflow_rag_review.claim_notification_for_run(p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
 'draft',r.draft,'evidence',r.snapshot->'rag'->'evidence','crm',leadflow_rag_review.crm_run_summary(r.id));
END $function$;

CREATE OR REPLACE FUNCTION leadflow_rag_review.get_run(p_actor uuid, p_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 SELECT jsonb_build_object('id',r.id,'snapshot',r.snapshot,'draft',r.draft,'version',r.version,
 'decision',r.decision,'delivery',CASE WHEN r.delivery='sending' AND r.delivery_started_at<clock_timestamp()-interval '5 minutes' THEN 'uncertain' ELSE r.delivery END,
 'updated_at',r.updated_at,'crm',leadflow_rag_review.crm_run_summary(r.id))
 FROM leadflow_rag_review.runs r WHERE r.id=p_id AND r.actor=p_actor
$function$;

CREATE OR REPLACE FUNCTION leadflow_rag_review.manager_card(p_chat bigint, p_user bigint, p_message_id bigint, p_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 SELECT jsonb_build_object('id',r.id,'chat_id',r.telegram_chat_id::text,'message_id',r.telegram_message_id::text,
 'version',r.version,'decision',r.decision,'message',r.snapshot->>'message','classification',r.snapshot->'classification',
 'rag_status',r.snapshot->'rag'->>'status','draft',r.draft,'evidence',r.snapshot->'rag'->'evidence','crm',leadflow_rag_review.crm_run_summary(r.id))
 FROM leadflow_rag_review.runs r JOIN leadflow_rag_review.manager_config c ON c.chat_id=p_chat AND c.user_id=p_user
 WHERE r.id=p_id AND r.delivery='sent' AND r.telegram_chat_id=p_chat AND r.telegram_message_id=p_message_id
$function$;
