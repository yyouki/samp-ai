import { SampAiError } from "../core/errors.js";
import type {
  ActorPermissionResolver,
  TrustedRequestPrincipal
} from "../security/execution-context-factory.js";
import type {
  ProviderUsageBudgetPolicyEvent,
  ProviderUsagePeriodSnapshot,
  ProviderUsageScope,
  SetProviderUsageBudgetPolicyInput,
  StoredProviderUsageBudgetPolicy
} from "../agent/provider-usage-budget.js";

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const PROVIDER_ID = /^[a-z][a-z0-9._-]{0,63}$/;
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}$/;
const ADMIN_PERMISSION = "provider.budget.manage";

export interface ProviderUsageBudgetAdministrationAuthorizer {
  assertCanManage(
    principal: TrustedRequestPrincipal,
    serverInstanceId: string,
    projectId?: string
  ): Promise<void>;
}

export interface ProviderUsageBudgetAdministrationStore {
  setPolicy(input: SetProviderUsageBudgetPolicyInput): Promise<StoredProviderUsageBudgetPolicy>;
  getPolicy(scope: ProviderUsageScope): Promise<StoredProviderUsageBudgetPolicy | undefined>;
  getUsage(scope: ProviderUsageScope): Promise<readonly ProviderUsagePeriodSnapshot[]>;
  listPolicyEvents(
    scope: ProviderUsageScope,
    limit?: number
  ): Promise<readonly ProviderUsageBudgetPolicyEvent[]>;
}

/** Resolves the authenticated actor's exact server/project grants before policy access. */
export class ScopedProviderUsageBudgetPermissionAuthorizer
implements ProviderUsageBudgetAdministrationAuthorizer {
  constructor(
    private readonly actors: ActorPermissionResolver,
    private readonly permission = ADMIN_PERMISSION
  ) {
    if (!/^[a-z][a-z0-9]*(\.[a-z][a-z0-9_-]*)+$/.test(permission)) {
      throw new Error("Provider budget administration permission is invalid.");
    }
  }

  async assertCanManage(
    principal: TrustedRequestPrincipal,
    serverInstanceId: string,
    projectId?: string
  ): Promise<void> {
    const actor = await this.actors.resolve(principal.subject, serverInstanceId, projectId);
    if (actor.id !== principal.subject) {
      throw new SampAiError(
        "Provider budget authorizer resolved a different actor identity.",
        "PROVIDER_USAGE_ADMIN_IDENTITY_MISMATCH"
      );
    }
    if (!actor.permissions.includes(this.permission)) {
      throw new SampAiError(
        "The authenticated actor cannot manage provider usage budgets in this scope.",
        "PROVIDER_USAGE_ADMIN_DENIED"
      );
    }
  }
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
    fail("An authenticated host principal is required.", "PROVIDER_USAGE_ADMIN_IDENTITY_INVALID");
  }
  return principal.subject;
}

function assertScope(scope: ProviderUsageScope): ProviderUsageScope {
  if (
    !scope ||
    typeof scope.serverInstanceId !== "string" ||
    !IDENTIFIER.test(scope.serverInstanceId) ||
    typeof scope.actorId !== "string" ||
    !IDENTIFIER.test(scope.actorId) ||
    (scope.projectId !== undefined &&
      (typeof scope.projectId !== "string" || !IDENTIFIER.test(scope.projectId))) ||
    typeof scope.providerId !== "string" ||
    !PROVIDER_ID.test(scope.providerId) ||
    typeof scope.modelId !== "string" ||
    !MODEL_ID.test(scope.modelId)
  ) {
    fail("Provider budget scope is invalid.", "PROVIDER_USAGE_ADMIN_SCOPE_INVALID");
  }
  return scope;
}

/**
 * Host-side administration boundary for budget policies and usage inspection.
 * The underlying store must not be exposed directly to unauthenticated clients.
 */
export class TrustedProviderUsageBudgetAdministrationService {
  constructor(
    private readonly store: ProviderUsageBudgetAdministrationStore,
    private readonly authorizer: ProviderUsageBudgetAdministrationAuthorizer
  ) {}

  async setPolicy(
    principal: TrustedRequestPrincipal,
    input: Omit<SetProviderUsageBudgetPolicyInput, "updatedBy">
  ): Promise<StoredProviderUsageBudgetPolicy> {
    const updatedBy = assertPrincipal(principal);
    const scope = assertScope(input);
    await this.authorizer.assertCanManage(principal, scope.serverInstanceId, scope.projectId);
    return this.store.setPolicy({ ...input, updatedBy });
  }

  async getPolicy(
    principal: TrustedRequestPrincipal,
    scopeInput: ProviderUsageScope
  ): Promise<StoredProviderUsageBudgetPolicy | undefined> {
    assertPrincipal(principal);
    const scope = assertScope(scopeInput);
    await this.authorizer.assertCanManage(principal, scope.serverInstanceId, scope.projectId);
    return this.store.getPolicy(scope);
  }

  async getUsage(
    principal: TrustedRequestPrincipal,
    scopeInput: ProviderUsageScope
  ): Promise<readonly ProviderUsagePeriodSnapshot[]> {
    assertPrincipal(principal);
    const scope = assertScope(scopeInput);
    await this.authorizer.assertCanManage(principal, scope.serverInstanceId, scope.projectId);
    return this.store.getUsage(scope);
  }

  async listPolicyEvents(
    principal: TrustedRequestPrincipal,
    scopeInput: ProviderUsageScope,
    limit = 50
  ): Promise<readonly ProviderUsageBudgetPolicyEvent[]> {
    assertPrincipal(principal);
    const scope = assertScope(scopeInput);
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
      fail("Provider budget audit limit must be between 1 and 200.", "PROVIDER_USAGE_ADMIN_INPUT_INVALID");
    }
    await this.authorizer.assertCanManage(principal, scope.serverInstanceId, scope.projectId);
    return this.store.listPolicyEvents(scope, limit);
  }
}
