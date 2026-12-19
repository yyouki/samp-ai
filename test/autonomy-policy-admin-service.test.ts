import assert from "node:assert/strict";
import { test } from "node:test";
import {
  TrustedAutonomyPolicyAdministrationService,
  type AutonomyPolicyAdministrationAuthorizer
} from "../src/security/autonomy-policy-admin-service.js";
import type {
  AutonomyPolicyStore,
  SetAutonomyPolicyInput,
  StoredAutonomyPolicy
} from "../src/security/postgres-autonomy-policy.js";

function createHarness(options: { readonly allow?: boolean } = {}) {
  const calls: SetAutonomyPolicyInput[] = [];
  const authorizer: AutonomyPolicyAdministrationAuthorizer = {
    async assertCanManage(principal, serverInstanceId, projectId) {
      assert.equal(principal.subject, "autonomy-admin");
      assert.equal(serverInstanceId, "autonomy-server");
      assert.equal(projectId, "hospital");
      if (!options.allow) {
        throw Object.assign(new Error("Autonomy policy administration denied."), {
          code: "AUTONOMY_POLICY_ADMIN_DENIED"
        });
      }
    }
  };
  const store: AutonomyPolicyStore = {
    async setPolicy(input) {
      calls.push(input);
      const result: StoredAutonomyPolicy = {
        policyId: "f73c5a20-a64a-46c1-bd80-35ac1f80f42e",
        serverInstanceId: input.serverInstanceId,
        ...(input.projectId ? { projectId: input.projectId } : {}),
        mode: input.mode,
        autoAllowedToolIds: [...input.autoAllowedToolIds],
        updatedBy: input.updatedBy,
        reason: input.reason,
        createdAt: "2026-12-20T00:00:00.000Z",
        updatedAt: "2026-12-20T00:00:00.000Z"
      };
      return result;
    }
  };
  return {
    service: new TrustedAutonomyPolicyAdministrationService(store, authorizer),
    calls
  };
}

test("host-authorized administrator updates a scoped autonomy policy", async () => {
  const harness = createHarness({ allow: true });
  const result = await harness.service.setPolicy(
    { subject: "autonomy-admin" },
    {
      serverInstanceId: "autonomy-server",
      projectId: "hospital",
      mode: "restricted_automation",
      autoAllowedToolIds: ["mapping.preview", "project.get_context"],
      reason: "Allow safe read and preview tools."
    }
  );
  assert.equal(result.updatedBy, "autonomy-admin");
  assert.deepEqual(harness.calls[0]?.autoAllowedToolIds, ["mapping.preview", "project.get_context"]);
});

test("host denial happens before a policy write", async () => {
  const harness = createHarness({ allow: false });
  await assert.rejects(
    harness.service.setPolicy(
      { subject: "autonomy-admin" },
      {
        serverInstanceId: "autonomy-server",
        projectId: "hospital",
        mode: "draft_only",
        autoAllowedToolIds: [],
        reason: "Disable automatic actions."
      }
    ),
    { code: "AUTONOMY_POLICY_ADMIN_DENIED" }
  );
  assert.equal(harness.calls.length, 0);
});

test("invalid modes, allowlists, scope, and reasons are rejected before authorization", async () => {
  const harness = createHarness({ allow: true });
  const principal = { subject: "autonomy-admin" };
  const base = {
    serverInstanceId: "autonomy-server",
    projectId: "hospital",
    mode: "draft_only" as const,
    autoAllowedToolIds: [] as string[],
    reason: "Policy updated."
  };

  await assert.rejects(
    harness.service.setPolicy(principal, { ...base, serverInstanceId: "../other" }),
    { code: "AUTONOMY_POLICY_IDENTITY_INVALID" }
  );
  await assert.rejects(
    harness.service.setPolicy(principal, { ...base, autoAllowedToolIds: ["mapping.apply"] }),
    { code: "AUTONOMY_POLICY_INPUT_INVALID" }
  );
  await assert.rejects(
    harness.service.setPolicy(principal, { ...base, autoAllowedToolIds: ["bad tool"] }),
    { code: "AUTONOMY_POLICY_INPUT_INVALID" }
  );
  await assert.rejects(
    harness.service.setPolicy(principal, { ...base, reason: " " }),
    { code: "AUTONOMY_POLICY_INPUT_INVALID" }
  );
  assert.equal(harness.calls.length, 0);
});
