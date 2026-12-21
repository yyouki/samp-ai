-- Provider/model-specific usage limits, reservations, and usage accounting.
-- Apply after 0008_postgres_conversations.sql.
-- Policy mutation must be exposed only through a trusted host authorization boundary.

CREATE TABLE IF NOT EXISTS samp_ai_provider_usage_policies (
    policy_id UUID PRIMARY KEY,
    server_instance_id TEXT NOT NULL CHECK (length(server_instance_id) BETWEEN 1 AND 128),
    actor_id TEXT NOT NULL CHECK (length(actor_id) BETWEEN 1 AND 128),
    project_id TEXT CHECK (project_id IS NULL OR length(project_id) BETWEEN 1 AND 128),
    provider_id TEXT NOT NULL CHECK (provider_id ~ '^[a-z][a-z0-9._-]{0,63}$'),
    model_id TEXT NOT NULL CHECK (length(model_id) BETWEEN 1 AND 128),
    max_input_tokens_per_request BIGINT NOT NULL CHECK (max_input_tokens_per_request > 0),
    max_output_tokens_per_request BIGINT NOT NULL CHECK (max_output_tokens_per_request > 0),
    daily_token_limit BIGINT CHECK (daily_token_limit IS NULL OR daily_token_limit >= 0),
    monthly_token_limit BIGINT CHECK (monthly_token_limit IS NULL OR monthly_token_limit >= 0),
    input_cost_micros_per_million_tokens BIGINT NOT NULL CHECK (input_cost_micros_per_million_tokens >= 0),
    cached_input_cost_micros_per_million_tokens BIGINT NOT NULL CHECK (cached_input_cost_micros_per_million_tokens >= 0),
    output_cost_micros_per_million_tokens BIGINT NOT NULL CHECK (output_cost_micros_per_million_tokens >= 0),
    daily_cost_limit_micros BIGINT CHECK (daily_cost_limit_micros IS NULL OR daily_cost_limit_micros >= 0),
    monthly_cost_limit_micros BIGINT CHECK (monthly_cost_limit_micros IS NULL OR monthly_cost_limit_micros >= 0),
    updated_by TEXT NOT NULL CHECK (length(updated_by) BETWEEN 1 AND 128),
    change_reason TEXT NOT NULL CHECK (length(change_reason) BETWEEN 1 AND 2048),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE UNIQUE INDEX IF NOT EXISTS samp_ai_provider_usage_policy_scope_unique_idx
    ON samp_ai_provider_usage_policies
       (server_instance_id, actor_id, COALESCE(project_id, ''), provider_id, model_id);

CREATE INDEX IF NOT EXISTS samp_ai_provider_usage_policy_lookup_idx
    ON samp_ai_provider_usage_policies
       (server_instance_id, actor_id, project_id, provider_id, model_id);

CREATE TABLE IF NOT EXISTS samp_ai_provider_usage_periods (
    policy_id UUID NOT NULL,
    period_kind TEXT NOT NULL CHECK (period_kind IN ('day', 'month')),
    period_start DATE NOT NULL,
    input_tokens_used BIGINT NOT NULL DEFAULT 0 CHECK (input_tokens_used >= 0),
    output_tokens_used BIGINT NOT NULL DEFAULT 0 CHECK (output_tokens_used >= 0),
    tokens_reserved BIGINT NOT NULL DEFAULT 0 CHECK (tokens_reserved >= 0),
    cost_micros_used BIGINT NOT NULL DEFAULT 0 CHECK (cost_micros_used >= 0),
    cost_micros_reserved BIGINT NOT NULL DEFAULT 0 CHECK (cost_micros_reserved >= 0),
    PRIMARY KEY (policy_id, period_kind, period_start),
    CONSTRAINT samp_ai_provider_usage_period_policy_fk
        FOREIGN KEY (policy_id)
        REFERENCES samp_ai_provider_usage_policies (policy_id)
        ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS samp_ai_provider_usage_reservations (
    reservation_id UUID PRIMARY KEY,
    policy_id UUID NOT NULL,
    request_id TEXT NOT NULL CHECK (length(request_id) BETWEEN 1 AND 128),
    day_period_start DATE NOT NULL,
    month_period_start DATE NOT NULL,
    input_tokens_reserved BIGINT NOT NULL CHECK (input_tokens_reserved > 0),
    output_tokens_reserved BIGINT NOT NULL CHECK (output_tokens_reserved > 0),
    cost_micros_reserved BIGINT NOT NULL CHECK (cost_micros_reserved >= 0),
    status TEXT NOT NULL DEFAULT 'reserved'
        CHECK (status IN ('reserved', 'settled', 'released', 'expired')),
    actual_input_tokens BIGINT CHECK (actual_input_tokens IS NULL OR actual_input_tokens >= 0),
    actual_output_tokens BIGINT CHECK (actual_output_tokens IS NULL OR actual_output_tokens >= 0),
    actual_cost_micros BIGINT CHECK (actual_cost_micros IS NULL OR actual_cost_micros >= 0),
    usage_reported BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    expires_at TIMESTAMPTZ NOT NULL,
    finalized_at TIMESTAMPTZ,
    CONSTRAINT samp_ai_provider_usage_reservation_policy_fk
        FOREIGN KEY (policy_id)
        REFERENCES samp_ai_provider_usage_policies (policy_id)
        ON DELETE RESTRICT,
    CONSTRAINT samp_ai_provider_usage_reservation_finalized_check
        CHECK (
            (status = 'reserved' AND finalized_at IS NULL)
            OR
            (status <> 'reserved' AND finalized_at IS NOT NULL)
        )
);

CREATE UNIQUE INDEX IF NOT EXISTS samp_ai_provider_usage_reservation_request_unique_idx
    ON samp_ai_provider_usage_reservations (policy_id, request_id);

CREATE INDEX IF NOT EXISTS samp_ai_provider_usage_reservation_expiry_idx
    ON samp_ai_provider_usage_reservations (policy_id, expires_at)
    WHERE status = 'reserved';

CREATE INDEX IF NOT EXISTS samp_ai_provider_usage_reservation_created_idx
    ON samp_ai_provider_usage_reservations (policy_id, created_at DESC);
