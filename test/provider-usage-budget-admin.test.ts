import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ScopedProviderUsageBudgetPermissionAuthorizer,
  TrustedProviderUsageBudgetAdministrationService,
  type ProviderUsageBudgetAdministrationAuthorizer,
  type ProviderUsageBudgetAdministrationStore
} from "../src/security/provider-usage-budget-admin-service.js";
import type {
  ProviderUsageBudgetPolicyEvent,
  ProviderUsagePeriodSnapshot,
  ProviderUsageScope,
  SetProviderUsageBudgetPolicyInput,
  StoredProviderUsageBudgetPolicy
} from "../src/agent/provider-usage-budget.js";
import type { ActorPermissionResolver } from "../src/security/execution-context-factory.js";

const scope: ProviderUsageScope = {
  serverInstanceId: "budget-server",
  actorId: "mapper-01",
  projectId: "hospital",
  providerId: "openai",
  modelId: "gpt-6"
};

const policy: StoredProviderUsageBudgetPolicy = {
  ...scope,
  policyId: "ef69cf1a-38fa-47a2-b116-226a64c6f1d1",
  maxInputTokensPerRequest: 20_000,
  maxOutputTokensPerRequest: 2048,
  dailyTokenLimit: 100_000,
  inputCostMicrosPerMillionTokens: 8_000_000,
  cachedInputCostMicrosPerMillionTokens: 4_000_000,
  outputCostMicrosPerMillionTokens: 24_000_000,
  dailyCostLimitMicros: 5_000_000,
  updatedBy: "budget-admin",
  reason: "Approved test policy.",
  createdAt: "2026-12-20T00:00:00.000Z",
  updatedAt: "2026-12-20T00:00:00.000Z"
};

function createHarness(options: { readonly allow?: boolean } = {}) {
  const writes: SetProviderUsageBudgetPolicyInput[] = [];
  const authorizer: ProviderUsageBudgetAdministrationAuthorizer = {
    async assertCanManage(principal, serverInstanceId, projectId) {
      assert.equal(principal.subject, "budget-admin");
      assert.equal(serverInstanceId, scope.serverInstanceId);
      assert.equal(projectId, scope.projectId);
      if (!options.allow) {
        throw Object.assign(new Error("Provider usage administration denied."), {
          code: "PROVIDER_USAGE_ADMIN_DENIED"
        });
      }
    }
  };
  const store: ProviderUsageBudgetAdministrationStore = {
    async setPolicy(input) {
      writes.push(input);
      return { ...policy, updatedBy: input.updatedBy, reason: input.reason };
    },
    async getPolicy(input) {
      assert.deepEqual(input, scope);
      return policy;
    },
    async getUsage(input) {
      assert.deepEqual(input, scope);
      const period: ProviderUsagePeriodSnapshot = {
        period: "day",
        periodStart: "2026-12-20",
        inputTokensUsed: 10,
        outputTokensUsed: 5,
        tokensReserved: 0,
        costMicrosUsed: 120,
        costMicrosReserved: 0
      };
      return [period];
    },
    async listPolicyEvents(input, limit) {
      assert.deepEqual(input, scope);
      assert.equal(limit, 10);
      const event: ProviderUsageBudgetPolicyEvent = {
        eventId: "7c542ea8-0adb-4e57-84a3-f3ab88552c95",
        policyId: policy.policyId,
        ...scope,
        nextPolicy: {
          maxInputTokensPerRequest: policy.maxInputTokensPerRequest,
          maxOutputTokensPerRequest: policy.maxOutputTokensPerRequest,
          inputCostMicrosPerMillionTokens: policy.inputCostMicrosPerMillionTokens,
          cachedInputCostMicrosPerMillionTokens: policy.cachedInputCostMicrosPerMillionTokens,
          outputCostMicrosPerMillionTokens: policy.outputCostMicrosPerMillionTokens
        },
        changedBy: "budget-admin",
        reason: policy.reason,
        occurredAt: policy.updatedAt
      };
      return [event];
    }
  };
  return {
    service: new TrustedProviderUsageBudgetAdministrationService(store, authorizer),
    writes
  };
}

const policyInput: Omit<SetProviderUsageBudgetPolicyInput, "updatedBy"> = {
  ...scope,
  maxInputTokensPerRequest: 20_000,
  maxOutputTokensPerRequest: 2048,
  dailyTokenLimit: 100_000,
  inputCostMicrosPerMillionTokens: 8_000_000,
  cachedInputCostMicrosPerMillionTokens: 4_000_000,
  outputCostMicrosPerMillionTokens: 24_000_000,
  dailyCostLimitMicros: 5_000_000,
  reason: "Approved test policy."
};

test("trusted provider budget administration derives the actor and authorizes scoped writes and reads", async () => {
  const harness = createHarness({ allow: true });
  const principal = { subject: "budget-admin" };
  const result = await harness.service.setPolicy(principal, policyInput);
  assert.equal(result.updatedBy, principal.subject);
  assert.equal(harness.writes[0]?.updatedBy, principal.subject);

  assert.equal((await harness.service.getPolicy(principal, scope))?.policyId, policy.policyId);
  assert.equal((await harness.service.getUsage(principal, scope))[0]?.inputTokensUsed, 10);
  assert.equal((await harness.service.listPolicyEvents(principal, scope, 10)).length, 1);
});

test("provider budget administration denial happens before any policy write", async () => {
  const harness = createHarness({ allow: false });
  await assert.rejects(
    harness.service.setPolicy({ subject: "budget-admin" }, policyInput),
    { code: "PROVIDER_USAGE_ADMIN_DENIED" }
  );
  assert.equal(harness.writes.length, 0);
});

test("provider budget administration validates the principal and scope before authorization", async () => {
  const harness = createHarness({ allow: true });
  await assert.rejects(
    harness.service.setPolicy({ subject: "../root" }, policyInput),
    { code: "PROVIDER_USAGE_ADMIN_IDENTITY_INVALID" }
  );
  await assert.rejects(
    harness.service.setPolicy(
      { subject: "budget-admin" },
      { ...policyInput, projectId: "../other" }
    ),
    { code: "PROVIDER_USAGE_ADMIN_SCOPE_INVALID" }
  );
  await assert.rejects(
    harness.service.listPolicyEvents({ subject: "budget-admin" }, scope, 201),
    { code: "PROVIDER_USAGE_ADMIN_INPUT_INVALID" }
  );
  assert.equal(harness.writes.length, 0);
});

test("scoped provider budget authorizer requires the exact permission and actor identity", async () => {
  const calls: Array<{ actorId: string; serverInstanceId: string; projectId?: string }> = [];
  const actors: ActorPermissionResolver = {
    async resolve(actorId, serverInstanceId, projectId) {
      calls.push({
        actorId,
        serverInstanceId,
        ...(projectId === undefined ? {} : { projectId })
      });
      return { id: actorId, permissions: ["mapping.view", "provider.budget.manage"] };
    }
  };
  const authorizer = new ScopedProviderUsageBudgetPermissionAuthorizer(actors);
  await authorizer.assertCanManage(
    { subject: "budget-admin" },
    scope.serverInstanceId,
    scope.projectId
  );
  assert.deepEqual(calls[0], {
    actorId: "budget-admin",
    serverInstanceId: scope.serverInstanceId,
    projectId: scope.projectId
  });

  const denied = new ScopedProviderUsageBudgetPermissionAuthorizer({
    resolve: async (actorId) => ({ id: actorId, permissions: ["mapping.view"] })
  });
  await assert.rejects(
    denied.assertCanManage({ subject: "budget-admin" }, scope.serverInstanceId, scope.projectId),
    { code: "PROVIDER_USAGE_ADMIN_DENIED" }
  );

  const mismatched = new ScopedProviderUsageBudgetPermissionAuthorizer({
    resolve: async () => ({ id: "different-actor", permissions: ["provider.budget.manage"] })
  });
  await assert.rejects(
    mismatched.assertCanManage({ subject: "budget-admin" }, scope.serverInstanceId, scope.projectId),
    { code: "PROVIDER_USAGE_ADMIN_IDENTITY_MISMATCH" }
  );
});
