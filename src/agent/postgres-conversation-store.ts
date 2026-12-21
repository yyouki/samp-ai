import { randomUUID } from "node:crypto";
import { SampAiError } from "../core/errors.js";
import type { AgentMessage, ConversationStore, ProviderToolCall } from "./contracts.js";
import type { PostgresClientLike, PostgresPoolLike } from "../adapters/postgres-adapter-task-queue.js";

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const DEFAULT_MAX_LOAD_MESSAGES = 500;
const DEFAULT_MAX_STORED_MESSAGES = 5000;
const DEFAULT_MAX_BATCH_MESSAGES = 100;
const DEFAULT_MAX_BATCH_BYTES = 256 * 1024;
const DEFAULT_MAX_MESSAGE_CHARS = 20_000;
const TURN_LOCK_RETRY_MS = 25;

export interface AgentConversationSummary {
  readonly sessionId: string;
  readonly title: string;
  readonly preview: string;
  readonly messageCount: number;
  readonly updatedAt: string;
}

export interface PostgresAgentConversationStoreOptions {
  readonly maxLoadMessages?: number;
  readonly maxStoredMessages?: number;
  readonly maxBatchMessages?: number;
  readonly maxBatchBytes?: number;
  readonly maxMessageChars?: number;
}

interface ConversationScope {
  readonly serverInstanceId: string;
  readonly actorId: string;
  readonly projectId?: string;
  readonly sessionId: string;
}

interface ConversationRow extends Record<string, unknown> {
  conversation_id: string;
  next_sequence: string | number;
}

function fail(message: string, code: string): never {
  throw new SampAiError(message, code);
}

function assertText(value: unknown, field: string, maximum: number): string {
  if (
    typeof value !== "string" ||
    value.trim().length === 0 ||
    value.length > maximum ||
    Array.from(value).some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  ) {
    fail(field + " must contain 1-" + maximum + " printable characters.", "CONVERSATION_INPUT_INVALID");
  }
  return value;
}

function parseConversationKey(conversationKey: string): ConversationScope {
  let tuple: unknown;
  try {
    tuple = JSON.parse(conversationKey) as unknown;
  } catch {
    return fail("Conversation key must be a JSON scope tuple.", "CONVERSATION_KEY_INVALID");
  }
  if (!Array.isArray(tuple) || tuple.length !== 4) {
    return fail("Conversation key must contain server, actor, project, and session scope.", "CONVERSATION_KEY_INVALID");
  }

  const serverInstanceId = assertText(tuple[0], "serverInstanceId", 128);
  const actorId = assertText(tuple[1], "actorId", 256);
  const projectId = tuple[2] === null ? undefined : assertText(tuple[2], "projectId", 128);
  const sessionId = assertText(tuple[3], "sessionId", 128);

  if (!IDENTIFIER.test(serverInstanceId) || (projectId !== undefined && !IDENTIFIER.test(projectId))) {
    fail("Server and project identifiers must use the supported identifier format.", "CONVERSATION_KEY_INVALID");
  }

  return Object.freeze({
    serverInstanceId,
    actorId,
    ...(projectId ? { projectId } : {}),
    sessionId
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cloneJsonValue(value: unknown): unknown {
  let encoded: string | undefined;
  try {
    encoded = JSON.stringify(value);
  } catch {
    fail("Conversation messages must contain JSON-compatible values.", "CONVERSATION_MESSAGE_INVALID");
  }
  if (encoded === undefined) {
    fail("Conversation messages must contain JSON-compatible values.", "CONVERSATION_MESSAGE_INVALID");
  }
  try {
    return JSON.parse(encoded) as unknown;
  } catch {
    fail("Conversation message could not be serialized as JSON.", "CONVERSATION_MESSAGE_INVALID");
  }
}

function validateToolCall(value: unknown, maxMessageChars: number): ProviderToolCall {
  if (!isRecord(value)) {
    fail("Stored conversation contains an invalid tool call.", "CONVERSATION_MESSAGE_INVALID");
  }
  const id = assertText(value.id, "toolCall.id", 256);
  const name = assertText(value.name, "toolCall.name", 128);
  const args = cloneJsonValue(value.arguments);
  const encoded = JSON.stringify(args);
  if (encoded === undefined || encoded.length > maxMessageChars) {
    fail("Tool call arguments exceed the conversation message limit.", "CONVERSATION_MESSAGE_INVALID");
  }
  return Object.freeze({ id, name, arguments: args });
}

function validateMessage(value: unknown, maxMessageChars: number): AgentMessage {
  if (!isRecord(value)) {
    fail("Conversation message must be an object.", "CONVERSATION_MESSAGE_INVALID");
  }
  const content = assertText(value.content, "message.content", maxMessageChars);

  if (value.role === "user" || value.role === "assistant") {
    const allowed = new Set(["role", "content", "toolCalls"]);
    if (Object.keys(value).some((key) => !allowed.has(key))) {
      fail("Conversation message contains unsupported fields.", "CONVERSATION_MESSAGE_INVALID");
    }
    if (value.toolCalls !== undefined) {
      if (value.role !== "assistant" || !Array.isArray(value.toolCalls) || value.toolCalls.length > 32) {
        fail("Only assistant messages may contain up to 32 tool calls.", "CONVERSATION_MESSAGE_INVALID");
      }
      const toolCalls = value.toolCalls.map((call) => validateToolCall(call, maxMessageChars));
      return Object.freeze({ role: value.role, content, toolCalls: Object.freeze(toolCalls) });
    }
    return Object.freeze({ role: value.role, content });
  }

  if (value.role === "tool") {
    const allowed = new Set(["role", "toolCallId", "name", "content"]);
    if (Object.keys(value).some((key) => !allowed.has(key))) {
      fail("Tool message contains unsupported fields.", "CONVERSATION_MESSAGE_INVALID");
    }
    return Object.freeze({
      role: "tool",
      toolCallId: assertText(value.toolCallId, "toolCallId", 256),
      name: assertText(value.name, "tool name", 128),
      content
    });
  }

  return fail("Conversation message role is not supported.", "CONVERSATION_MESSAGE_INVALID");
}

function mapMessageRow(value: unknown, maxMessageChars: number): AgentMessage {
  let parsed = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value) as unknown;
    } catch {
      return fail("PostgreSQL returned malformed conversation JSON.", "CONVERSATION_ROW_INVALID");
    }
  }
  try {
    return validateMessage(parsed, maxMessageChars);
  } catch {
    return fail("PostgreSQL returned an invalid stored conversation message.", "CONVERSATION_ROW_INVALID");
  }
}

function waitForTurnLockRetry(signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new SampAiError(
      "Conversation turn lock acquisition was cancelled.",
      "CONVERSATION_TURN_LOCK_CANCELLED"
    ));
  }

  return new Promise((resolve, reject) => {
    const finish = () => {
      signal?.removeEventListener("abort", abort);
      resolve();
    };
    const timer = setTimeout(finish, TURN_LOCK_RETRY_MS);
    const abort = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      reject(new SampAiError(
        "Conversation turn lock acquisition was cancelled.",
        "CONVERSATION_TURN_LOCK_CANCELLED"
      ));
    };
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
  });
}

function parseSequence(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    fail("PostgreSQL returned an invalid conversation sequence.", "CONVERSATION_ROW_INVALID");
  }
  return parsed;
}

async function withClient<T>(
  pool: PostgresPoolLike,
  operation: (client: PostgresClientLike) => Promise<T>
): Promise<T> {
  const client = await pool.connect();
  try {
    return await operation(client);
  } finally {
    client.release();
  }
}

async function withTransaction<T>(
  pool: PostgresPoolLike,
  operation: (client: PostgresClientLike) => Promise<T>
): Promise<T> {
  const client = await pool.connect();
  let started = false;
  try {
    await client.query("BEGIN");
    started = true;
    const result = await operation(client);
    await client.query("COMMIT");
    started = false;
    return result;
  } catch (error) {
    if (started) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // Preserve the original storage error.
      }
    }
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Durable PostgreSQL conversation history.
 * Scope: [serverInstanceId, actorSubject, projectId|null, sessionId].
 */
export class PostgresAgentConversationStore implements ConversationStore {
  private readonly maxLoadMessages: number;
  private readonly maxStoredMessages: number;
  private readonly maxBatchMessages: number;
  private readonly maxBatchBytes: number;
  private readonly maxMessageChars: number;

  constructor(
    private readonly pool: PostgresPoolLike,
    options: PostgresAgentConversationStoreOptions = {}
  ) {
    this.maxLoadMessages = options.maxLoadMessages ?? DEFAULT_MAX_LOAD_MESSAGES;
    this.maxStoredMessages = options.maxStoredMessages ?? DEFAULT_MAX_STORED_MESSAGES;
    this.maxBatchMessages = options.maxBatchMessages ?? DEFAULT_MAX_BATCH_MESSAGES;
    this.maxBatchBytes = options.maxBatchBytes ?? DEFAULT_MAX_BATCH_BYTES;
    this.maxMessageChars = options.maxMessageChars ?? DEFAULT_MAX_MESSAGE_CHARS;

    for (const [name, value, minimum, maximum] of [
      ["maxLoadMessages", this.maxLoadMessages, 1, 10_000],
      ["maxStoredMessages", this.maxStoredMessages, 1, 100_000],
      ["maxBatchMessages", this.maxBatchMessages, 1, 1000],
      ["maxBatchBytes", this.maxBatchBytes, 1024, 4 * 1024 * 1024],
      ["maxMessageChars", this.maxMessageChars, 1, 100_000]
    ] as const) {
      if (!Number.isInteger(value) || value < minimum || value > maximum) {
        throw new Error(name + " is outside its supported range.");
      }
    }
  }

  /**
   * Holds a PostgreSQL session advisory lock on a dedicated pooled connection.
   * The lock is shared across application processes using the same database.
   */
  async acquireTurn(
    conversationKey: string,
    signal?: AbortSignal
  ): Promise<{ release(): Promise<void> }> {
    if (typeof conversationKey !== "string" || conversationKey.length === 0) {
      fail("Conversation key is required for turn locking.", "CONVERSATION_KEY_INVALID");
    }
    if (signal?.aborted) {
      fail("Conversation turn lock acquisition was cancelled.", "CONVERSATION_TURN_LOCK_CANCELLED");
    }

    const client = await this.pool.connect();
    try {
      while (true) {
        if (signal?.aborted) {
          fail("Conversation turn lock acquisition was cancelled.", "CONVERSATION_TURN_LOCK_CANCELLED");
        }
        const result = await client.query(
          "SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS acquired",
          [conversationKey]
        );
        if (result.rows[0]?.acquired === true) break;
        await waitForTurnLockRetry(signal);
      }
    } catch (error) {
      client.release(error instanceof Error ? error : new Error("Conversation turn lock acquisition failed."));
      throw error;
    }

    let released = false;
    return {
      release: async () => {
        if (released) return;
        released = true;
        try {
          const result = await client.query(
            "SELECT pg_advisory_unlock(hashtextextended($1, 0)) AS released",
            [conversationKey]
          );
          if (result.rows[0]?.released !== true) {
            fail("PostgreSQL did not release the conversation turn lock.", "CONVERSATION_TURN_LOCK_LOST");
          }
        } catch (error) {
          // Discard a client that may still own a session-level advisory lock.
          client.release(error instanceof Error ? error : new Error("Conversation turn unlock failed."));
          throw error;
        }
        client.release();
      }
    };
  }

  /**
   * Lists one actor's conversations within an exact server/project scope.
   * The caller must authorize the actor before invoking this read.
   */
  async listConversations(
    serverInstanceId: string,
    actorId: string,
    projectId: string,
    limit = 50
  ): Promise<readonly AgentConversationSummary[]> {
    if (!IDENTIFIER.test(serverInstanceId) || !IDENTIFIER.test(projectId)) {
      fail("Server and project identifiers must use the supported identifier format.", "CONVERSATION_INPUT_INVALID");
    }
    assertText(actorId, "actorId", 256);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      fail("Conversation list limit must be between 1 and 100.", "CONVERSATION_QUERY_INVALID");
    }

    const result = await withClient(this.pool, (client) => client.query(
      "SELECT c.session_id, c.updated_at, " +
        "COUNT(m.sequence_number)::integer AS message_count, " +
        "COALESCE((SELECT LEFT(first_user.message->>'content', 240) " +
          "FROM samp_ai_conversation_messages first_user " +
          "WHERE first_user.conversation_id = c.conversation_id " +
            "AND first_user.message->>'role' = 'user' " +
          "ORDER BY first_user.sequence_number ASC LIMIT 1), '') AS title, " +
        "COALESCE((SELECT LEFT(last_message.message->>'content', 240) " +
          "FROM samp_ai_conversation_messages last_message " +
          "WHERE last_message.conversation_id = c.conversation_id " +
          "ORDER BY last_message.sequence_number DESC LIMIT 1), '') AS preview " +
      "FROM samp_ai_conversations c " +
      "LEFT JOIN samp_ai_conversation_messages m ON m.conversation_id = c.conversation_id " +
      "WHERE c.server_instance_id = $1 AND c.actor_id = $2 AND c.project_id = $3 " +
      "GROUP BY c.conversation_id " +
      "ORDER BY c.updated_at DESC, c.conversation_id DESC LIMIT $4",
      [serverInstanceId, actorId, projectId, limit]
    ));

    return Object.freeze(result.rows.map((row) => {
      const value = row as Record<string, unknown>;
      const sessionId = value.session_id;
      const title = value.title;
      const preview = value.preview;
      const messageCount = typeof value.message_count === "number"
        ? value.message_count
        : Number(value.message_count);
      const updatedAt = value.updated_at instanceof Date
        ? value.updated_at
        : new Date(String(value.updated_at));

      if (
        typeof sessionId !== "string" ||
        sessionId.length === 0 ||
        sessionId.length > 128 ||
        Array.from(sessionId).some((character) => {
          const code = character.charCodeAt(0);
          return code < 32 || code === 127;
        }) ||
        typeof title !== "string" ||
        title.length > 240 ||
        typeof preview !== "string" ||
        preview.length > 240 ||
        !Number.isSafeInteger(messageCount) ||
        messageCount < 0 ||
        !Number.isFinite(updatedAt.getTime())
      ) {
        fail("PostgreSQL returned malformed conversation metadata.", "CONVERSATION_ROW_INVALID");
      }

      return Object.freeze({
        sessionId,
        title: title || "Untitled conversation",
        preview,
        messageCount,
        updatedAt: updatedAt.toISOString()
      });
    }));
  }

  async load(
    conversationKey: string,
    limit = this.maxLoadMessages
  ): Promise<readonly AgentMessage[]> {
    if (!Number.isInteger(limit) || limit < 1 || limit > this.maxLoadMessages) {
      fail("Conversation load limit is outside the configured maximum.", "CONVERSATION_QUERY_INVALID");
    }
    const scope = parseConversationKey(conversationKey);
    const rows = await withClient(this.pool, async (client) => {
      const result = await client.query(
        "SELECT m.message FROM samp_ai_conversations c " +
        "JOIN samp_ai_conversation_messages m ON m.conversation_id = c.conversation_id " +
        "WHERE c.server_instance_id = $1 AND c.actor_id = $2 " +
        "AND c.project_id IS NOT DISTINCT FROM $3::text AND c.session_id = $4 " +
        "ORDER BY m.sequence_number DESC LIMIT $5",
        [scope.serverInstanceId, scope.actorId, scope.projectId ?? null, scope.sessionId, limit]
      );
      return result.rows;
    });
    return Object.freeze(rows.map((row) => mapMessageRow(row.message, this.maxMessageChars)).reverse());
  }

  async append(conversationKey: string, messages: readonly AgentMessage[]): Promise<void> {
    if (!Array.isArray(messages)) {
      fail("Conversation append requires a message array.", "CONVERSATION_INPUT_INVALID");
    }
    if (messages.length === 0) return;
    if (messages.length > this.maxBatchMessages) {
      fail("Conversation append exceeds the message-count limit.", "CONVERSATION_BATCH_TOO_LARGE");
    }

    const validated = messages.map((message) => validateMessage(message, this.maxMessageChars));
    const encoded = validated.map((message) => JSON.stringify(message));
    const totalBytes = encoded.reduce((sum, item) => sum + Buffer.byteLength(item, "utf8"), 0);
    if (totalBytes > this.maxBatchBytes) {
      fail("Conversation append exceeds the serialized batch-size limit.", "CONVERSATION_BATCH_TOO_LARGE");
    }

    const scope = parseConversationKey(conversationKey);
    await withTransaction(this.pool, async (client) => {
      await client.query(
        "INSERT INTO samp_ai_conversations " +
        "(conversation_id, server_instance_id, actor_id, project_id, session_id) " +
        "VALUES ($1::uuid, $2, $3, $4, $5) ON CONFLICT DO NOTHING",
        [randomUUID(), scope.serverInstanceId, scope.actorId, scope.projectId ?? null, scope.sessionId]
      );
      const selected = await client.query(
        "SELECT conversation_id, next_sequence FROM samp_ai_conversations " +
        "WHERE server_instance_id = $1 AND actor_id = $2 " +
        "AND project_id IS NOT DISTINCT FROM $3::text AND session_id = $4 FOR UPDATE",
        [scope.serverInstanceId, scope.actorId, scope.projectId ?? null, scope.sessionId]
      );
      const row = selected.rows[0] as ConversationRow | undefined;
      if (!row || typeof row.conversation_id !== "string") {
        fail("PostgreSQL did not return the locked conversation row.", "CONVERSATION_STORAGE_FAILED");
      }

      const firstSequence = parseSequence(row.next_sequence);
      if (firstSequence > Number.MAX_SAFE_INTEGER - validated.length) {
        fail("Conversation sequence has reached its safe integer limit.", "CONVERSATION_SEQUENCE_EXHAUSTED");
      }
      for (let index = 0; index < validated.length; index += 1) {
        await client.query(
          "INSERT INTO samp_ai_conversation_messages " +
          "(conversation_id, sequence_number, message) VALUES ($1::uuid, $2::bigint, $3::jsonb)",
          [row.conversation_id, String(firstSequence + index), encoded[index]]
        );
      }

      const nextSequence = firstSequence + validated.length;
      await client.query(
        "UPDATE samp_ai_conversations SET next_sequence = $2::bigint, updated_at = clock_timestamp() " +
        "WHERE conversation_id = $1::uuid",
        [row.conversation_id, String(nextSequence)]
      );
      // Retain only the configured tail per conversation.
      const pruneThrough = nextSequence - 1 - this.maxStoredMessages;
      if (pruneThrough > 0) {
        await client.query(
          "DELETE FROM samp_ai_conversation_messages " +
          "WHERE conversation_id = $1::uuid AND sequence_number <= $2::bigint",
          [row.conversation_id, String(pruneThrough)]
        );
      }
    });
  }

  /** Delete exactly one server/actor/project/session scope; authorize at the host boundary. */
  async clear(conversationKey: string): Promise<void> {
    const scope = parseConversationKey(conversationKey);
    const turnLock = await this.acquireTurn(conversationKey);
    try {
      await withClient(this.pool, async (client) => {
        await client.query(
          "DELETE FROM samp_ai_conversations WHERE server_instance_id = $1 AND actor_id = $2 " +
          "AND project_id IS NOT DISTINCT FROM $3::text AND session_id = $4",
          [scope.serverInstanceId, scope.actorId, scope.projectId ?? null, scope.sessionId]
        );
      });
    } finally {
      await turnLock.release();
    }
  }
}
