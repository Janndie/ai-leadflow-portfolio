BEGIN;
DO $$
DECLARE
  v_id uuid := pg_catalog.gen_random_uuid();
  v_unapproved uuid := pg_catalog.gen_random_uuid();
  v_job uuid := pg_catalog.gen_random_uuid();
  v_actor uuid := pg_catalog.gen_random_uuid();
  v_vector jsonb;
  v_before jsonb;
  v_hybrid_before jsonb;
  v_claim record;
BEGIN
  IF EXISTS (SELECT 1 FROM leadflow_knowledge.ingestion_jobs WHERE status IN ('pending','processing','retry')) THEN
    RAISE EXCEPTION 'Active jobs exist; test refused';
  END IF;
  SELECT pg_catalog.jsonb_agg(CASE WHEN n=1 THEN 1 ELSE 0 END ORDER BY n)
    INTO v_vector FROM pg_catalog.generate_series(1,768) AS s(n);
  SELECT pg_catalog.jsonb_agg(to_jsonb(s) ORDER BY s.ordinality) INTO v_before
    FROM leadflow_knowledge.search_demo_knowledge(v_vector,10,-1) WITH ORDINALITY AS s;
  SELECT pg_catalog.jsonb_agg(to_jsonb(s) ORDER BY s.ordinality) INTO v_hybrid_before
    FROM leadflow_knowledge.hybrid_demo_search('уникальный синтетический маркер теста',v_vector,10,-1) WITH ORDINALITY AS s;
  IF pg_catalog.jsonb_array_length(v_before) IS DISTINCT FROM 10 THEN RAISE EXCEPTION 'Unexpected corpus size'; END IF;
  PERFORM leadflow_knowledge.create_document(v_unapproved,'Unapproved test','Synthetic test','test');
  IF EXISTS (SELECT 1 FROM leadflow_knowledge.claim_next_ingestion_job()) THEN RAISE EXCEPTION 'Unapproved job was claimed'; END IF;
  IF NOT EXISTS (SELECT 1 FROM leadflow_knowledge.ingestion_jobs WHERE document_id=v_unapproved AND status='cancelled' AND last_error_code='INDEX_APPROVAL_REQUIRED') THEN
    RAISE EXCEPTION 'Missing approval rejection';
  END IF;
  PERFORM leadflow_knowledge.create_admin_draft(v_id,'Synthetic isolation test','уникальный синтетический маркер теста','test');
  IF leadflow_knowledge.queue_admin_ingestion(v_id,1,v_job,v_actor,true)->>'outcome' IS DISTINCT FROM 'queued' THEN RAISE EXCEPTION 'Queue failed'; END IF;
  SELECT * INTO v_claim FROM leadflow_knowledge.claim_next_ingestion_job();
  IF v_claim.job_id IS DISTINCT FROM v_job THEN RAISE EXCEPTION 'Approved claim failed'; END IF;
  IF leadflow_knowledge.complete_ingestion_job(v_job,v_claim.claim_token,'gemini-embedding-001',
    pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('content','уникальный синтетический маркер теста','embedding',v_vector))) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Completion failed';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM leadflow_knowledge.search_knowledge(v_vector,10,0.99999) WHERE document_id=v_id) THEN RAISE EXCEPTION 'General retrieval failed'; END IF;
  IF (SELECT pg_catalog.jsonb_agg(to_jsonb(s) ORDER BY s.ordinality) FROM leadflow_knowledge.search_demo_knowledge(v_vector,10,-1) WITH ORDINALITY AS s) IS DISTINCT FROM v_before THEN RAISE EXCEPTION 'Semantic ranking changed'; END IF;
  IF (SELECT pg_catalog.jsonb_agg(to_jsonb(s) ORDER BY s.ordinality) FROM leadflow_knowledge.hybrid_demo_search('уникальный синтетический маркер теста',v_vector,10,-1) WITH ORDINALITY AS s) IS DISTINCT FROM v_hybrid_before THEN RAISE EXCEPTION 'Hybrid ranking changed'; END IF;
  IF NOT pg_catalog.has_function_privilege('ai_leadflow_worker','leadflow_knowledge.hybrid_demo_search(text,jsonb,integer,double precision)','EXECUTE') OR EXISTS (
    SELECT 1 FROM pg_catalog.unnest(ARRAY['anon','authenticated','service_role','ai_leadflow_api']) AS r(role_name)
    WHERE pg_catalog.has_function_privilege(r.role_name,'leadflow_knowledge.hybrid_demo_search(text,jsonb,integer,double precision)','EXECUTE')
    OR pg_catalog.has_function_privilege(r.role_name,'leadflow_knowledge.search_demo_knowledge(jsonb,integer,double precision)','EXECUTE')
  ) THEN RAISE EXCEPTION 'Unexpected ACL'; END IF;
END;
$$;
ROLLBACK;
SELECT 'PASS' AS demo_isolation, 'PASS' AS approval_at_claim,
  (SELECT count(*) FROM leadflow_knowledge.documents WHERE status='ready') AS ready_documents,
  (SELECT count(*) FROM leadflow_knowledge.ingestion_jobs WHERE status IN ('pending','processing','retry')) AS active_jobs;
