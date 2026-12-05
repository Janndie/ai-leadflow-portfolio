-- Applies on new PostgreSQL connections made with the runtime login.
ALTER ROLE ai_leadflow_api SET statement_timeout = '12s';
