-- Durable worker operation intent/result ledger.
-- Apply after 0001_adapter_task_queue.sql.

CREATE TABLE IF NOT EXISTS samp_ai_adapter_operations (
    operation_id UUID NOT NULL,
    server_instance_id TEXT NOT NULL CHECK (length(server_instance_id) BETWEEN 1 AND 128),
    adapter_id TEXT NOT NULL CHECK (length(adapter_id) BETWEEN 1 AND 128),
    action_id TEXT NOT NULL CHECK (length(action_id) BETWEEN 1 AND 128),
    payload_hash CHAR(64) NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
    worker_session_id VARCHAR(128) NOT NULL CHECK (worker_session_id ~ '^[A-Za-z0-9._:-]{8,128}$'),
    status TEXT NOT NULL CHECK (status IN ('started', 'completed', 'outcome_unknown')),
    started_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    completed_at TIMESTAMPTZ,
    outcome_unknown_at TIMESTAMPTZ,
    result_data JSONB,
    result_hash CHAR(64),
    CONSTRAINT samp_ai_operation_pk
        PRIMARY KEY (server_instance_id, adapter_id, operation_id),
    CONSTRAINT samp_ai_operation_result_hash_valid
        CHECK (result_hash IS NULL OR result_hash ~ '^[0-9a-f]{64}$'),
    CONSTRAINT samp_ai_operation_completed_consistent
        CHECK (
            (status = 'completed' AND result_data IS NOT NULL
                AND result_hash IS NOT NULL AND completed_at IS NOT NULL
                AND outcome_unknown_at IS NULL)
            OR
            (status = 'started' AND result_data IS NULL
                AND result_hash IS NULL AND completed_at IS NULL
                AND outcome_unknown_at IS NULL)
            OR
            (status = 'outcome_unknown' AND result_data IS NULL
                AND result_hash IS NULL AND completed_at IS NULL
                AND outcome_unknown_at IS NOT NULL)
        )
);

CREATE INDEX IF NOT EXISTS samp_ai_operation_unknown_idx
    ON samp_ai_adapter_operations (server_instance_id, adapter_id, started_at)
    WHERE status = 'outcome_unknown';

CREATE INDEX IF NOT EXISTS samp_ai_operation_completed_idx
    ON samp_ai_adapter_operations (completed_at)
    WHERE status = 'completed';
