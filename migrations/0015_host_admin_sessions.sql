-- Durable host-admin browser sessions, token digests, and append-only lifecycle audit.
-- Apply after 0014_mapping_server_object_recreation_approvals.sql.

CREATE TABLE IF NOT EXISTS samp_ai_host_admin_sessions (
    session_id UUID PRIMARY KEY,
    subject TEXT NOT NULL CHECK (
        length(subject) BETWEEN 1 AND 512
        AND subject = btrim(subject)
    ),
    session_token_digest CHAR(64) NOT NULL UNIQUE
        CHECK (session_token_digest ~ '^[0-9a-f]{64}$'),
    csrf_token_digest CHAR(64) NOT NULL
        CHECK (csrf_token_digest ~ '^[0-9a-f]{64}$'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    expires_at TIMESTAMPTZ NOT NULL,
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    revoked_at TIMESTAMPTZ,
    CONSTRAINT samp_ai_host_admin_session_expiry_check
        CHECK (expires_at > created_at),
    CONSTRAINT samp_ai_host_admin_session_revocation_check
        CHECK (revoked_at IS NULL OR revoked_at >= created_at)
);

CREATE INDEX IF NOT EXISTS samp_ai_host_admin_sessions_subject_active_idx
    ON samp_ai_host_admin_sessions (subject, expires_at DESC)
    WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS samp_ai_host_admin_sessions_active_token_idx
    ON samp_ai_host_admin_sessions (session_token_digest, expires_at)
    WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS samp_ai_host_admin_session_events (
    event_id UUID PRIMARY KEY,
    session_id UUID NOT NULL
        REFERENCES samp_ai_host_admin_sessions(session_id) ON DELETE RESTRICT,
    subject TEXT NOT NULL CHECK (length(subject) BETWEEN 1 AND 512),
    event_type TEXT NOT NULL CHECK (event_type IN ('issued', 'revoked', 'rotated')),
    actor_subject TEXT NOT NULL CHECK (length(actor_subject) BETWEEN 1 AND 512),
    related_session_id UUID
        REFERENCES samp_ai_host_admin_sessions(session_id) ON DELETE RESTRICT,
    reason TEXT CHECK (reason IS NULL OR length(reason) BETWEEN 1 AND 1024),
    occurred_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT samp_ai_host_admin_session_event_related_check
        CHECK (related_session_id IS NULL OR related_session_id <> session_id)
);

CREATE INDEX IF NOT EXISTS samp_ai_host_admin_session_events_subject_idx
    ON samp_ai_host_admin_session_events (subject, occurred_at DESC, event_id DESC);

CREATE INDEX IF NOT EXISTS samp_ai_host_admin_session_events_session_idx
    ON samp_ai_host_admin_session_events (session_id, occurred_at DESC);
