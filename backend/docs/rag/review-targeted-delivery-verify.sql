BEGIN;
DO $$
DECLARE a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); owner_id uuid:=gen_random_uuid(); snap jsonb; claimed jsonb;
BEGIN
 snap:=jsonb_build_object('mode','synthetic-lead-v1','run_id',a,'scenario','crm','auto_send',false,'requires_review',true,'decision','pending','delivery','preview_only','draft_response','Fixture','message','Synthetic question','classification',jsonb_build_object('category','crm','score',60,'priority','medium'),'rag',jsonb_build_object('status','supported','evidence','[]'::jsonb));
 PERFORM leadflow_rag_review.save_run(owner_id,snap);
 PERFORM leadflow_rag_review.save_run(owner_id,snap||jsonb_build_object('run_id',b));
 PERFORM leadflow_rag_review.queue_notification(owner_id,a);
 IF leadflow_rag_review.claim_notification_for_run(b) IS NOT NULL THEN RAISE EXCEPTION 'Unqueued run claimed'; END IF;
 PERFORM leadflow_rag_review.queue_notification(owner_id,b);
 claimed:=leadflow_rag_review.claim_notification_for_run(b);
 IF claimed->>'id' IS DISTINCT FROM b::text THEN RAISE EXCEPTION 'Wrong run'; END IF;
 IF leadflow_rag_review.claim_notification_for_run(b) IS NOT NULL THEN RAISE EXCEPTION 'Duplicate claim'; END IF;
 IF (SELECT delivery FROM leadflow_rag_review.runs WHERE id=a)<>'queued' THEN RAISE EXCEPTION 'Other queue changed'; END IF;
 IF NOT leadflow_rag_review.finish_notification(b,(claimed->>'token')::uuid,42) THEN RAISE EXCEPTION 'Finish'; END IF;
 IF leadflow_rag_review.claim_notification_for_run(b) IS NOT NULL THEN RAISE EXCEPTION 'Duplicate send'; END IF;
 claimed:=leadflow_rag_review.claim_notification_for_run(a);
 UPDATE leadflow_rag_review.runs SET delivery_started_at=clock_timestamp()-interval '6 minutes' WHERE id=a;
 claimed:=leadflow_rag_review.claim_notification_for_run(a);
 IF claimed IS NOT NULL OR (SELECT delivery FROM leadflow_rag_review.runs WHERE id=a)<>'uncertain' THEN RAISE EXCEPTION 'Uncertain delivery retried'; END IF;
 IF has_function_privilege('ai_leadflow_api','leadflow_rag_review.claim_notification_for_run(uuid)','EXECUTE') OR has_function_privilege('authenticated','leadflow_rag_review.claim_notification_for_run(uuid)','EXECUTE') OR NOT has_function_privilege('ai_leadflow_rag_bot','leadflow_rag_review.claim_notification_for_run(uuid)','EXECUTE') THEN RAISE EXCEPTION 'ACL'; END IF;
END $$;
ROLLBACK;
SELECT 'PASS' AS targeted_delivery;