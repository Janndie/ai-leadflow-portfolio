-- Recovery for synthetic Telegram review only; no changes to leads or CRM.
ALTER TABLE leadflow_rag_review.edit_sessions ADD COLUMN stage_changed_at timestamptz NOT NULL DEFAULT clock_timestamp();
CREATE FUNCTION leadflow_rag_review.touch_edit_stage() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$ BEGIN IF NEW.state IS DISTINCT FROM OLD.state THEN NEW.stage_changed_at:=clock_timestamp(); END IF; RETURN NEW; END $$;
REVOKE ALL ON FUNCTION leadflow_rag_review.touch_edit_stage() FROM PUBLIC,anon,authenticated,service_role,ai_leadflow_api,ai_leadflow_worker,ai_leadflow_rag_bot;
CREATE TRIGGER rag_edit_stage_changed BEFORE UPDATE ON leadflow_rag_review.edit_sessions FOR EACH ROW EXECUTE FUNCTION leadflow_rag_review.touch_edit_stage();
CREATE OR REPLACE FUNCTION leadflow_rag_review.edit_session_event_v3(
 p_chat bigint,p_user bigint,p_message bigint,p_update bigint,p_id uuid,p_version integer,p_action text,p_text text,p_reply bigint
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE s leadflow_rag_review.edit_sessions%ROWTYPE; v_result jsonb; v_recovery jsonb := '[]'::jsonb; v_run leadflow_rag_review.runs%ROWTYPE;
BEGIN
 PERFORM 1 FROM leadflow_rag_review.manager_config c WHERE c.chat_id=p_chat AND c.user_id=p_user FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('outcome','forbidden'); END IF;
 IF p_message IS NULL OR p_message<=0 OR p_update IS NULL OR p_update<=0 THEN RETURN jsonb_build_object('outcome','invalid'); END IF;
 IF p_action='cancel_current' THEN
   SELECT * INTO s FROM leadflow_rag_review.edit_sessions WHERE chat_id=p_chat AND user_id=p_user AND state IN ('awaiting','preview') FOR UPDATE;
   IF NOT FOUND THEN RETURN jsonb_build_object('outcome','no_session'); END IF;
   IF p_update<=greatest(s.start_update,coalesce(s.input_update,0)) OR p_message<=greatest(s.main_message_id,coalesce(s.prompt_message_id,0),coalesce(s.input_message_id,0),coalesce(s.preview_message_id,0)) THEN RETURN jsonb_build_object('outcome','ignored'); END IF;
   UPDATE leadflow_rag_review.edit_sessions SET state='cancelled' WHERE id=s.id;
   RETURN jsonb_build_object('outcome','cancelled','session_id',s.id,'chat_id',s.chat_id::text,'user_id',s.user_id::text,'run_id',s.run_id,'main_id',s.main_message_id::text,'prompt_id',s.prompt_message_id::text,'input_id',s.input_message_id::text,'preview_id',s.preview_message_id::text);
 END IF;
 IF p_action='start' THEN
   -- Only a fresh click on a current, bound pending card can recover an orphan.
   SELECT * INTO v_run FROM leadflow_rag_review.runs WHERE id=p_id FOR UPDATE;
   IF FOUND AND v_run.delivery='sent' AND v_run.telegram_chat_id=p_chat AND v_run.telegram_message_id=p_message AND v_run.decision='pending' AND v_run.version=p_version
   AND NOT EXISTS(SELECT 1 FROM leadflow_rag_review.edit_sessions e WHERE e.chat_id=p_chat AND e.user_id=p_user AND e.start_update=p_update) THEN
     SELECT * INTO s FROM leadflow_rag_review.edit_sessions WHERE chat_id=p_chat AND user_id=p_user AND state IN ('awaiting','preview') FOR UPDATE;
     IF FOUND AND p_update>greatest(s.start_update,coalesce(s.input_update,0)) AND s.stage_changed_at<=clock_timestamp()-interval '60 seconds'
     AND ((s.state='awaiting' AND s.prompt_message_id IS NULL) OR (s.state='preview' AND s.preview_message_id IS NULL)) THEN
       UPDATE leadflow_rag_review.edit_sessions SET state='cancelled' WHERE id=s.id;
       v_recovery:=jsonb_build_array(s.prompt_message_id::text,s.input_message_id::text);
     END IF;
   END IF;
   v_result:=leadflow_rag_review.edit_session_event(p_chat,p_user,p_message,p_update,p_id,p_version,p_action,p_text);
   RETURN v_result||jsonb_build_object('recovery_ids',v_recovery);
 END IF;
 IF p_action IN ('text','cancel_reply') THEN
   SELECT * INTO s FROM leadflow_rag_review.edit_sessions WHERE chat_id=p_chat AND user_id=p_user AND state='awaiting' FOR UPDATE;
   IF NOT FOUND THEN RETURN jsonb_build_object('outcome','no_session'); END IF;
   IF p_reply IS NULL OR p_reply IS DISTINCT FROM s.prompt_message_id OR p_message<=p_reply OR p_update<=s.start_update
   THEN RETURN jsonb_build_object('outcome','ignored'); END IF;
   IF p_action='cancel_reply' THEN
     v_result:=leadflow_rag_review.edit_session_event(p_chat,p_user,s.prompt_message_id,p_update,s.id,1,'cancel',NULL);
     RETURN v_result||jsonb_build_object('input_id',p_message::text);
   END IF;
   RETURN leadflow_rag_review.edit_session_event(p_chat,p_user,p_message,p_update,NULL,NULL,'text',p_text);
 END IF;
 IF p_action NOT IN ('cancel','save','save_approve') THEN RETURN jsonb_build_object('outcome','invalid'); END IF;
 SELECT * INTO s FROM leadflow_rag_review.edit_sessions WHERE id=p_id AND chat_id=p_chat AND user_id=p_user FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('outcome','no_session'); END IF;
 -- Never accept a save from a prompt or an unbound preview.
 IF s.state='preview' AND s.preview_message_id IS NULL THEN RETURN jsonb_build_object('outcome','not_ready'); END IF;
 IF p_message IS DISTINCT FROM COALESCE(s.preview_message_id,s.prompt_message_id)
 THEN RETURN jsonb_build_object('outcome','version_conflict'); END IF;
 v_result:=leadflow_rag_review.edit_session_event(p_chat,p_user,s.prompt_message_id,p_update,s.id,p_version,p_action,NULL);
 RETURN v_result||jsonb_build_object('preview_id',s.preview_message_id::text);
END $$;

