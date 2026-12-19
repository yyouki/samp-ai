-- Server/project autonomy policy with immutable change history.
-- Apply after 0006_scoped_actor_permissions.sql.

CREATE TABLE IF NOT EXISTS samp_ai_autonomy_policies (
    policy_id UUID PRIMARY KEY,
    server_instance_id TEXT NOT NULL CHECK (length(server_instance_id) BETWEEN 1 AND 128),
    project_id TEXT CHECK (project_id IS NULL OR length(project_id) BETWEEN 1 AND 128),
    mode TEXT NOT NULL CHECK (
        mode IN ('observe', 'suggest', 'draft_only', 'apply_with_approval', 'restricted_automation')
    ),
    auto_allowed_tool_ids JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (
        jsonb_typeof(auto_allowed_tool_ids) = 'array'
        AND jsonb_array_length(auto_allowed_tool_ids) <= 200
    ),
    updated_by TEXT NOT NULL CHECK (length(updated_by) BETWEEN 1 AND 128),
    change_reason TEXT NOT NULL CHECK (length(change_reason) BETWEEN 1 AND 2048),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT samp_ai_autonomy_policy_allowlist_mode_consistent
        CHECK (
            mode = 'restricted_automation'
            OR jsonb_array_length(auto_allowed_tool_ids) = 0
        )
);

CREATE UNIQUE INDEX IF NOT EXISTS samp_ai_autonomy_policy_scope_unique_idx
    ON samp_ai_autonomy_policies
       (server_instance_id, COALESCE(project_id, ''));

CREATE INDEX IF NOT EXISTS samp_ai_autonomy_policy_project_lookup_idx
    ON samp_ai_autonomy_policies
       (server_instance_id, project_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS samp_ai_autonomy_policy_events (
    event_id UUID PRIMARY KEY,
    policy_id UUID NOT NULL,
    server_instance_id TEXT NOT NULL CHECK (length(server_instance_id) BETWEEN 1 AND 128),
    project_id TEXT CHECK (project_id IS NULL OR length(project_id) BETWEEN 1 AND 128),
    previous_policy JSONB,
    next_policy JSONB NOT NULL CHECK (jsonb_typeof(next_policy) = 'object'),
    changed_by TEXT NOT NULL CHECK (length(changed_by) BETWEEN 1 AND 128),
    reason TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 2048),
    occurred_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT samp_ai_autonomy_policy_event_policy_fk
        FOREIGN KEY (policy_id)
        REFERENCES samp_ai_autonomy_policies (policy_id)
        ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS samp_ai_autonomy_policy_event_scope_time_idx
    ON samp_ai_autonomy_policy_events
       (server_instance_id, project_id, occurred_at DESC, event_id DESC);

CREATE INDEX IF NOT EXISTS samp_ai_autonomy_policy_event_policy_time_idx
    ON samp_ai_autonomy_policy_events
       (policy_id, occurred_at DESC);
