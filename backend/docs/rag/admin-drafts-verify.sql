-- Run after admin-drafts.sql. All fixture changes are rolled back.
BEGIN;
DO $$
DECLARE
  v_id uuid := pg_catalog.gen_random_uuid();
  v_result jsonb;
BEGIN
  IF NOT pg_catalog.has_function_privilege('ai_leadflow_api','leadflow_knowledge.create_admin_draft(uuid,text,text,text)','EXECUTE')
    OR NOT pg_catalog.has_function_privilege('ai_leadflow_api','leadflow_knowledge.change_admin_draft(uuid,integer,text,text,text,text)','EXECUTE') THEN
    RAISE EXCEPTION 'Missing API grants';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.unnest(ARRAY['anon','authenticated','service_role','ai_leadflow_worker']) AS r(role_name)
    WHERE pg_catalog.has_function_privilege(r.role_name,'leadflow_knowledge.create_admin_draft(uuid,text,text,text)','EXECUTE')
       OR pg_catalog.has_function_privilege(r.role_name,'leadflow_knowledge.change_admin_draft(uuid,integer,text,text,text,text)','EXECUTE')
  ) THEN RAISE EXCEPTION 'Unexpected function grant'; END IF;

  v_result := leadflow_knowledge.create_admin_draft(v_id,'Synthetic draft','Synthetic content','test');
  IF v_result->>'outcome' IS DISTINCT FROM 'created' THEN RAISE EXCEPTION 'Create failed'; END IF;
  v_result := leadflow_knowledge.create_admin_draft(v_id,'Synthetic draft','Synthetic content','test');
  IF v_result->>'outcome' IS DISTINCT FROM 'already_created' THEN RAISE EXCEPTION 'Idempotency failed'; END IF;
  v_result := leadflow_knowledge.create_admin_draft(v_id,'Different title','Synthetic content','test');
  IF v_result->>'outcome' IS DISTINCT FROM 'conflict' THEN RAISE EXCEPTION 'Create conflict failed'; END IF;

  v_result := leadflow_knowledge.change_admin_draft(v_id,1,'edit','Updated draft','Updated synthetic content','test');
  IF v_result->>'outcome' IS DISTINCT FROM 'updated' OR v_result->>'version' IS DISTINCT FROM '2'
    OR v_result->>'status' IS DISTINCT FROM 'draft' THEN RAISE EXCEPTION 'Edit failed'; END IF;
  v_result := leadflow_knowledge.change_admin_draft(v_id,1,'archive');
  IF v_result->>'outcome' IS DISTINCT FROM 'version_conflict' THEN RAISE EXCEPTION 'Version protection failed'; END IF;
  IF EXISTS (SELECT 1 FROM leadflow_knowledge.ingestion_jobs j WHERE j.document_id=v_id) THEN RAISE EXCEPTION 'Unexpected ingestion job'; END IF;

  v_result := leadflow_knowledge.change_admin_draft('a1000000-0000-4000-8000-000000000002',1,'archive');
  IF v_result->>'outcome' IS DISTINCT FROM 'protected' THEN RAISE EXCEPTION 'Frozen corpus protection failed'; END IF;

  v_result := leadflow_knowledge.change_admin_draft(v_id,2,'archive');
  IF v_result->>'outcome' IS DISTINCT FROM 'updated' OR v_result->>'version' IS DISTINCT FROM '3'
    OR v_result->>'status' IS DISTINCT FROM 'archived' THEN RAISE EXCEPTION 'Archive failed'; END IF;
  v_result := leadflow_knowledge.change_admin_draft(v_id,3,'edit','No','No','test');
  IF v_result->>'outcome' IS DISTINCT FROM 'archived' THEN RAISE EXCEPTION 'Archive protection failed'; END IF;
  IF EXISTS (SELECT 1 FROM leadflow_knowledge.ingestion_jobs j WHERE j.document_id=v_id) THEN RAISE EXCEPTION 'Unexpected ingestion job'; END IF;
END;
$$;
ROLLBACK;

SELECT 'PASS' AS draft_lifecycle,
       (SELECT count(*) FROM leadflow_knowledge.documents WHERE status='ready') AS ready_documents;
