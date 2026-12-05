ALTER TABLE leadflow_rag_review.edit_sessions ADD COLUMN preview_message_id bigint CHECK(preview_message_id>0);

CREATE FUNCTION leadflow_rag_review.bind_edit_preview(p_chat bigint,p_user bigint,p_session uuid,p_preview bigint) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 PERFORM 1 FROM leadflow_rag_review.manager_config c WHERE c.chat_id=p_chat AND c.user_id=p_user FOR UPDATE;
 IF NOT FOUND OR p_preview IS NULL THEN RETURN false; END IF;
 UPDATE leadflow_rag_review.edit_sessions SET preview_message_id=p_preview
 WHERE id=p_session AND chat_id=p_chat AND user_id=p_user AND state='preview' AND expires_at>clock_timestamp()
 AND p_preview>input_message_id AND p_preview>prompt_message_id AND (preview_message_id IS NULL OR preview_message_id=p_preview);
 RETURN FOUND;
END $$;

CREATE FUNCTION leadflow_rag_review.edit_session_event_v3(
 p_chat bigint,p_user bigint,p_message bigint,p_update bigint,p_id uuid,p_version integer,p_action text,p_text text,p_reply bigint
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE s leadflow_rag_review.edit_sessions%ROWTYPE; v_result jsonb;
BEGIN
 PERFORM 1 FROM leadflow_rag_review.manager_config c WHERE c.chat_id=p_chat AND c.user_id=p_user FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('outcome','forbidden'); END IF;
 IF p_action='start' THEN
   RETURN leadflow_rag_review.edit_session_event(p_chat,p_user,p_message,p_update,p_id,p_version,p_action,p_text);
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
 -- Old v2 preview buttons remain valid for a session created before the upgrade.
 IF p_message IS DISTINCT FROM COALESCE(s.preview_message_id,s.prompt_message_id)
 THEN RETURN jsonb_build_object('outcome','version_conflict'); END IF;
 v_result:=leadflow_rag_review.edit_session_event(p_chat,p_user,s.prompt_message_id,p_update,s.id,p_version,p_action,NULL);
 RETURN v_result||jsonb_build_object('preview_id',s.preview_message_id::text);
END $$;

REVOKE ALL ON FUNCTION leadflow_rag_review.bind_edit_preview(bigint,bigint,uuid,bigint),leadflow_rag_review.edit_session_event_v3(bigint,bigint,bigint,bigint,uuid,integer,text,text,bigint) FROM PUBLIC,anon,authenticated,service_role,ai_leadflow_api,ai_leadflow_worker,ai_leadflow_rag_bot;
GRANT EXECUTE ON FUNCTION leadflow_rag_review.bind_edit_preview(bigint,bigint,uuid,bigint),leadflow_rag_review.edit_session_event_v3(bigint,bigint,bigint,bigint,uuid,integer,text,text,bigint) TO ai_leadflow_rag_bot;
