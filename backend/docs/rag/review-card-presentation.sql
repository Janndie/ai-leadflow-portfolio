CREATE OR REPLACE FUNCTION leadflow_rag_review.manager_card(p_chat bigint, p_user bigint, p_message_id bigint, p_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 SELECT jsonb_build_object('id',r.id,'chat_id',r.telegram_chat_id::text,'message_id',r.telegram_message_id::text,
 'version',r.version,'decision',r.decision,'draft_edited',r.draft IS DISTINCT FROM (r.snapshot->>'draft_response'),'message',r.snapshot->>'message','classification',r.snapshot->'classification',
 'rag_status',r.snapshot->'rag'->>'status','draft',r.draft,'evidence',r.snapshot->'rag'->'evidence','crm',leadflow_rag_review.crm_run_summary(r.id))
 FROM leadflow_rag_review.runs r JOIN leadflow_rag_review.manager_config c ON c.chat_id=p_chat AND c.user_id=p_user
 WHERE r.id=p_id AND r.delivery='sent' AND r.telegram_chat_id=p_chat AND r.telegram_message_id=p_message_id
$function$;
