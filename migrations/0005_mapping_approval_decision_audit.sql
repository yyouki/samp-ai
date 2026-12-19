-- Immutable audit records for final mapping approval decisions.
-- Apply after 0004_mapping_revisions_approvals_audit.sql.

CREATE TABLE IF NOT EXISTS samp_ai_mapping_approval_decisions (
    decision_id UUID PRIMARY KEY,
    approval_request_id UUID NOT NULL UNIQUE,
    server_instance_id TEXT NOT NULL CHECK (length(server_instance_id) BETWEEN 1 AND 128),
    project_id TEXT NOT NULL CHECK (length(project_id) BETWEEN 1 AND 128),
    tool_id TEXT NOT NULL CHECK (length(tool_id) BETWEEN 1 AND 128),
    revision_id UUID NOT NULL,
    draft_hash CHAR(64) NOT NULL CHECK (draft_hash ~ '^[0-9a-f]{64}$'),
    decision TEXT NOT NULL CHECK (decision IN ('approved', 'rejected')),
    decided_by TEXT NOT NULL CHECK (length(decided_by) BETWEEN 1 AND 128),
    decided_at TIMESTAMPTZ NOT NULL,
    rejection_reason TEXT,
    approval_id TEXT,
    key_id TEXT,
    receipt_issued_at TIMESTAMPTZ,
    receipt_expires_at TIMESTAMPTZ,
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT samp_ai_approval_decision_request_fk
        FOREIGN KEY (approval_request_id)
        REFERENCES samp_ai_mapping_approval_requests (approval_request_id)
        ON DELETE RESTRICT,
    CONSTRAINT samp_ai_approval_decision_revision_fk
        FOREIGN KEY (server_instance_id, project_id, revision_id)
        REFERENCES samp_ai_mapping_draft_revisions (server_instance_id, project_id, revision_id)
        ON DELETE RESTRICT,
    CONSTRAINT samp_ai_approval_decision_consistent
        CHECK (
            (decision = 'approved' AND approval_id IS NOT NULL
                AND rejection_reason IS NULL)
            OR
            (decision = 'rejected' AND approval_id IS NULL
                AND rejection_reason IS NOT NULL)
        )
);

CREATE INDEX IF NOT EXISTS samp_ai_approval_decision_scope_time_idx
    ON samp_ai_mapping_approval_decisions
       (server_instance_id, project_id, decided_at DESC, decision_id DESC);

CREATE INDEX IF NOT EXISTS samp_ai_approval_decision_actor_time_idx
    ON samp_ai_mapping_approval_decisions
       (server_instance_id, decided_by, decided_at DESC);

-- Backfill decisions made before this audit table existed.
INSERT INTO samp_ai_mapping_approval_decisions (
    decision_id, approval_request_id, server_instance_id, project_id,
    tool_id, revision_id, draft_hash, decision, decided_by, decided_at,
    rejection_reason, approval_id, key_id, receipt_issued_at, receipt_expires_at
)
SELECT
    gen_random_uuid(),
    approval_request_id,
    server_instance_id,
    project_id,
    tool_id,
    revision_id,
    lower(draft_hash),
    status,
    resolved_by,
    resolved_at,
    rejection_reason,
    approval_id,
    CASE WHEN receipt_data IS NOT NULL THEN receipt_data ->> 'keyId' END,
    CASE WHEN receipt_data IS NOT NULL
        THEN NULLIF(receipt_data ->> 'issuedAt', '')::timestamptz END,
    CASE WHEN receipt_data IS NOT NULL
        THEN NULLIF(receipt_data ->> 'expiresAt', '')::timestamptz END
FROM samp_ai_mapping_approval_requests
WHERE status IN ('approved', 'rejected')
ON CONFLICT (approval_request_id) DO NOTHING;
