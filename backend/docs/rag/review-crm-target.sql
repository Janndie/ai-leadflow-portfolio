ALTER TABLE leadflow_rag_review.crm_sync ADD COLUMN portal_host text CHECK(portal_host ~ '^[a-z0-9-]+[.]bitrix24[.]ru$');
CREATE FUNCTION leadflow_rag_review.claim_crm_sync_v2(p_portal text,p_category integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE j leadflow_rag_review.crm_sync%ROWTYPE; r leadflow_rag_review.runs%ROWTYPE; t uuid;
BEGIN
 IF p_portal IS NULL OR p_portal !~ '^[a-z0-9-]+[.]bitrix24[.]ru$' OR p_category IS NULL OR p_category<=0 THEN RAISE EXCEPTION 'INVALID_CRM_TARGET'; END IF;
 UPDATE leadflow_rag_review.crm_sync SET status='blocked',claim_token=NULL,claim_version=NULL,locked_until=NULL,last_error='CRM_UNCERTAIN',updated_at=clock_timestamp()
 WHERE status='syncing' AND locked_until<=clock_timestamp();
 SELECT * INTO j FROM leadflow_rag_review.crm_sync
 WHERE status='pending' AND (category_id IS NULL OR category_id=p_category) AND (portal_host IS NULL OR portal_host=p_portal)
 ORDER BY updated_at,run_id LIMIT 1 FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO r FROM leadflow_rag_review.runs WHERE id=j.run_id;
 IF NOT FOUND OR r.snapshot->>'mode' IS DISTINCT FROM 'synthetic-lead-v1' THEN RAISE EXCEPTION 'INVALID_CRM_RUN'; END IF;
 t:=gen_random_uuid();
 UPDATE leadflow_rag_review.crm_sync SET portal_host=p_portal,category_id=p_category,status='syncing',claim_token=t,claim_version=r.version,
 locked_until=clock_timestamp()+interval '5 minutes',updated_at=clock_timestamp()
 WHERE run_id=j.run_id;
 RETURN jsonb_build_object('id',r.id,'token',t,'version',r.version,'deal_id',j.deal_id::text,'category_id',p_category,
 'decision',r.decision,'message',r.snapshot->>'message','classification',r.snapshot->'classification','rag_status',r.snapshot->'rag'->>'status',
 'draft',r.draft,'evidence',r.snapshot->'rag'->'evidence');
END $$;
REVOKE ALL ON FUNCTION leadflow_rag_review.claim_crm_sync(integer),leadflow_rag_review.claim_crm_sync_v2(text,integer) FROM PUBLIC,anon,authenticated,service_role,ai_leadflow_api,ai_leadflow_worker,ai_leadflow_rag_bot;
GRANT EXECUTE ON FUNCTION leadflow_rag_review.claim_crm_sync_v2(text,integer) TO ai_leadflow_rag_bot;

CREATE FUNCTION leadflow_rag_review.crm_run_summary(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT jsonb_build_object('status',CASE WHEN j.status='syncing' AND j.locked_until<=clock_timestamp() THEN 'blocked' ELSE j.status END,
 'deal_id',j.deal_id::text,'synced_version',j.synced_version,
 'deal_url',CASE WHEN j.deal_id IS NOT NULL AND j.portal_host IS NOT NULL THEN 'https://'||j.portal_host||'/crm/deal/details/'||j.deal_id||'/' ELSE NULL END,
 'last_error',CASE WHEN j.status='syncing' AND j.locked_until<=clock_timestamp() THEN 'CRM_UNCERTAIN' ELSE j.last_error END)
 FROM leadflow_rag_review.crm_sync j WHERE j.run_id=p_id
$$;
REVOKE ALL ON FUNCTION leadflow_rag_review.crm_run_summary(uuid) FROM PUBLIC,anon,authenticated,service_role,ai_leadflow_api,ai_leadflow_worker,ai_leadflow_rag_bot;
-- Only existing actor-authorized and manager-authorized RPCs will include this summary.
