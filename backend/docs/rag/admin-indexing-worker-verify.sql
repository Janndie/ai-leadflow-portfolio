-- Exercise the real queue/worker SQL functions without external API calls.
BEGIN;
DO $$
DECLARE
  v_id uuid := pg_catalog.gen_random_uuid();
  v_job uuid := pg_catalog.gen_random_uuid();
  v_retry uuid := pg_catalog.gen_random_uuid();
  v_actor uuid := pg_catalog.gen_random_uuid();
  v_claim record;
  v_result jsonb;
  v_vector jsonb;
BEGIN
  IF EXISTS (SELECT 1 FROM leadflow_knowledge.ingestion_jobs WHERE status IN ('pending','processing','retry')) THEN
    RAISE EXCEPTION 'Active jobs exist; isolated smoke test refused';
  END IF;
  PERFORM leadflow_knowledge.create_admin_draft(v_id,'Synthetic worker smoke','Synthetic test passage','test');
  v_result := leadflow_knowledge.queue_admin_ingestion(v_id,1,v_job,v_actor,true);
  IF v_result->>'outcome' IS DISTINCT FROM 'queued' THEN RAISE EXCEPTION 'Queue failed'; END IF;
  SELECT * INTO v_claim FROM leadflow_knowledge.claim_next_ingestion_job();
  IF v_claim.job_id IS DISTINCT FROM v_job OR v_claim.document_id IS DISTINCT FROM v_id OR v_claim.attempt IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'Claim failed';
  END IF;
  IF leadflow_knowledge.fail_ingestion_job(v_job,v_claim.claim_token,'INVALID_DOCUMENT') IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Failure transition failed';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM leadflow_knowledge.documents WHERE id=v_id AND status='failed') THEN
    RAISE EXCEPTION 'Terminal state missing';
  END IF;
  v_result := leadflow_knowledge.queue_admin_ingestion(v_id,1,v_retry,v_actor,true);
  IF v_result->>'outcome' IS DISTINCT FROM 'queued' THEN RAISE EXCEPTION 'Requeue failed'; END IF;
  SELECT * INTO v_claim FROM leadflow_knowledge.claim_next_ingestion_job();
  IF v_claim.job_id IS DISTINCT FROM v_retry OR v_claim.attempt IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'Retry claim failed'; END IF;
  SELECT pg_catalog.jsonb_agg(CASE WHEN n=1 THEN 1 ELSE 0 END ORDER BY n)
    INTO v_vector FROM pg_catalog.generate_series(1,768) AS s(n);
  IF leadflow_knowledge.complete_ingestion_job(v_retry,v_claim.claim_token,'gemini-embedding-001',
    pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('content','Synthetic test passage','embedding',v_vector))) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Completion failed';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM leadflow_knowledge.documents WHERE id=v_id AND status='ready') THEN RAISE EXCEPTION 'Ready state missing'; END IF;
  IF NOT EXISTS (SELECT 1 FROM leadflow_knowledge.search_knowledge(v_vector,10,0.99999) WHERE document_id=v_id) THEN RAISE EXCEPTION 'Indexed result missing'; END IF;
  v_result := leadflow_knowledge.change_admin_draft(v_id,1,'edit','Updated','Updated synthetic passage','test');
  IF v_result->>'version' IS DISTINCT FROM '2' OR v_result->>'status' IS DISTINCT FROM 'draft' THEN RAISE EXCEPTION 'Edit failed'; END IF;
  IF EXISTS (SELECT 1 FROM leadflow_knowledge.search_knowledge(v_vector,10,0.99999) WHERE document_id=v_id) THEN RAISE EXCEPTION 'Stale content leaked into search'; END IF;
END;
$$;
ROLLBACK;

SELECT 'PASS' AS worker_sql_lifecycle,
 (SELECT count(*) FROM leadflow_knowledge.documents WHERE status='ready') AS ready_documents,
 (SELECT count(*) FROM leadflow_knowledge.ingestion_jobs WHERE status IN ('pending','processing','retry')) AS active_jobs;
