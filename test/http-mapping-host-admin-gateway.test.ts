import assert from "node:assert/strict";
import { test } from "node:test";
import { SampAiError } from "../src/core/errors.js";
import type { IncomingMessage } from "node:http";
import {
  HttpMappingHostAdminGateway,
  type HostAdminAuthenticationContext,
  type HostAdminAuthenticator,
  type MappingHostAdminHttpService
} from "../src/protocol/http-mapping-host-admin-gateway.js";
import type { TrustedRequestPrincipal } from "../src/security/execution-context-factory.js";
import type { MappingHostAdminOverview } from "../src/security/mapping-host-admin-service.js";

const SERVER = "test-server";
const PROJECT = "hospital";
const APPROVAL_ID = "f73c5a20-a64a-46c1-bd80-35ac1f80f42e";
const OBJECT_ID = "hospital-wall-01";
const PRINCIPAL: TrustedRequestPrincipal = { subject: "reviewer-01" };
const ROOT = "/v1/host-admin/servers/" + SERVER + "/projects/" + PROJECT;

function createHarness(options: {
  readonly authenticated?: boolean;
  readonly failAuthentication?: boolean;
  readonly permissionError?: boolean;
  readonly objectFound?: boolean;
  readonly maxBodyBytes?: number;
  readonly principalSubject?: string;
} = {}) {
  const calls: Array<{ readonly method: string; readonly args: unknown[] }> = [];
  const authCalls: HostAdminAuthenticationContext[] = [];
  const principal: TrustedRequestPrincipal = {
    subject: options.principalSubject ?? PRINCIPAL.subject
  };

  const service: MappingHostAdminHttpService = {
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
    maxBodyBytes: options.maxBodyBytes ?? 16 * 1024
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
