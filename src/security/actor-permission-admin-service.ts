import { SampAiError } from "../core/errors.js";
import type { TrustedRequestPrincipal } from "./execution-context-factory.js";
import type {
  ActorPermissionGrant,
  ActorPermissionGrantStore,
  GrantActorPermissionInput
} from "./postgres-actor-permissions.js";

const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const PERMISSION_PATTERN = /^[a-z][a-z0-9]*(\.[a-z][a-z0-9_-]*)+$/;

/** Host-side policy hook; it must use authenticated identity and trusted administration policy. */
export interface ActorPermissionAdministrationAuthorizer {
  assertCanManage(
    principal: TrustedRequestPrincipal,
    serverInstanceId: string,
    projectId?: string
  ): Promise<void>;
}

function fail(message: string, code: string): never {
  throw new SampAiError(message, code);
}

function isSafeActorId(value: unknown): value is string {
  return typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= 128 &&
    !Array.from(value).some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    });
}

function isSafeIdentifier(value: unknown): value is string {
  return typeof value === "string" && IDENTIFIER_PATTERN.test(value);
}

/** Requires the host to authorize permission administration before changing scoped grants. */
export class TrustedActorPermissionAdministrationService {
  constructor(
    private readonly store: ActorPermissionGrantStore,
    private readonly authorizer: ActorPermissionAdministrationAuthorizer
  ) {}

  async grant(
    principal: TrustedRequestPrincipal,
    input: Omit<GrantActorPermissionInput, "grantedBy">
  ): Promise<ActorPermissionGrant> {
    if (
      !principal ||
      !isSafeActorId(principal.subject) ||
      !isSafeIdentifier(input.serverInstanceId) ||
      (input.projectId !== undefined && !isSafeIdentifier(input.projectId)) ||
      !isSafeIdentifier(input.actorId) ||
      !PERMISSION_PATTERN.test(input.permission)
    ) {
      fail("Authenticated principal and valid permission scope are required.", "ACTOR_PERMISSION_IDENTITY_INVALID");
    }
    if (principal.subject === input.actorId) {
      fail("An administrator cannot grant permissions to their own actor identity.", "ACTOR_PERMISSION_SELF_GRANT_FORBIDDEN");
    }

    await this.authorizer.assertCanManage(principal, input.serverInstanceId, input.projectId);
    return this.store.grantPermission({
      ...input,
      grantedBy: principal.subject
    });
  }

  async revoke(
    principal: TrustedRequestPrincipal,
    grantId: string,
    serverInstanceId: string,
    projectId?: string,
    reason = "Permission revoked by authorized administrator."
  ): Promise<ActorPermissionGrant> {
    if (
      !principal ||
      !isSafeActorId(principal.subject) ||
      !isSafeIdentifier(serverInstanceId) ||
      (projectId !== undefined && !isSafeIdentifier(projectId))
    ) {
      fail("Authenticated principal and valid permission scope are required.", "ACTOR_PERMISSION_IDENTITY_INVALID");
    }
    await this.authorizer.assertCanManage(principal, serverInstanceId, projectId);
    const result = await this.store.revokePermission({
      grantId,
      serverInstanceId,
      ...(projectId ? { projectId } : {}),
      revokedBy: principal.subject,
      reason
    });
    return result;
  }
}
