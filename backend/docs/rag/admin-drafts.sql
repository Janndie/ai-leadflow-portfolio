-- Draft-only administration. No external API calls and no ingestion jobs.
-- Existing evaluation fixtures and ingestion functions are left unchanged.
BEGIN;

CREATE OR REPLACE FUNCTION leadflow_knowledge.create_admin_draft(
  p_id uuid, p_title text, p_content text, p_category text
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  d leadflow_knowledge.documents%ROWTYPE;
BEGIN
  IF p_id IS NULL OR p_id::text LIKE 'a1000000-0000-4000-8000-%'
     OR p_title IS NULL OR pg_catalog.length(pg_catalog.btrim(p_title)) NOT BETWEEN 1 AND 250
     OR p_content IS NULL OR pg_catalog.length(pg_catalog.btrim(p_content)) NOT BETWEEN 1 AND 500000
     OR p_category IS NULL OR pg_catalog.length(pg_catalog.btrim(p_category)) NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'INVALID_DOCUMENT' USING ERRCODE = '22023';
  END IF;

  INSERT INTO leadflow_knowledge.documents
    (id, title, content, category, source_type, status, version, metadata)
  VALUES (p_id, pg_catalog.btrim(p_title), p_content, pg_catalog.btrim(p_category),
          'manual', 'draft', 1, '{"admin_managed":true}'::jsonb)
  ON CONFLICT (id) DO NOTHING;
  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome','created','id',p_id,'version',1,'status','draft');
  END IF;

  SELECT x.* INTO d FROM leadflow_knowledge.documents AS x WHERE x.id=p_id FOR UPDATE;
  IF FOUND AND d.metadata->>'admin_managed'='true' AND d.version=1 AND d.status='draft'
    AND d.title=pg_catalog.btrim(p_title) AND d.content=p_content AND d.category=pg_catalog.btrim(p_category)
    AND NOT EXISTS (SELECT 1 FROM leadflow_knowledge.ingestion_jobs AS j WHERE j.document_id=p_id) THEN
    RETURN pg_catalog.jsonb_build_object('outcome','already_created','id',p_id,'version',1,'status','draft');
  END IF;
  RETURN pg_catalog.jsonb_build_object('outcome','conflict');
END;
$$;

CREATE OR REPLACE FUNCTION leadflow_knowledge.change_admin_draft(
  p_id uuid, p_expected_version integer, p_action text,
  p_title text DEFAULT NULL, p_content text DEFAULT NULL, p_category text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  d leadflow_knowledge.documents%ROWTYPE;
BEGIN
  IF p_id IS NULL OR p_expected_version IS NULL OR p_expected_version NOT BETWEEN 1 AND 2147483646
     OR p_action IS NULL OR p_action NOT IN ('edit','archive') THEN
    RAISE EXCEPTION 'INVALID_DOCUMENT_ACTION' USING ERRCODE='22023';
  END IF;
  IF p_action='edit' AND (
     p_title IS NULL OR pg_catalog.length(pg_catalog.btrim(p_title)) NOT BETWEEN 1 AND 250
     OR p_content IS NULL OR pg_catalog.length(pg_catalog.btrim(p_content)) NOT BETWEEN 1 AND 500000
     OR p_category IS NULL OR pg_catalog.length(pg_catalog.btrim(p_category)) NOT BETWEEN 1 AND 100
  ) THEN
    RAISE EXCEPTION 'INVALID_DOCUMENT' USING ERRCODE='22023';
  END IF;
  IF p_action='archive' AND (p_title IS NOT NULL OR p_content IS NOT NULL OR p_category IS NOT NULL) THEN
    RAISE EXCEPTION 'INVALID_DOCUMENT_ACTION' USING ERRCODE='22023';
  END IF;

  SELECT x.* INTO d FROM leadflow_knowledge.documents AS x WHERE x.id=p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN pg_catalog.jsonb_build_object('outcome','not_found'); END IF;
  IF p_id::text LIKE 'a1000000-0000-4000-8000-%' OR d.metadata->>'admin_managed' IS DISTINCT FROM 'true' THEN
    RETURN pg_catalog.jsonb_build_object('outcome','protected');
  END IF;
  IF d.version<>p_expected_version THEN
    RETURN pg_catalog.jsonb_build_object('outcome','version_conflict','version',d.version);
  END IF;
  IF d.status='archived' THEN RETURN pg_catalog.jsonb_build_object('outcome','archived'); END IF;

  -- Workers lock job then document. Do not lock or change job rows here.
  -- Reject outstanding jobs instead of racing an in-flight indexing attempt.
  IF d.status='processing' OR EXISTS (
    SELECT 1 FROM leadflow_knowledge.ingestion_jobs AS j
    WHERE j.document_id=p_id AND j.status IN ('pending','processing','retry')
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome','busy');
  END IF;

  IF p_action='edit' THEN
    UPDATE leadflow_knowledge.documents AS x SET
      title=pg_catalog.btrim(p_title), content=p_content, category=pg_catalog.btrim(p_category),
      status='draft', version=d.version+1, updated_at=pg_catalog.clock_timestamp()
    WHERE x.id=p_id;
  ELSE
    UPDATE leadflow_knowledge.documents AS x SET
      status='archived', version=d.version+1, updated_at=pg_catalog.clock_timestamp()
    WHERE x.id=p_id;
  END IF;
  RETURN pg_catalog.jsonb_build_object('outcome','updated','id',p_id,'version',d.version+1,
    'status',CASE WHEN p_action='edit' THEN 'draft' ELSE 'archived' END);
END;
$$;

REVOKE ALL ON FUNCTION leadflow_knowledge.create_admin_draft(uuid,text,text,text)
  FROM PUBLIC, anon, authenticated, service_role, ai_leadflow_api, ai_leadflow_worker;
REVOKE ALL ON FUNCTION leadflow_knowledge.change_admin_draft(uuid,integer,text,text,text,text)
  FROM PUBLIC, anon, authenticated, service_role, ai_leadflow_api, ai_leadflow_worker;
GRANT EXECUTE ON FUNCTION leadflow_knowledge.create_admin_draft(uuid,text,text,text) TO ai_leadflow_api;
GRANT EXECUTE ON FUNCTION leadflow_knowledge.change_admin_draft(uuid,integer,text,text,text,text) TO ai_leadflow_api;

COMMIT;
