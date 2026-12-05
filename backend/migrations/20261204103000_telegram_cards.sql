BEGIN;
CREATE TABLE leadflow_internal.telegram_cards (
    lead_id uuid PRIMARY KEY REFERENCES public.leads(id),
    chat_id bigint NOT NULL CHECK (chat_id > 0),
    message_id integer NOT NULL CHECK (message_id > 0),
    expires_at timestamptz NOT NULL DEFAULT (now() + interval '7 days'),
    UNIQUE (chat_id, message_id)
);
ALTER TABLE leadflow_internal.telegram_cards ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE leadflow_internal.telegram_cards FROM PUBLIC, anon, authenticated, ai_leadflow_api, ai_leadflow_worker;

CREATE FUNCTION leadflow_internal.is_telegram_card(p_lead uuid, p_manager bigint, p_chat bigint, p_message integer)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $$
    SELECT p_chat = p_manager AND leadflow_internal.integration_allowed(p_lead) AND EXISTS (
        SELECT FROM leadflow_internal.telegram_cards
        WHERE lead_id = p_lead AND chat_id = p_chat AND message_id = p_message
          AND expires_at > statement_timestamp()
    )
$$;
REVOKE ALL ON FUNCTION leadflow_internal.is_telegram_card(uuid, bigint, bigint, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION leadflow_internal.is_telegram_card(uuid, bigint, bigint, integer) TO ai_leadflow_api;
COMMIT;
