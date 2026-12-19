import { createHash, randomUUID } from "node:crypto";
import { SampAiError } from "../core/errors.js";
import type { AuthenticatedAdapterIdentity } from "./adapter-registry.js";
import type {
  PostgresClientLike,
  PostgresPoolLike
} from "./postgres-adapter-task-queue.js";

export interface PostgresAdapterCredentialOptions {
  readonly label?: string;
  readonly expiresAt?: Date | string;
}

export interface CreatedPostgresAdapterCredential {
  readonly credentialId: string;
}

/**
 * Shared bearer-token authenticator backed by PostgreSQL.
 * Only a SHA-256 digest is persisted; callers are responsible for securely
 * delivering the high-entropy plaintext token to the adapter exactly once.
 */
export class PostgresBearerAdapterAuthenticator {
  constructor(private readonly pool: PostgresPoolLike) {}

  async addCredential(
    token: string,
    identity: AuthenticatedAdapterIdentity,
    options: PostgresAdapterCredentialOptions = {}
  ): Promise<CreatedPostgresAdapterCredential> {
    this.assertToken(token);
    this.assertIdentity(identity);
    const { expiresAt, label } = this.validateOptions(options);

    return this.withClient(async (client) => {
      const result = await client.query(
        "INSERT INTO samp_ai_adapter_credentials (" +
          "credential_id, server_instance_id, adapter_id, token_digest, label, expires_at" +
        ") VALUES ($1::uuid, $2, $3, $4, $5, $6::timestamptz) " +
        "ON CONFLICT (token_digest) DO NOTHING RETURNING credential_id",
        [randomUUID(), identity.serverInstanceId, identity.adapterId, this.digest(token), label, expiresAt]
      );
      const row = result.rows[0];
      if (!row || typeof row.credential_id !== "string") {
        throw new SampAiError(
          "This adapter bearer token is already registered.",
          "ADAPTER_CREDENTIAL_DUPLICATE"
        );
      }
      return Object.freeze({ credentialId: row.credential_id });
    });
  }

  async authenticate(
    authorizationHeader: string | undefined
  ): Promise<AuthenticatedAdapterIdentity | undefined> {
    if (!authorizationHeader) return undefined;
    const match = /^Bearer ([A-Za-z0-9._~-]{32,512})$/.exec(authorizationHeader);
    const token = match?.[1];
    if (!token) return undefined;

    return this.withClient(async (client) => {
      const result = await client.query(
        "SELECT server_instance_id, adapter_id FROM samp_ai_adapter_credentials " +
        "WHERE token_digest = $1 AND revoked_at IS NULL " +
        "AND (expires_at IS NULL OR expires_at > clock_timestamp())",
        [this.digest(token)]
      );
      const row = result.rows[0];
      if (
        !row ||
        typeof row.server_instance_id !== "string" ||
        typeof row.adapter_id !== "string"
      ) {
        return undefined;
      }
      return Object.freeze({
        serverInstanceId: row.server_instance_id,
        adapterId: row.adapter_id
      });
    });
  }

  async revokeCredential(token: string): Promise<boolean> {
    if (!/^[A-Za-z0-9._~-]{32,512}$/.test(token)) return false;
    return this.withClient(async (client) => {
      const result = await client.query(
        "UPDATE samp_ai_adapter_credentials SET revoked_at = clock_timestamp() " +
        "WHERE token_digest = $1 AND revoked_at IS NULL RETURNING credential_id",
        [this.digest(token)]
      );
      return result.rows.length > 0;
    });
  }

  /**
   * Atomically installs a replacement token and revokes the previous token.
   * Both records are changed in one transaction, so rotation cannot leave a
   * partially-applied credential state.
   */
  async rotateCredential(
    currentToken: string,
    replacementToken: string,
    options: PostgresAdapterCredentialOptions = {}
  ): Promise<CreatedPostgresAdapterCredential> {
    this.assertToken(currentToken);
    this.assertToken(replacementToken);
    if (this.digest(currentToken) === this.digest(replacementToken)) {
      throw new SampAiError("Replacement token must differ from the current token.", "ADAPTER_CREDENTIAL_INVALID");
    }
    const { expiresAt, label } = this.validateOptions(options);

    return this.withTransaction(async (client) => {
      const current = await client.query(
        "SELECT server_instance_id, adapter_id FROM samp_ai_adapter_credentials " +
        "WHERE token_digest = $1 AND revoked_at IS NULL " +
        "AND (expires_at IS NULL OR expires_at > clock_timestamp()) FOR UPDATE",
        [this.digest(currentToken)]
      );
      const prior = current.rows[0];
      if (
        !prior ||
        typeof prior.server_instance_id !== "string" ||
        typeof prior.adapter_id !== "string"
      ) {
        throw new SampAiError("The current adapter credential is not active.", "ADAPTER_CREDENTIAL_NOT_FOUND");
      }

      const credentialId = randomUUID();
      const inserted = await client.query(
        "INSERT INTO samp_ai_adapter_credentials (" +
          "credential_id, server_instance_id, adapter_id, token_digest, label, expires_at" +
        ") VALUES ($1::uuid, $2, $3, $4, $5, $6::timestamptz) " +
        "ON CONFLICT (token_digest) DO NOTHING RETURNING credential_id",
        [
          credentialId,
          prior.server_instance_id,
          prior.adapter_id,
          this.digest(replacementToken),
          label,
          expiresAt
        ]
      );
      if (!inserted.rows[0]) {
        throw new SampAiError(
          "The replacement adapter bearer token is already registered.",
          "ADAPTER_CREDENTIAL_DUPLICATE"
        );
      }

      const revoked = await client.query(
        "UPDATE samp_ai_adapter_credentials SET revoked_at = clock_timestamp() " +
        "WHERE token_digest = $1 AND revoked_at IS NULL RETURNING credential_id",
        [this.digest(currentToken)]
      );
      if (!revoked.rows[0]) {
        throw new SampAiError("The current adapter credential changed during rotation.", "ADAPTER_CREDENTIAL_CONFLICT");
      }
      return Object.freeze({ credentialId });
    });
  }

  private assertToken(token: string): void {
    if (!/^[A-Za-z0-9._~-]{32,512}$/.test(token)) {
      throw new SampAiError(
        "Adapter bearer tokens must contain 32-512 URL-safe characters.",
        "ADAPTER_CREDENTIAL_INVALID"
      );
    }
  }

  private assertIdentity(identity: AuthenticatedAdapterIdentity): void {
    if (
      typeof identity.adapterId !== "string" ||
      identity.adapterId.trim().length === 0 ||
      identity.adapterId.length > 128 ||
      typeof identity.serverInstanceId !== "string" ||
      identity.serverInstanceId.trim().length === 0 ||
      identity.serverInstanceId.length > 128
    ) {
      throw new SampAiError("Adapter credential identity is invalid.", "ADAPTER_IDENTITY_INVALID");
    }
  }

  private validateOptions(options: PostgresAdapterCredentialOptions): {
    expiresAt: string | null;
    label: string | null;
  } {
    const label = options.label ?? null;
    if (label !== null && (typeof label !== "string" || label.length > 128)) {
      throw new SampAiError("Adapter credential label must be at most 128 characters.", "ADAPTER_CREDENTIAL_INVALID");
    }

    if (options.expiresAt === undefined) return { expiresAt: null, label };
    const date = options.expiresAt instanceof Date
      ? options.expiresAt
      : new Date(options.expiresAt);
    if (!Number.isFinite(date.getTime()) || date.getTime() <= Date.now()) {
      throw new SampAiError("Adapter credential expiry must be a valid future timestamp.", "ADAPTER_CREDENTIAL_INVALID");
    }
    return { expiresAt: date.toISOString(), label };
  }

  private digest(token: string): string {
    return createHash("sha256").update(token, "utf8").digest("hex");
  }

  private async withClient<T>(operation: (client: PostgresClientLike) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      return await operation(client);
    } finally {
      client.release();
    }
  }

  private async withTransaction<T>(operation: (client: PostgresClientLike) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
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
          // Preserve the original database error.
        }
      }
      throw error;
    } finally {
      client.release();
    }
  }
}
