-- Durable inventory and lifecycle history for server-created mapping objects.
-- Apply after 0011_mapping_object_group_templates.sql.
-- This records inventory state; it does not implement adapter-side DestroyObject/restore calls.

CREATE TABLE IF NOT EXISTS samp_ai_mapping_server_objects (
    server_instance_id TEXT NOT NULL CHECK (length(server_instance_id) BETWEEN 1 AND 128),
    project_id TEXT NOT NULL CHECK (length(project_id) BETWEEN 1 AND 128),
    object_id TEXT NOT NULL CHECK (
        length(object_id) BETWEEN 1 AND 128
        AND object_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'
    ),
    revision_id UUID NOT NULL,
    snapshot_data JSONB NOT NULL CHECK (jsonb_typeof(snapshot_data) = 'object'),
    snapshot_hash TEXT NOT NULL CHECK (snapshot_hash ~ '^[0-9a-f]{64}$'),
    status TEXT NOT NULL CHECK (
        status IN (
            'create_pending', 'active', 'destroy_pending', 'destroyed',
            'restore_pending', 'outcome_unknown', 'not_created'
        )
    ),
    runtime_object_id INTEGER CHECK (
        runtime_object_id IS NULL OR runtime_object_id BETWEEN 0 AND 2147483647
    ),
    generation INTEGER NOT NULL DEFAULT 0 CHECK (generation >= 0),
    unknown_from_status TEXT CHECK (
        unknown_from_status IS NULL OR unknown_from_status IN (
            'create_pending', 'destroy_pending', 'restore_pending'
        )
    ),
    created_by TEXT NOT NULL CHECK (length(created_by) BETWEEN 1 AND 128),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_by TEXT NOT NULL CHECK (length(updated_by) BETWEEN 1 AND 128),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    last_operation_id TEXT NOT NULL CHECK (
        length(last_operation_id) BETWEEN 8 AND 128
        AND last_operation_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'
    ),
    PRIMARY KEY (server_instance_id, project_id, object_id),
    CONSTRAINT samp_ai_mapping_server_object_revision_fk
        FOREIGN KEY (server_instance_id, project_id, revision_id)
        REFERENCES samp_ai_mapping_draft_revisions (server_instance_id, project_id, revision_id)
        ON DELETE RESTRICT,
    CONSTRAINT samp_ai_mapping_server_object_unknown_state_check
        CHECK (
            (status = 'outcome_unknown' AND unknown_from_status IS NOT NULL)
            OR
            (status <> 'outcome_unknown' AND unknown_from_status IS NULL)
        ),
    CONSTRAINT samp_ai_mapping_server_object_runtime_state_check
        CHECK (
            (status = 'active' AND runtime_object_id IS NOT NULL)
            OR
            (status = 'destroy_pending' AND runtime_object_id IS NOT NULL)
            OR
            (status IN ('create_pending', 'destroyed', 'restore_pending', 'not_created')
                AND runtime_object_id IS NULL)
            OR
            status = 'outcome_unknown'
        )
);

CREATE INDEX IF NOT EXISTS samp_ai_mapping_server_objects_scope_status_idx
    ON samp_ai_mapping_server_objects
       (server_instance_id, project_id, status, updated_at DESC);

CREATE INDEX IF NOT EXISTS samp_ai_mapping_server_objects_revision_idx
    ON samp_ai_mapping_server_objects
       (server_instance_id, project_id, revision_id);

CREATE TABLE IF NOT EXISTS samp_ai_mapping_server_object_events (
    event_id UUID PRIMARY KEY,
    server_instance_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    object_id TEXT NOT NULL,
    operation_id TEXT NOT NULL CHECK (
        length(operation_id) BETWEEN 8 AND 128
        AND operation_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'
    ),
    operation_kind TEXT NOT NULL CHECK (
        operation_kind IN (
            'create_requested', 'created', 'create_not_applied',
            'destroy_requested', 'destroyed', 'restore_requested',
            'restored', 'outcome_unknown', 'reconciled'
        )
    ),
    previous_status TEXT CHECK (
        previous_status IS NULL OR previous_status IN (
            'create_pending', 'active', 'destroy_pending', 'destroyed',
            'restore_pending', 'outcome_unknown', 'not_created'
        )
    ),
    next_status TEXT NOT NULL CHECK (
        next_status IN (
            'create_pending', 'active', 'destroy_pending', 'destroyed',
            'restore_pending', 'outcome_unknown', 'not_created'
        )
    ),
    payload_hash TEXT NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
    revision_id UUID NOT NULL,
    runtime_object_id INTEGER CHECK (
        runtime_object_id IS NULL OR runtime_object_id BETWEEN 0 AND 2147483647
    ),
    generation INTEGER NOT NULL CHECK (generation >= 0),
    snapshot_data JSONB NOT NULL CHECK (jsonb_typeof(snapshot_data) = 'object'),
    snapshot_hash TEXT NOT NULL CHECK (snapshot_hash ~ '^[0-9a-f]{64}$'),
    actor_id TEXT NOT NULL CHECK (length(actor_id) BETWEEN 1 AND 128),
    reason TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 2048),
    occurred_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT samp_ai_mapping_server_object_event_object_fk
        FOREIGN KEY (server_instance_id, project_id, object_id)
        REFERENCES samp_ai_mapping_server_objects (server_instance_id, project_id, object_id)
        ON DELETE RESTRICT,
    CONSTRAINT samp_ai_mapping_server_object_event_revision_fk
        FOREIGN KEY (server_instance_id, project_id, revision_id)
        REFERENCES samp_ai_mapping_draft_revisions (server_instance_id, project_id, revision_id)
        ON DELETE RESTRICT,
    CONSTRAINT samp_ai_mapping_server_object_event_operation_unique
        UNIQUE (server_instance_id, operation_id)
);

CREATE INDEX IF NOT EXISTS samp_ai_mapping_server_object_event_history_idx
    ON samp_ai_mapping_server_object_events
       (server_instance_id, project_id, object_id, occurred_at DESC, event_id DESC);
