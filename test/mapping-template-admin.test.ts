import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ScopedMappingTemplatePermissionAuthorizer,
  TrustedMappingTemplateAdministrationService
} from "../src/security/mapping-template-admin-service.js";
import type {
  MappingTemplateAdministrationAuthorizer
} from "../src/security/mapping-template-admin-service.js";
import type {
  CreateMappingTemplateRevisionInput,
  MappingTemplateRevisionStore,
  StoredMappingTemplateRevision
} from "../src/mapping/postgres-object-group-templates.js";
import type {
  MappingTemplateLifecycleEvent,
  MappingTemplateScope
} from "../src/mapping/object-group-templates.js";
import type { ActorPermissionResolver } from "../src/security/execution-context-factory.js";

const scope: MappingTemplateScope = {
  serverInstanceId: "mapping-server",
  projectId: "hospital"
};

const revision: StoredMappingTemplateRevision = {
  revisionId: "fd8e2bf1-ef25-4cad-9c5e-0c2f77e5f0f2",
  serverInstanceId: scope.serverInstanceId,
  projectId: scope.projectId,
  templateId: "hospital-entry",
  version: "1.0.0",
  template: {
    templateId: "hospital-entry",
    name: "Hospital Entry",
    version: "1.0.0",
    source: { name: "Hospital team", license: "Project-owned" },
    entries: [{
      key: "pillar",
      modelId: 19377,
      offset: { x: 0, y: 1, z: 0 }
    }]
  },
  contentHash: "a".repeat(64),
  sourceRequestId: "template-create-0001",
  createdBy: "template-admin",
  createdAt: "2026-12-20T00:00:00.000Z"
};

function createHarness(allowed = true) {
  const calls: string[] = [];
  const store: MappingTemplateRevisionStore = {
    async createRevision(input: CreateMappingTemplateRevisionInput) {
      calls.push("create:" + input.createdBy);
      return revision;
    },
    async getRevision() { return revision; },
    async listRevisions() {
      calls.push("list");
      return [revision];
    },
    async publishRevision(_scope, _templateId, _revisionId, changedBy) {
      calls.push("publish:" + changedBy);
      return revision;
    },
    async deprecateTemplate(_scope, _templateId, changedBy) {
      calls.push("deprecate:" + changedBy);
    },
    async listEvents() {
      calls.push("events");
      const event: MappingTemplateLifecycleEvent = {
        eventId: "7a2a0135-a49e-4541-8446-8f1b3c3b8f0e",
        templateId: "hospital-entry",
        type: "published",
        changedBy: "template-admin",
        reason: "Reviewed",
        occurredAt: revision.createdAt
      };
      return [event];
    }
  };
  const authorizer: MappingTemplateAdministrationAuthorizer = {
    async assertCanManage(principal, requestedScope) {
      assert.equal(principal.subject, "template-admin");
      assert.deepEqual(requestedScope, scope);
      if (!allowed) {
        throw Object.assign(new Error("Template administration denied."), {
          code: "MAPPING_TEMPLATE_ADMIN_DENIED"
        });
      }
    }
  };
  return {
    service: new TrustedMappingTemplateAdministrationService(store, authorizer),
    calls
  };
}

const templateInput: Omit<CreateMappingTemplateRevisionInput, "createdBy"> = {
  ...scope,
  sourceRequestId: "template-create-0001",
  reason: "Initial template submission.",
  template: revision.template
};

test("trusted template administration derives actor identity and scopes all changes", async () => {
  const harness = createHarness();
  const principal = { subject: "template-admin" };
  await harness.service.createRevision(principal, templateInput);
  await harness.service.publishRevision(
    principal,
    scope,
    "hospital-entry",
    revision.revisionId,
    "Reviewed and approved."
  );
  await harness.service.deprecateTemplate(
    principal,
    scope,
    "hospital-entry",
    "Replaced by a new group."
  );
  assert.deepEqual(harness.calls, [
    "create:template-admin",
    "publish:template-admin",
    "deprecate:template-admin"
  ]);
  assert.equal((await harness.service.listRevisions(principal, scope, "hospital-entry")).length, 1);
  assert.equal((await harness.service.listEvents(principal, scope, "hospital-entry")).length, 1);
});

test("template administration denial happens before any store mutation", async () => {
  const harness = createHarness(false);
  await assert.rejects(
    () => harness.service.createRevision({ subject: "template-admin" }, templateInput),
    { code: "MAPPING_TEMPLATE_ADMIN_DENIED" }
  );
  await assert.rejects(
    () => harness.service.publishRevision(
      { subject: "template-admin" },
      scope,
      "hospital-entry",
      revision.revisionId,
      "Try unauthorized publication."
    ),
    { code: "MAPPING_TEMPLATE_ADMIN_DENIED" }
  );
  assert.deepEqual(harness.calls, []);
});

test("template administration validates actor, scope, identifiers, reasons, and list bounds", async () => {
  const harness = createHarness();
  await assert.rejects(
    () => harness.service.createRevision({ subject: "../root" }, templateInput),
    { code: "MAPPING_TEMPLATE_ADMIN_IDENTITY_INVALID" }
  );
  await assert.rejects(
    () => harness.service.createRevision(
      { subject: "template-admin" },
      { ...templateInput, projectId: "../other" }
    ),
    { code: "MAPPING_TEMPLATE_ADMIN_SCOPE_INVALID" }
  );
  await assert.rejects(
    () => harness.service.publishRevision(
      { subject: "template-admin" },
      scope,
      "hospital-entry",
      "not-a-uuid",
      "Review."
    ),
    { code: "MAPPING_TEMPLATE_ADMIN_INPUT_INVALID" }
  );
  await assert.rejects(
    () => harness.service.deprecateTemplate(
      { subject: "template-admin" },
      scope,
      "hospital-entry",
      " "
    ),
    { code: "MAPPING_TEMPLATE_ADMIN_INPUT_INVALID" }
  );
  await assert.rejects(
    () => harness.service.listRevisions(
      { subject: "template-admin" },
      scope,
      "hospital-entry",
      201
    ),
    { code: "MAPPING_TEMPLATE_ADMIN_INPUT_INVALID" }
  );
  assert.deepEqual(harness.calls, []);
});

test("scoped template permission authorizer requires exact project permission and actor match", async () => {
  const seen: Array<{ actorId: string; serverInstanceId: string; projectId?: string }> = [];
  const actors: ActorPermissionResolver = {
    async resolve(actorId, serverInstanceId, projectId) {
      seen.push({
        actorId,
        serverInstanceId,
        ...(projectId === undefined ? {} : { projectId })
      });
      return { id: actorId, permissions: ["mapping.view", "mapping.template.manage"] };
    }
  };
  const authorizer = new ScopedMappingTemplatePermissionAuthorizer(actors);
  await authorizer.assertCanManage({ subject: "template-admin" }, scope);
  assert.deepEqual(seen[0], {
    actorId: "template-admin",
    serverInstanceId: scope.serverInstanceId,
    projectId: scope.projectId
  });

  const denied = new ScopedMappingTemplatePermissionAuthorizer({
    resolve: async (actorId) => ({ id: actorId, permissions: ["mapping.view"] })
  });
  await assert.rejects(
    denied.assertCanManage({ subject: "template-admin" }, scope),
    { code: "MAPPING_TEMPLATE_ADMIN_DENIED" }
  );

  const mismatched = new ScopedMappingTemplatePermissionAuthorizer({
    resolve: async () => ({ id: "somebody-else", permissions: ["mapping.template.manage"] })
  });
  await assert.rejects(
    mismatched.assertCanManage({ subject: "template-admin" }, scope),
    { code: "MAPPING_TEMPLATE_ADMIN_IDENTITY_MISMATCH" }
  );
});
