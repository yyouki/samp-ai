-- Durable conversation history scoped to server, actor, project, and session.
-- Apply after 0007_scoped_autonomy_policies.sql.
-- Conversation text may contain user-provided data; enforce host access and retention controls.

CREATE TABLE IF NOT EXISTS samp_ai_conversations (
    conversation_id UUID PRIMARY KEY,
    server_instance_id TEXT NOT NULL CHECK (length(server_instance_id) BETWEEN 1 AND 128),
    actor_id TEXT NOT NULL CHECK (length(actor_id) BETWEEN 1 AND 256),
    project_id TEXT CHECK (project_id IS NULL OR length(project_id) BETWEEN 1 AND 128),
    session_id TEXT NOT NULL CHECK (length(session_id) BETWEEN 1 AND 128),
    next_sequence BIGINT NOT NULL DEFAULT 1 CHECK (next_sequence >= 1),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE UNIQUE INDEX IF NOT EXISTS samp_ai_conversations_scope_unique_idx
    ON samp_ai_conversations
       (server_instance_id, actor_id, COALESCE(project_id, ''), session_id);

CREATE INDEX IF NOT EXISTS samp_ai_conversations_server_updated_idx
    ON samp_ai_conversations (server_instance_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS samp_ai_conversation_messages (
    conversation_id UUID NOT NULL,
    sequence_number BIGINT NOT NULL CHECK (sequence_number >= 1),
    message JSONB NOT NULL CHECK (jsonb_typeof(message) = 'object'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (conversation_id, sequence_number),
    CONSTRAINT samp_ai_conversation_message_conversation_fk
        FOREIGN KEY (conversation_id)
        REFERENCES samp_ai_conversations (conversation_id)
        ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS samp_ai_conversation_messages_created_idx
    ON samp_ai_conversation_messages (created_at DESC);
