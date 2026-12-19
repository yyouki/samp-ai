-- Durable mapping draft revisions, approval requests/receipts, and tool audit events.
-- Apply after 0001_adapter_task_queue.sql through 0003_adapter_registry_and_credentials.sql.

CREATE TABLE IF NOT EXISTS samp_ai_mapping_draft_revisions (
    revision_id UUID PRIMARY KEY,
    server_instance_id TEXT NOT NULL CHECK (length(server_instance_id) BETWEEN 1 AND 128),
    project_id TEXT NOT NULL CHECK (length(project_id) BETWEEN 1 AND 128),
    draft_id TEXT NOT NULL CHECK (length(draft_id) BETWEEN 1 AND 128),
    object_id TEXT NOT NULL CHECK (length(object_id) BETWEEN 1 AND 128),
    model_id INTEGER NOT NULL CHECK (model_id BETWEEN 1 AND 65535),
    parent_revision_id UUID,
    source_request_id VARCHAR(128) NOT NULL CHECK (source_request_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$'),
    content_data JSONB NOT NULL CHECK (jsonb_typeof(content_data) = 'object'),
    content_hash CHAR(64) NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
    created_by TEXT NOT NULL CHECK (length(created_by) BETWEEN 1 AND 128),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT samp_ai_mapping_revision_scope_unique
        UNIQUE (server_instance_id, project_id, revision_id),
    CONSTRAINT samp_ai_mapping_revision_request_unique
        UNIQUE (server_instance_id, project_id, source_request_id),
    CONSTRAINT samp_ai_mapping_revision_parent_fk
        FOREIGN KEY (server_instance_id, project_id, parent_revision_id)
        REFERENCES samp_ai_mapping_draft_revisions (server_instance_id, project_id, revision_id)
        ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS samp_ai_mapping_revision_history_idx
    ON samp_ai_mapping_draft_revisions (server_instance_id, project_id, created_at DESC, revision_id DESC);

CREATE INDEX IF NOT EXISTS samp_ai_mapping_revision_object_idx
    ON samp_ai_mapping_draft_revisions (server_instance_id, project_id, object_id, created_at DESC);

CREATE TABLE IF NOT EXISTS samp_ai_mapping_approval_requests (
    approval_request_id UUID PRIMARY KEY,
    server_instance_id TEXT NOT NULL CHECK (length(server_instance_id) BETWEEN 1 AND 128),
    project_id TEXT NOT NULL CHECK (length(project_id) BETWEEN 1 AND 128),
    request_id VARCHAR(128) NOT NULL CHECK (request_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$'),
    tool_id TEXT NOT NULL CHECK (length(tool_id) BETWEEN 1 AND 128),
    revision_id UUID NOT NULL,
    draft_hash CHAR(64) NOT NULL CHECK (draft_hash ~ '^[0-9a-f]{64}$'),
    requested_by TEXT NOT NULL CHECK (length(requested_by) BETWEEN 1 AND 128),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    resolved_at TIMESTAMPTZ,
    resolved_by TEXT,
    approval_id TEXT UNIQUE,
    receipt_data JSONB,
    rejection_reason TEXT,
    CONSTRAINT samp_ai_approval_request_unique
        UNIQUE (server_instance_id, request_id),
    CONSTRAINT samp_ai_approval_revision_fk
        FOREIGN KEY (server_instance_id, project_id, revision_id)
        REFERENCES samp_ai_mapping_draft_revisions (server_instance_id, project_id, revision_id)
        ON DELETE RESTRICT,
    CONSTRAINT samp_ai_approval_resolution_consistent
        CHECK (
            (status = 'pending' AND resolved_at IS NULL AND resolved_by IS NULL
                AND approval_id IS NULL AND receipt_data IS NULL AND rejection_reason IS NULL)
            OR
            (status = 'approved' AND resolved_at IS NOT NULL AND resolved_by IS NOT NULL
                AND approval_id IS NOT NULL AND receipt_data IS NOT NULL AND rejection_reason IS NULL)
            OR
            (status = 'rejected' AND resolved_at IS NOT NULL AND resolved_by IS NOT NULL
                AND approval_id IS NULL AND receipt_data IS NULL AND rejection_reason IS NOT NULL)
        )
);

CREATE INDEX IF NOT EXISTS samp_ai_approval_pending_idx
    ON samp_ai_mapping_approval_requests (server_instance_id, project_id, created_at)
    WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS samp_ai_approval_revision_idx
    ON samp_ai_mapping_approval_requests (server_instance_id, project_id, revision_id);

CREATE TABLE IF NOT EXISTS samp_ai_audit_events (
    audit_id UUID PRIMARY KEY,
    event TEXT NOT NULL CHECK (event IN ('tool.denied', 'tool.started', 'tool.succeeded', 'tool.failed')),
    tool_id TEXT NOT NULL CHECK (length(tool_id) BETWEEN 1 AND 128),
    actor_id TEXT NOT NULL CHECK (length(actor_id) BETWEEN 1 AND 128),
    server_instance_id TEXT NOT NULL CHECK (length(server_instance_id) BETWEEN 1 AND 128),
    project_id TEXT CHECK (project_id IS NULL OR length(project_id) BETWEEN 1 AND 128),
    event_at TIMESTAMPTZ NOT NULL,
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    details JSONB CHECK (details IS NULL OR jsonb_typeof(details) = 'object')
);

CREATE INDEX IF NOT EXISTS samp_ai_audit_scope_time_idx
    ON samp_ai_audit_events (server_instance_id, project_id, event_at DESC, audit_id DESC);

CREATE INDEX IF NOT EXISTS samp_ai_audit_actor_time_idx
    ON samp_ai_audit_events (server_instance_id, actor_id, event_at DESC);
