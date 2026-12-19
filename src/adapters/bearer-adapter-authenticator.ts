import { createHash, timingSafeEqual } from "node:crypto";
import type { AuthenticatedAdapterIdentity } from "./adapter-registry.js";
import type { BearerAdapterCredentialPersistence } from "./adapter-runtime-state-persistence.js";

interface StoredCredential {
  readonly digest: Buffer;
  readonly identity: AuthenticatedAdapterIdentity;
}

/**
 * Development authenticator. Store only token digests, in memory by default.
 * An optional persistence port can retain digests across single-process restarts.
 * Production deployments should use a secret manager or transactional database.
 */
export class InMemoryBearerAdapterAuthenticator {
  private readonly credentials: StoredCredential[] = [];

  constructor(
    private readonly persistence?: BearerAdapterCredentialPersistence
  ) {
    const persisted = this.persistence?.load();
    if (persisted !== undefined) this.restore(persisted);
  }

  addCredential(
    token: string,
    identity: AuthenticatedAdapterIdentity
  ): void {
    if (token.length < 32 || token.length > 512) {
      throw new Error("Adapter bearer tokens must contain between 32 and 512 characters.");
    }

    if (!identity.adapterId.trim() || !identity.serverInstanceId.trim()) {
      throw new Error("Adapter identity fields must be non-empty.");
    }

    if (this.credentials.length >= 10_000) {
      throw new Error("The adapter credential limit has been reached.");
    }

    const digest = createHash("sha256").update(token, "utf8").digest();
    const duplicate = this.credentials.some((credential) =>
      timingSafeEqual(credential.digest, digest)
    );

    if (duplicate) {
      throw new Error("This adapter bearer token is already registered.");
    }

    const credential: StoredCredential = {
      digest,
      identity: Object.freeze({
        adapterId: identity.adapterId,
        serverInstanceId: identity.serverInstanceId
      })
    };

    // Persist before changing memory so a storage failure cannot create split state.
    this.persistCredentials([...this.credentials, credential]);
    this.credentials.push(credential);
  }

  async authenticate(
    authorizationHeader: string | undefined
  ): Promise<AuthenticatedAdapterIdentity | undefined> {
    if (!authorizationHeader) return undefined;

    const match = /^Bearer ([A-Za-z0-9._~-]{32,512})$/.exec(authorizationHeader);
    if (!match?.[1]) return undefined;

    const digest = createHash("sha256").update(match[1], "utf8").digest();

    // Compare every stored digest to reduce token-position timing differences.
    let matched: AuthenticatedAdapterIdentity | undefined;
    for (const credential of this.credentials) {
      const equal = timingSafeEqual(credential.digest, digest);
      if (equal) matched = credential.identity;
    }

    return matched;
  }

  revokeCredential(token: string): boolean {
    const digest = createHash("sha256").update(token, "utf8").digest();
    const index = this.credentials.findIndex((credential) =>
      timingSafeEqual(credential.digest, digest)
    );

    if (index < 0) return false;

    const next = this.credentials.filter((_, credentialIndex) =>
      credentialIndex !== index
    );
    this.persistCredentials(next);
    this.credentials.splice(index, 1);
    return true;
  }

  private persistCredentials(credentials: readonly StoredCredential[]): void {
    this.persistence?.save({
      version: 1,
      // Only SHA-256 hex digests are written; plaintext bearer tokens never enter storage.
      credentials: credentials.map((credential) => ({
        digest: credential.digest.toString("hex"),
        identity: credential.identity
      }))
    });
  }

  private restore(snapshot: unknown): void {
    if (
      !isRecord(snapshot) ||
      snapshot.version !== 1 ||
      !Array.isArray(snapshot.credentials) ||
      snapshot.credentials.length > 10_000
    ) {
      throw new Error("Persisted adapter credential snapshot is invalid or unsupported.");
    }

    const seenDigests = new Set<string>();

    for (const value of snapshot.credentials) {
      if (
        !isRecord(value) ||
        typeof value.digest !== "string" ||
        !/^[0-9a-f]{64}$/i.test(value.digest) ||
        !isRecord(value.identity) ||
        typeof value.identity.adapterId !== "string" ||
        !value.identity.adapterId.trim() ||
        typeof value.identity.serverInstanceId !== "string" ||
        !value.identity.serverInstanceId.trim()
      ) {
        throw new Error("Persisted adapter credential snapshot contains an invalid record.");
      }

      const digestHex = value.digest.toLowerCase();
      if (seenDigests.has(digestHex)) {
        throw new Error("Persisted adapter credential snapshot contains a duplicate digest.");
      }

      seenDigests.add(digestHex);
      this.credentials.push({
        digest: Buffer.from(digestHex, "hex"),
        identity: Object.freeze({
          adapterId: value.identity.adapterId,
          serverInstanceId: value.identity.serverInstanceId
        })
      });
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
