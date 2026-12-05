-- Explicit approval of a synthetic document version for external embedding.
-- The API authenticates administrators before calling this private RPC.
CREATE OR REPLACE FUNCTION leadflow_knowledge.queue_admin_ingestion(
  p_id uuid, p_expected_version integer, p_request_id uuid,
  p_admin_id uuid, p_synthetic_approved boolean
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  d leadflow_knowledge.documents%ROWTYPE;
  j leadflow_knowledge.ingestion_jobs%ROWTYPE;
BEGIN
  IF p_id IS NULL OR p_request_id IS NULL OR p_admin_id IS NULL
     OR p_expected_version IS NULL OR p_expected_version < 1 THEN
    RAISE EXCEPTION 'INVALID_INDEX_REQUEST' USING ERRCODE='22023';
  END IF;
  IF p_synthetic_approved IS DISTINCT FROM true THEN
    RETURN pg_catalog.jsonb_build_object('outcome','approval_required');
  END IF;

  SELECT x.* INTO d FROM leadflow_knowledge.documents AS x WHERE x.id=p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN pg_catalog.jsonb_build_object('outcome','not_found'); END IF;
  IF p_id::text LIKE 'a1000000-0000-4000-8000-%'
     OR d.metadata->>'admin_managed' IS DISTINCT FROM 'true' THEN
    RETURN pg_catalog.jsonb_build_object('outcome','protected');
  END IF;
  IF d.version<>p_expected_version THEN
    RETURN pg_catalog.jsonb_build_object('outcome','version_conflict','version',d.version);
  END IF;
  IF d.status='archived' THEN RETURN pg_catalog.jsonb_build_object('outcome','archived'); END IF;

  -- Same request ID is a replay, not an instruction to create another job.
  SELECT x.* INTO j FROM leadflow_knowledge.ingestion_jobs AS x WHERE x.id=p_request_id;
  IF FOUND THEN
    IF j.document_id=p_id AND j.document_version=p_expected_version THEN
      RETURN pg_catalog.jsonb_build_object('outcome','already_queued','id',p_id,
        'version',d.version,'job_id',j.id,'job_status',j.status);
    END IF;
    RETURN pg_catalog.jsonb_build_object('outcome','request_conflict');
  END IF;

  -- Workers lock job then document. Never acquire a job row lock here.
  IF d.status='processing' OR EXISTS (
    SELECT 1 FROM leadflow_knowledge.ingestion_jobs AS x
    WHERE x.document_id=p_id AND x.status IN ('pending','processing','retry')
  ) THEN RETURN pg_catalog.jsonb_build_object('outcome','busy'); END IF;
  IF d.status NOT IN ('draft','failed','ready') THEN
    RETURN pg_catalog.jsonb_build_object('outcome','invalid_state');
  END IF;

  INSERT INTO leadflow_knowledge.ingestion_jobs (id,document_id,document_version,status)
  VALUES (p_request_id,p_id,d.version,'pending')
  ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RETURN pg_catalog.jsonb_build_object('outcome','request_conflict'); END IF;

  -- This attestation is an administrative assertion, not automated PII detection.
  -- Only this exact document version is approved. A subsequent edit invalidates it.
  UPDATE leadflow_knowledge.documents AS x SET
    status='draft',
    metadata=x.metadata || pg_catalog.jsonb_build_object('index_approval',
      pg_catalog.jsonb_build_object('version',d.version,'job_id',p_request_id,
        'actor',p_admin_id,'synthetic_only',true,'approved_at',pg_catalog.clock_timestamp())),
    updated_at=pg_catalog.clock_timestamp()
  WHERE x.id=p_id;
  RETURN pg_catalog.jsonb_build_object('outcome','queued','id',p_id,
    'version',d.version,'job_id',p_request_id,'job_status','pending');
END;
$$;

REVOKE ALL ON FUNCTION leadflow_knowledge.queue_admin_ingestion(uuid,integer,uuid,uuid,boolean)
  FROM PUBLIC, anon, authenticated, service_role, ai_leadflow_api, ai_leadflow_worker;
GRANT EXECUTE ON FUNCTION leadflow_knowledge.queue_admin_ingestion(uuid,integer,uuid,uuid,boolean)
  TO ai_leadflow_api;

-- Legacy creation directly enqueues without an approval. Keep the owner-only
-- function for the manually seeded evaluation corpus, not for the API.
REVOKE ALL ON FUNCTION leadflow_knowledge.create_document(uuid,text,text,text)
  FROM PUBLIC, anon, authenticated, service_role, ai_leadflow_api, ai_leadflow_worker;
