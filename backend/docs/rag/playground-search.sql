-- Scope before ranking: frozen evaluation documents and explicitly approved, completed versions only.
CREATE OR REPLACE FUNCTION leadflow_knowledge.search_playground_knowledge(p_embedding jsonb, p_limit integer DEFAULT 5, p_min_similarity double precision DEFAULT 0.65)
 RETURNS TABLE(document_id uuid, chunk_id uuid, document_title text, category text, chunk_index integer, content text, similarity double precision)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
    v_embedding extensions.vector(768);
BEGIN
    IF jsonb_typeof(p_embedding)
        IS DISTINCT FROM 'array'
    THEN
        RAISE EXCEPTION 'INVALID_QUERY_EMBEDDING';
    END IF;

    IF jsonb_array_length(p_embedding) <> 768 THEN
        RAISE EXCEPTION 'INVALID_EMBEDDING_DIMENSIONS';
    END IF;

    IF p_limit IS NULL
        OR p_limit NOT BETWEEN 1 AND 10
    THEN
        RAISE EXCEPTION 'INVALID_SEARCH_LIMIT';
    END IF;

    IF p_min_similarity IS NULL
        OR p_min_similarity NOT BETWEEN -1 AND 1
    THEN
        RAISE EXCEPTION 'INVALID_SIMILARITY_THRESHOLD';
    END IF;

    v_embedding := p_embedding::text::extensions.vector(768);

    IF extensions.vector_norm(v_embedding) <= 0 THEN
        RAISE EXCEPTION 'ZERO_QUERY_EMBEDDING';
    END IF;

    RETURN QUERY
    SELECT
        d.id,
        c.id,
        d.title,
        d.category,
        c.chunk_index,
        c.content,
        1.0 - (
            c.embedding
            OPERATOR(extensions.<=>)
            v_embedding
        ) AS similarity
    FROM leadflow_knowledge.document_chunks c
    JOIN leadflow_knowledge.documents d
        ON d.id = c.document_id
    WHERE d.status = 'ready'
      AND (
        (d.version=1 AND d.id::text ~ '^a1000000-0000-4000-8000-0000000000(0[1-9]|10)$')
        OR (
          d.metadata->'admin_managed'='true'::jsonb
          AND d.metadata->'index_approval'->'synthetic_only'='true'::jsonb
          AND d.metadata->'index_approval'->>'version'=d.version::text
          AND EXISTS (
            SELECT 1 FROM leadflow_knowledge.ingestion_jobs j
            WHERE j.document_id=d.id AND j.document_version=d.version AND j.status='completed'
              AND j.id::text=d.metadata->'index_approval'->>'job_id'
          )
        )
      )
      AND c.embedding IS NOT NULL
      AND c.embedding_model = 'gemini-embedding-001'
      AND extensions.vector_norm(c.embedding) > 0
      AND (
          c.embedding
          OPERATOR(extensions.<=>)
          v_embedding
      ) <= 1.0 - p_min_similarity
    ORDER BY
        c.embedding OPERATOR(extensions.<=>) v_embedding,
        c.id
    LIMIT p_limit;
END;
$function$;

CREATE OR REPLACE FUNCTION leadflow_knowledge.hybrid_playground_search(p_query text, p_embedding jsonb, p_limit integer DEFAULT 5, p_min_similarity double precision DEFAULT 0.65)
 RETURNS TABLE(document_id uuid, chunk_id uuid, document_title text, category text, chunk_index integer, content text, similarity double precision, lexical_match boolean, semantic_match boolean, rrf_score double precision)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
    v_embedding extensions.vector(768);
    v_fts TSQUERY;
BEGIN
    IF p_query IS NULL
        OR length(trim(p_query)) NOT BETWEEN 1 AND 1200
    THEN
        RAISE EXCEPTION 'INVALID_SEARCH_QUERY';
    END IF;

    IF jsonb_typeof(p_embedding)
        IS DISTINCT FROM 'array'
    THEN
        RAISE EXCEPTION 'INVALID_QUERY_EMBEDDING';
    END IF;

    IF jsonb_array_length(p_embedding) <> 768 THEN
        RAISE EXCEPTION 'INVALID_EMBEDDING_DIMENSIONS';
    END IF;

    IF p_limit IS NULL
        OR p_limit NOT BETWEEN 1 AND 10
    THEN
        RAISE EXCEPTION 'INVALID_SEARCH_LIMIT';
    END IF;

    IF p_min_similarity IS NULL
        OR p_min_similarity NOT BETWEEN -1 AND 1
    THEN
        RAISE EXCEPTION 'INVALID_SIMILARITY_THRESHOLD';
    END IF;

    v_embedding :=
        p_embedding::text::extensions.vector(768);

    IF extensions.vector_norm(v_embedding) <= 0 THEN
        RAISE EXCEPTION 'ZERO_QUERY_EMBEDDING';
    END IF;

    v_fts := plainto_tsquery(
        'pg_catalog.russian'::regconfig,
        p_query
    );

    RETURN QUERY
    WITH semantic AS (
        SELECT
            s.chunk_id AS cid,
            row_number() OVER (
                ORDER BY s.similarity DESC, s.chunk_id
            ) AS rank_num
        FROM leadflow_knowledge.search_playground_knowledge(
            p_embedding,
            10,
            p_min_similarity
        ) s
    ),
    lexical AS (
        SELECT
            c.id AS cid,
            row_number() OVER (
                ORDER BY ts_rank_cd(
                    to_tsvector(
                        'pg_catalog.russian'::regconfig,
                        c.content
                    ),
                    v_fts
                ) DESC, c.id
            ) AS rank_num
        FROM leadflow_knowledge.document_chunks c
        JOIN leadflow_knowledge.documents d
            ON d.id = c.document_id
        WHERE d.status = 'ready'
      AND (
        (d.version=1 AND d.id::text ~ '^a1000000-0000-4000-8000-0000000000(0[1-9]|10)$')
        OR (
          d.metadata->'admin_managed'='true'::jsonb
          AND d.metadata->'index_approval'->'synthetic_only'='true'::jsonb
          AND d.metadata->'index_approval'->>'version'=d.version::text
          AND EXISTS (
            SELECT 1 FROM leadflow_knowledge.ingestion_jobs j
            WHERE j.document_id=d.id AND j.document_version=d.version AND j.status='completed'
              AND j.id::text=d.metadata->'index_approval'->>'job_id'
          )
        )
      )
          AND c.embedding IS NOT NULL
          AND c.embedding_model = 'gemini-embedding-001'
          AND extensions.vector_norm(c.embedding) > 0
          AND numnode(v_fts) > 0
          AND to_tsvector(
              'pg_catalog.russian'::regconfig,
              c.content
          ) @@ v_fts
        ORDER BY rank_num
        LIMIT 10
    ),
    fused AS (
        SELECT
            COALESCE(s.cid, l.cid) AS cid,
            s.cid IS NOT NULL AS semantic_hit,
            l.cid IS NOT NULL AS lexical_hit,
            (
                COALESCE(1.0 / (50 + s.rank_num), 0.0)
                +
                COALESCE(1.0 / (50 + l.rank_num), 0.0)
            )::DOUBLE PRECISION AS score
        FROM semantic s
        FULL OUTER JOIN lexical l
            ON s.cid = l.cid
    )
    SELECT
        d.id,
        c.id,
        d.title,
        d.category,
        c.chunk_index,
        c.content,
        1.0 - (
            c.embedding
            OPERATOR(extensions.<=>)
            v_embedding
        ),
        f.lexical_hit,
        f.semantic_hit,
        f.score
    FROM fused f
    JOIN leadflow_knowledge.document_chunks c
        ON c.id = f.cid
    JOIN leadflow_knowledge.documents d
        ON d.id = c.document_id
    ORDER BY f.score DESC, c.id
    LIMIT p_limit;
END;
$function$;

REVOKE ALL ON FUNCTION leadflow_knowledge.search_playground_knowledge(jsonb,integer,double precision) FROM PUBLIC, anon, authenticated, service_role, ai_leadflow_api, ai_leadflow_worker;
REVOKE ALL ON FUNCTION leadflow_knowledge.hybrid_playground_search(text,jsonb,integer,double precision) FROM PUBLIC, anon, authenticated, service_role, ai_leadflow_api, ai_leadflow_worker;
GRANT EXECUTE ON FUNCTION leadflow_knowledge.hybrid_playground_search(text,jsonb,integer,double precision) TO ai_leadflow_api;
