# PostgreSQL Conversation Storage

> Language: English | Bahasa Indonesia (id/POSTGRESQL_CONVERSATIONS.md) · Documentation index (INDEX.md)

## Scope

PostgresAgentConversationStore implements the provider-neutral ConversationStore interface. It persists agent messages through an injected PostgreSQL pool and adds no database-driver runtime dependency to the core.

Apply migrations in order, ending with 0008_postgres_conversations.sql after 0007_scoped_autonomy_policies.sql.

## Scope isolation

AgentRunner derives each conversation key from this JSON tuple:

    JSON.stringify([serverInstanceId, actorSubject, projectId ?? null, sessionId])

The store validates the key and separates server, actor, optional project, and session scopes. Reusing a session ID in another project or under another actor does not expose the original history.

## Append and retention

Each append runs in one PostgreSQL transaction. It creates or locks the exact conversation row, allocates monotonically increasing sequence numbers, inserts the complete batch, updates the sequence, and prunes messages older than the configured retention limit. Concurrent append batches cannot interleave. Loads return the newest messages in chronological order.

Defaults are 500 messages per load, 5,000 retained messages per conversation, 100 messages per append, 256 KiB per append batch, and 20,000 characters per message. Constructor options can change these values within hard limits.

The ConversationStore port includes `acquireTurn(conversationKey, signal)`. AgentRunner obtains this exclusive lock before loading history and holds it through provider calls, tool dispatch, and the final append. The PostgreSQL implementation uses a session-level advisory lock on a dedicated pooled connection, so separate Node.js processes coordinate through the same database. Lock waiting is cancellation-aware and bounded to 30 seconds; if the lock is not acquired, the run returns a timeout/cancelled result without calling the provider. Because a turn keeps one connection reserved while store operations use the pool, configure the pool with enough capacity for the number of concurrent active turns plus their database queries (at minimum two connections for one active turn). The in-memory implementation uses a FIFO per-key mutex and coordinates only within that process.

## Wiring

    import { AgentRunner, PostgresAgentConversationStore } from "samp-ai";

    const conversations = new PostgresAgentConversationStore(pool);
    const runner = new AgentRunner(
      provider,
      conversations,
      skills,
      dispatcher,
      executionContexts
    );

InMemoryAgentConversationStore remains available for tests and local development. PostgresAgentConversationStore.clear(conversationKey) acquires the same turn lock before deleting the exact conversation scope and its messages; call it only after the host authorizes the actor's deletion request.

## Privacy and operations

Conversation rows contain user text, assistant responses, and tool output. Restrict database access to the AI host, encrypt database storage and backups through deployment controls, define a retention policy, and avoid storing secrets or unnecessary player personal data in prompts or tool results. The per-conversation message cap is not a global database quota. Production hosts should enforce global storage limits and size the PostgreSQL pool for active turns plus store queries.

This module does not provide a dashboard, search, export, cross-project memory, or production identity provider.
