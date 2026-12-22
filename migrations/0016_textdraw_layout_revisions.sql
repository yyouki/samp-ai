-- Append-only, server/project-scoped TextDraw layout revisions.
-- Apply after migrations 0001 through 0015.

CREATE TABLE IF NOT EXISTS samp_ai_textdraw_layout_revisions (
    revision_id UUID PRIMARY KEY,
    server_instance_id TEXT NOT NULL CHECK (length(server_instance_id) BETWEEN 1 AND 128),
    project_id TEXT NOT NULL CHECK (length(project_id) BETWEEN 1 AND 128),
    layout_id TEXT NOT NULL CHECK (layout_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
    parent_revision_id UUID,
    source_request_id VARCHAR(128) NOT NULL
        CHECK (source_request_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$'),
    layout_data JSONB NOT NULL CHECK (jsonb_typeof(layout_data) = 'object'),
    content_hash CHAR(64) NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
    created_by TEXT NOT NULL CHECK (length(created_by) BETWEEN 1 AND 128),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT samp_ai_textdraw_revision_scope_unique
        UNIQUE (server_instance_id, project_id, layout_id, revision_id),
    CONSTRAINT samp_ai_textdraw_revision_request_unique
        UNIQUE (server_instance_id, project_id, layout_id, source_request_id),
    CONSTRAINT samp_ai_textdraw_revision_parent_fk
        FOREIGN KEY (server_instance_id, project_id, layout_id, parent_revision_id)
        REFERENCES samp_ai_textdraw_layout_revisions
            (server_instance_id, project_id, layout_id, revision_id)
        ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS samp_ai_textdraw_revision_history_idx
    ON samp_ai_textdraw_layout_revisions
        (server_instance_id, project_id, layout_id, created_at DESC, revision_id DESC);

CREATE INDEX IF NOT EXISTS samp_ai_textdraw_revision_scope_idx
    ON samp_ai_textdraw_layout_revisions
        (server_instance_id, project_id, created_at DESC, revision_id DESC);

-- A database trigger makes revision rows append-only even if a caller bypasses the TypeScript store.
CREATE OR REPLACE FUNCTION samp_ai_reject_textdraw_revision_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'TextDraw layout revisions are immutable'
        USING ERRCODE = '55000';
END;
$$;

DROP TRIGGER IF EXISTS samp_ai_textdraw_revision_immutable_rows
    ON samp_ai_textdraw_layout_revisions;
CREATE TRIGGER samp_ai_textdraw_revision_immutable_rows
    BEFORE UPDATE OR DELETE ON samp_ai_textdraw_layout_revisions
    FOR EACH ROW EXECUTE FUNCTION samp_ai_reject_textdraw_revision_mutation();

DROP TRIGGER IF EXISTS samp_ai_textdraw_revision_immutable_truncate
    ON samp_ai_textdraw_layout_revisions;
CREATE TRIGGER samp_ai_textdraw_revision_immutable_truncate
    BEFORE TRUNCATE ON samp_ai_textdraw_layout_revisions
    FOR EACH STATEMENT EXECUTE FUNCTION samp_ai_reject_textdraw_revision_mutation();
