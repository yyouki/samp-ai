import assert from "node:assert/strict";
import { test } from "node:test";
import { SampAiError } from "../src/core/errors.js";
import type { IncomingMessage } from "node:http";
import {
  HttpMappingHostAdminGateway,
  type HostAdminAuthenticationContext,
  type HostAdminAuthenticator,
  type HostAdminOidcLoginPort,
  type MappingHostAdminHttpService
} from "../src/protocol/http-mapping-host-admin-gateway.js";
import type { TrustedRequestPrincipal } from "../src/security/execution-context-factory.js";
import type { MappingHostAdminOverview } from "../src/security/mapping-host-admin-service.js";

const SERVER = "test-server";
const PROJECT = "hospital";
const APPROVAL_ID = "f73c5a20-a64a-46c1-bd80-35ac1f80f42e";
const OBJECT_ID = "hospital-wall-01";
const REVISION_ID = "cf8eb4a7-92e4-49c2-a71a-a4c3a6ad1d88";
const PARENT_REVISION_ID = "8f8f56a1-3d17-4e9f-94b0-2f44e51e402a";
const REVISION = {
  serverInstanceId: SERVER,
  projectId: PROJECT,
  draftId: "hospital-draft",
  objectId: OBJECT_ID,
  modelId: 19377,
  position: { x: 10, y: 20, z: 5 },
  rotation: { x: 0, y: 0, z: 90 },
  interiorId: 0,
  virtualWorldId: 0,
  revisionId: REVISION_ID,
  parentRevisionId: PARENT_REVISION_ID,
  sourceRequestId: "hospital-source-0002",
  contentHash: "a".repeat(64),
  createdBy: "mapping-author",
  createdAt: "2026-12-21T00:00:00.000Z"
};
const PARENT_REVISION = {
  serverInstanceId: SERVER,
  projectId: PROJECT,
  draftId: "hospital-draft",
  objectId: OBJECT_ID,
  modelId: 19377,
  position: { x: 9, y: 20, z: 5 },
  rotation: { x: 0, y: 0, z: 45 },
  interiorId: 0,
  virtualWorldId: 0,
  revisionId: PARENT_REVISION_ID,
  sourceRequestId: "hospital-source-0001",
  contentHash: "b".repeat(64),
  createdBy: "mapping-author",
  createdAt: "2026-12-20T00:00:00.000Z"
};
const SECOND_REVISION = {
  ...REVISION,
  objectId: "hospital-door-01",
  modelId: 19376,
  position: { x: 13, y: 23, z: 5 },
  revisionId: "dc8f26af-4e66-4e16-b5a4-11e0e5f2be9d",
  parentRevisionId: "55b62f9f-8db7-42d4-9f08-a7f3d37db5b4"
};
const SECOND_PARENT_REVISION = {
  serverInstanceId: SERVER,
  projectId: PROJECT,
  draftId: "hospital-draft",
  objectId: "hospital-door-01",
  modelId: 19376,
  position: { x: 12, y: 23, z: 5 },
  rotation: { x: 0, y: 0, z: 45 },
  interiorId: 0,
  virtualWorldId: 0,
  revisionId: "55b62f9f-8db7-42d4-9f08-a7f3d37db5b4",
  sourceRequestId: "hospital-door-source-0001",
  contentHash: "b".repeat(64),
  createdBy: "mapping-author",
  createdAt: "2026-12-20T00:00:00.000Z"
};
const SCENE_SUMMARY = {
  draftId: "hospital-draft",
  objectCount: 2,
  updatedAt: "2026-12-21T00:02:00.000Z"
};
const SCENE_DETAIL = {
  draftId: "hospital-draft",
  objectCount: 2,
  truncated: false,
  objects: [
    { revision: REVISION, parentRevision: PARENT_REVISION },
    { revision: SECOND_REVISION, parentRevision: SECOND_PARENT_REVISION }
  ]
};
const PRINCIPAL: TrustedRequestPrincipal = { subject: "reviewer-01" };
const ROOT = "/v1/host-admin/servers/" + SERVER + "/projects/" + PROJECT;
const TEXTDRAW_REVISION_ID = "c4a3f4a7-6cb2-4ac9-b2c7-ae3db75a8d90";
const TEXTDRAW_LAYOUT = {
  layoutId: "hospital-hud",
  projectId: PROJECT,
  scope: "player",
  elements: [{
    elementId: "header",
    role: "text",
    rect: { x: 10, y: 10, width: 240, height: 30 },
    text: "Hospital",
    style: {
      font: 1,
      alignment: "left",
      letterSize: { width: 0.25, height: 1 },
      textColor: "#ffffffff",
      backgroundColor: "#00000000",
      useBox: false,
      boxColor: "#00000080",
      proportional: true,
      outline: 0,
      shadow: 0
    }
  }]
};
const TEXTDRAW_REVISION = {
  serverInstanceId: SERVER,
  revisionId: TEXTDRAW_REVISION_ID,
  sourceRequestId: "textdraw-save-0001",
  contentHash: "c".repeat(64),
  createdBy: PRINCIPAL.subject,
  createdAt: "2026-12-22T00:00:00.000Z",
  layout: TEXTDRAW_LAYOUT
};

function createHarness(options: {
  readonly authenticated?: boolean;
  readonly failAuthentication?: boolean;
  readonly permissionError?: boolean;
  readonly objectFound?: boolean;
  readonly maxBodyBytes?: number;
  readonly principalSubject?: string;
  readonly oidcLogin?: HostAdminOidcLoginPort;
} = {}) {
  const calls: Array<{ readonly method: string; readonly args: unknown[] }> = [];
  const authCalls: HostAdminAuthenticationContext[] = [];
  const principal: TrustedRequestPrincipal = {
    subject: options.principalSubject ?? PRINCIPAL.subject
  };

  const service: MappingHostAdminHttpService = {
    async listAccessibleProjects(principal, limit) {
      calls.push({ method: "scopes", args: [principal, limit] });
      return [{ serverInstanceId: SERVER, projectId: PROJECT }];
    },
    async listConversations(principal, scope, limit) {
      calls.push({ method: "conversations", args: [principal, scope, limit] });
      return [{
        sessionId: "session-01",
        title: "Hospital entrance layout",
        preview: "Place the entrance signage...",
        messageCount: 4,
        updatedAt: "2026-12-21T10:00:00.000Z"
      }];
    },
    async getConversation(principal, scope, sessionId, limit) {
      calls.push({ method: "conversation", args: [principal, scope, sessionId, limit] });
      return {
        sessionId,
        messages: [{ role: "user", content: "Review the entrance." }]
      };
    },
    async listMappingRevisions(principal, scope, limit) {
      calls.push({ method: "revisions", args: [principal, scope, limit] });
      return [REVISION] as never;
    },
    async getMappingRevision(principal, scope, revisionId) {
      calls.push({ method: "revision", args: [principal, scope, revisionId] });
      return revisionId === REVISION_ID
        ? { revision: REVISION, parentRevision: PARENT_REVISION } as never
        : undefined;
    },
    async listTextDrawLayouts(principal, scope, limit) {
      calls.push({ method: "textDrawLayouts", args: [principal, scope, limit] });
      return [TEXTDRAW_REVISION] as never;
    },
    async getTextDrawLayout(principal, scope, layoutId) {
      calls.push({ method: "textDrawLayout", args: [principal, scope, layoutId] });
      return layoutId === TEXTDRAW_LAYOUT.layoutId ? TEXTDRAW_REVISION as never : undefined;
    },
    async listTextDrawLayoutRevisions(principal, scope, layoutId, limit) {
      calls.push({ method: "textDrawLayoutRevisions", args: [principal, scope, layoutId, limit] });
      return layoutId === TEXTDRAW_LAYOUT.layoutId ? [TEXTDRAW_REVISION] as never : [];
    },
    async getTextDrawLayoutRevision(principal, scope, revisionId) {
      calls.push({ method: "textDrawRevision", args: [principal, scope, revisionId] });
      return revisionId === TEXTDRAW_REVISION_ID
        ? { revision: TEXTDRAW_REVISION, parentRevision: null } as never
        : undefined;
    },
    async createTextDrawLayoutRevision(principal, scope, layoutId, input) {
      calls.push({ method: "createTextDrawLayoutRevision", args: [principal, scope, layoutId, input] });
      return {
        ...TEXTDRAW_REVISION,
        sourceRequestId: input.sourceRequestId,
        createdBy: principal.subject,
        layout: input.layout
      } as never;
    },
    async listMappingScenes(principal, scope, limit) {
      calls.push({ method: "scenes", args: [principal, scope, limit] });
      return [SCENE_SUMMARY];
    },
    async getMappingScene(principal, scope, draftId, limit) {
      calls.push({ method: "scene", args: [principal, scope, draftId, limit] });
      return draftId === SCENE_SUMMARY.draftId ? SCENE_DETAIL as never : undefined;
    },
    async getProjectOverview(principal, scope, query) {
      calls.push({ method: "overview", args: [principal, scope, query] });
      if (options.permissionError) throw new SampAiError("Access denied.", "APPROVAL_PERMISSION_DENIED");
      const result: MappingHostAdminOverview = {
        approvals: { requests: [], decisions: [] },
        objects: []
      };
      return result;
    },
    async listApprovalRequests(principal, server, project, query) {
      calls.push({ method: "approvals", args: [principal, server, project, query] });
      return [];
    },
    async listApprovalDecisions(principal, server, project, limit) {
      calls.push({ method: "decisions", args: [principal, server, project, limit] });
      return [];
    },
    async approveRequest(principal, id) {
      calls.push({ method: "approve", args: [principal, id] });
      return {
        approvalId: APPROVAL_ID,
        approvalRequestId: APPROVAL_ID,
        revisionId: APPROVAL_ID,
        approvedBy: principal.subject,
        toolId: "mapping.apply_draft",
        draftHash: "a".repeat(64),
        serverInstanceId: SERVER,
        projectId: PROJECT,
        issuedAt: "2026-12-20T00:00:00.000Z",
        expiresAt: "2026-12-20T00:05:00.000Z",
        keyId: "review-key-01"
      };
    },
    async rejectRequest(principal, id, reason) {
      calls.push({ method: "reject", args: [principal, id, reason] });
      return {
        approvalRequestId: id,
        requestedBy: "mapping-author",
        serverInstanceId: SERVER,
        projectId: PROJECT,
        status: "rejected",
        resolvedBy: principal.subject,
        rejectionReason: reason,
        resolvedAt: "2026-12-20T00:01:00.000Z"
      };
    },
    async listObjects(principal, scope, status, limit) {
      calls.push({ method: "objects", args: [principal, scope, status, limit] });
      return [];
    },
    async getObject(principal, scope, objectId) {
      calls.push({ method: "object", args: [principal, scope, objectId] });
      return options.objectFound ? ({
        serverInstanceId: scope.serverInstanceId,
        projectId: scope.projectId,
        objectId,
        status: "active"
      } as never) : undefined;
    },
    async listObjectEvents(principal, scope, objectId, limit) {
      calls.push({ method: "events", args: [principal, scope, objectId, limit] });
      return [];
    },
    async reconcileUnknownObject(principal, input) {
      calls.push({ method: "reconcile", args: [principal, input] });
      return {
        serverInstanceId: input.serverInstanceId,
        projectId: input.projectId,
        objectId: input.objectId,
        status: input.resolvedStatus
      } as never;
    }
  };

  const authenticator: HostAdminAuthenticator = {
    async authenticate(_request: IncomingMessage, context: HostAdminAuthenticationContext) {
      authCalls.push(context);
      if (options.failAuthentication) throw new Error("Identity provider unavailable.");
      return options.authenticated === false ? undefined : principal;
    }
  };

  const gateway = new HttpMappingHostAdminGateway(service, authenticator, {
    maxBodyBytes: options.maxBodyBytes ?? 16 * 1024,
    ...(options.oidcLogin === undefined ? {} : { oidcLogin: options.oidcLogin })
  });
  return { gateway, calls, authCalls, principal };
}

async function withServer<T>(
  harness: ReturnType<typeof createHarness>,
  action: (baseUrl: string) => Promise<T>
): Promise<T> {
  const address = await harness.gateway.listen(0, "127.0.0.1");
  const baseUrl = "http://" + address.host + ":" + address.port;
  try {
    return await action(baseUrl);
  } finally {
    await harness.gateway.close();
  }
}

async function jsonRequest(
  url: string,
  method: string,
  body?: unknown,
  headers: Record<string, string> = { "x-host-session": "trusted" }
): Promise<Response> {
  return fetch(url, {
    method,
    headers: {
      ...headers,
      ...(body === undefined ? {} : { "content-type": "application/json" })
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
}

test("project scope discovery requires host authentication and applies a bounded limit", async () => {
  const harness = createHarness();
  await withServer(harness, async (baseUrl) => {
    const response = await fetch(baseUrl + "/v1/host-admin/scopes?limit=25", {
      headers: { "x-host-session": "trusted" }
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      ok: true,
      data: [{ serverInstanceId: SERVER, projectId: PROJECT }]
    });
    assert.deepEqual(harness.calls[0], {
      method: "scopes",
      args: [PRINCIPAL, 25]
    });
    assert.equal(harness.authCalls[0]?.csrfRequired, false);

    const excessive = await fetch(baseUrl + "/v1/host-admin/scopes?limit=201", {
      headers: { "x-host-session": "trusted" }
    });
    const unknown = await fetch(baseUrl + "/v1/host-admin/scopes?actor=forged", {
      headers: { "x-host-session": "trusted" }
    });
    assert.equal(excessive.status, 400);
    assert.equal(unknown.status, 400);
    assert.equal(harness.calls.length, 1);
  });

  const unauthenticated = createHarness({ authenticated: false });
  await withServer(unauthenticated, async (baseUrl) => {
    const response = await fetch(baseUrl + "/v1/host-admin/scopes");
    assert.equal(response.status, 401);
    assert.equal(unauthenticated.calls.length, 0);
  });
});

test("conversation routes use authenticated actor and exact URL scope with bounded reads", async () => {
  const harness = createHarness();
  await withServer(harness, async (baseUrl) => {
    const listed = await fetch(baseUrl + ROOT + "/conversations?limit=25", {
      headers: { "x-host-session": "trusted" }
    });
    assert.equal(listed.status, 200);
    assert.deepEqual((await listed.json()).data, [{
      sessionId: "session-01",
      title: "Hospital entrance layout",
      preview: "Place the entrance signage...",
      messageCount: 4,
      updatedAt: "2026-12-21T10:00:00.000Z"
    }]);
    assert.deepEqual(harness.calls[0], {
      method: "conversations",
      args: [PRINCIPAL, { serverInstanceId: SERVER, projectId: PROJECT }, 25]
    });

    const detail = await fetch(
      baseUrl + ROOT + "/conversations?sessionId=session-01&limit=10",
      { headers: { "x-host-session": "trusted" } }
    );
    assert.equal(detail.status, 200);
    assert.deepEqual((await detail.json()).data, {
      sessionId: "session-01",
      messages: [{ role: "user", content: "Review the entrance." }]
    });
    assert.deepEqual(harness.calls[1], {
      method: "conversation",
      args: [PRINCIPAL, { serverInstanceId: SERVER, projectId: PROJECT }, "session-01", 10]
    });
    assert.equal(harness.authCalls[0]?.csrfRequired, false);
    assert.equal(harness.authCalls[1]?.csrfRequired, false);

    const excessive = await fetch(baseUrl + ROOT + "/conversations?limit=101");
    const repeated = await fetch(baseUrl + ROOT + "/conversations?sessionId=a&sessionId=b");
    const forgedActor = await fetch(baseUrl + ROOT + "/conversations?actorId=victim");
    assert.equal(excessive.status, 400);
    assert.equal(repeated.status, 400);
    assert.equal(forgedActor.status, 400);
    assert.equal(harness.calls.length, 2);
  });

  const denied = createHarness({ authenticated: false });
  await withServer(denied, async (baseUrl) => {
    const response = await fetch(baseUrl + ROOT + "/conversations");
    assert.equal(response.status, 401);
    assert.equal(denied.calls.length, 0);
  });
});

test("mapping revision routes are authenticated, scoped, read-only, and bounded", async () => {
  const harness = createHarness();
  await withServer(harness, async (baseUrl) => {
    const listed = await fetch(baseUrl + ROOT + "/revisions?limit=25", {
      headers: { "x-host-session": "trusted" }
    });
    assert.equal(listed.status, 200);
    assert.deepEqual((await listed.json()).data, [REVISION]);
    assert.deepEqual(harness.calls[0], {
      method: "revisions",
      args: [PRINCIPAL, { serverInstanceId: SERVER, projectId: PROJECT }, 25]
    });

    const detail = await fetch(baseUrl + ROOT + "/revisions/" + REVISION_ID, {
      headers: { "x-host-session": "trusted" }
    });
    assert.equal(detail.status, 200);
    assert.deepEqual((await detail.json()).data, {
      revision: REVISION,
      parentRevision: PARENT_REVISION
    });
    assert.deepEqual(harness.calls[1], {
      method: "revision",
      args: [PRINCIPAL, { serverInstanceId: SERVER, projectId: PROJECT }, REVISION_ID]
    });

    const excessive = await fetch(baseUrl + ROOT + "/revisions?limit=101");
    const unknown = await fetch(baseUrl + ROOT + "/revisions?actorId=other");
    const invalidId = await fetch(baseUrl + ROOT + "/revisions/not-a-uuid");
    assert.equal(excessive.status, 400);
    assert.equal(unknown.status, 400);
    assert.equal(invalidId.status, 404);
    assert.equal(harness.calls.length, 2);
    assert.equal(harness.authCalls[0]?.csrfRequired, false);
    assert.equal(harness.authCalls[1]?.csrfRequired, false);
  });

  const denied = createHarness({ authenticated: false });
  await withServer(denied, async (baseUrl) => {
    const response = await fetch(baseUrl + ROOT + "/revisions");
    assert.equal(response.status, 401);
    assert.equal(denied.calls.length, 0);
  });
});

test("TextDraw layout routes enforce host authentication, exact scope, bounded reads, and CSRF writes", async () => {
  const harness = createHarness();
  await withServer(harness, async (baseUrl) => {
    const listed = await fetch(baseUrl + ROOT + "/textdraw/layouts?limit=25", {
      headers: { "x-host-session": "trusted" }
    });
    assert.equal(listed.status, 200);
    assert.deepEqual((await listed.json()).data, [TEXTDRAW_REVISION]);

    const latest = await fetch(baseUrl + ROOT + "/textdraw/layouts/hospital-hud", {
      headers: { "x-host-session": "trusted" }
    });
    assert.equal(latest.status, 200);
    assert.deepEqual((await latest.json()).data, TEXTDRAW_REVISION);

    const revisions = await fetch(
      baseUrl + ROOT + "/textdraw/layouts/hospital-hud/revisions?limit=40",
      { headers: { "x-host-session": "trusted" } }
    );
    assert.equal(revisions.status, 200);
    assert.deepEqual((await revisions.json()).data, [TEXTDRAW_REVISION]);

    const detail = await fetch(
      baseUrl + ROOT + "/textdraw/revisions/" + TEXTDRAW_REVISION_ID,
      { headers: { "x-host-session": "trusted" } }
    );
    assert.equal(detail.status, 200);
    assert.deepEqual((await detail.json()).data, {
      revision: TEXTDRAW_REVISION,
      parentRevision: null
    });

    const created = await jsonRequest(
      baseUrl + ROOT + "/textdraw/layouts/hospital-hud/revisions",
      "POST",
      { sourceRequestId: "textdraw-create-0002", layout: TEXTDRAW_LAYOUT }
    );
    assert.equal(created.status, 201);
    assert.equal(harness.authCalls[4]?.csrfRequired, true);
    assert.deepEqual(harness.calls[4], {
      method: "createTextDrawLayoutRevision",
      args: [PRINCIPAL, { serverInstanceId: SERVER, projectId: PROJECT }, "hospital-hud", {
        sourceRequestId: "textdraw-create-0002",
        layout: TEXTDRAW_LAYOUT
      }]
    });

    const excessive = await fetch(baseUrl + ROOT + "/textdraw/layouts?limit=201");
    const unknown = await fetch(baseUrl + ROOT + "/textdraw/layouts?actorId=someone");
    const repeated = await fetch(baseUrl + ROOT + "/textdraw/layouts?limit=5&limit=6");
    assert.equal(excessive.status, 400);
    assert.equal(unknown.status, 400);
    assert.equal(repeated.status, 400);

    const forgedBodies = [
      { sourceRequestId: "textdraw-create-0003", createdBy: "forged", layout: TEXTDRAW_LAYOUT },
      { sourceRequestId: "textdraw-create-0004", actorId: "forged", layout: TEXTDRAW_LAYOUT },
      { sourceRequestId: "textdraw-create-0005", projectId: "other", layout: TEXTDRAW_LAYOUT },
      { sourceRequestId: "textdraw-create-0006", layout: { ...TEXTDRAW_LAYOUT, projectId: "other" } },
      { sourceRequestId: "short", layout: TEXTDRAW_LAYOUT }
    ];
    for (const body of forgedBodies) {
      const response = await jsonRequest(
        baseUrl + ROOT + "/textdraw/layouts/hospital-hud/revisions",
        "POST",
        body
      );
      assert.equal(response.status, 400);
    }

    const wrongLayoutId = await jsonRequest(
      baseUrl + ROOT + "/textdraw/layouts/other-hud/revisions",
      "POST",
      { sourceRequestId: "textdraw-create-0007", layout: TEXTDRAW_LAYOUT }
    );
    assert.equal(wrongLayoutId.status, 400);
    assert.equal(harness.calls.length, 5);
    assert.equal(harness.authCalls.slice(0, 4).every((call) => !call.csrfRequired), true);
  });

  const denied = createHarness({ authenticated: false });
  await withServer(denied, async (baseUrl) => {
    const listed = await fetch(baseUrl + ROOT + "/textdraw/layouts");
    const created = await jsonRequest(
      baseUrl + ROOT + "/textdraw/layouts/hospital-hud/revisions",
      "POST",
      { sourceRequestId: "textdraw-create-0008", layout: TEXTDRAW_LAYOUT }
    );
    assert.equal(listed.status, 401);
    assert.equal(created.status, 401);
    assert.equal(denied.calls.length, 0);
  });

  const unsupported = createHarness();
  await withServer(unsupported, async (baseUrl) => {
    const response = await fetch(baseUrl + ROOT + "/textdraw/layouts/hospital-hud/revisions", {
      method: "DELETE",
      headers: { "x-host-session": "trusted" }
    });
    assert.equal(response.status, 405);
    assert.equal(unsupported.authCalls.length, 0);
  });
});

test("multi-object scene routes are authenticated, read-only, scoped, and bounded", async () => {
  const harness = createHarness();
  await withServer(harness, async (baseUrl) => {
    const listed = await fetch(baseUrl + ROOT + "/scenes?limit=25", {
      headers: { "x-host-session": "trusted" }
    });
    assert.equal(listed.status, 200);
    assert.deepEqual((await listed.json()).data, [SCENE_SUMMARY]);
    assert.deepEqual(harness.calls[0], {
      method: "scenes",
      args: [PRINCIPAL, { serverInstanceId: SERVER, projectId: PROJECT }, 25]
    });

    const detail = await fetch(baseUrl + ROOT + "/scenes/hospital-draft?limit=150", {
      headers: { "x-host-session": "trusted" }
    });
    assert.equal(detail.status, 200);
    assert.deepEqual((await detail.json()).data, SCENE_DETAIL);
    assert.deepEqual(harness.calls[1], {
      method: "scene",
      args: [PRINCIPAL, { serverInstanceId: SERVER, projectId: PROJECT }, "hospital-draft", 150]
    });

    const excessive = await fetch(baseUrl + ROOT + "/scenes?limit=101");
    const excessiveObjects = await fetch(baseUrl + ROOT + "/scenes/hospital-draft?limit=201");
    const unknown = await fetch(baseUrl + ROOT + "/scenes?actorId=other");
    assert.equal(excessive.status, 400);
    assert.equal(excessiveObjects.status, 400);
    assert.equal(unknown.status, 400);
    assert.equal(harness.calls.length, 2);
    assert.equal(harness.authCalls[0]?.csrfRequired, false);
    assert.equal(harness.authCalls[1]?.csrfRequired, false);
  });

  const denied = createHarness({ authenticated: false });
  await withServer(denied, async (baseUrl) => {
    const response = await fetch(baseUrl + ROOT + "/scenes");
    assert.equal(response.status, 401);
    assert.equal(denied.calls.length, 0);
  });
});

test("public health route does not expose host identity and does not require a session", async () => {
  const harness = createHarness({ authenticated: false });
  await withServer(harness, async (baseUrl) => {
    const response = await fetch(baseUrl + "/health");
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, service: "samp-ai-host-admin" });
    assert.equal(harness.authCalls.length, 0);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  });
});

test("approval queue passes the host-authenticated principal and exact project scope", async () => {
  const harness = createHarness();
  await withServer(harness, async (baseUrl) => {
    const response = await fetch(
      baseUrl + ROOT + "/approvals?status=pending&limit=25",
      { headers: { "x-host-session": "trusted" } }
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, data: [] });
    assert.deepEqual(harness.calls[0], {
      method: "approvals",
      args: [PRINCIPAL, SERVER, PROJECT, { status: "pending", limit: 25 }]
    });
    assert.equal(harness.authCalls[0]?.csrfRequired, false);
  });
});

test("authenticated subjects from external identity providers are not restricted to local ID syntax", async () => {
  const subject = "https://login.example/tenant|reviewer:42";
  const harness = createHarness({ principalSubject: subject });
  await withServer(harness, async (baseUrl) => {
    const response = await fetch(
      baseUrl + ROOT + "/approvals",
      { headers: { "x-host-session": "trusted" } }
    );
    assert.equal(response.status, 200);
    assert.deepEqual(harness.calls[0]?.args[0], { subject });
  });
});

test("missing or failed host authentication is rejected before the service is called", async () => {
  for (const options of [{ authenticated: false }, { failAuthentication: true }]) {
    const harness = createHarness(options);
    await withServer(harness, async (baseUrl) => {
      const response = await fetch(baseUrl + ROOT + "/approvals");
      assert.equal(response.status, 401);
      assert.equal(harness.calls.length, 0);
    });
  }
});

test("cookie/session authenticator is told to enforce CSRF for state-changing routes", async () => {
  const harness = createHarness();
  await withServer(harness, async (baseUrl) => {
    const response = await jsonRequest(
      baseUrl + ROOT + "/approvals/" + APPROVAL_ID + "/approve",
      "POST",
      {}
    );
    assert.equal(response.status, 200);
    assert.equal(harness.authCalls[0]?.csrfRequired, true);
    assert.deepEqual(harness.calls[0], {
      method: "approve",
      args: [PRINCIPAL, APPROVAL_ID]
    });
  });
});

test("actor and scope identities in request bodies are rejected before any operation", async () => {
  const harness = createHarness();
  await withServer(harness, async (baseUrl) => {
    for (const body of [
      { actorId: "forged-reviewer", reason: "No" },
      { actor_id: "forged-reviewer", reason: "No" },
      { projectId: "other-project", reason: "No" },
      { server_instance_id: "other-server", reason: "No" }
    ]) {
      const response = await jsonRequest(
        baseUrl + ROOT + "/approvals/" + APPROVAL_ID + "/reject",
        "POST",
        body
      );
      assert.equal(response.status, 400);
    }
    assert.equal(harness.calls.length, 0);
  });
});

test("reject and reconcile accept only narrow payload fields and derive object scope from the URL", async () => {
  const harness = createHarness();
  await withServer(harness, async (baseUrl) => {
    const rejected = await jsonRequest(
      baseUrl + ROOT + "/approvals/" + APPROVAL_ID + "/reject",
      "POST",
      { reason: "Needs another preview." }
    );
    assert.equal(rejected.status, 200);

    const reconciled = await jsonRequest(
      baseUrl + ROOT + "/objects/" + OBJECT_ID + "/reconcile",
      "POST",
      {
        operationId: "reconcile-0001",
        reason: "Verified against the live server.",
        resolvedStatus: "active",
        runtimeObjectId: 91
      }
    );
    assert.equal(reconciled.status, 200);
    assert.deepEqual(harness.calls[1], {
      method: "reconcile",
      args: [PRINCIPAL, {
        serverInstanceId: SERVER,
        projectId: PROJECT,
        objectId: OBJECT_ID,
        operationId: "reconcile-0001",
        reason: "Verified against the live server.",
        resolvedStatus: "active",
        runtimeObjectId: 91
      }]
    });
    assert.equal(harness.authCalls[1]?.csrfRequired, true);
  });
});

test("reconciliation requires a valid runtime object ID only for active status", async () => {
  const harness = createHarness();
  await withServer(harness, async (baseUrl) => {
    const missingRuntimeId = await jsonRequest(
      baseUrl + ROOT + "/objects/" + OBJECT_ID + "/reconcile",
      "POST",
      {
        operationId: "reconcile-0001",
        reason: "Inspected the runtime.",
        resolvedStatus: "active"
      }
    );
    const unexpectedRuntimeId = await jsonRequest(
      baseUrl + ROOT + "/objects/" + OBJECT_ID + "/reconcile",
      "POST",
      {
        operationId: "reconcile-0002",
        reason: "Inspected the runtime.",
        resolvedStatus: "destroyed",
        runtimeObjectId: 91
      }
    );
    assert.equal(missingRuntimeId.status, 400);
    assert.equal(unexpectedRuntimeId.status, 400);
    assert.equal(harness.calls.length, 0);
  });
});

test("unknown query keys, duplicate query keys, and invalid IDs are rejected", async () => {
  const harness = createHarness();
  await withServer(harness, async (baseUrl) => {
    const unknown = await fetch(baseUrl + ROOT + "/approvals?actorId=x");
    const repeated = await fetch(baseUrl + ROOT + "/approvals?limit=2&limit=3");
    const invalidScope = await fetch(baseUrl + "/v1/host-admin/servers/%2Fetc/projects/" + PROJECT + "/approvals");
    const invalidApproval = await jsonRequest(
      baseUrl + ROOT + "/approvals/not-a-uuid/approve",
      "POST",
      {}
    );
    assert.equal(unknown.status, 400);
    assert.equal(repeated.status, 400);
    assert.equal(invalidScope.status, 404);
    assert.equal(invalidApproval.status, 404);
    assert.equal(harness.calls.length, 0);
  });
});

test("object inventory and event queries enforce the storage limit of 200", async () => {
  const harness = createHarness();
  await withServer(harness, async (baseUrl) => {
    const objects = await fetch(baseUrl + ROOT + "/objects?limit=201");
    const events = await fetch(baseUrl + ROOT + "/objects/" + OBJECT_ID + "/events?limit=201");
    const approvals = await fetch(baseUrl + ROOT + "/approvals?limit=500");
    assert.equal(objects.status, 400);
    assert.equal(events.status, 400);
    assert.equal(approvals.status, 200);
    assert.deepEqual(harness.calls.map((call) => call.method), ["approvals"]);
  });
});

test("missing object returns 404 and permission errors map to 403", async () => {
  const missing = createHarness();
  await withServer(missing, async (baseUrl) => {
    const response = await fetch(
      baseUrl + ROOT + "/objects/" + OBJECT_ID,
      { headers: { "x-host-session": "trusted" } }
    );
    assert.equal(response.status, 404);
  });

  const denied = createHarness({ permissionError: true });
  await withServer(denied, async (baseUrl) => {
    const response = await fetch(
      baseUrl + ROOT + "/overview",
      { headers: { "x-host-session": "trusted" } }
    );
    assert.equal(response.status, 403);
  });
});

test("malformed content type, JSON, and oversized bodies fail safely", async () => {
  const harness = createHarness({ maxBodyBytes: 64 });
  await withServer(harness, async (baseUrl) => {
    const noContentType = await fetch(
      baseUrl + ROOT + "/approvals/" + APPROVAL_ID + "/approve",
      { method: "POST", body: "{}" }
    );
    const badJson = await fetch(
      baseUrl + ROOT + "/approvals/" + APPROVAL_ID + "/approve",
      { method: "POST", headers: { "content-type": "application/json" }, body: "{" }
    );
    const tooLarge = await jsonRequest(
      baseUrl + ROOT + "/approvals/" + APPROVAL_ID + "/reject",
      "POST",
      { reason: "x".repeat(200) }
    );
    assert.equal(noContentType.status, 415);
    assert.equal(badJson.status, 400);
    assert.equal(tooLarge.status, 413);
    assert.equal(harness.calls.length, 0);
  });
});

test("unsupported routes and methods return 404 and 405", async () => {
  const harness = createHarness();
  await withServer(harness, async (baseUrl) => {
    const missing = await fetch(baseUrl + ROOT + "/unexpected");
    const method = await fetch(baseUrl + ROOT + "/approvals", { method: "DELETE" });
    assert.equal(missing.status, 404);
    assert.equal(method.status, 405);
    assert.equal(harness.authCalls.length, 0);
  });
});

const OIDC_TRANSACTION_NAME = "__Host-samp-ai-oidc-transaction";
const OIDC_TRANSACTION_VALUE = "v1.AAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAA.A";
const OIDC_CALLBACK_URI = "https://admin.example.com/auth/oidc/callback";
const OIDC_SESSION_COOKIE_NAME = "__Host-samp-ai-session";
const OIDC_CSRF_COOKIE_NAME = "__Host-samp-ai-csrf";
const OIDC_SESSION_TOKEN = "S".repeat(43);
const OIDC_CSRF_TOKEN = "C".repeat(43);
const OIDC_SESSION_COOKIES = [
  OIDC_SESSION_COOKIE_NAME + "=session-token; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=28800",
  OIDC_CSRF_COOKIE_NAME + "=csrf-token; Path=/; Secure; SameSite=Strict; Max-Age=28800",
  OIDC_TRANSACTION_NAME + "=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0"
] as const;

function createOidcLoginPort(
  calls: Array<{ readonly callbackUrl: URL; readonly cookie: string }>,
  options: {
    readonly failCompletion?: boolean;
    readonly failLogout?: boolean;
    readonly failLogoutAll?: boolean;
  } = {},
  logoutCalls: Array<{ readonly sessionToken: string; readonly actorSubject: string }> = [],
  logoutAllCalls: string[] = []
): HostAdminOidcLoginPort {
  return {
    callbackUri: OIDC_CALLBACK_URI,
    transactionCookieName: OIDC_TRANSACTION_NAME,
    sessionCookieName: OIDC_SESSION_COOKIE_NAME,
    csrfCookieName: OIDC_CSRF_COOKIE_NAME,
    async startLogin() {
      return {
        authorizationUrl: "https://identity.example.com/authorize?client_id=samp-ai&response_type=code",
        transactionCookie: OIDC_TRANSACTION_NAME + "=" + OIDC_TRANSACTION_VALUE +
          "; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=600"
      };
    },
    async completeLogin(callbackUrl, cookie) {
      calls.push({ callbackUrl, cookie });
      if (options.failCompletion) throw new Error("Sensitive OIDC validation failure.");
      return { redirectPath: "/mapping/review", setCookieHeaders: OIDC_SESSION_COOKIES };
    },
    async logout(sessionToken, actorSubject) {
      logoutCalls.push({ sessionToken, actorSubject });
      if (options.failLogout) throw new Error("Database revocation failure.");
      return {
        setCookieHeaders: [
          OIDC_SESSION_COOKIE_NAME + "=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0",
          OIDC_CSRF_COOKIE_NAME + "=; Path=/; Secure; SameSite=Strict; Max-Age=0"
        ]
      };
    },
    async logoutAll(actorSubject) {
      logoutAllCalls.push(actorSubject);
      if (options.failLogoutAll) throw new Error("Database revoke-all failure.");
      return {
        setCookieHeaders: [
          OIDC_SESSION_COOKIE_NAME + "=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0",
          OIDC_CSRF_COOKIE_NAME + "=; Path=/; Secure; SameSite=Strict; Max-Age=0"
        ]
      };
    }
  };
}

test("OIDC start route redirects to the provider and sets the encrypted transaction cookie", async () => {
  const oidcCalls: Array<{ readonly callbackUrl: URL; readonly cookie: string }> = [];
  const port = createOidcLoginPort(oidcCalls);
  const harness = createHarness({ authenticated: false, oidcLogin: port });
  await withServer(harness, async (baseUrl) => {
    const response = await fetch(baseUrl + "/auth/oidc/start", { redirect: "manual" });
    assert.equal(response.status, 302);
    assert.equal(
      response.headers.get("location"),
      "https://identity.example.com/authorize?client_id=samp-ai&response_type=code"
    );
    assert.match(response.headers.get("set-cookie") ?? "", new RegExp(OIDC_TRANSACTION_NAME));
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(harness.authCalls.length, 0);
  });
});

test("OIDC callback uses the configured callback URI, issues three cookies, and redirects same-origin", async () => {
  const oidcCalls: Array<{ readonly callbackUrl: URL; readonly cookie: string }> = [];
  const port = createOidcLoginPort(oidcCalls);
  const harness = createHarness({ authenticated: false, oidcLogin: port });
  await withServer(harness, async (baseUrl) => {
    const response = await fetch(
      baseUrl + "/auth/oidc/callback?code=authorization-code&state=expected-state",
      {
        headers: {
          cookie: "other=value; " + OIDC_TRANSACTION_NAME + "=" + OIDC_TRANSACTION_VALUE,
          "x-forwarded-host": "attacker.example"
        },
        redirect: "manual"
      }
    );
    assert.equal(response.status, 302);
    assert.equal(response.headers.get("location"), "https://admin.example.com/mapping/review");
    assert.equal(response.headers.getSetCookie().length, 3);
    assert.equal(oidcCalls.length, 1);
    assert.equal(oidcCalls[0]?.callbackUrl.href, OIDC_CALLBACK_URI + "?code=authorization-code&state=expected-state");
    assert.equal(oidcCalls[0]?.cookie, OIDC_TRANSACTION_VALUE);
    assert.equal(harness.authCalls.length, 0);
  });
});

test("OIDC callback rejects repeated state and duplicate transaction cookies and clears the transaction", async () => {
  for (const request of [
    {
      path: "/auth/oidc/callback?code=code&state=one&state=two",
      cookie: OIDC_TRANSACTION_NAME + "=" + OIDC_TRANSACTION_VALUE
    },
    {
      path: "/auth/oidc/callback?code=code&state=one",
      cookie: OIDC_TRANSACTION_NAME + "=" + OIDC_TRANSACTION_VALUE +
        "; " + OIDC_TRANSACTION_NAME + "=" + OIDC_TRANSACTION_VALUE
    }
  ]) {
    const oidcCalls: Array<{ readonly callbackUrl: URL; readonly cookie: string }> = [];
    const harness = createHarness({
      authenticated: false,
      oidcLogin: createOidcLoginPort(oidcCalls)
    });
    await withServer(harness, async (baseUrl) => {
      const response = await fetch(baseUrl + request.path, {
        headers: { cookie: request.cookie },
        redirect: "manual"
      });
      assert.equal(response.status, 401);
      assert.match(response.headers.get("set-cookie") ?? "", /Max-Age=0/);
      assert.equal(oidcCalls.length, 0);
    });
  }
});

test("OIDC callback hides login-service failures and clears the transaction cookie", async () => {
  const oidcCalls: Array<{ readonly callbackUrl: URL; readonly cookie: string }> = [];
  const harness = createHarness({
    authenticated: false,
    oidcLogin: createOidcLoginPort(oidcCalls, { failCompletion: true })
  });
  await withServer(harness, async (baseUrl) => {
    const response = await fetch(
      baseUrl + "/auth/oidc/callback?code=code&state=state",
      {
        headers: { cookie: OIDC_TRANSACTION_NAME + "=" + OIDC_TRANSACTION_VALUE },
        redirect: "manual"
      }
    );
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), {
      error: {
        code: "OIDC_LOGIN_FAILED",
        message: "Sign-in could not be completed. Start a new sign-in attempt."
      }
    });
    assert.match(response.headers.get("set-cookie") ?? "", /Max-Age=0/);
  });
});

test("OIDC login routes reject unsupported methods and start query parameters", async () => {
  const oidcCalls: Array<{ readonly callbackUrl: URL; readonly cookie: string }> = [];
  const harness = createHarness({
    oidcLogin: createOidcLoginPort(oidcCalls)
  });
  await withServer(harness, async (baseUrl) => {
    const method = await fetch(baseUrl + "/auth/oidc/start", {
      method: "POST",
      redirect: "manual"
    });
    const query = await fetch(baseUrl + "/auth/oidc/start?returnTo=https://attacker.example", {
      redirect: "manual"
    });
    assert.equal(method.status, 405);
    assert.equal(query.status, 400);
    assert.equal(oidcCalls.length, 0);
  });
});


test("OIDC logout requires an authenticated CSRF-protected POST and clears both auth cookies", async () => {
  const oidcCalls: Array<{ readonly callbackUrl: URL; readonly cookie: string }> = [];
  const logoutCalls: Array<{ readonly sessionToken: string; readonly actorSubject: string }> = [];
  const harness = createHarness({
    oidcLogin: createOidcLoginPort(oidcCalls, {}, logoutCalls)
  });
  await withServer(harness, async (baseUrl) => {
    const response = await fetch(baseUrl + "/auth/logout", {
      method: "POST",
      headers: {
        cookie: OIDC_SESSION_COOKIE_NAME + "=" + OIDC_SESSION_TOKEN +
          "; " + OIDC_CSRF_COOKIE_NAME + "=" + OIDC_CSRF_TOKEN,
        origin: "https://admin.example.com",
        "sec-fetch-site": "same-origin",
        "x-samp-ai-csrf": OIDC_CSRF_TOKEN
      }
    });

    assert.equal(response.status, 204);
    assert.equal(await response.text(), "");
    assert.equal(response.headers.getSetCookie().length, 2);
    assert.match(response.headers.getSetCookie()[0] ?? "", /HttpOnly/);
    assert.match(response.headers.getSetCookie()[0] ?? "", /Max-Age=0/);
    assert.doesNotMatch(response.headers.getSetCookie()[1] ?? "", /HttpOnly/);
    assert.match(response.headers.getSetCookie()[1] ?? "", /Max-Age=0/);
    assert.deepEqual(logoutCalls, [{
      sessionToken: OIDC_SESSION_TOKEN,
      actorSubject: PRINCIPAL.subject
    }]);
    assert.equal(harness.authCalls.length, 1);
    assert.equal(harness.authCalls[0]?.method, "POST");
    assert.equal(harness.authCalls[0]?.path, "/auth/logout");
    assert.equal(harness.authCalls[0]?.csrfRequired, true);
  });
});

test("OIDC logout rejects unauthenticated requests and duplicate session cookies", async () => {
  const firstCalls: Array<{ readonly callbackUrl: URL; readonly cookie: string }> = [];
  const firstLogoutCalls: Array<{ readonly sessionToken: string; readonly actorSubject: string }> = [];
  const unauthenticated = createHarness({
    authenticated: false,
    oidcLogin: createOidcLoginPort(firstCalls, {}, firstLogoutCalls)
  });
  await withServer(unauthenticated, async (baseUrl) => {
    const response = await fetch(baseUrl + "/auth/logout", {
      method: "POST",
      headers: {
        cookie: OIDC_SESSION_COOKIE_NAME + "=" + OIDC_SESSION_TOKEN,
        origin: "https://admin.example.com",
        "x-samp-ai-csrf": OIDC_CSRF_TOKEN
      }
    });
    assert.equal(response.status, 401);
    assert.equal(firstLogoutCalls.length, 0);
    assert.equal(unauthenticated.authCalls[0]?.csrfRequired, true);
  });

  const duplicateCalls: Array<{ readonly callbackUrl: URL; readonly cookie: string }> = [];
  const duplicateLogoutCalls: Array<{ readonly sessionToken: string; readonly actorSubject: string }> = [];
  const duplicate = createHarness({
    oidcLogin: createOidcLoginPort(duplicateCalls, {}, duplicateLogoutCalls)
  });
  await withServer(duplicate, async (baseUrl) => {
    const response = await fetch(baseUrl + "/auth/logout", {
      method: "POST",
      headers: {
        cookie: OIDC_SESSION_COOKIE_NAME + "=" + OIDC_SESSION_TOKEN +
          "; " + OIDC_SESSION_COOKIE_NAME + "=" + OIDC_SESSION_TOKEN,
        origin: "https://admin.example.com",
        "x-samp-ai-csrf": OIDC_CSRF_TOKEN
      }
    });
    assert.equal(response.status, 400);
    assert.equal(duplicateLogoutCalls.length, 0);
  });
});

test("OIDC logout keeps the session cookie when durable revocation fails", async () => {
  const oidcCalls: Array<{ readonly callbackUrl: URL; readonly cookie: string }> = [];
  const logoutCalls: Array<{ readonly sessionToken: string; readonly actorSubject: string }> = [];
  const harness = createHarness({
    oidcLogin: createOidcLoginPort(oidcCalls, { failLogout: true }, logoutCalls)
  });
  await withServer(harness, async (baseUrl) => {
    const response = await fetch(baseUrl + "/auth/logout", {
      method: "POST",
      headers: {
        cookie: OIDC_SESSION_COOKIE_NAME + "=" + OIDC_SESSION_TOKEN,
        origin: "https://admin.example.com",
        "x-samp-ai-csrf": OIDC_CSRF_TOKEN
      }
    });
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("set-cookie"), null);
    assert.equal(logoutCalls.length, 1);
  });
});

test("OIDC logout rejects unsupported methods and request bodies", async () => {
  const oidcCalls: Array<{ readonly callbackUrl: URL; readonly cookie: string }> = [];
  const logoutCalls: Array<{ readonly sessionToken: string; readonly actorSubject: string }> = [];
  const harness = createHarness({
    oidcLogin: createOidcLoginPort(oidcCalls, {}, logoutCalls)
  });
  await withServer(harness, async (baseUrl) => {
    const get = await fetch(baseUrl + "/auth/logout");
    const body = await fetch(baseUrl + "/auth/logout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}"
    });
    assert.equal(get.status, 405);
    assert.equal(body.status, 400); // Authenticated empty-body policy rejects the JSON payload.
    assert.equal(logoutCalls.length, 0);
  });
});


test("OIDC logout-all requires CSRF and revokes only the authenticated subject's sessions", async () => {
  const oidcCalls: Array<{ readonly callbackUrl: URL; readonly cookie: string }> = [];
  const logoutCalls: Array<{ readonly sessionToken: string; readonly actorSubject: string }> = [];
  const logoutAllCalls: string[] = [];
  const harness = createHarness({
    oidcLogin: createOidcLoginPort(oidcCalls, {}, logoutCalls, logoutAllCalls)
  });
  await withServer(harness, async (baseUrl) => {
    const response = await fetch(baseUrl + "/auth/logout-all", {
      method: "POST",
      headers: {
        cookie: OIDC_SESSION_COOKIE_NAME + "=" + OIDC_SESSION_TOKEN +
          "; " + OIDC_CSRF_COOKIE_NAME + "=" + OIDC_CSRF_TOKEN,
        origin: "https://admin.example.com",
        "sec-fetch-site": "same-origin",
        "x-samp-ai-csrf": OIDC_CSRF_TOKEN
      }
    });

    assert.equal(response.status, 204);
    assert.equal(response.headers.getSetCookie().length, 2);
    assert.deepEqual(logoutAllCalls, [PRINCIPAL.subject]);
    assert.deepEqual(logoutCalls, []);
    assert.equal(harness.authCalls[0]?.method, "POST");
    assert.equal(harness.authCalls[0]?.path, "/auth/logout-all");
    assert.equal(harness.authCalls[0]?.csrfRequired, true);
  });
});

test("OIDC logout-all rejects unauthenticated callers and forged body subjects", async () => {
  const oidcCalls: Array<{ readonly callbackUrl: URL; readonly cookie: string }> = [];
  const deniedCalls: string[] = [];
  const denied = createHarness({
    authenticated: false,
    oidcLogin: createOidcLoginPort(oidcCalls, {}, [], deniedCalls)
  });
  await withServer(denied, async (baseUrl) => {
    const response = await fetch(baseUrl + "/auth/logout-all", {
      method: "POST",
      headers: {
        cookie: OIDC_SESSION_COOKIE_NAME + "=" + OIDC_SESSION_TOKEN,
        origin: "https://admin.example.com",
        "x-samp-ai-csrf": OIDC_CSRF_TOKEN
      }
    });
    assert.equal(response.status, 401);
    assert.deepEqual(deniedCalls, []);
  });

  const forgedCalls: string[] = [];
  const forged = createHarness({
    oidcLogin: createOidcLoginPort(oidcCalls, {}, [], forgedCalls)
  });
  await withServer(forged, async (baseUrl) => {
    const response = await fetch(baseUrl + "/auth/logout-all", {
      method: "POST",
      headers: {
        cookie: OIDC_SESSION_COOKIE_NAME + "=" + OIDC_SESSION_TOKEN,
        origin: "https://admin.example.com",
        "x-samp-ai-csrf": OIDC_CSRF_TOKEN,
        "content-type": "application/json"
      },
      body: JSON.stringify({ subject: "administrator-victim" })
    });
    assert.equal(response.status, 400);
    assert.deepEqual(forgedCalls, []);
  });
});

test("OIDC logout-all does not clear cookies when durable revocation fails", async () => {
  const oidcCalls: Array<{ readonly callbackUrl: URL; readonly cookie: string }> = [];
  const logoutAllCalls: string[] = [];
  const harness = createHarness({
    oidcLogin: createOidcLoginPort(oidcCalls, { failLogoutAll: true }, [], logoutAllCalls)
  });
  await withServer(harness, async (baseUrl) => {
    const response = await fetch(baseUrl + "/auth/logout-all", {
      method: "POST",
      headers: {
        cookie: OIDC_SESSION_COOKIE_NAME + "=" + OIDC_SESSION_TOKEN,
        origin: "https://admin.example.com",
        "x-samp-ai-csrf": OIDC_CSRF_TOKEN
      }
    });
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("set-cookie"), null);
    assert.deepEqual(logoutAllCalls, [PRINCIPAL.subject]);
  });
});


test("OIDC session bootstrap returns only the authenticated subject without CSRF or secrets", async () => {
  const oidcCalls: Array<{ readonly callbackUrl: URL; readonly cookie: string }> = [];
  const harness = createHarness({
    oidcLogin: createOidcLoginPort(oidcCalls)
  });
  await withServer(harness, async (baseUrl) => {
    const response = await fetch(baseUrl + "/auth/session", {
      headers: { cookie: OIDC_SESSION_COOKIE_NAME + "=" + OIDC_SESSION_TOKEN }
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      ok: true,
      data: { subject: PRINCIPAL.subject }
    });
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("set-cookie"), null);
    assert.equal(harness.authCalls.length, 1);
    assert.equal(harness.authCalls[0]?.method, "GET");
    assert.equal(harness.authCalls[0]?.path, "/auth/session");
    assert.equal(harness.authCalls[0]?.csrfRequired, false);
  });
});

test("OIDC session bootstrap rejects unauthenticated callers, unknown query parameters, and mutating methods", async () => {
  const oidcCalls: Array<{ readonly callbackUrl: URL; readonly cookie: string }> = [];
  const unauthenticated = createHarness({
    authenticated: false,
    oidcLogin: createOidcLoginPort(oidcCalls)
  });
  await withServer(unauthenticated, async (baseUrl) => {
    const response = await fetch(baseUrl + "/auth/session");
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), {
      error: {
        code: "AUTHENTICATION_REQUIRED",
        message: "An authenticated host user is required."
      }
    });
  });

  const authenticated = createHarness({
    oidcLogin: createOidcLoginPort(oidcCalls)
  });
  await withServer(authenticated, async (baseUrl) => {
    const query = await fetch(baseUrl + "/auth/session?subject=forged");
    const method = await fetch(baseUrl + "/auth/session", { method: "POST" });
    assert.equal(query.status, 400);
    assert.equal(method.status, 405);
    assert.equal(authenticated.authCalls.length, 0);
  });
});
