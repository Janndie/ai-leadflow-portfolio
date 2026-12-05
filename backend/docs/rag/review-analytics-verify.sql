BEGIN;
DO $$
DECLARE a uuid; d jsonb; e jsonb;
BEGIN
 SELECT actor INTO a FROM leadflow_rag_review.runs ORDER BY created_at DESC LIMIT 1;
 IF a IS NULL THEN RAISE EXCEPTION 'No fixture'; END IF;
 d:=leadflow_rag_review.admin_analytics(a,30);
 IF (d->>'total')::int<1 OR jsonb_array_length(d->'recent')>20 THEN RAISE EXCEPTION 'Invalid aggregate'; END IF;
 IF (d->'rag'->>'supported')::int+(d->'rag'->>'insufficient')::int+(d->'rag'->>'unavailable')::int<>(d->>'total')::int THEN RAISE EXCEPTION 'Counts'; END IF;
 e:=leadflow_rag_review.admin_analytics(gen_random_uuid(),30);
 IF e->>'total'<>'0' OR e->'recent'<>'[]'::jsonb OR e->'timing'->'avg_ms'<>'null'::jsonb THEN RAISE EXCEPTION 'Owner isolation'; END IF;
 IF leadflow_rag_review.admin_analytics(a,999) IS NOT NULL OR leadflow_rag_review.admin_analytics(NULL,30) IS NOT NULL THEN RAISE EXCEPTION 'Bad range'; END IF;
 IF has_function_privilege('authenticated','leadflow_rag_review.admin_analytics(uuid,integer)','EXECUTE') OR has_function_privilege('anon','leadflow_rag_review.admin_analytics(uuid,integer)','EXECUTE') OR has_function_privilege('ai_leadflow_rag_bot','leadflow_rag_review.admin_analytics(uuid,integer)','EXECUTE') OR NOT has_function_privilege('ai_leadflow_api','leadflow_rag_review.admin_analytics(uuid,integer)','EXECUTE') THEN RAISE EXCEPTION 'ACL'; END IF;
END $$;
ROLLBACK;
SELECT 'PASS' AS analytics_verification;