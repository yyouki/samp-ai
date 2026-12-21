-- Append-only history of provider/model budget policy changes.
-- Apply after 0009_provider_usage_budgets.sql.
-- Restrict the application database role to INSERT/SELECT on this audit table.

CREATE TABLE IF NOT EXISTS samp_ai_provider_usage_policy_events (
    event_id UUID PRIMARY KEY,
    policy_id UUID NOT NULL,
    server_instance_id TEXT NOT NULL CHECK (length(server_instance_id) BETWEEN 1 AND 128),
    actor_id TEXT NOT NULL CHECK (length(actor_id) BETWEEN 1 AND 128),
    project_id TEXT CHECK (project_id IS NULL OR length(project_id) BETWEEN 1 AND 128),
    provider_id TEXT NOT NULL CHECK (provider_id ~ '^[a-z][a-z0-9._-]{0,63}$'),
    model_id TEXT NOT NULL CHECK (length(model_id) BETWEEN 1 AND 128),
    previous_policy JSONB CHECK (
        previous_policy IS NULL OR jsonb_typeof(previous_policy) = 'object'
    ),
    next_policy JSONB NOT NULL CHECK (jsonb_typeof(next_policy) = 'object'),
    changed_by TEXT NOT NULL CHECK (length(changed_by) BETWEEN 1 AND 128),
    change_reason TEXT NOT NULL CHECK (length(change_reason) BETWEEN 1 AND 2048),
    occurred_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT samp_ai_provider_usage_policy_event_policy_fk
        FOREIGN KEY (policy_id)
        REFERENCES samp_ai_provider_usage_policies (policy_id)
        ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS samp_ai_provider_usage_policy_event_scope_time_idx
    ON samp_ai_provider_usage_policy_events
       (server_instance_id, actor_id, project_id, provider_id, model_id, occurred_at DESC, event_id DESC);

CREATE INDEX IF NOT EXISTS samp_ai_provider_usage_policy_event_policy_time_idx
    ON samp_ai_provider_usage_policy_events
       (policy_id, occurred_at DESC, event_id DESC);
