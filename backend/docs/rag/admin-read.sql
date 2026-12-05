-- Apply in the Supabase SQL Editor only after reviewing the existing knowledge schema.
-- Read-only administrator RPCs. The browser never receives database credentials.
BEGIN;

CREATE OR REPLACE FUNCTION leadflow_knowledge.list_admin_documents(
  p_limit integer DEFAULT 20, p_offset integer DEFAULT 0
)
RETURNS TABLE (
  id uuid, title text, category text, status text, version integer,
  created_at timestamptz, updated_at timestamptz,
  chunk_count bigint, job_status text, attempts integer, last_error_code text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50 OR
     p_offset IS NULL OR p_offset NOT BETWEEN 0 AND 10000 THEN
    RAISE EXCEPTION 'Invalid pagination' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  SELECT d.id, d.title, d.category, d.status, d.version,
    d.created_at, d.updated_at,
    (SELECT pg_catalog.count(*) FROM leadflow_knowledge.document_chunks AS c WHERE c.document_id = d.id),
    j.status, j.attempts, j.last_error_code
  FROM leadflow_knowledge.documents AS d
  LEFT JOIN LATERAL (
    SELECT i.status, i.attempts, i.last_error_code
    FROM leadflow_knowledge.ingestion_jobs AS i
    WHERE i.document_id = d.id AND i.document_version = d.version
    ORDER BY i.created_at DESC, i.id DESC LIMIT 1
  ) AS j ON true
  ORDER BY d.updated_at DESC, d.id
  LIMIT p_limit OFFSET p_offset;
END;
$$;

CREATE OR REPLACE FUNCTION leadflow_knowledge.get_admin_document(p_id uuid)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
    'id', d.id, 'title', d.title, 'category', d.category,
    'content', d.content, 'status', d.status, 'version', d.version,
    'created_at', d.created_at, 'updated_at', d.updated_at,
    'chunk_count', (SELECT pg_catalog.count(*) FROM leadflow_knowledge.document_chunks AS c WHERE c.document_id = d.id),
    'job_status', j.status, 'attempts', j.attempts, 'last_error_code', j.last_error_code
  )
  FROM leadflow_knowledge.documents AS d
  LEFT JOIN LATERAL (
    SELECT i.status, i.attempts, i.last_error_code
    FROM leadflow_knowledge.ingestion_jobs AS i
    WHERE i.document_id = d.id AND i.document_version = d.version
    ORDER BY i.created_at DESC, i.id DESC LIMIT 1
  ) AS j ON true
  WHERE d.id = p_id;
$$;

REVOKE ALL ON FUNCTION leadflow_knowledge.list_admin_documents(integer, integer) FROM PUBLIC, anon, authenticated, service_role, ai_leadflow_api, ai_leadflow_worker;
REVOKE ALL ON FUNCTION leadflow_knowledge.get_admin_document(uuid) FROM PUBLIC, anon, authenticated, service_role, ai_leadflow_api, ai_leadflow_worker;
GRANT EXECUTE ON FUNCTION leadflow_knowledge.list_admin_documents(integer, integer) TO ai_leadflow_api;
GRANT EXECUTE ON FUNCTION leadflow_knowledge.get_admin_document(uuid) TO ai_leadflow_api;

COMMIT;
