import assert from "node:assert/strict";
import { test } from "node:test";
import { SampAiError } from "../src/core/errors.js";
import {
  TrustedMappingHostAdminService,
  type HostAdminTextDrawLayoutHistory,
  type HostAdminTextDrawAuthorizer
} from "../src/security/mapping-host-admin-service.js";
import type { TrustedRequestPrincipal } from "../src/security/execution-context-factory.js";
import type { MappingTemplateScope } from "../src/mapping/object-group-templates.js";
import type { TextDrawLayout } from "../src/textdraw/layout.js";
import type { TextDrawLayoutRevision } from "../src/textdraw/postgres-layout-revision-store.js";

const principal: TrustedRequestPrincipal = { subject: "reviewer-01" };
const scope: MappingTemplateScope = {
  serverInstanceId: "server-a",
  projectId: "project-a"
};
const layout: TextDrawLayout = {
  layoutId: "hud-main",
  projectId: scope.projectId,
  scope: "player",
  elements: [{
    elementId: "welcome",
    role: "text",
    rect: { x: 10, y: 10, width: 240, height: 30 },
    text: "Welcome",
    style: {
      font: 1,
      alignment: "left",
      letterSize: { width: 0.25, height: 1 },
      textColor: "#ffffffff",
      backgroundColor: "#00000000",
      boxColor: "#00000080",
      useBox: false,
      proportional: true,
      outline: 0,
      shadow: 0
    }
  }]
};
const parentRevisionId = "9c7be1b7-7d68-4f56-9fa1-4f2c93f2a001";
const revisionId = "b4b7a2c4-8ac7-4d60-aec3-97c74f13b002";
const parentRevision: TextDrawLayoutRevision = {
  serverInstanceId: scope.serverInstanceId,
  revisionId: parentRevisionId,
  sourceRequestId: "textdraw-parent-0001",
  contentHash: "a".repeat(64),
  createdBy: "designer-01",
  createdAt: "2026-12-20T00:00:00.000Z",
  layout
};
const revision: TextDrawLayoutRevision = {
  ...parentRevision,
  revisionId,
  parentRevisionId,
  sourceRequestId: "textdraw-child-0002",
  contentHash: "b".repeat(64),
  createdAt: "2026-12-22T00:00:00.000Z"
};

function createHarness(options: {
  readonly deny?: boolean;
  readonly omitAuthorizer?: boolean;
} = {}) {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const history: HostAdminTextDrawLayoutHistory = {
    async createRevision(input) {
      calls.push({ method: "createRevision", args: [input] });
      return {
        serverInstanceId: input.serverInstanceId,
        revisionId,
        ...(input.parentRevisionId === undefined ? {} : { parentRevisionId: input.parentRevisionId }),
        sourceRequestId: input.sourceRequestId,
        contentHash: revision.contentHash,
        createdBy: input.createdBy,
        createdAt: revision.createdAt,
        layout: input.layout
      };
    },
    async getRevision(serverInstanceId, projectId, id) {
      calls.push({ method: "getRevision", args: [serverInstanceId, projectId, id] });
      if (id === revisionId) return revision;
      if (id === parentRevisionId) return parentRevision;
      return undefined;
    },
    async getLatestRevision(serverInstanceId, projectId, layoutId) {
      calls.push({ method: "getLatestRevision", args: [serverInstanceId, projectId, layoutId] });
      return layoutId === layout.layoutId ? revision : undefined;
    },
    async listRevisions(serverInstanceId, projectId, layoutId, limit) {
      calls.push({ method: "listRevisions", args: [serverInstanceId, projectId, layoutId, limit] });
      return layoutId === layout.layoutId ? [revision, parentRevision].slice(0, limit) : [];
    },
    async listLatestLayouts(serverInstanceId, projectId, limit) {
      calls.push({ method: "listLatestLayouts", args: [serverInstanceId, projectId, limit] });
      return [revision].slice(0, limit);
    }
  };
  const authorizer: HostAdminTextDrawAuthorizer = {
    async assertCanManage(actor, requestedScope) {
      calls.push({ method: "authorize", args: [actor, requestedScope] });
      if (options.deny) {
        throw new SampAiError("TextDraw permission denied.", "HOST_ADMIN_TEXTDRAW_PERMISSION_DENIED");
      }
    }
  };
  const service = new TrustedMappingHostAdminService({
    approvalReview: {} as never,
    approvalAuthority: {} as never,
    approvalDecisions: {} as never,
    inventory: {} as never,
    textDrawHistory: history,
    ...(options.omitAuthorizer ? {} : { textDrawAuthorizer: authorizer })
  });
  return { service, calls };
}

test("TextDraw revision creation derives creator and server scope from authenticated host context", async () => {
  const harness = createHarness();
  const result = await harness.service.createTextDrawLayoutRevision(
    principal,
    scope,
    layout.layoutId,
    { sourceRequestId: "textdraw-save-0003", layout }
  );

  assert.equal(result.createdBy, principal.subject);
  assert.equal(result.serverInstanceId, scope.serverInstanceId);
  assert.equal(result.layout.projectId, scope.projectId);
  assert.deepEqual(harness.calls, [
    { method: "authorize", args: [principal, scope] },
    {
      method: "createRevision",
      args: [{
        serverInstanceId: scope.serverInstanceId,
        sourceRequestId: "textdraw-save-0003",
        createdBy: principal.subject,
        layout
      }]
    }
  ]);
});

test("TextDraw writes are rejected before storage when the dedicated project permission is denied", async () => {
  const harness = createHarness({ deny: true });
  await assert.rejects(
    () => harness.service.createTextDrawLayoutRevision(
      principal,
      scope,
      layout.layoutId,
      { sourceRequestId: "textdraw-save-0004", layout }
    ),
    { code: "HOST_ADMIN_TEXTDRAW_PERMISSION_DENIED" }
  );
  assert.deepEqual(harness.calls, [
    { method: "authorize", args: [principal, scope] }
  ]);
});

test("TextDraw creation rejects layouts outside the exact route project and layout scope", async () => {
  const harness = createHarness();
  await assert.rejects(
    () => harness.service.createTextDrawLayoutRevision(
      principal,
      scope,
      "different-layout",
      { sourceRequestId: "textdraw-save-0005", layout }
    ),
    { code: "HOST_ADMIN_TEXTDRAW_SCOPE_MISMATCH" }
  );
  const otherProjectLayout = { ...layout, projectId: "another-project" };
  await assert.rejects(
    () => harness.service.createTextDrawLayoutRevision(
      principal,
      scope,
      layout.layoutId,
      { sourceRequestId: "textdraw-save-0006", layout: otherProjectLayout }
    ),
    { code: "HOST_ADMIN_TEXTDRAW_SCOPE_MISMATCH" }
  );
  assert.equal(harness.calls.length, 0);
});

test("TextDraw latest layouts, per-layout history, and parent detail are permission-checked and bounded", async () => {
  const harness = createHarness();
  const latest = await harness.service.listTextDrawLayouts(principal, scope, 20);
  const layoutRevision = await harness.service.getTextDrawLayout(principal, scope, layout.layoutId);
  const revisions = await harness.service.listTextDrawLayoutRevisions(
    principal,
    scope,
    layout.layoutId,
    10
  );
  const detail = await harness.service.getTextDrawLayoutRevision(principal, scope, revisionId);

  assert.deepEqual(latest, [revision]);
  assert.equal(Object.isFrozen(latest), true);
  assert.deepEqual(layoutRevision, revision);
  assert.deepEqual(revisions, [revision, parentRevision]);
  assert.equal(Object.isFrozen(revisions), true);
  assert.deepEqual(detail, { revision, parentRevision });
  assert.deepEqual(
    harness.calls.filter((call) => call.method === "authorize").length,
    4
  );
  assert.deepEqual(
    harness.calls.filter((call) => call.method !== "authorize").map((call) => call.method),
    ["listLatestLayouts", "getLatestRevision", "listRevisions", "getRevision", "getRevision"]
  );
});

test("TextDraw service rejects malformed layouts, invalid scopes, and missing authorization configuration", async () => {
  const harness = createHarness();
  const malformedLayout = { ...layout, elements: [] };
  await assert.rejects(
    () => harness.service.createTextDrawLayoutRevision(
      principal,
      scope,
      layout.layoutId,
      { sourceRequestId: "textdraw-save-0007", layout: malformedLayout as unknown as TextDrawLayout }
    ),
    { code: "HOST_ADMIN_TEXTDRAW_QUERY_INVALID" }
  );
  await assert.rejects(
    () => harness.service.listTextDrawLayouts(
      principal,
      { serverInstanceId: "../other", projectId: scope.projectId },
      10
    ),
    { code: "HOST_ADMIN_TEXTDRAW_QUERY_INVALID" }
  );
  assert.equal(harness.calls.length, 0);

  const noAuthorizer = createHarness({ omitAuthorizer: true });
  await assert.rejects(
    () => noAuthorizer.service.listTextDrawLayouts(principal, scope, 10),
    { code: "HOST_ADMIN_TEXTDRAW_AUTHORIZER_UNAVAILABLE" }
  );
  assert.equal(noAuthorizer.calls.length, 0);
});

test("TextDraw history query limits and invalid revision IDs are rejected", async () => {
  const harness = createHarness();
  await assert.rejects(
    () => harness.service.listTextDrawLayouts(principal, scope, 201),
    { code: "HOST_ADMIN_TEXTDRAW_QUERY_INVALID" }
  );
  await assert.rejects(
    () => harness.service.listTextDrawLayoutRevisions(principal, scope, layout.layoutId, 501),
    { code: "HOST_ADMIN_TEXTDRAW_QUERY_INVALID" }
  );
  await assert.rejects(
    () => harness.service.getTextDrawLayoutRevision(principal, scope, "not-a-uuid"),
    { code: "HOST_ADMIN_TEXTDRAW_QUERY_INVALID" }
  );
  assert.equal(harness.calls.length, 0);
});
