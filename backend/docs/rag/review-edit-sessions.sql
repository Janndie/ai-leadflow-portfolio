-- Editing is scoped to the isolated synthetic review bot.
CREATE TABLE leadflow_rag_review.edit_sessions(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL REFERENCES leadflow_rag_review.runs(id),
  chat_id bigint NOT NULL CHECK(chat_id>0),
  user_id bigint NOT NULL CHECK(user_id>0),
  main_message_id bigint NOT NULL CHECK(main_message_id>0),
  base_version integer NOT NULL CHECK(base_version>0),
  start_update bigint NOT NULL CHECK(start_update>0),
  prompt_message_id bigint CHECK(prompt_message_id>0),
  input_message_id bigint CHECK(input_message_id>0),
  input_update bigint,
  proposed_draft text CHECK(length(proposed_draft) BETWEEN 1 AND 3000),
  state text NOT NULL DEFAULT 'awaiting' CHECK(state IN ('awaiting','preview','saved','cancelled','expired')),
  expires_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '20 minutes',
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(chat_id,user_id,start_update)
);
CREATE UNIQUE INDEX rag_edit_one_active ON leadflow_rag_review.edit_sessions(chat_id,user_id) WHERE state IN ('awaiting','preview');
ALTER TABLE leadflow_rag_review.edit_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON leadflow_rag_review.edit_sessions FROM PUBLIC,anon,authenticated,service_role,ai_leadflow_api,ai_leadflow_worker,ai_leadflow_rag_bot;

CREATE FUNCTION leadflow_rag_review.bind_edit_prompt(p_chat bigint,p_user bigint,p_session uuid,p_prompt bigint) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF p_prompt IS NULL OR p_prompt<=0 OR NOT EXISTS(SELECT 1 FROM leadflow_rag_review.manager_config c WHERE c.chat_id=p_chat AND c.user_id=p_user) THEN RETURN false; END IF;
 UPDATE leadflow_rag_review.edit_sessions SET prompt_message_id=p_prompt
 WHERE id=p_session AND chat_id=p_chat AND user_id=p_user AND state='awaiting'
 AND expires_at>clock_timestamp() AND p_prompt>main_message_id
 AND (prompt_message_id IS NULL OR prompt_message_id=p_prompt);
 RETURN FOUND;
END $$;

CREATE FUNCTION leadflow_rag_review.edit_session_event(
 p_chat bigint,p_user bigint,p_message bigint,p_update bigint,p_id uuid,p_version integer,p_action text,p_text text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE s leadflow_rag_review.edit_sessions%ROWTYPE; r leadflow_rag_review.runs%ROWTYPE;
 v_out jsonb; v_action jsonb; v_text text; v_result text; v_stage integer;
BEGIN
 -- Serialize editing for the one configured manager; always bind to private chat/user.
 PERFORM 1 FROM leadflow_rag_review.manager_config c WHERE c.chat_id=p_chat AND c.user_id=p_user FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('outcome','forbidden'); END IF;
 IF p_message IS NULL OR p_message<=0 OR p_update IS NULL OR p_update<=0 OR p_action IS NULL
 OR p_action NOT IN ('start','text','cancel','save','save_approve') THEN RETURN jsonb_build_object('outcome','invalid'); END IF;
 IF p_action='start' THEN
   IF p_id IS NULL OR p_version IS NULL OR p_version<1 THEN RETURN jsonb_build_object('outcome','invalid'); END IF;
   SELECT * INTO r FROM leadflow_rag_review.runs WHERE id=p_id FOR UPDATE;
   IF NOT FOUND OR r.delivery<>'sent' OR r.telegram_chat_id IS DISTINCT FROM p_chat OR r.telegram_message_id IS DISTINCT FROM p_message
   THEN RETURN jsonb_build_object('outcome','not_found'); END IF;
   IF r.decision<>'pending' THEN RETURN jsonb_build_object('outcome','decided'); END IF;
   IF r.version<>p_version THEN RETURN jsonb_build_object('outcome','version_conflict'); END IF;
   -- Replayed start events must never open another prompt, even after session closes.
   IF EXISTS(SELECT 1 FROM leadflow_rag_review.edit_sessions e WHERE e.chat_id=p_chat AND e.user_id=p_user AND e.start_update=p_update)
   THEN RETURN jsonb_build_object('outcome','already_active'); END IF;
   UPDATE leadflow_rag_review.edit_sessions SET state='expired' WHERE chat_id=p_chat AND user_id=p_user
   AND state IN ('awaiting','preview') AND expires_at<=clock_timestamp();
   IF EXISTS(SELECT 1 FROM leadflow_rag_review.edit_sessions e WHERE e.chat_id=p_chat AND e.user_id=p_user AND e.state IN ('awaiting','preview'))
   THEN RETURN jsonb_build_object('outcome','already_active'); END IF;
   INSERT INTO leadflow_rag_review.edit_sessions(run_id,chat_id,user_id,main_message_id,base_version,start_update)
   VALUES(p_id,p_chat,p_user,p_message,p_version,p_update) RETURNING * INTO s;
   RETURN jsonb_build_object('outcome','started','session_id',s.id,'chat_id',p_chat::text,'user_id',p_user::text,'run_id',p_id,'draft',r.draft);
 END IF;

 IF p_action='text' THEN
   SELECT * INTO s FROM leadflow_rag_review.edit_sessions WHERE chat_id=p_chat AND user_id=p_user
   AND state IN ('awaiting','preview') FOR UPDATE;
 ELSE
   SELECT * INTO s FROM leadflow_rag_review.edit_sessions WHERE id=p_id AND chat_id=p_chat AND user_id=p_user FOR UPDATE;
 END IF;
 IF NOT FOUND THEN RETURN jsonb_build_object('outcome','no_session'); END IF;
 IF s.state NOT IN ('awaiting','preview') THEN RETURN jsonb_build_object('outcome','closed'); END IF;
 IF s.prompt_message_id IS NULL THEN RETURN jsonb_build_object('outcome','not_ready'); END IF;
 v_stage:=CASE s.state WHEN 'awaiting' THEN 1 ELSE 2 END;
 IF p_action='text' THEN
   IF p_message<=s.prompt_message_id OR p_update<=s.start_update THEN RETURN jsonb_build_object('outcome','ignored'); END IF;
 ELSE
   IF p_message<>s.prompt_message_id OR p_version IS DISTINCT FROM v_stage THEN RETURN jsonb_build_object('outcome','version_conflict'); END IF;
 END IF;
 v_out:=jsonb_build_object('session_id',s.id,'chat_id',s.chat_id::text,'user_id',s.user_id::text,
   'run_id',s.run_id,'main_id',s.main_message_id::text,'prompt_id',s.prompt_message_id::text,'input_id',s.input_message_id::text);
 IF s.expires_at<=clock_timestamp() THEN
   UPDATE leadflow_rag_review.edit_sessions SET state='expired' WHERE id=s.id;
   RETURN v_out||jsonb_build_object('outcome','expired');
 END IF;
 IF p_action='cancel' THEN
   UPDATE leadflow_rag_review.edit_sessions SET state='cancelled' WHERE id=s.id;
   RETURN v_out||jsonb_build_object('outcome','cancelled');
 END IF;
 SELECT * INTO r FROM leadflow_rag_review.runs WHERE id=s.run_id FOR UPDATE;
 IF NOT FOUND OR r.decision<>'pending' OR r.version<>s.base_version OR r.delivery<>'sent'
 OR r.telegram_chat_id IS DISTINCT FROM p_chat OR r.telegram_message_id IS DISTINCT FROM s.main_message_id THEN
   UPDATE leadflow_rag_review.edit_sessions SET state='cancelled' WHERE id=s.id;
   RETURN v_out||jsonb_build_object('outcome','stale');
 END IF;
 IF p_action='text' THEN
   IF s.state<>'awaiting' THEN RETURN jsonb_build_object('outcome','ignored'); END IF;
   v_text:=trim(p_text);
   IF v_text IS NULL OR length(v_text) NOT BETWEEN 1 AND 3000
   OR left(v_text,1)='/' OR v_text ~* '[[:alnum:]._%+-]+@[[:alnum:].-]+\.[[:alpha:]]{2,}'
   OR v_text ~* '(AIza[A-Za-z0-9_-]{25,}|sk-[A-Za-z0-9_-]{20,}|sb_secret_[A-Za-z0-9_-]+)'
   OR v_text ~ '([0-9][[:space:]()+-]*){10,15}' THEN
     RETURN jsonb_build_object('outcome','invalid_text');
   END IF;
   UPDATE leadflow_rag_review.edit_sessions SET state='preview',input_message_id=p_message,input_update=p_update,proposed_draft=v_text WHERE id=s.id;
   RETURN v_out||jsonb_build_object('outcome','preview','draft',v_text,'input_id',p_message::text);
 END IF;
 IF s.state<>'preview' OR s.proposed_draft IS NULL THEN RETURN jsonb_build_object('outcome','invalid'); END IF;
 IF p_action='save_approve' AND (r.snapshot->'classification' IS NULL OR r.snapshot->'classification'='null'::jsonb OR r.snapshot->'rag'->>'status'='unavailable')
 THEN RETURN jsonb_build_object('outcome','review_unavailable'); END IF;
 -- Save+approve is one transaction. Any unexpected result rolls back both operations.
 v_action:=leadflow_rag_review.manager_action(p_chat,p_user,s.main_message_id,'rge:'||s.id::text||':edit',s.run_id,s.base_version,'edit',s.proposed_draft);
 IF v_action->>'outcome' IS DISTINCT FROM 'accepted' THEN RAISE EXCEPTION 'EDIT_COMMIT_FAILED'; END IF;
 IF p_action='save_approve' THEN
   v_action:=leadflow_rag_review.manager_action(p_chat,p_user,s.main_message_id,'rge:'||s.id::text||':approve',s.run_id,s.base_version+1,'approve',NULL);
   IF v_action->>'outcome' IS DISTINCT FROM 'accepted' THEN RAISE EXCEPTION 'APPROVAL_COMMIT_FAILED'; END IF;
 END IF;
 UPDATE leadflow_rag_review.edit_sessions SET state='saved' WHERE id=s.id;
 RETURN v_out||jsonb_build_object('outcome','saved','decision',v_action->>'decision','version',v_action->'version');
END $$;

REVOKE ALL ON FUNCTION leadflow_rag_review.bind_edit_prompt(bigint,bigint,uuid,bigint),leadflow_rag_review.edit_session_event(bigint,bigint,bigint,bigint,uuid,integer,text,text) FROM PUBLIC,anon,authenticated,service_role,ai_leadflow_api,ai_leadflow_worker,ai_leadflow_rag_bot;
GRANT EXECUTE ON FUNCTION leadflow_rag_review.bind_edit_prompt(bigint,bigint,uuid,bigint),leadflow_rag_review.edit_session_event(bigint,bigint,bigint,bigint,uuid,integer,text,text) TO ai_leadflow_rag_bot;
