-- Shared adapter registry and bearer-token credential storage.
-- Apply after 0001_adapter_task_queue.sql and 0002_adapter_operation_ledger.sql.

CREATE TABLE IF NOT EXISTS samp_ai_adapters (
    server_instance_id TEXT NOT NULL CHECK (length(server_instance_id) BETWEEN 1 AND 128),
    adapter_id TEXT NOT NULL CHECK (length(adapter_id) BETWEEN 1 AND 128),
    protocol TEXT NOT NULL CHECK (length(protocol) BETWEEN 1 AND 128),
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 128),
    version TEXT NOT NULL CHECK (length(version) BETWEEN 1 AND 64),
    runtime TEXT NOT NULL CHECK (length(runtime) BETWEEN 1 AND 64),
    runtime_version TEXT CHECK (runtime_version IS NULL OR length(runtime_version) BETWEEN 1 AND 64),
    capabilities TEXT[] NOT NULL CHECK (cardinality(capabilities) > 0),
    limits JSONB NOT NULL CHECK (
        jsonb_typeof(limits) = 'object'
        AND limits ? 'maxOperationsPerBatch'
        AND limits ? 'maxObjectsPerProject'
    ),
    connected_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT samp_ai_adapters_pk PRIMARY KEY (server_instance_id, adapter_id)
);

CREATE INDEX IF NOT EXISTS samp_ai_adapters_heartbeat_idx
    ON samp_ai_adapters (last_seen_at);

CREATE INDEX IF NOT EXISTS samp_ai_adapters_server_idx
    ON samp_ai_adapters (server_instance_id, adapter_id);

CREATE TABLE IF NOT EXISTS samp_ai_adapter_credentials (
    credential_id UUID PRIMARY KEY,
    server_instance_id TEXT NOT NULL CHECK (length(server_instance_id) BETWEEN 1 AND 128),
    adapter_id TEXT NOT NULL CHECK (length(adapter_id) BETWEEN 1 AND 128),
    token_digest CHAR(64) NOT NULL UNIQUE CHECK (token_digest ~ '^[0-9a-f]{64}$'),
    label TEXT CHECK (label IS NULL OR length(label) <= 128),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    expires_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ,
    CONSTRAINT samp_ai_adapter_credential_expiry_valid
        CHECK (expires_at IS NULL OR expires_at > created_at)
);

CREATE INDEX IF NOT EXISTS samp_ai_adapter_credentials_identity_idx
    ON samp_ai_adapter_credentials (server_instance_id, adapter_id);

CREATE INDEX IF NOT EXISTS samp_ai_adapter_credentials_active_idx
    ON samp_ai_adapter_credentials (token_digest)
    WHERE revoked_at IS NULL;
