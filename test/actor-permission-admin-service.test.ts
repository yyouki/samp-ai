import assert from "node:assert/strict";
import { test } from "node:test";
import {
  TrustedActorPermissionAdministrationService,
  type ActorPermissionAdministrationAuthorizer
} from "../src/security/actor-permission-admin-service.js";
import type {
  ActorPermissionGrant,
  ActorPermissionGrantStore,
  GrantActorPermissionInput,
  RevokeActorPermissionInput
} from "../src/security/postgres-actor-permissions.js";

function createHarness(options: {
  readonly allow?: boolean;
  readonly principalId?: string;
} = {}) {
  const grants: ActorPermissionGrant[] = [];
  const writes: string[] = [];
  const authorizer: ActorPermissionAdministrationAuthorizer = {
    async assertCanManage(principal, serverInstanceId, projectId) {
      assert.equal(serverInstanceId, "permission-server");
      assert.equal(projectId, "hospital");
      if (!options.allow) {
        throw Object.assign(new Error("Permission administration denied."), {
          code: "ACTOR_PERMISSION_ADMIN_DENIED"
        });
      }
      assert.equal(principal.subject, options.principalId ?? "permission-admin");
    }
  };
  const store: ActorPermissionGrantStore = {
    async grantPermission(input: GrantActorPermissionInput) {
      writes.push("grant");
      const result: ActorPermissionGrant = {
        grantId: "f73c5a20-a64a-46c1-bd80-35ac1f80f42e",
        actorId: input.actorId,
        serverInstanceId: input.serverInstanceId,
        ...(input.projectId ? { projectId: input.projectId } : {}),
        permission: input.permission,
        grantedBy: input.grantedBy,
        grantReason: input.reason,
        grantedAt: "2026-12-20T00:00:00.000Z"
      };
      grants.push(result);
      return result;
    },
    async revokePermission(input: RevokeActorPermissionInput) {
      assert.equal(input.serverInstanceId, "permission-server");
      assert.equal(input.projectId, "hospital");
      writes.push("revoke");
      const existing = grants[0];
      assert.ok(existing);
      const result = {
        ...existing,
        revokedAt: "2026-12-20T00:01:00.000Z",
        revokedBy: input.revokedBy,
        revocationReason: input.reason
      };
      grants[0] = result;
      return result;
    }
  };
  return {
    service: new TrustedActorPermissionAdministrationService(store, authorizer),
    writes
  };
}

test("permission grant records the authenticated administrator, not a caller-supplied actor", async () => {
  const harness = createHarness({ allow: true });
  const grant = await harness.service.grant(
    { subject: "permission-admin" },
    {
      actorId: "mapping-reviewer",
      serverInstanceId: "permission-server",
      projectId: "hospital",
      permission: "mapping.approve",
      reason: "Reviewer assigned to hospital mapping."
    }
  );

  assert.equal(grant.grantedBy, "permission-admin");
  assert.equal(grant.actorId, "mapping-reviewer");
  assert.deepEqual(harness.writes, ["grant"]);
});

test("permission administration fails closed before storage when host denies access", async () => {
  const harness = createHarness({ allow: false });
  await assert.rejects(
    harness.service.grant(
      { subject: "permission-admin" },
      {
        actorId: "mapping-reviewer",
        serverInstanceId: "permission-server",
        projectId: "hospital",
        permission: "mapping.approve",
        reason: "Grant"
      }
    ),
    { code: "ACTOR_PERMISSION_ADMIN_DENIED" }
  );
  assert.deepEqual(harness.writes, []);
});

test("administrator cannot grant permissions to their own identity", async () => {
  const harness = createHarness({ allow: true });
  await assert.rejects(
    harness.service.grant(
      { subject: "permission-admin" },
      {
        actorId: "permission-admin",
        serverInstanceId: "permission-server",
        projectId: "hospital",
        permission: "mapping.approve",
        reason: "Self grant"
      }
    ),
    { code: "ACTOR_PERMISSION_SELF_GRANT_FORBIDDEN" }
  );
  assert.deepEqual(harness.writes, []);
});

test("permission grant validates actor, scope, and permission before host authorization", async () => {
  const harness = createHarness({ allow: true });
  await assert.rejects(
    harness.service.grant(
      { subject: "permission-admin" },
      {
        actorId: "../reviewer",
        serverInstanceId: "permission-server",
        projectId: "hospital",
        permission: "mapping.approve",
        reason: "Invalid actor"
      }
    ),
    { code: "ACTOR_PERMISSION_IDENTITY_INVALID" }
  );
  await assert.rejects(
    harness.service.grant(
      { subject: "permission-admin" },
      {
        actorId: "mapping-reviewer",
        serverInstanceId: "permission-server",
        projectId: "hospital",
        permission: "approve-all",
        reason: "Invalid permission"
      }
    ),
    { code: "ACTOR_PERMISSION_IDENTITY_INVALID" }
  );
  assert.deepEqual(harness.writes, []);
});

test("revocation passes the authenticated administrator and rechecks resulting scope", async () => {
  const harness = createHarness({ allow: true });
  const grant = await harness.service.grant(
    { subject: "permission-admin" },
    {
      actorId: "mapping-reviewer",
      serverInstanceId: "permission-server",
      projectId: "hospital",
      permission: "mapping.approve",
      reason: "Grant"
    }
  );
  const revoked = await harness.service.revoke(
    { subject: "permission-admin" },
    grant.grantId,
    "permission-server",
    "hospital",
    "Reviewer removed."
  );

  assert.equal(revoked.revokedBy, "permission-admin");
  assert.equal(revoked.revocationReason, "Reviewer removed.");
  assert.deepEqual(harness.writes, ["grant", "revoke"]);
});
