-- One bounded, aggregate-only report from the fixed synthetic holdout corpus.
CREATE TABLE leadflow_knowledge.retrieval_benchmark (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 report jsonb NOT NULL CHECK(jsonb_typeof(report)='object' AND pg_column_size(report)<=4096),
 measured_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE leadflow_knowledge.retrieval_benchmark ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON leadflow_knowledge.retrieval_benchmark FROM PUBLIC,anon,authenticated,service_role,ai_leadflow_api,ai_leadflow_worker,ai_leadflow_rag_bot;
CREATE FUNCTION leadflow_knowledge.record_retrieval_benchmark(p_semantic jsonb,p_hybrid jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v jsonb; k text; v_items jsonb:='[]'::jsonb; n numeric;
BEGIN
 FOREACH v IN ARRAY ARRAY[p_semantic,p_hybrid] LOOP
   IF v IS NULL OR jsonb_typeof(v) IS DISTINCT FROM 'object' OR pg_column_size(v)>4096 OR v->>'queries' IS DISTINCT FROM '24'
   OR v->>'positive_queries' IS DISTINCT FROM '16' OR v->>'negative_queries' IS DISTINCT FROM '8' THEN RETURN false; END IF;
   FOREACH k IN ARRAY ARRAY['hit_rate_at_3','recall_at_5','mrr_at_5','rejection_rate','mean_search_latency_ms'] LOOP
     IF jsonb_typeof(v->k) IS DISTINCT FROM 'number' THEN RETURN false; END IF;
     n:=(v->>k)::numeric;
     IF n<0 OR n>(CASE WHEN k='mean_search_latency_ms' THEN 120000 ELSE 1 END) THEN RETURN false; END IF;
   END LOOP;
   v_items:=v_items||jsonb_build_array(jsonb_build_object('hit_rate_at_3',v->'hit_rate_at_3','recall_at_5',v->'recall_at_5','mrr_at_5',v->'mrr_at_5','rejection_rate',v->'rejection_rate','mean_search_latency_ms',v->'mean_search_latency_ms'));
 END LOOP;
 INSERT INTO leadflow_knowledge.retrieval_benchmark(singleton,report,measured_at)
 VALUES(true,jsonb_build_object('corpus','synthetic-10-documents','split','held-out-queries','model','gemini-embedding-001','threshold',0.60,'limit',5,'queries',24,'positive_queries',16,'negative_queries',8,'semantic',v_items->0,'hybrid',v_items->1),clock_timestamp())
 ON CONFLICT(singleton) DO UPDATE SET report=EXCLUDED.report,measured_at=EXCLUDED.measured_at;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION leadflow_knowledge.record_retrieval_benchmark(jsonb,jsonb) FROM PUBLIC,anon,authenticated,service_role,ai_leadflow_api,ai_leadflow_worker,ai_leadflow_rag_bot;
GRANT EXECUTE ON FUNCTION leadflow_knowledge.record_retrieval_benchmark(jsonb,jsonb) TO ai_leadflow_worker;
-- Owner-scoped, bounded aggregate metrics for synthetic runs only.
CREATE OR REPLACE FUNCTION leadflow_rag_review.admin_analytics(p_actor uuid,p_days integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE v_result jsonb;
BEGIN
 IF p_actor IS NULL OR p_days IS NULL OR p_days NOT IN (7,30,90) THEN RETURN NULL; END IF;
 WITH eligible AS MATERIALIZED (
   SELECT id,snapshot,version,decision,delivery,created_at FROM leadflow_rag_review.runs
   WHERE actor=p_actor AND created_at>=now()-make_interval(days=>p_days)
     AND snapshot->>'mode'='synthetic-lead-v1' AND snapshot->>'auto_send'='false'
   ORDER BY created_at DESC,id DESC LIMIT 1001
 ), sample AS MATERIALIZED (
   SELECT * FROM eligible ORDER BY created_at DESC,id DESC LIMIT 1000
 ), metrics AS MATERIALIZED (
   SELECT s.id,s.created_at,s.version,s.decision,
    CASE WHEN s.delivery='sending' AND r.delivery_started_at<=now()-interval '5 minutes' THEN 'uncertain' ELSE s.delivery END AS delivery,
    CASE WHEN s.snapshot->'rag'->>'status' IN ('supported','insufficient','unavailable') THEN s.snapshot->'rag'->>'status' ELSE 'unavailable' END AS rag_status,
    CASE WHEN s.snapshot->>'scenario' IN ('consultation','crm','unknown') THEN s.snapshot->>'scenario' ELSE 'unknown' END AS scenario,
    CASE WHEN s.snapshot->'classification'->>'score' ~ '^(100|[0-9]{1,2})$' THEN (s.snapshot->'classification'->>'score')::integer END AS score,
    CASE WHEN s.snapshot->>'total_ms' ~ '^[0-9]{1,8}$' THEN (s.snapshot->>'total_ms')::integer END AS total_ms,
    CASE WHEN s.snapshot->>'classification_ms' ~ '^[0-9]{1,8}$' THEN (s.snapshot->>'classification_ms')::integer END AS classification_ms,
    CASE WHEN s.snapshot->'rag'->'timing'->>'embedding_ms' ~ '^[0-9]{1,8}$' THEN (s.snapshot->'rag'->'timing'->>'embedding_ms')::integer END AS embedding_ms,
    CASE WHEN s.snapshot->'rag'->'timing'->>'search_ms' ~ '^[0-9]{1,8}$' THEN (s.snapshot->'rag'->'timing'->>'search_ms')::integer END AS search_ms,
    CASE WHEN s.snapshot->'rag'->'timing'->>'grounding_ms' ~ '^[0-9]{1,8}$' THEN (s.snapshot->'rag'->'timing'->>'grounding_ms')::integer END AS grounding_ms,
    EXISTS(SELECT 1 FROM leadflow_rag_review.actions a WHERE a.run_id=s.id AND a.action='edit' AND a.result->>'outcome'='accepted') AS edited,
    coalesce(c.status,'not_configured') AS crm_status
   FROM sample s JOIN leadflow_rag_review.runs r ON r.id=s.id LEFT JOIN leadflow_rag_review.crm_sync c ON c.run_id=s.id
 ), attempts AS MATERIALIZED (
   SELECT s.id,s.created_at,x.a->>'stage' AS stage,x.a->>'model' AS model,x.a->>'outcome' AS outcome,
    CASE WHEN x.a->>'status' ~ '^[1-5][0-9]{2}$' THEN (x.a->>'status')::int END AS http_status,
    CASE WHEN x.a->>'latency_ms' ~ '^[0-9]{1,8}$' THEN (x.a->>'latency_ms')::int END AS latency_ms,
    CASE WHEN x.a->>'prompt_tokens' ~ '^[0-9]{1,9}$' THEN (x.a->>'prompt_tokens')::bigint END AS prompt_tokens,
    CASE WHEN x.a->>'output_tokens' ~ '^[0-9]{1,9}$' THEN (x.a->>'output_tokens')::bigint END AS output_tokens,
    CASE WHEN x.a->>'thinking_tokens' ~ '^[0-9]{1,9}$' THEN (x.a->>'thinking_tokens')::bigint END AS thinking_tokens,
    CASE WHEN x.a->>'total_tokens' ~ '^[0-9]{1,9}$' THEN (x.a->>'total_tokens')::bigint END AS total_tokens
   FROM sample s CROSS JOIN LATERAL (
     SELECT a FROM jsonb_array_elements(CASE WHEN jsonb_typeof(s.snapshot->'observability'->'attempts')='array' AND s.snapshot->'observability'->>'version'='1'
     THEN s.snapshot->'observability'->'attempts' ELSE '[]'::jsonb END) WITH ORDINALITY t(a,n) WHERE n<=5
   ) x
   WHERE (x.a->>'stage',x.a->>'model') IN (('classification','gemini-3.5-flash-lite'),('grounding','gemini-3.5-flash-lite'),('embedding','gemini-embedding-001'))
     AND x.a->>'outcome' IN ('http_ok','http_error','network_error')
 ), daily AS (
   SELECT (created_at AT TIME ZONE 'UTC')::date AS day,count(*) AS runs,count(*) FILTER(WHERE rag_status='supported') AS supported,
   round(avg(total_ms))::int AS avg_ms FROM metrics GROUP BY 1
 ), daily_ai AS (
   SELECT (created_at AT TIME ZONE 'UTC')::date AS day,count(*) AS requests,sum(total_tokens) AS total_tokens FROM attempts GROUP BY 1
 ), model_stats AS (
   SELECT model,stage,count(*) AS requests,count(*) FILTER(WHERE outcome<>'http_ok') AS errors,count(*) FILTER(WHERE http_status=429) AS quota_errors,
     count(*) FILTER(WHERE total_tokens IS NOT NULL) AS measured,sum(prompt_tokens) AS prompt_tokens,sum(output_tokens) AS output_tokens,sum(thinking_tokens) AS thinking_tokens,sum(total_tokens) AS total_tokens,round(avg(latency_ms))::int AS avg_http_ms
   FROM attempts GROUP BY model,stage
 )
 SELECT jsonb_build_object(
   'days',p_days,'sample_limit',1000,
   'benchmark',(SELECT report||jsonb_build_object('measured_at',measured_at) FROM leadflow_knowledge.retrieval_benchmark WHERE singleton),
   'daily',coalesce((SELECT jsonb_agg(to_jsonb(d)||jsonb_build_object('requests',coalesce(a.requests,0),'total_tokens',a.total_tokens) ORDER BY d.day) FROM daily d LEFT JOIN daily_ai a USING(day)),'[]'::jsonb),
   'observability',(SELECT jsonb_build_object(
     'instrumented_runs',count(DISTINCT id),'requests',count(*),'errors',count(*) FILTER(WHERE outcome<>'http_ok'),
     'quota_errors',count(*) FILTER(WHERE http_status=429),'network_errors',count(*) FILTER(WHERE outcome='network_error'),
     'retries',count(*)-count(DISTINCT (id,stage)),'measured',count(*) FILTER(WHERE total_tokens IS NOT NULL),
     'prompt_tokens',sum(prompt_tokens),'output_tokens',sum(output_tokens),'thinking_tokens',sum(thinking_tokens),'total_tokens',sum(total_tokens),
     'models',coalesce((SELECT jsonb_agg(to_jsonb(m) ORDER BY m.stage,m.model) FROM model_stats m),'[]'::jsonb)
   ) FROM attempts),'truncated',(SELECT count(*)>1000 FROM eligible),'total',count(*),
   'rag',jsonb_build_object('supported',count(*) FILTER(WHERE rag_status='supported'),'insufficient',count(*) FILTER(WHERE rag_status='insufficient'),'unavailable',count(*) FILTER(WHERE rag_status='unavailable')),
   'decisions',jsonb_build_object('pending',count(*) FILTER(WHERE decision='pending'),'approved',count(*) FILTER(WHERE decision='approved'),'rejected',count(*) FILTER(WHERE decision='rejected'),'edited',count(*) FILTER(WHERE edited)),
   'telegram',jsonb_build_object('sent',count(*) FILTER(WHERE delivery='sent'),'waiting',count(*) FILTER(WHERE delivery IN ('queued','sending')),'uncertain',count(*) FILTER(WHERE delivery='uncertain'),'not_requested',count(*) FILTER(WHERE delivery='not_requested')),
   'crm',jsonb_build_object('synced',count(*) FILTER(WHERE crm_status='synced'),'waiting',count(*) FILTER(WHERE crm_status IN ('pending','syncing')),'blocked',count(*) FILTER(WHERE crm_status='blocked'),'not_configured',count(*) FILTER(WHERE crm_status='not_configured')),
   'timing',jsonb_build_object('measured',count(total_ms),'avg_ms',round(avg(total_ms))::integer,'p95_ms',round((percentile_cont(0.95) WITHIN GROUP(ORDER BY total_ms))::numeric)::integer,'classification_ms',round(avg(classification_ms))::integer,'embedding_ms',round(avg(embedding_ms))::integer,'search_ms',round(avg(search_ms))::integer,'grounding_ms',round(avg(grounding_ms))::integer),
   'classification',jsonb_build_object('measured',count(score),'avg_score',round(avg(score))::integer),
   'recent',coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.created_at DESC,x.id DESC) FROM (SELECT id,created_at,version,decision,delivery,rag_status,scenario,score,total_ms,edited,crm_status FROM metrics ORDER BY created_at DESC,id DESC LIMIT 20) x),'[]'::jsonb)
 ) INTO v_result FROM metrics;
 RETURN v_result;
END $$;
REVOKE ALL ON FUNCTION leadflow_rag_review.admin_analytics(uuid,integer) FROM PUBLIC,anon,authenticated,service_role,ai_leadflow_api,ai_leadflow_worker,ai_leadflow_rag_bot;
GRANT EXECUTE ON FUNCTION leadflow_rag_review.admin_analytics(uuid,integer) TO ai_leadflow_api;
