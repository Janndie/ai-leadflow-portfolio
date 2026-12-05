-- Database-only tests; no Gemini or external API calls.
BEGIN;
DO $$
DECLARE
  v_id uuid := pg_catalog.gen_random_uuid();
  v_other uuid := pg_catalog.gen_random_uuid();
  v_request uuid := pg_catalog.gen_random_uuid();
  v_retry uuid := pg_catalog.gen_random_uuid();
  v_actor uuid := pg_catalog.gen_random_uuid();
  v_result jsonb;
BEGIN
  IF NOT pg_catalog.has_function_privilege('ai_leadflow_api','leadflow_knowledge.queue_admin_ingestion(uuid,integer,uuid,uuid,boolean)','EXECUTE') THEN
    RAISE EXCEPTION 'Missing API grant';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.unnest(ARRAY['anon','authenticated','service_role','ai_leadflow_worker']) AS r(role_name)
    WHERE pg_catalog.has_function_privilege(r.role_name,'leadflow_knowledge.queue_admin_ingestion(uuid,integer,uuid,uuid,boolean)','EXECUTE')
  ) THEN RAISE EXCEPTION 'Unexpected queue grant'; END IF;
  IF pg_catalog.has_function_privilege('ai_leadflow_api','leadflow_knowledge.create_document(uuid,text,text,text)','EXECUTE') THEN
    RAISE EXCEPTION 'Legacy bypass still available';
  END IF;

  PERFORM leadflow_knowledge.create_admin_draft(v_id,'Synthetic indexing test','Synthetic content','test');
  PERFORM leadflow_knowledge.create_admin_draft(v_other,'Other synthetic document','Other synthetic content','test');

  v_result := leadflow_knowledge.queue_admin_ingestion(v_id,1,v_request,v_actor,false);
  IF v_result->>'outcome' IS DISTINCT FROM 'approval_required' THEN RAISE EXCEPTION 'Approval test failed'; END IF;
  v_result := leadflow_knowledge.queue_admin_ingestion(v_id,1,v_request,v_actor,NULL);
  IF v_result->>'outcome' IS DISTINCT FROM 'approval_required' THEN RAISE EXCEPTION 'NULL approval test failed'; END IF;
  IF EXISTS (SELECT 1 FROM leadflow_knowledge.ingestion_jobs WHERE document_id=v_id) THEN RAISE EXCEPTION 'Unapproved job created'; END IF;

  v_result := leadflow_knowledge.queue_admin_ingestion(v_id,2,v_request,v_actor,true);
  IF v_result->>'outcome' IS DISTINCT FROM 'version_conflict' THEN RAISE EXCEPTION 'Version protection failed'; END IF;
  v_result := leadflow_knowledge.queue_admin_ingestion('a1000000-0000-4000-8000-000000000002',1,v_request,v_actor,true);
  IF v_result->>'outcome' IS DISTINCT FROM 'protected' THEN RAISE EXCEPTION 'Fixture protection failed'; END IF;

  v_result := leadflow_knowledge.queue_admin_ingestion(v_id,1,v_request,v_actor,true);
  IF v_result->>'outcome' IS DISTINCT FROM 'queued' OR v_result->>'job_status' IS DISTINCT FROM 'pending' THEN RAISE EXCEPTION 'Queue failed'; END IF;
  IF NOT EXISTS (SELECT 1 FROM leadflow_knowledge.documents WHERE id=v_id AND status='draft'
    AND metadata->'index_approval'->>'version'='1'
    AND metadata->'index_approval'->>'job_id'=v_request::text
    AND metadata->'index_approval'->>'actor'=v_actor::text
    AND metadata->'index_approval'->>'synthetic_only'='true') THEN RAISE EXCEPTION 'Approval record missing'; END IF;

  v_result := leadflow_knowledge.queue_admin_ingestion(v_id,1,v_request,v_actor,true);
  IF v_result->>'outcome' IS DISTINCT FROM 'already_queued' THEN RAISE EXCEPTION 'Replay failed'; END IF;
  v_result := leadflow_knowledge.queue_admin_ingestion(v_other,1,v_request,v_actor,true);
  IF v_result->>'outcome' IS DISTINCT FROM 'request_conflict' THEN RAISE EXCEPTION 'Request collision failed'; END IF;
  v_result := leadflow_knowledge.queue_admin_ingestion(v_id,1,v_retry,v_actor,true);
  IF v_result->>'outcome' IS DISTINCT FROM 'busy' THEN RAISE EXCEPTION 'Active job protection failed'; END IF;
  v_result := leadflow_knowledge.change_admin_draft(v_id,1,'edit','New','New content','test');
  IF v_result->>'outcome' IS DISTINCT FROM 'busy' THEN RAISE EXCEPTION 'Active document edit protection failed'; END IF;
  IF (SELECT count(*) FROM leadflow_knowledge.ingestion_jobs WHERE document_id=v_id)<>1 THEN RAISE EXCEPTION 'Duplicate job'; END IF;

  -- Simulate a terminal failure entirely inside the rolled-back transaction.
  UPDATE leadflow_knowledge.ingestion_jobs SET status='failed', completed_at=pg_catalog.clock_timestamp() WHERE id=v_request;
  UPDATE leadflow_knowledge.documents SET status='failed' WHERE id=v_id;
  v_result := leadflow_knowledge.queue_admin_ingestion(v_id,1,v_retry,v_actor,true);
  IF v_result->>'outcome' IS DISTINCT FROM 'queued' THEN RAISE EXCEPTION 'Requeue after failure failed'; END IF;
  IF (SELECT count(*) FROM leadflow_knowledge.ingestion_jobs WHERE document_id=v_id AND status='pending')<>1 THEN RAISE EXCEPTION 'Retry count mismatch'; END IF;
  UPDATE leadflow_knowledge.ingestion_jobs SET status='completed', completed_at=pg_catalog.clock_timestamp() WHERE id=v_retry;
  UPDATE leadflow_knowledge.documents SET status='ready' WHERE id=v_id;
  v_result := leadflow_knowledge.change_admin_draft(v_id,1,'edit','Updated','Updated synthetic content','test');
  IF v_result->>'status' IS DISTINCT FROM 'draft' OR v_result->>'version' IS DISTINCT FROM '2' THEN RAISE EXCEPTION 'Edit after indexing failed'; END IF;
  v_result := leadflow_knowledge.queue_admin_ingestion(v_id,1,pg_catalog.gen_random_uuid(),v_actor,true);
  IF v_result->>'outcome' IS DISTINCT FROM 'version_conflict' THEN RAISE EXCEPTION 'Stale approval failed'; END IF;
  v_result := leadflow_knowledge.queue_admin_ingestion(v_id,2,pg_catalog.gen_random_uuid(),v_actor,true);
  IF v_result->>'outcome' IS DISTINCT FROM 'queued' THEN RAISE EXCEPTION 'New version queue failed'; END IF;
  v_result := leadflow_knowledge.change_admin_draft(v_other,1,'archive');
  IF v_result->>'status' IS DISTINCT FROM 'archived' THEN RAISE EXCEPTION 'Archive fixture failed'; END IF;
  v_result := leadflow_knowledge.queue_admin_ingestion(v_other,2,pg_catalog.gen_random_uuid(),v_actor,true);
  IF v_result->>'outcome' IS DISTINCT FROM 'archived' THEN RAISE EXCEPTION 'Archived queue failed'; END IF;
END;
$$;
ROLLBACK;

SELECT 'PASS' AS indexing_lifecycle,
 (SELECT count(*) FROM leadflow_knowledge.documents WHERE status='ready') AS ready_documents,
 (SELECT count(*) FROM leadflow_knowledge.ingestion_jobs WHERE status IN ('pending','processing','retry')) AS active_jobs;
