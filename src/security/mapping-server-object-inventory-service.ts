import { SampAiError } from "../core/errors.js";
import type {
  ActorPermissionResolver,
  TrustedRequestPrincipal
} from "./execution-context-factory.js";
import type {
  MappingTemplateScope
} from "../mapping/object-group-templates.js";
import type {
  MappingServerObjectInventoryEvent,
  MappingServerObjectInventoryPort,
  MappingServerObjectInventoryRecord,
  MappingServerObjectStatus,
  MarkMappingServerObjectOutcomeUnknownInput,
  MappingServerObjectOperationInput,
  MappingServerObjectRuntimeResultInput,
  ReconcileMappingServerObjectInput,
  RequestMappingServerObjectCreateInput,
  RecordMappingServerRestartInput,
  MappingServerRestartResult
} from "../mapping/server-object-inventory.js";

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const ADMIN_PERMISSION = "mapping.objects.manage";

export interface MappingServerObjectInventoryAuthorizer {
  assertCanManage(
    principal: TrustedRequestPrincipal,
    scope: MappingTemplateScope
  ): Promise<void>;
}

function fail(message: string, code: string): never {
  throw new SampAiError(message, code);
}

function assertPrincipal(principal: TrustedRequestPrincipal): string {
  if (
    !principal ||
    typeof principal.subject !== "string" ||
    !IDENTIFIER.test(principal.subject)
  ) {
    fail("An authenticated host principal is required.", "MAPPING_OBJECT_INVENTORY_ADMIN_IDENTITY_INVALID");
  }
  return principal.subject;
}

function assertScope(scope: MappingTemplateScope): MappingTemplateScope {
  if (
    !scope ||
    typeof scope.serverInstanceId !== "string" ||
    !IDENTIFIER.test(scope.serverInstanceId) ||
    typeof scope.projectId !== "string" ||
    !IDENTIFIER.test(scope.projectId)
  ) {
    fail("Object inventory administration requires a valid server/project scope.", "MAPPING_OBJECT_INVENTORY_ADMIN_SCOPE_INVALID");
  }
  return Object.freeze({
    serverInstanceId: scope.serverInstanceId,
    projectId: scope.projectId
  });
}

/** Resolves the authenticated actor's exact server/project permission grant. */
export class ScopedMappingServerObjectInventoryAuthorizer
implements MappingServerObjectInventoryAuthorizer {
  constructor(
    private readonly actors: ActorPermissionResolver,
    private readonly permission = ADMIN_PERMISSION
  ) {
    if (!/^[a-z][a-z0-9]*(\.[a-z][a-z0-9_-]*)+$/.test(permission)) {
      throw new Error("Server object inventory permission is invalid.");
    }
  }

  async assertCanManage(
    principal: TrustedRequestPrincipal,
    scopeInput: MappingTemplateScope
  ): Promise<void> {
    const scope = assertScope(scopeInput);
    const actor = await this.actors.resolve(principal.subject, scope.serverInstanceId, scope.projectId);
    if (actor.id !== principal.subject) {
      fail(
        "Object inventory permission resolver returned a different actor identity.",
        "MAPPING_OBJECT_INVENTORY_ADMIN_IDENTITY_MISMATCH"
      );
    }
    if (!actor.permissions.includes(this.permission)) {
      fail(
        "The authenticated actor cannot manage server objects in this scope.",
        "MAPPING_OBJECT_INVENTORY_ADMIN_DENIED"
      );
    }
  }
}

/**
 * Host authorization boundary for inventory lifecycle writes and queries.
 * The PostgreSQL store is persistence infrastructure, not a public HTTP API.
 */
export class TrustedMappingServerObjectInventoryService {
  constructor(
    private readonly store: MappingServerObjectInventoryPort,
    private readonly authorizer: MappingServerObjectInventoryAuthorizer
  ) {}

  async requestCreate(
    principal: TrustedRequestPrincipal,
    input: Omit<RequestMappingServerObjectCreateInput, "actorId">
  ): Promise<MappingServerObjectInventoryRecord> {
    const actorId = assertPrincipal(principal);
    const scope = assertScope(input);
    await this.authorizer.assertCanManage(principal, scope);
    return this.store.requestCreate({ ...input, ...scope, actorId });
  }

  async recordCreated(
    principal: TrustedRequestPrincipal,
    input: Omit<MappingServerObjectRuntimeResultInput, "actorId">
  ): Promise<MappingServerObjectInventoryRecord> {
    const actorId = assertPrincipal(principal);
    const scope = assertScope(input);
    await this.authorizer.assertCanManage(principal, scope);
    return this.store.recordCreated({ ...input, ...scope, actorId });
  }

  async recordCreateNotApplied(
    principal: TrustedRequestPrincipal,
    input: Omit<MappingServerObjectOperationInput, "actorId">
  ): Promise<MappingServerObjectInventoryRecord> {
    const actorId = assertPrincipal(principal);
    const scope = assertScope(input);
    await this.authorizer.assertCanManage(principal, scope);
    return this.store.recordCreateNotApplied({ ...input, ...scope, actorId });
  }

  async requestDestroy(
    principal: TrustedRequestPrincipal,
    input: Omit<MappingServerObjectOperationInput, "actorId">
  ): Promise<MappingServerObjectInventoryRecord> {
    const actorId = assertPrincipal(principal);
    const scope = assertScope(input);
    await this.authorizer.assertCanManage(principal, scope);
    return this.store.requestDestroy({ ...input, ...scope, actorId });
  }

  async recordDestroyed(
    principal: TrustedRequestPrincipal,
    input: Omit<MappingServerObjectOperationInput, "actorId">
  ): Promise<MappingServerObjectInventoryRecord> {
    const actorId = assertPrincipal(principal);
    const scope = assertScope(input);
    await this.authorizer.assertCanManage(principal, scope);
    return this.store.recordDestroyed({ ...input, ...scope, actorId });
  }

  async requestRestore(
    principal: TrustedRequestPrincipal,
    input: Omit<MappingServerObjectOperationInput, "actorId">
  ): Promise<MappingServerObjectInventoryRecord> {
    const actorId = assertPrincipal(principal);
    const scope = assertScope(input);
    await this.authorizer.assertCanManage(principal, scope);
    return this.store.requestRestore({ ...input, ...scope, actorId });
  }

  async recordRestored(
    principal: TrustedRequestPrincipal,
    input: Omit<MappingServerObjectRuntimeResultInput, "actorId">
  ): Promise<MappingServerObjectInventoryRecord> {
    const actorId = assertPrincipal(principal);
    const scope = assertScope(input);
    await this.authorizer.assertCanManage(principal, scope);
    return this.store.recordRestored({ ...input, ...scope, actorId });
  }

  async markOutcomeUnknown(
    principal: TrustedRequestPrincipal,
    input: Omit<MarkMappingServerObjectOutcomeUnknownInput, "actorId">
  ): Promise<MappingServerObjectInventoryRecord> {
    const actorId = assertPrincipal(principal);
    const scope = assertScope(input);
    await this.authorizer.assertCanManage(principal, scope);
    return this.store.markOutcomeUnknown({ ...input, ...scope, actorId });
  }

  async reconcileUnknown(
    principal: TrustedRequestPrincipal,
    input: Omit<ReconcileMappingServerObjectInput, "actorId">
  ): Promise<MappingServerObjectInventoryRecord> {
    const actorId = assertPrincipal(principal);
    const scope = assertScope(input);
    await this.authorizer.assertCanManage(principal, scope);
    return this.store.reconcileUnknown({ ...input, ...scope, actorId });
  }


  async recordServerRestart(
    principal: TrustedRequestPrincipal,
    input: Omit<RecordMappingServerRestartInput, "actorId">
  ): Promise<MappingServerRestartResult> {
    const actorId = assertPrincipal(principal);
    const scope = assertScope(input);
    await this.authorizer.assertCanManage(principal, scope);
    return this.store.recordServerRestart({ ...input, ...scope, actorId });
  }

  async getObject(
    principal: TrustedRequestPrincipal,
    scopeInput: MappingTemplateScope,
    objectId: string
  ): Promise<MappingServerObjectInventoryRecord | undefined> {
    assertPrincipal(principal);
    const scope = assertScope(scopeInput);
    await this.authorizer.assertCanManage(principal, scope);
    return this.store.getObject(scope, objectId);
  }

  async listObjects(
    principal: TrustedRequestPrincipal,
    scopeInput: MappingTemplateScope,
    status?: MappingServerObjectStatus,
    limit = 100
  ): Promise<readonly MappingServerObjectInventoryRecord[]> {
    assertPrincipal(principal);
    const scope = assertScope(scopeInput);
    await this.authorizer.assertCanManage(principal, scope);
    return this.store.listObjects(scope, status, limit);
  }

  async listEvents(
    principal: TrustedRequestPrincipal,
    scopeInput: MappingTemplateScope,
    objectId: string,
    limit = 100
  ): Promise<readonly MappingServerObjectInventoryEvent[]> {
    assertPrincipal(principal);
    const scope = assertScope(scopeInput);
    await this.authorizer.assertCanManage(principal, scope);
    return this.store.listEvents(scope, objectId, limit);
  }
}
