BEGIN;
DO $$
DECLARE v_id uuid:=gen_random_uuid(); v_actor uuid:=gen_random_uuid(); v_chat bigint; v_user bigint; v_snapshot jsonb; v_session uuid; v_result jsonb; v_row jsonb; v_second uuid;
BEGIN
 SELECT chat_id,user_id INTO v_chat,v_user FROM leadflow_rag_review.manager_config LIMIT 1;
 IF v_chat IS NULL THEN RAISE EXCEPTION 'No manager configured'; END IF;
 IF EXISTS(SELECT 1 FROM leadflow_rag_review.edit_sessions WHERE state IN ('awaiting','preview')) THEN RAISE EXCEPTION 'Active editing session'; END IF;
 v_snapshot:=jsonb_build_object('mode','synthetic-lead-v1','run_id',v_id,'scenario','crm','auto_send',false,'requires_review',true,'decision','pending','delivery','preview_only','draft_response','Original fixture','message','Synthetic question','classification',jsonb_build_object('category','crm','score',60,'priority','medium'),'rag',jsonb_build_object('status','supported','evidence','[]'::jsonb));
 PERFORM leadflow_rag_review.save_run(v_actor,v_snapshot);
 UPDATE leadflow_rag_review.runs SET delivery='sent',telegram_chat_id=v_chat,telegram_message_id=900000 WHERE id=v_id;
 IF leadflow_rag_review.edit_session_event(v_chat,v_user+1,900000,9000000000,v_id,1,'start',NULL)->>'outcome'<>'forbidden' THEN RAISE EXCEPTION 'ACL failed'; END IF;
 v_result:=leadflow_rag_review.edit_session_event(v_chat,v_user,900000,9000000000,v_id,1,'start',NULL);
 IF v_result->>'outcome'<>'started' THEN RAISE EXCEPTION 'Start failed: %',v_result; END IF;
 v_session:=(v_result->>'session_id')::uuid;
 IF leadflow_rag_review.edit_session_event(v_chat,v_user,900000,9000000000,v_id,1,'start',NULL)->>'outcome'<>'already_active' THEN RAISE EXCEPTION 'Duplicate start'; END IF;
 IF NOT leadflow_rag_review.bind_edit_prompt(v_chat,v_user,v_session,900001) THEN RAISE EXCEPTION 'Prompt binding'; END IF;
 IF leadflow_rag_review.edit_session_event(v_chat,v_user,900002,9000000001,NULL,NULL,'text','test@example.invalid')->>'outcome'<>'invalid_text' THEN RAISE EXCEPTION 'Data screen'; END IF;
 IF leadflow_rag_review.edit_session_event(v_chat,v_user,900003,9000000002,NULL,NULL,'text','Edited fixture 1')->>'outcome'<>'preview' THEN RAISE EXCEPTION 'Preview failed'; END IF;
 IF leadflow_rag_review.get_run(v_actor,v_id)->>'draft'<>'Original fixture' THEN RAISE EXCEPTION 'Premature write'; END IF;
 IF leadflow_rag_review.edit_session_event(v_chat,v_user,900005,9000000003,v_session,2,'save',NULL)->>'outcome'<>'version_conflict' THEN RAISE EXCEPTION 'Prompt mismatch'; END IF;
 IF leadflow_rag_review.edit_session_event(v_chat,v_user,900001,9000000004,v_session,2,'cancel',NULL)->>'outcome'<>'cancelled' THEN RAISE EXCEPTION 'Cancel failed'; END IF;
 IF leadflow_rag_review.get_run(v_actor,v_id)->>'draft'<>'Original fixture' THEN RAISE EXCEPTION 'Cancel changed draft'; END IF;
 v_result:=leadflow_rag_review.edit_session_event(v_chat,v_user,900000,9000000005,v_id,1,'start',NULL);
 v_session:=(v_result->>'session_id')::uuid;
 IF NOT leadflow_rag_review.bind_edit_prompt(v_chat,v_user,v_session,900006) THEN RAISE EXCEPTION 'Second prompt'; END IF;
 PERFORM leadflow_rag_review.edit_session_event(v_chat,v_user,900007,9000000006,NULL,NULL,'text','Edited fixture 2');
 v_result:=leadflow_rag_review.edit_session_event(v_chat,v_user,900006,9000000007,v_session,2,'save',NULL);
 IF v_result->>'outcome'<>'saved' OR v_result->>'decision'<>'pending' OR v_result->>'version'<>'2' THEN RAISE EXCEPTION 'Save failed: %',v_result; END IF;
 IF leadflow_rag_review.edit_session_event(v_chat,v_user,900006,9000000007,v_session,2,'save',NULL)->>'outcome'<>'closed' THEN RAISE EXCEPTION 'Replay failed'; END IF;
 v_result:=leadflow_rag_review.edit_session_event(v_chat,v_user,900000,9000000008,v_id,2,'start',NULL);
 v_session:=(v_result->>'session_id')::uuid;
 PERFORM leadflow_rag_review.bind_edit_prompt(v_chat,v_user,v_session,900008);
 UPDATE leadflow_rag_review.edit_sessions SET expires_at=clock_timestamp()-interval '1 second' WHERE id=v_session;
 IF leadflow_rag_review.edit_session_event(v_chat,v_user,900009,9000000009,NULL,NULL,'text','Late fixture')->>'outcome'<>'expired' THEN RAISE EXCEPTION 'Expiry failed'; END IF;
 v_result:=leadflow_rag_review.edit_session_event(v_chat,v_user,900000,9000000010,v_id,2,'start',NULL);
 v_session:=(v_result->>'session_id')::uuid;
 PERFORM leadflow_rag_review.bind_edit_prompt(v_chat,v_user,v_session,900010);
 PERFORM leadflow_rag_review.edit_session_event(v_chat,v_user,900011,9000000011,NULL,NULL,'text','Approved fixture');
 v_result:=leadflow_rag_review.edit_session_event(v_chat,v_user,900010,9000000012,v_session,2,'save_approve',NULL);
 v_row:=leadflow_rag_review.get_run(v_actor,v_id);
 IF v_result->>'outcome'<>'saved' OR v_row->>'decision'<>'approved' OR v_row->>'version'<>'4' OR v_row->>'draft'<>'Approved fixture' THEN RAISE EXCEPTION 'Atomic approval failed: %',v_result; END IF;
 IF has_table_privilege('ai_leadflow_rag_bot','leadflow_rag_review.edit_sessions','SELECT')
 OR has_function_privilege('ai_leadflow_api','leadflow_rag_review.edit_session_event(bigint,bigint,bigint,bigint,uuid,integer,text,text)','EXECUTE')
 OR has_function_privilege('authenticated','leadflow_rag_review.edit_session_event(bigint,bigint,bigint,bigint,uuid,integer,text,text)','EXECUTE')
 THEN RAISE EXCEPTION 'ACL mismatch'; END IF;
END $$;
ROLLBACK;
SELECT 'PASS' AS edit_session_lifecycle,(SELECT count(*) FROM leadflow_rag_review.edit_sessions) AS persisted_test_sessions;
