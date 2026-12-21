-- Scoped, immutable mapping object-group template revisions and publication state.
-- Apply after 0010_provider_usage_budget_policy_audit.sql.
-- Restrict application privileges on the revision/event tables to INSERT/SELECT.

CREATE TABLE IF NOT EXISTS samp_ai_mapping_templates (
    template_uuid UUID PRIMARY KEY,
    server_instance_id TEXT NOT NULL CHECK (length(server_instance_id) BETWEEN 1 AND 128),
    project_id TEXT NOT NULL CHECK (length(project_id) BETWEEN 1 AND 128),
    template_key TEXT NOT NULL CHECK (
        length(template_key) BETWEEN 1 AND 128
        AND template_key ~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'
    ),
    created_by TEXT NOT NULL CHECK (
        length(created_by) BETWEEN 1 AND 128
        AND created_by ~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'
    ),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT samp_ai_mapping_template_scope_key_unique
        UNIQUE (server_instance_id, project_id, template_key),
    CONSTRAINT samp_ai_mapping_template_scope_uuid_unique
        UNIQUE (template_uuid, server_instance_id, project_id)
);

CREATE TABLE IF NOT EXISTS samp_ai_mapping_template_revisions (
    revision_id UUID PRIMARY KEY,
    template_uuid UUID NOT NULL,
    version TEXT NOT NULL CHECK (
        length(version) BETWEEN 5 AND 80
        AND version ~ '^[0-9]+[.][0-9]+[.][0-9]+(-[0-9A-Za-z.-]+)?$'
    ),
    template_data JSONB NOT NULL CHECK (jsonb_typeof(template_data) = 'object'),
    content_hash TEXT NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
    parent_revision_id UUID,
    source_request_id TEXT NOT NULL CHECK (
        length(source_request_id) BETWEEN 8 AND 128
        AND source_request_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'
    ),
    created_by TEXT NOT NULL CHECK (
        length(created_by) BETWEEN 1 AND 128
        AND created_by ~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'
    ),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT samp_ai_mapping_template_revision_template_fk
        FOREIGN KEY (template_uuid)
        REFERENCES samp_ai_mapping_templates (template_uuid)
        ON DELETE RESTRICT,
    CONSTRAINT samp_ai_mapping_template_revision_parent_fk
        FOREIGN KEY (template_uuid, parent_revision_id)
        REFERENCES samp_ai_mapping_template_revisions (template_uuid, revision_id)
        ON DELETE RESTRICT,
    CONSTRAINT samp_ai_mapping_template_revision_scope_id_unique
        UNIQUE (template_uuid, revision_id),
    CONSTRAINT samp_ai_mapping_template_revision_version_unique
        UNIQUE (template_uuid, version),
    CONSTRAINT samp_ai_mapping_template_revision_request_unique
        UNIQUE (template_uuid, source_request_id)
);

CREATE INDEX IF NOT EXISTS samp_ai_mapping_template_revision_history_idx
    ON samp_ai_mapping_template_revisions (template_uuid, created_at DESC, revision_id DESC);

CREATE TABLE IF NOT EXISTS samp_ai_mapping_template_state (
    template_uuid UUID PRIMARY KEY,
    published_revision_id UUID,
    is_deprecated BOOLEAN NOT NULL DEFAULT FALSE,
    updated_by TEXT NOT NULL CHECK (
        length(updated_by) BETWEEN 1 AND 128
        AND updated_by ~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'
    ),
    change_reason TEXT NOT NULL CHECK (length(change_reason) BETWEEN 1 AND 2048),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT samp_ai_mapping_template_state_template_fk
        FOREIGN KEY (template_uuid)
        REFERENCES samp_ai_mapping_templates (template_uuid)
        ON DELETE RESTRICT,
    CONSTRAINT samp_ai_mapping_template_state_published_revision_fk
        FOREIGN KEY (template_uuid, published_revision_id)
        REFERENCES samp_ai_mapping_template_revisions (template_uuid, revision_id)
        ON DELETE RESTRICT,
    CONSTRAINT samp_ai_mapping_template_state_deprecated_check
        CHECK (NOT is_deprecated OR published_revision_id IS NULL)
);

CREATE TABLE IF NOT EXISTS samp_ai_mapping_template_events (
    event_id UUID PRIMARY KEY,
    template_uuid UUID NOT NULL,
    revision_id UUID,
    event_type TEXT NOT NULL CHECK (
        event_type IN ('revision_created', 'published', 'deprecated')
    ),
    changed_by TEXT NOT NULL CHECK (
        length(changed_by) BETWEEN 1 AND 128
        AND changed_by ~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'
    ),
    change_reason TEXT NOT NULL CHECK (length(change_reason) BETWEEN 1 AND 2048),
    occurred_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT samp_ai_mapping_template_event_template_fk
        FOREIGN KEY (template_uuid)
        REFERENCES samp_ai_mapping_templates (template_uuid)
        ON DELETE RESTRICT,
    CONSTRAINT samp_ai_mapping_template_event_revision_fk
        FOREIGN KEY (template_uuid, revision_id)
        REFERENCES samp_ai_mapping_template_revisions (template_uuid, revision_id)
        ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS samp_ai_mapping_template_event_history_idx
    ON samp_ai_mapping_template_events (template_uuid, occurred_at DESC, event_id DESC);
