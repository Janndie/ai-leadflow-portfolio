-- Owner-scoped, bounded aggregate metrics for synthetic runs only.
CREATE FUNCTION leadflow_rag_review.admin_analytics(p_actor uuid,p_days integer) RETURNS jsonb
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
 )
 SELECT jsonb_build_object(
   'days',p_days,'sample_limit',1000,'truncated',(SELECT count(*)>1000 FROM eligible),'total',count(*),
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
