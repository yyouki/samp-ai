-- SAMP.AI transactional PostgreSQL task queue.
-- Apply once before constructing PostgresAdapterTaskQueue.

CREATE TABLE IF NOT EXISTS samp_ai_adapter_tasks (
    task_id UUID PRIMARY KEY,
    server_instance_id TEXT NOT NULL CHECK (length(server_instance_id) BETWEEN 1 AND 128),
    adapter_id TEXT NOT NULL CHECK (length(adapter_id) BETWEEN 1 AND 128),
    action_id TEXT NOT NULL CHECK (length(action_id) BETWEEN 1 AND 128),
    payload JSONB NOT NULL,
    payload_hash CHAR(64) NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
    required_capabilities TEXT[] NOT NULL CHECK (cardinality(required_capabilities) > 0),
    idempotency_key VARCHAR(128) NOT NULL CHECK (idempotency_key ~ '^[A-Za-z0-9._:-]{8,128}$'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    expires_at TIMESTAMPTZ NOT NULL,
    attempts SMALLINT NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 10),
    max_attempts SMALLINT NOT NULL CHECK (max_attempts BETWEEN 1 AND 10),
    state TEXT NOT NULL CHECK (
        state IN ('queued', 'leased', 'succeeded', 'partially_succeeded', 'failed', 'expired')
    ),
    is_idempotent BOOLEAN NOT NULL,
    lease_token_hash CHAR(64),
    lease_expires_at TIMESTAMPTZ,
    result_data JSONB,
    CONSTRAINT samp_ai_task_idempotency_unique
        UNIQUE (server_instance_id, adapter_id, idempotency_key),
    CONSTRAINT samp_ai_task_attempts_within_limit
        CHECK (attempts <= max_attempts),
    CONSTRAINT samp_ai_task_lease_state_consistent
        CHECK (
            (state = 'leased' AND lease_token_hash IS NOT NULL AND lease_expires_at IS NOT NULL)
            OR
            (state <> 'leased' AND lease_token_hash IS NULL AND lease_expires_at IS NULL)
        ),
    CONSTRAINT samp_ai_task_lease_hash_valid
        CHECK (lease_token_hash IS NULL OR lease_token_hash ~ '^[0-9a-f]{64}$'),
    CONSTRAINT samp_ai_task_expiry_after_creation
        CHECK (expires_at > created_at)
);

CREATE INDEX IF NOT EXISTS samp_ai_task_claim_idx
    ON samp_ai_adapter_tasks (server_instance_id, adapter_id, created_at, task_id)
    WHERE state = 'queued';

CREATE INDEX IF NOT EXISTS samp_ai_task_lease_expiry_idx
    ON samp_ai_adapter_tasks (lease_expires_at)
    WHERE state = 'leased';

CREATE INDEX IF NOT EXISTS samp_ai_task_ttl_idx
    ON samp_ai_adapter_tasks (expires_at)
    WHERE state IN ('queued', 'leased');

CREATE INDEX IF NOT EXISTS samp_ai_task_retention_idx
    ON samp_ai_adapter_tasks (created_at)
    WHERE state IN ('succeeded', 'partially_succeeded', 'failed', 'expired');
