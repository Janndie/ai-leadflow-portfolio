BEGIN;
DO $$
DECLARE v_id uuid:=gen_random_uuid(); v_actor uuid:=gen_random_uuid(); v_other uuid:=gen_random_uuid(); v_snapshot jsonb; v_claim jsonb; v_action jsonb; v_saved jsonb;
BEGIN
  IF EXISTS(SELECT 1 FROM leadflow_rag_review.manager_config) OR EXISTS(SELECT 1 FROM leadflow_rag_review.runs) THEN RAISE EXCEPTION 'Test requires unused review schema'; END IF;
  v_snapshot:=jsonb_build_object('mode','synthetic-lead-v1','run_id',v_id,'scenario','crm','auto_send',false,'requires_review',true,'decision','pending','delivery','preview_only','draft_response','Synthetic original','message','Synthetic fixture','classification',jsonb_build_object('category','crm','score',60,'priority','medium'),'rag',jsonb_build_object('status','supported','evidence','[]'::jsonb));
  PERFORM leadflow_rag_review.save_run(v_actor,v_snapshot);
  PERFORM leadflow_rag_review.save_run(v_actor,v_snapshot);
  IF leadflow_rag_review.get_run(v_other,v_id) IS NOT NULL THEN RAISE EXCEPTION 'Actor isolation'; END IF;
  IF leadflow_rag_review.queue_notification(v_actor,v_id)->>'outcome'<>'not_configured' THEN RAISE EXCEPTION 'Missing configuration guard'; END IF;
  INSERT INTO leadflow_rag_review.manager_config(chat_id,user_id) VALUES(123456,123456);
  IF leadflow_rag_review.queue_notification(v_actor,v_id)->>'outcome'<>'accepted' THEN RAISE EXCEPTION 'Queue failed'; END IF;
  PERFORM leadflow_rag_review.queue_notification(v_actor,v_id);
  v_claim:=leadflow_rag_review.claim_notification();
  IF v_claim->>'id' IS DISTINCT FROM v_id::text OR leadflow_rag_review.claim_notification() IS NOT NULL THEN RAISE EXCEPTION 'Claim failed'; END IF;
  IF leadflow_rag_review.finish_notification(v_id,gen_random_uuid(),42) THEN RAISE EXCEPTION 'Wrong claim token'; END IF;
  IF NOT leadflow_rag_review.finish_notification(v_id,(v_claim->>'token')::uuid,42) THEN RAISE EXCEPTION 'Finish failed'; END IF;
  IF leadflow_rag_review.manager_action(123456,999999,42,'wrong-user',v_id,1,'approve',NULL)->>'outcome'<>'forbidden' THEN RAISE EXCEPTION 'Manager ACL'; END IF;
  IF leadflow_rag_review.manager_action(123456,123456,99,'wrong-message',v_id,1,'approve',NULL)->>'outcome'<>'not_found' THEN RAISE EXCEPTION 'Message binding'; END IF;
  v_action:=leadflow_rag_review.manager_action(123456,123456,42,'edit-test',v_id,1,'edit','Synthetic edited');
  IF v_action->>'version'<>'2' OR v_action->>'decision'<>'pending' THEN RAISE EXCEPTION 'Edit failed'; END IF;
  IF leadflow_rag_review.manager_action(123456,123456,42,'edit-test',v_id,1,'edit','Synthetic edited') IS DISTINCT FROM v_action THEN RAISE EXCEPTION 'Replay failed'; END IF;
  IF leadflow_rag_review.manager_action(123456,123456,42,'stale-test',v_id,1,'approve',NULL)->>'outcome'<>'version_conflict' THEN RAISE EXCEPTION 'Stale decision accepted'; END IF;
  IF leadflow_rag_review.manager_action(123456,123456,42,'approve-test',v_id,2,'approve',NULL)->>'decision'<>'approved' THEN RAISE EXCEPTION 'Approval failed'; END IF;
  IF leadflow_rag_review.manager_action(123456,123456,42,'reject-test',v_id,3,'reject',NULL)->>'outcome'<>'decided' THEN RAISE EXCEPTION 'Final decision changed'; END IF;
  v_saved:=leadflow_rag_review.get_run(v_actor,v_id);
  IF v_saved->>'draft'<>'Synthetic edited' OR v_saved->>'decision'<>'approved' OR v_saved->>'delivery'<>'sent' THEN RAISE EXCEPTION 'Persistence failed'; END IF;
  IF has_table_privilege('ai_leadflow_api','leadflow_rag_review.runs','SELECT') OR has_table_privilege('ai_leadflow_rag_bot','leadflow_rag_review.runs','SELECT')
    OR has_function_privilege('ai_leadflow_api','leadflow_rag_review.claim_notification()','EXECUTE')
    OR has_function_privilege('ai_leadflow_rag_bot','leadflow_rag_review.save_run(uuid,jsonb)','EXECUTE')
    OR has_function_privilege('authenticated','leadflow_rag_review.get_run(uuid,uuid)','EXECUTE') THEN RAISE EXCEPTION 'ACL mismatch'; END IF;
END $$;
ROLLBACK;
SELECT 'PASS' AS review_lifecycle,(SELECT count(*) FROM leadflow_rag_review.runs) AS persisted_test_rows;
