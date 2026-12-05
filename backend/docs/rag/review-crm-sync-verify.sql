BEGIN;
DO $$
DECLARE v_id uuid:=gen_random_uuid(); v_actor uuid:=gen_random_uuid(); j jsonb; v_token uuid; v_chat bigint; v_user bigint; v_snap jsonb; v_cat integer:=999999;
BEGIN
 -- Do not consume any existing real test queue while verifying.
 IF EXISTS(SELECT 1 FROM leadflow_rag_review.crm_sync WHERE status IN ('pending','syncing')) THEN RAISE EXCEPTION 'Existing CRM jobs; fixture requires idle queue'; END IF;
 SELECT chat_id,user_id INTO v_chat,v_user FROM leadflow_rag_review.manager_config LIMIT 1;
 v_snap:=jsonb_build_object('mode','synthetic-lead-v1','run_id',v_id,'scenario','crm','auto_send',false,'requires_review',true,'decision','pending','delivery','preview_only','draft_response','Original synthetic answer','message','Synthetic question','classification',jsonb_build_object('category','crm','score',60,'priority','medium'),'rag',jsonb_build_object('status','supported','evidence','[]'::jsonb));
 PERFORM leadflow_rag_review.save_run(v_actor,v_snap);
 j:=leadflow_rag_review.claim_crm_sync_v2('fixture.bitrix24.ru',v_cat);
 IF j->>'id' IS DISTINCT FROM v_id::text OR j->>'version' IS DISTINCT FROM '1' THEN RAISE EXCEPTION 'Claim failed'; END IF;
 v_token:=(j->>'token')::uuid;
 IF leadflow_rag_review.claim_crm_sync_v2('fixture.bitrix24.ru',v_cat) IS NOT NULL THEN RAISE EXCEPTION 'Duplicate claim'; END IF;
 IF leadflow_rag_review.finish_crm_sync(v_id,gen_random_uuid(),1,987654,NULL) THEN RAISE EXCEPTION 'Bad token'; END IF;
 UPDATE leadflow_rag_review.runs SET delivery='sent',telegram_chat_id=v_chat,telegram_message_id=900000 WHERE id=v_id;
 j:=leadflow_rag_review.manager_action(v_chat,v_user,900000,'crm-test-'||v_id::text,v_id,1,'edit','Updated synthetic answer');
 IF j->>'version' IS DISTINCT FROM '2' THEN RAISE EXCEPTION 'Edit failed'; END IF;
 IF NOT leadflow_rag_review.finish_crm_sync(v_id,v_token,1,987654,NULL) THEN RAISE EXCEPTION 'Finish old version failed'; END IF;
 IF (SELECT status FROM leadflow_rag_review.crm_sync WHERE run_id=v_id) IS DISTINCT FROM 'pending' THEN RAISE EXCEPTION 'New revision lost'; END IF;
 IF leadflow_rag_review.claim_crm_sync_v2('other.bitrix24.ru',v_cat) IS NOT NULL OR leadflow_rag_review.claim_crm_sync_v2('fixture.bitrix24.ru',v_cat+1) IS NOT NULL THEN RAISE EXCEPTION 'Target isolation'; END IF;
 j:=leadflow_rag_review.claim_crm_sync_v2('fixture.bitrix24.ru',v_cat);
 IF j->>'deal_id' IS DISTINCT FROM '987654' OR j->>'draft' IS DISTINCT FROM 'Updated synthetic answer' OR j->>'version' IS DISTINCT FROM '2' THEN RAISE EXCEPTION 'Revision snapshot failed'; END IF;
 IF NOT leadflow_rag_review.finish_crm_sync(v_id,(j->>'token')::uuid,2,987654,NULL) THEN RAISE EXCEPTION 'Finish update'; END IF;
 IF (SELECT status FROM leadflow_rag_review.crm_sync WHERE run_id=v_id) IS DISTINCT FROM 'synced' THEN RAISE EXCEPTION 'Not synced'; END IF;
 j:=leadflow_rag_review.manager_action(v_chat,v_user,900000,'crm-approve-'||v_id::text,v_id,2,'approve',NULL);
 IF j->>'version' IS DISTINCT FROM '3' THEN RAISE EXCEPTION 'Approve failed'; END IF;
 j:=leadflow_rag_review.claim_crm_sync_v2('fixture.bitrix24.ru',v_cat);
 IF j->>'decision' IS DISTINCT FROM 'approved' THEN RAISE EXCEPTION 'Decision not synced'; END IF;
 IF NOT leadflow_rag_review.finish_crm_sync(v_id,(j->>'token')::uuid,3,NULL,'CRM_UNCERTAIN') THEN RAISE EXCEPTION 'Block failed'; END IF;
 IF leadflow_rag_review.claim_crm_sync_v2('fixture.bitrix24.ru',v_cat) IS NOT NULL THEN RAISE EXCEPTION 'Ambiguous write retried'; END IF;
 IF has_table_privilege('ai_leadflow_rag_bot','leadflow_rag_review.crm_sync','SELECT') OR has_function_privilege('authenticated','leadflow_rag_review.claim_crm_sync_v2(text,integer)','EXECUTE') OR has_function_privilege('ai_leadflow_api','leadflow_rag_review.finish_crm_sync(uuid,uuid,integer,bigint,text)','EXECUTE') THEN RAISE EXCEPTION 'ACL'; END IF;
END $$;
ROLLBACK;
SELECT 'PASS' AS crm_versioned_sync;
