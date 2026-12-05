CREATE TABLE leadflow_rag_review.card_refresh (
 run_id uuid PRIMARY KEY REFERENCES leadflow_rag_review.runs(id),
 generation bigint NOT NULL DEFAULT 1 CHECK(generation>0),
 done_generation bigint NOT NULL DEFAULT 0 CHECK(done_generation>=0 AND done_generation<=generation),
 token uuid, claim_generation bigint, locked_until timestamptz,
 blocked boolean NOT NULL DEFAULT false,
 dispatch_count integer NOT NULL DEFAULT 0 CHECK(dispatch_count BETWEEN 0 AND 3),
 next_dispatch_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK((token IS NULL AND claim_generation IS NULL AND locked_until IS NULL) OR
       (token IS NOT NULL AND claim_generation IS NOT NULL AND locked_until IS NOT NULL))
);
ALTER TABLE leadflow_rag_review.card_refresh ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON leadflow_rag_review.card_refresh FROM PUBLIC,anon,authenticated,service_role,ai_leadflow_api,ai_leadflow_worker,ai_leadflow_rag_bot;
CREATE FUNCTION leadflow_rag_review.enqueue_card_refresh(p_id uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 INSERT INTO leadflow_rag_review.card_refresh(run_id,next_dispatch_at)
 SELECT r.id,clock_timestamp()+interval '3 seconds' FROM leadflow_rag_review.runs r
 WHERE r.id=p_id AND r.delivery='sent' AND r.snapshot->>'mode'='synthetic-lead-v1'
 ON CONFLICT(run_id) DO UPDATE SET generation=leadflow_rag_review.card_refresh.generation+1,
 dispatch_count=0,next_dispatch_at=clock_timestamp()+interval '3 seconds'
$$;
CREATE FUNCTION leadflow_rag_review.on_run_card_refresh() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF NEW.delivery='sent' AND (OLD.delivery IS DISTINCT FROM NEW.delivery OR OLD.version<>NEW.version) THEN
  PERFORM leadflow_rag_review.enqueue_card_refresh(NEW.id);
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER rag_run_card_refresh AFTER UPDATE OF version,delivery ON leadflow_rag_review.runs
FOR EACH ROW EXECUTE FUNCTION leadflow_rag_review.on_run_card_refresh();
CREATE FUNCTION leadflow_rag_review.on_crm_card_refresh() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF NEW.status IN ('synced','blocked') AND (OLD.status IS DISTINCT FROM NEW.status OR OLD.synced_version<>NEW.synced_version) THEN
  PERFORM leadflow_rag_review.enqueue_card_refresh(NEW.run_id);
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER rag_crm_card_refresh AFTER UPDATE OF status,synced_version ON leadflow_rag_review.crm_sync
FOR EACH ROW EXECUTE FUNCTION leadflow_rag_review.on_crm_card_refresh();

CREATE FUNCTION leadflow_rag_review.claim_card_refresh(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE r leadflow_rag_review.runs%ROWTYPE; q leadflow_rag_review.card_refresh%ROWTYPE; t uuid; c jsonb;
BEGIN
 SELECT * INTO r FROM leadflow_rag_review.runs WHERE id=p_id FOR SHARE;
 IF NOT FOUND OR r.delivery<>'sent' OR r.snapshot->>'mode' IS DISTINCT FROM 'synthetic-lead-v1' THEN RETURN NULL; END IF;
 SELECT * INTO q FROM leadflow_rag_review.card_refresh WHERE run_id=p_id FOR UPDATE;
 IF NOT FOUND OR q.blocked OR q.token IS NOT NULL OR q.generation=q.done_generation THEN RETURN NULL; END IF;
 SELECT leadflow_rag_review.manager_card(m.chat_id,m.user_id,r.telegram_message_id,r.id) INTO c
 FROM leadflow_rag_review.manager_config m WHERE m.chat_id=r.telegram_chat_id;
 IF c IS NULL THEN RETURN NULL; END IF;
 t:=gen_random_uuid();
 UPDATE leadflow_rag_review.card_refresh SET token=t,claim_generation=q.generation,locked_until=clock_timestamp()+interval '5 minutes'
 WHERE run_id=p_id;
 RETURN c||jsonb_build_object('refresh_token',t,'refresh_generation',q.generation);
END $$;

CREATE FUNCTION leadflow_rag_review.manager_claim_card_refresh(p_chat bigint,p_user bigint,p_message bigint,p_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE q leadflow_rag_review.card_refresh%ROWTYPE;
BEGIN
 -- Hold the run lock before queue locks, matching the change triggers.
 PERFORM 1 FROM leadflow_rag_review.runs WHERE id=p_id FOR SHARE;
 IF leadflow_rag_review.manager_card(p_chat,p_user,p_message,p_id) IS NULL THEN RETURN NULL; END IF;
 PERFORM leadflow_rag_review.enqueue_card_refresh(p_id);
 SELECT * INTO q FROM leadflow_rag_review.card_refresh WHERE run_id=p_id FOR UPDATE;
 -- A live lease cannot be superseded, even by a manager. Explicit refresh may recover a timed-out/blocked edit.
 IF q.token IS NOT NULL AND q.locked_until>clock_timestamp() THEN RETURN NULL; END IF;
 UPDATE leadflow_rag_review.card_refresh SET blocked=false,token=NULL,claim_generation=NULL,locked_until=NULL
 WHERE run_id=p_id;
 RETURN leadflow_rag_review.claim_card_refresh(p_id);
END $$;

CREATE FUNCTION leadflow_rag_review.finish_card_refresh(p_id uuid,p_token uuid,p_generation bigint,p_ok boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF p_ok IS NULL THEN RETURN false; END IF;
 UPDATE leadflow_rag_review.card_refresh SET
 done_generation=CASE WHEN p_ok THEN p_generation ELSE done_generation END,
 blocked=NOT p_ok,token=NULL,claim_generation=NULL,locked_until=NULL,
 dispatch_count=0,next_dispatch_at=clock_timestamp()+interval '1 second'
 WHERE run_id=p_id AND token=p_token AND claim_generation=p_generation AND locked_until>clock_timestamp();
 RETURN FOUND;
END $$;

CREATE FUNCTION leadflow_rag_review.next_card_refresh_dispatch() RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE i uuid;
BEGIN
 -- An uncertain edit is never automatically superseded. The manager can explicitly /refresh after the lease.
 UPDATE leadflow_rag_review.card_refresh SET blocked=true
 WHERE token IS NOT NULL AND locked_until<=clock_timestamp() AND NOT blocked;
 SELECT q.run_id INTO i FROM leadflow_rag_review.card_refresh q
 JOIN leadflow_rag_review.runs r ON r.id=q.run_id
 JOIN leadflow_rag_review.manager_config m ON m.chat_id=r.telegram_chat_id
 WHERE q.generation>q.done_generation AND q.token IS NULL AND NOT q.blocked AND q.dispatch_count<3
 AND q.next_dispatch_at<=clock_timestamp() AND r.delivery='sent'
 ORDER BY q.next_dispatch_at,q.run_id LIMIT 1 FOR UPDATE OF q SKIP LOCKED;
 IF i IS NULL THEN RETURN NULL; END IF;
 UPDATE leadflow_rag_review.card_refresh SET dispatch_count=dispatch_count+1,next_dispatch_at=clock_timestamp()+interval '30 seconds' WHERE run_id=i;
 RETURN i;
END $$;

REVOKE ALL ON FUNCTION leadflow_rag_review.enqueue_card_refresh(uuid),leadflow_rag_review.on_run_card_refresh(),leadflow_rag_review.on_crm_card_refresh(),leadflow_rag_review.claim_card_refresh(uuid),leadflow_rag_review.manager_claim_card_refresh(bigint,bigint,bigint,uuid),leadflow_rag_review.finish_card_refresh(uuid,uuid,bigint,boolean),leadflow_rag_review.next_card_refresh_dispatch() FROM PUBLIC,anon,authenticated,service_role,ai_leadflow_api,ai_leadflow_worker,ai_leadflow_rag_bot;
GRANT EXECUTE ON FUNCTION leadflow_rag_review.claim_card_refresh(uuid),leadflow_rag_review.manager_claim_card_refresh(bigint,bigint,bigint,uuid),leadflow_rag_review.finish_card_refresh(uuid,uuid,bigint,boolean),leadflow_rag_review.next_card_refresh_dispatch() TO ai_leadflow_rag_bot;
