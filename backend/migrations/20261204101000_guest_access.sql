BEGIN;

ALTER TABLE leadflow_privacy.privacy_consents
    ADD COLUMN guest_expires_at timestamptz,
    ADD COLUMN guest_revoked_at timestamptz,
    ADD COLUMN guest_last_used_at timestamptz,
    ADD COLUMN guest_last_rotated_at timestamptz;

UPDATE leadflow_privacy.privacy_consents
SET guest_expires_at = granted_at + interval '30 days'
WHERE access_digest IS NOT NULL;

CREATE FUNCTION leadflow_privacy.set_initial_guest_expiration()
RETURNS trigger LANGUAGE plpgsql SET search_path TO '' AS $$
BEGIN
    IF NEW.access_digest IS NOT NULL THEN
        NEW.guest_expires_at := NEW.granted_at + interval '30 days';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER set_initial_guest_expiration BEFORE INSERT ON leadflow_privacy.privacy_consents
FOR EACH ROW EXECUTE FUNCTION leadflow_privacy.set_initial_guest_expiration();

CREATE FUNCTION leadflow_privacy.use_guest_code(p_lead uuid, p_digest text, p_replacement text DEFAULT NULL)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path TO '' AS $$
    WITH updated AS (
        UPDATE leadflow_privacy.privacy_consents
        SET guest_last_used_at = statement_timestamp(),
            guest_last_rotated_at = CASE WHEN p_replacement IS NULL THEN guest_last_rotated_at ELSE statement_timestamp() END,
            guest_expires_at = CASE WHEN p_replacement IS NULL THEN guest_expires_at ELSE statement_timestamp() + interval '30 days' END,
            access_digest = coalesce(p_replacement, access_digest)
        WHERE lead_id = p_lead AND access_digest = p_digest AND user_id IS NULL
          AND guest_revoked_at IS NULL AND guest_expires_at > statement_timestamp()
          AND (p_replacement IS NULL OR (p_replacement ~ '^[0-9a-f]{64}$' AND p_replacement <> access_digest))
        RETURNING 1
    )
    SELECT EXISTS (SELECT FROM updated)
$$;

REVOKE ALL ON FUNCTION leadflow_privacy.set_initial_guest_expiration() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION leadflow_privacy.use_guest_code(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION leadflow_privacy.use_guest_code(uuid, text, text) TO ai_leadflow_api;

COMMIT;
