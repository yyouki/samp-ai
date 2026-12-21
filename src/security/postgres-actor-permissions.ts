import { randomUUID } from "node:crypto";
import { SampAiError } from "../core/errors.js";
import type {
  ActorIdentity
} from "../shared/contracts.js";
import type {
  ActorPermissionResolver
} from "./execution-context-factory.js";
import type {
  ApprovalReviewerResolver
} from "./approval-authority.js";
import type {
  TrustedRequestPrincipal
} from "./execution-context-factory.js";
import type {
  PostgresClientLike,
  PostgresPoolLike
} from "../adapters/postgres-adapter-task-queue.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const PERMISSION_PATTERN = /^[a-z][a-z0-9]*(\.[a-z][a-z0-9_-]*)+$/;

export interface ActorPermissionGrant {
  readonly grantId: string;
  readonly actorId: string;
  readonly serverInstanceId: string;
  readonly projectId?: string;
  readonly permission: string;
  readonly grantedBy: string;
  readonly grantReason: string;
  readonly grantedAt: string;
  readonly revokedAt?: string;
  readonly revokedBy?: string;
  readonly revocationReason?: string;
}

export interface GrantActorPermissionInput {
  readonly actorId: string;
  readonly serverInstanceId: string;
  readonly projectId?: string;
  readonly permission: string;
  readonly grantedBy: string;
  readonly reason: string;
}

export interface RevokeActorPermissionInput {
  readonly grantId: string;
  readonly serverInstanceId: string;
  readonly projectId?: string;
  readonly revokedBy: string;
  readonly reason: string;
}

export interface ActorPermissionGrantStore {
  grantPermission(input: GrantActorPermissionInput): Promise<ActorPermissionGrant>;
  revokePermission(input: RevokeActorPermissionInput): Promise<ActorPermissionGrant>;
}

export interface ActorProjectPermissionScope {
  readonly serverInstanceId: string;
  readonly projectId: string;
}

interface PermissionGrantRow extends Record<string, unknown> {
  grant_id: string;
  actor_id: string;
  server_instance_id: string;
  project_id: string | null;
  permission: string;
  granted_by: string;
  grant_reason: string;
  granted_at: Date | string;
  revoked_at: Date | string | null;
  revoked_by: string | null;
  revocation_reason: string | null;
}

function fail(message: string, code: string): never {
  throw new SampAiError(message, code);
}

function assertIdentifier(value: string, field: string): void {
  if (typeof value !== "string" || !IDENTIFIER_PATTERN.test(value)) {
    fail(field + " must be a safe identifier of 1-128 characters.", "ACTOR_PERMISSION_INPUT_INVALID");
  }
}

function assertPermission(value: string): void {
  if (typeof value !== "string" || !PERMISSION_PATTERN.test(value)) {
    fail("Permission must be a namespaced permission identifier.", "ACTOR_PERMISSION_INPUT_INVALID");
  }
}

function assertReason(value: string): void {
  if (
    typeof value !== "string" ||
    value.trim().length === 0 ||
    value.length > 2048 ||
    Array.from(value).some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  ) {
    fail("Permission change reason must contain 1-2048 characters without control characters.", "ACTOR_PERMISSION_INPUT_INVALID");
  }
}

function parseTimestamp(value: unknown, field: string): string {
  const date = value instanceof Date ? value : new Date(String(value));
  if (!Number.isFinite(date.getTime())) {
    fail("PostgreSQL returned an invalid " + field + " timestamp.", "ACTOR_PERMISSION_ROW_INVALID");
  }
  return date.toISOString();
}

function mapGrantRow(row: PermissionGrantRow): ActorPermissionGrant {
  if (
    !UUID_PATTERN.test(row.grant_id) ||
    !IDENTIFIER_PATTERN.test(row.actor_id) ||
    !IDENTIFIER_PATTERN.test(row.server_instance_id) ||
    (row.project_id !== null && !IDENTIFIER_PATTERN.test(row.project_id)) ||
    !PERMISSION_PATTERN.test(row.permission) ||
    !IDENTIFIER_PATTERN.test(row.granted_by) ||
    typeof row.grant_reason !== "string" ||
    row.grant_reason.length === 0 ||
    row.grant_reason.length > 2048
  ) {
    fail("PostgreSQL returned a malformed actor permission grant.", "ACTOR_PERMISSION_ROW_INVALID");
  }
  if (
    (row.revoked_at === null && (row.revoked_by !== null || row.revocation_reason !== null)) ||
    (row.revoked_at !== null && (
      typeof row.revoked_by !== "string" ||
      !IDENTIFIER_PATTERN.test(row.revoked_by) ||
      typeof row.revocation_reason !== "string" ||
      row.revocation_reason.length === 0 ||
      row.revocation_reason.length > 2048
    ))
  ) {
    fail("PostgreSQL returned an inconsistent actor permission revocation.", "ACTOR_PERMISSION_ROW_INVALID");
  }
  return Object.freeze({
    grantId: row.grant_id,
    actorId: row.actor_id,
    serverInstanceId: row.server_instance_id,
    ...(row.project_id ? { projectId: row.project_id } : {}),
    permission: row.permission,
    grantedBy: row.granted_by,
    grantReason: row.grant_reason,
    grantedAt: parseTimestamp(row.granted_at, "granted_at"),
    ...(row.revoked_at ? { revokedAt: parseTimestamp(row.revoked_at, "revoked_at") } : {}),
    ...(row.revoked_by ? { revokedBy: row.revoked_by } : {}),
    ...(row.revocation_reason ? { revocationReason: row.revocation_reason } : {})
  });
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
    const value = await operation(client);
    await client.query("COMMIT");
    started = false;
    return value;
  } catch (error) {
    if (started) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // Preserve the original authorization-storage failure.
      }
    }
    throw error;
  } finally {
    client.release();
  }
}

function permissionGrantLockKey(input: {
  readonly actorId: string;
  readonly serverInstanceId: string;
  readonly projectId?: string;
  readonly permission: string;
}): string {
  // JSON encoding is collision-safe for the tuple and contains no PostgreSQL-forbidden NUL bytes.
  return JSON.stringify([
    input.actorId,
    input.serverInstanceId,
    input.projectId ?? null,
    input.permission
  ]);
}

/** Resolves only active server-level and exact-project grants; project grants never leak across projects. */
export class PostgresActorPermissionResolver implements ActorPermissionResolver {
  constructor(private readonly pool: PostgresPoolLike) {}

  /**
   * Lists exact project scopes where the actor has every requested active permission.
   * Server-wide grants are not expanded because this table is not a project directory.
   */
  async listProjectScopes(
    actorId: string,
    requiredPermissions: readonly string[],
    limit = 200
  ): Promise<readonly ActorProjectPermissionScope[]> {
    assertIdentifier(actorId, "actorId");
    if (
      !Array.isArray(requiredPermissions) ||
      requiredPermissions.length < 1 ||
      requiredPermissions.length > 16 ||
      requiredPermissions.some((permission) =>
        typeof permission !== "string" || !PERMISSION_PATTERN.test(permission)
      ) ||
      new Set(requiredPermissions).size !== requiredPermissions.length
    ) {
      fail(
        "Required project permissions must contain 1-16 unique namespaced permission IDs.",
        "ACTOR_PERMISSION_QUERY_INVALID"
      );
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
      fail("Project scope limit must be between 1 and 200.", "ACTOR_PERMISSION_QUERY_INVALID");
    }

    const permissions = [...requiredPermissions].sort();
    const result = await withClient(this.pool, (client) => client.query(
      "SELECT server_instance_id, project_id, " +
        "array_agg(DISTINCT permission ORDER BY permission) AS permissions " +
      "FROM samp_ai_actor_permission_grants " +
      "WHERE actor_id = $1 AND revoked_at IS NULL AND project_id IS NOT NULL " +
        "AND permission = ANY($2::text[]) " +
      "GROUP BY server_instance_id, project_id " +
      "HAVING COUNT(DISTINCT permission) = $3 " +
      "ORDER BY server_instance_id, project_id LIMIT $4",
      [actorId, permissions, permissions.length, limit]
    ));

    return Object.freeze(result.rows.map((row) => {
      const value = row as Record<string, unknown>;
      const serverInstanceId = value.server_instance_id;
      const projectId = value.project_id;
      const foundPermissions = value.permissions;
      if (
        typeof serverInstanceId !== "string" ||
        !IDENTIFIER_PATTERN.test(serverInstanceId) ||
        typeof projectId !== "string" ||
        !IDENTIFIER_PATTERN.test(projectId) ||
        !Array.isArray(foundPermissions) ||
        foundPermissions.length !== permissions.length ||
        foundPermissions.some((permission, index) => permission !== permissions[index])
      ) {
        fail("PostgreSQL returned a malformed project permission scope.", "ACTOR_PERMISSION_ROW_INVALID");
      }
      return Object.freeze({ serverInstanceId, projectId });
    }));
  }

  async resolve(
    actorId: string,
    serverInstanceId: string,
    projectId?: string
  ): Promise<ActorIdentity> {
    assertIdentifier(actorId, "actorId");
    assertIdentifier(serverInstanceId, "serverInstanceId");
    if (projectId !== undefined) assertIdentifier(projectId, "projectId");

    const result = await withClient(this.pool, (client) => client.query(
      "SELECT DISTINCT permission FROM samp_ai_actor_permission_grants " +
      "WHERE actor_id = $1 AND server_instance_id = $2 AND revoked_at IS NULL " +
      "AND (project_id IS NULL OR ($3::text IS NOT NULL AND project_id = $3)) " +
      "ORDER BY permission",
      [actorId, serverInstanceId, projectId ?? null]
    ));

    const permissions = result.rows.map((row) => {
      const permission = (row as Record<string, unknown>).permission;
      if (typeof permission !== "string" || !PERMISSION_PATTERN.test(permission)) {
        fail("PostgreSQL returned a malformed actor permission.", "ACTOR_PERMISSION_ROW_INVALID");
      }
      return permission;
    });
    return Object.freeze({
      id: actorId,
      permissions: Object.freeze([...new Set(permissions)])
    });
  }
}

/**
 * Provides exact-project discovery for the reviewer dashboard from the same actor
 * grant resolver used by approval and object-inventory authorization.
 */
export class PostgresMappingHostAdminScopeDiscovery {
  constructor(private readonly actors: PostgresActorPermissionResolver) {}

  async listAccessibleProjects(
    principal: TrustedRequestPrincipal,
    limit: number
  ): Promise<readonly ActorProjectPermissionScope[]> {
    if (
      !principal ||
      typeof principal.subject !== "string" ||
      principal.subject.trim().length === 0
    ) {
      fail("An authenticated host principal is required for project discovery.", "TRUSTED_IDENTITY_REQUIRED");
    }
    return this.actors.listProjectScopes(
      principal.subject,
      ["mapping.approve", "mapping.objects.manage"],
      limit
    );
  }
  async assertCanAccessProject(
    principal: TrustedRequestPrincipal,
    scope: { readonly serverInstanceId: string; readonly projectId: string }
  ): Promise<void> {
    if (
      !principal ||
      typeof principal.subject !== "string" ||
      principal.subject.trim().length === 0
    ) {
      fail("An authenticated host principal is required for project access.", "TRUSTED_IDENTITY_REQUIRED");
    }
    const actor = await this.actors.resolve(
      principal.subject,
      scope.serverInstanceId,
      scope.projectId
    );
    if (actor.id !== principal.subject) {
      fail("Permission resolver returned a different actor identity.", "ACTOR_IDENTITY_MISMATCH");
    }
    if (
      !actor.permissions.includes("mapping.approve") ||
      !actor.permissions.includes("mapping.objects.manage")
    ) {
      fail("Conversation history requires reviewer and object-inventory permissions.", "HOST_ADMIN_SCOPE_PERMISSION_DENIED");
    }
  }

}

/** Adapts the host-established principal contract to the shared actor permission resolver. */
export class PostgresApprovalReviewerResolver implements ApprovalReviewerResolver {
  constructor(private readonly actors: PostgresActorPermissionResolver) {}

  async resolve(
    principal: TrustedRequestPrincipal,
    serverInstanceId: string,
    projectId: string
  ): Promise<ActorIdentity> {
    if (!principal || typeof principal.subject !== "string" || !principal.subject.trim()) {
      fail("An authenticated reviewer principal is required.", "TRUSTED_IDENTITY_REQUIRED");
    }
    return this.actors.resolve(principal.subject, serverInstanceId, projectId);
  }
}

/** Persists grants and revocations with matching audit events in the same PostgreSQL transaction. */
export class PostgresActorPermissionGrantStore implements ActorPermissionGrantStore {
  constructor(private readonly pool: PostgresPoolLike) {}

  async grantPermission(input: GrantActorPermissionInput): Promise<ActorPermissionGrant> {
    assertIdentifier(input.actorId, "actorId");
    assertIdentifier(input.serverInstanceId, "serverInstanceId");
    if (input.projectId !== undefined) assertIdentifier(input.projectId, "projectId");
    assertIdentifier(input.grantedBy, "grantedBy");
    assertPermission(input.permission);
    assertReason(input.reason);
    const reason = input.reason.trim();
    const grantId = randomUUID();

    return withTransaction(this.pool, async (client) => {
      // Serialize concurrent grant attempts for the same actor/scope/permission tuple.
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        [permissionGrantLockKey(input)]
      );
      const existingResult = await client.query(
        "SELECT * FROM samp_ai_actor_permission_grants " +
        "WHERE actor_id = $1 AND server_instance_id = $2 " +
        "AND project_id IS NOT DISTINCT FROM $3::text AND permission = $4 " +
        "AND revoked_at IS NULL FOR UPDATE",
        [input.actorId, input.serverInstanceId, input.projectId ?? null, input.permission]
      );
      const existing = existingResult.rows[0] as PermissionGrantRow | undefined;
      if (existing) {
        const prior = mapGrantRow(existing);
        if (prior.grantedBy === input.grantedBy && prior.grantReason === reason) return prior;
        fail("An active permission grant already exists with different grant metadata.", "ACTOR_PERMISSION_GRANT_CONFLICT");
      }

      const inserted = await client.query(
        "INSERT INTO samp_ai_actor_permission_grants (" +
          "grant_id, actor_id, server_instance_id, project_id, permission, granted_by, grant_reason" +
        ") VALUES ($1::uuid, $2, $3, $4, $5, $6, $7) RETURNING *",
        [
          grantId,
          input.actorId,
          input.serverInstanceId,
          input.projectId ?? null,
          input.permission,
          input.grantedBy,
          reason
        ]
      );
      const row = inserted.rows[0] as PermissionGrantRow | undefined;
      if (!row) fail("PostgreSQL did not return the inserted permission grant.", "ACTOR_PERMISSION_STORAGE_FAILED");

      await client.query(
        "INSERT INTO samp_ai_actor_permission_events (" +
          "event_id, grant_id, actor_id, server_instance_id, project_id, permission, " +
          "event_type, changed_by, reason" +
        ") VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, 'granted', $7, $8)",
        [
          randomUUID(),
          row.grant_id,
          row.actor_id,
          row.server_instance_id,
          row.project_id,
          row.permission,
          input.grantedBy,
          reason
        ]
      );
      return mapGrantRow(row);
    });
  }

  async revokePermission(input: RevokeActorPermissionInput): Promise<ActorPermissionGrant> {
    if (!UUID_PATTERN.test(input.grantId)) {
      fail("grantId must be a UUID.", "ACTOR_PERMISSION_INPUT_INVALID");
    }
    assertIdentifier(input.serverInstanceId, "serverInstanceId");
    if (input.projectId !== undefined) assertIdentifier(input.projectId, "projectId");
    assertIdentifier(input.revokedBy, "revokedBy");
    assertReason(input.reason);
    const reason = input.reason.trim();

    return withTransaction(this.pool, async (client) => {
      const selected = await client.query(
        "SELECT * FROM samp_ai_actor_permission_grants WHERE grant_id = $1::uuid FOR UPDATE",
        [input.grantId]
      );
      const existing = selected.rows[0] as PermissionGrantRow | undefined;
      if (!existing) fail("Actor permission grant was not found.", "ACTOR_PERMISSION_GRANT_NOT_FOUND");
      const prior = mapGrantRow(existing);
      if (
        prior.serverInstanceId !== input.serverInstanceId ||
        (prior.projectId ?? undefined) !== input.projectId
      ) {
        fail("Permission grant does not belong to the authorized server/project scope.", "ACTOR_PERMISSION_SCOPE_MISMATCH");
      }
      if (prior.revokedAt) {
        if (prior.revokedBy === input.revokedBy && prior.revocationReason === reason) return prior;
        fail("A revoked permission grant cannot be changed.", "ACTOR_PERMISSION_GRANT_CONFLICT");
      }

      const updated = await client.query(
        "UPDATE samp_ai_actor_permission_grants SET " +
          "revoked_at = clock_timestamp(), revoked_by = $2, revocation_reason = $3 " +
        "WHERE grant_id = $1::uuid AND revoked_at IS NULL RETURNING *",
        [input.grantId, input.revokedBy, reason]
      );
      const row = updated.rows[0] as PermissionGrantRow | undefined;
      if (!row) fail("Permission grant changed while revoking.", "ACTOR_PERMISSION_GRANT_CONFLICT");

      await client.query(
        "INSERT INTO samp_ai_actor_permission_events (" +
          "event_id, grant_id, actor_id, server_instance_id, project_id, permission, " +
          "event_type, changed_by, reason" +
        ") VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, 'revoked', $7, $8)",
        [
          randomUUID(),
          row.grant_id,
          row.actor_id,
          row.server_instance_id,
          row.project_id,
          row.permission,
          input.revokedBy,
          reason
        ]
      );
      return mapGrantRow(row);
    });
  }
}
