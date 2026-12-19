-- Scoped actor permissions and append-only grant/revocation events.
-- Apply after 0005_mapping_approval_decision_audit.sql.

CREATE TABLE IF NOT EXISTS samp_ai_actor_permission_grants (
    grant_id UUID PRIMARY KEY,
    actor_id TEXT NOT NULL CHECK (length(actor_id) BETWEEN 1 AND 128),
    server_instance_id TEXT NOT NULL CHECK (length(server_instance_id) BETWEEN 1 AND 128),
    project_id TEXT CHECK (project_id IS NULL OR length(project_id) BETWEEN 1 AND 128),
    permission TEXT NOT NULL CHECK (
        permission ~ '^[a-z][a-z0-9]*(\.[a-z][a-z0-9_-]*)+$'
    ),
    granted_by TEXT NOT NULL CHECK (length(granted_by) BETWEEN 1 AND 128),
    grant_reason TEXT NOT NULL CHECK (length(grant_reason) BETWEEN 1 AND 2048),
    granted_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    revoked_at TIMESTAMPTZ,
    revoked_by TEXT,
    revocation_reason TEXT,
    CONSTRAINT samp_ai_actor_permission_revocation_consistent
        CHECK (
            (revoked_at IS NULL AND revoked_by IS NULL AND revocation_reason IS NULL)
            OR
            (revoked_at IS NOT NULL AND revoked_by IS NOT NULL
                AND length(revoked_by) BETWEEN 1 AND 128
                AND revocation_reason IS NOT NULL
                AND length(revocation_reason) BETWEEN 1 AND 2048)
        )
);

CREATE UNIQUE INDEX IF NOT EXISTS samp_ai_actor_permission_active_unique_idx
    ON samp_ai_actor_permission_grants
       (actor_id, server_instance_id, COALESCE(project_id, ''), permission)
    WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS samp_ai_actor_permission_resolve_idx
    ON samp_ai_actor_permission_grants
       (actor_id, server_instance_id, project_id, permission)
    WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS samp_ai_actor_permission_events (
    event_id UUID PRIMARY KEY,
    grant_id UUID NOT NULL,
    actor_id TEXT NOT NULL CHECK (length(actor_id) BETWEEN 1 AND 128),
    server_instance_id TEXT NOT NULL CHECK (length(server_instance_id) BETWEEN 1 AND 128),
    project_id TEXT CHECK (project_id IS NULL OR length(project_id) BETWEEN 1 AND 128),
    permission TEXT NOT NULL CHECK (
        permission ~ '^[a-z][a-z0-9]*(\.[a-z][a-z0-9_-]*)+$'
    ),
    event_type TEXT NOT NULL CHECK (event_type IN ('granted', 'revoked')),
    changed_by TEXT NOT NULL CHECK (length(changed_by) BETWEEN 1 AND 128),
    reason TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 2048),
    occurred_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT samp_ai_actor_permission_event_grant_fk
        FOREIGN KEY (grant_id)
        REFERENCES samp_ai_actor_permission_grants (grant_id)
        ON DELETE RESTRICT,
    CONSTRAINT samp_ai_actor_permission_event_unique
        UNIQUE (grant_id, event_type)
);

CREATE INDEX IF NOT EXISTS samp_ai_actor_permission_event_scope_time_idx
    ON samp_ai_actor_permission_events
       (server_instance_id, project_id, occurred_at DESC, event_id DESC);

CREATE INDEX IF NOT EXISTS samp_ai_actor_permission_event_actor_time_idx
    ON samp_ai_actor_permission_events
       (server_instance_id, actor_id, occurred_at DESC);
