BEGIN;
DO $$
DECLARE v jsonb:='{"queries":24,"positive_queries":16,"negative_queries":8,"hit_rate_at_3":0.75,"recall_at_5":0.8,"mrr_at_5":0.7,"rejection_rate":0.5,"mean_search_latency_ms":123,"unwanted":"fixture"}'::jsonb; d jsonb;
BEGIN
 IF leadflow_knowledge.record_retrieval_benchmark(v||'{"recall_at_5":2}'::jsonb,v) THEN RAISE EXCEPTION 'Invalid metric accepted'; END IF;
 IF NOT leadflow_knowledge.record_retrieval_benchmark(v,v) THEN RAISE EXCEPTION 'Valid fixture rejected'; END IF;
 d:=leadflow_rag_review.admin_analytics(gen_random_uuid(),30)->'benchmark';
 IF d->>'queries' IS DISTINCT FROM '24' OR (d->>'threshold')::numeric IS DISTINCT FROM 0.60
 OR (d->'hybrid'->>'recall_at_5')::numeric IS DISTINCT FROM 0.8 OR d->'hybrid'?'unwanted' THEN RAISE EXCEPTION 'Bad report'; END IF;
 IF has_function_privilege('ai_leadflow_api','leadflow_knowledge.record_retrieval_benchmark(jsonb,jsonb)','EXECUTE') OR has_function_privilege('authenticated','leadflow_knowledge.record_retrieval_benchmark(jsonb,jsonb)','EXECUTE') OR has_function_privilege('ai_leadflow_rag_bot','leadflow_knowledge.record_retrieval_benchmark(jsonb,jsonb)','EXECUTE') OR NOT has_function_privilege('ai_leadflow_worker','leadflow_knowledge.record_retrieval_benchmark(jsonb,jsonb)','EXECUTE') THEN RAISE EXCEPTION 'ACL'; END IF;
 IF has_table_privilege('ai_leadflow_worker','leadflow_knowledge.retrieval_benchmark','INSERT') OR has_table_privilege('authenticated','leadflow_knowledge.retrieval_benchmark','SELECT') THEN RAISE EXCEPTION 'Table ACL'; END IF;
END $$;
ROLLBACK;
SELECT 'PASS' AS retrieval_benchmark_verification;
