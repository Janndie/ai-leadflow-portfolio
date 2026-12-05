-- Isolated retrieval contract fixture. NOT the production schema or full RAG bootstrap.
-- Only for an empty disposable leadflow_rag_test database.
CREATE SCHEMA extensions;
CREATE EXTENSION vector WITH SCHEMA extensions;
CREATE SCHEMA leadflow_knowledge;
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
CREATE ROLE ai_leadflow_api NOLOGIN;
CREATE ROLE ai_leadflow_worker NOLOGIN;
REVOKE ALL ON SCHEMA leadflow_knowledge FROM PUBLIC;
GRANT USAGE ON SCHEMA leadflow_knowledge TO ai_leadflow_api, ai_leadflow_worker;
CREATE TABLE leadflow_knowledge.documents (
  id uuid PRIMARY KEY, title text NOT NULL, category text NOT NULL,
  status text NOT NULL, version integer NOT NULL CHECK (version > 0),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE TABLE leadflow_knowledge.document_chunks (
  id uuid PRIMARY KEY, document_id uuid NOT NULL REFERENCES leadflow_knowledge.documents(id),
  chunk_index integer NOT NULL, content text NOT NULL,
  embedding extensions.vector(768), embedding_model text,
  UNIQUE(document_id, chunk_index)
);
CREATE TABLE leadflow_knowledge.ingestion_jobs (
  id uuid PRIMARY KEY, document_id uuid NOT NULL REFERENCES leadflow_knowledge.documents(id),
  document_version integer NOT NULL, status text NOT NULL
);
ALTER TABLE leadflow_knowledge.documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE leadflow_knowledge.document_chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE leadflow_knowledge.ingestion_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA leadflow_knowledge FROM PUBLIC, anon, authenticated, service_role, ai_leadflow_api, ai_leadflow_worker;
