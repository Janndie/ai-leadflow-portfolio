BEGIN;
DO $$
DECLARE a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); rid uuid:=gen_random_uuid(); snap jsonb; d jsonb;
BEGIN
 snap:=jsonb_build_object('mode','synthetic-lead-v1','run_id',rid,'scenario','crm','auto_send',false,'requires_review',true,'decision','pending','delivery','preview_only','draft_response','Fixture','message','Synthetic question','classification',jsonb_build_object('category','crm','score',60,'priority','medium'),'total_ms',1500,'rag',jsonb_build_object('status','supported','evidence','[]'::jsonb),'observability',jsonb_build_object('version',1,'attempts','[
 {"stage":"classification","model":"gemini-3.5-flash-lite","status":200,"outcome":"http_ok","latency_ms":250,"prompt_tokens":80,"output_tokens":20,"thinking_tokens":40,"total_tokens":140},
 {"stage":"embedding","model":"gemini-embedding-001","status":200,"outcome":"http_ok","latency_ms":120,"prompt_tokens":10,"output_tokens":null,"thinking_tokens":null,"total_tokens":10},
 {"stage":"grounding","model":"gemini-3.5-flash-lite","status":503,"outcome":"http_error","latency_ms":30,"total_tokens":null},
 {"stage":"grounding","model":"gemini-3.5-flash-lite","status":429,"outcome":"http_error","latency_ms":50,"total_tokens":null}
 ]'::jsonb));
 PERFORM leadflow_rag_review.save_run(a,snap);
 d:=leadflow_rag_review.admin_analytics(a,30);
 IF d->>'total' IS DISTINCT FROM '1' OR d->'observability'->>'requests' IS DISTINCT FROM '4'
 OR d->'observability'->>'retries' IS DISTINCT FROM '1' OR d->'observability'->>'errors' IS DISTINCT FROM '2'
 OR d->'observability'->>'quota_errors' IS DISTINCT FROM '1' OR d->'observability'->>'measured' IS DISTINCT FROM '2'
 OR d->'observability'->>'prompt_tokens' IS DISTINCT FROM '90' OR d->'observability'->>'total_tokens' IS DISTINCT FROM '150'
 OR d->'daily'->0->>'requests' IS DISTINCT FROM '4' THEN RAISE EXCEPTION 'Invalid telemetry %',d; END IF;
 d:=leadflow_rag_review.admin_analytics(b,30);
 IF d->'observability'->>'requests' IS DISTINCT FROM '0' OR d->'observability'->'total_tokens' IS DISTINCT FROM 'null'::jsonb
 OR d->'daily' IS DISTINCT FROM '[]'::jsonb THEN RAISE EXCEPTION 'Isolation or missing data'; END IF;
 IF has_function_privilege('authenticated','leadflow_rag_review.admin_analytics(uuid,integer)','EXECUTE') OR has_function_privilege('ai_leadflow_rag_bot','leadflow_rag_review.admin_analytics(uuid,integer)','EXECUTE') THEN RAISE EXCEPTION 'ACL'; END IF;
END $$;
ROLLBACK;
SELECT 'PASS' AS observability_verification;
