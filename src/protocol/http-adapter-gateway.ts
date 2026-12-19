import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse
} from "node:http";
import { SampAiError } from "../core/errors.js";
import type {
  AdapterRegistryGatewayPort,
  AuthenticatedAdapterIdentity
} from "../adapters/adapter-registry.js";
import type {
  AdapterTaskResult,
  AdapterTaskSnapshot,
  LeasedAdapterTask
} from "../adapters/adapter-task-queue.js";
import type { AdapterOperationLedgerPort } from "../adapters/postgres-adapter-operation-ledger.js";

export interface AdapterAuthenticator {
  authenticate(
    authorizationHeader: string | undefined
  ): Promise<AuthenticatedAdapterIdentity | undefined>;
}

export type MaybePromise<T> = T | Promise<T>;

export interface AdapterTaskQueueGatewayPort {
  claimNext(serverInstanceId: string, adapterId: string): MaybePromise<LeasedAdapterTask | undefined>;
  renewLease(serverInstanceId: string, adapterId: string, taskId: string, leaseToken: string): MaybePromise<LeasedAdapterTask>;
  complete(serverInstanceId: string, adapterId: string, taskId: string, leaseToken: string, result: AdapterTaskResult): MaybePromise<AdapterTaskSnapshot>;
}

export interface HttpAdapterGatewayOptions {
  readonly maxBodyBytes?: number;
  readonly requestTimeoutMs?: number;
}

class HttpRequestError extends Error {
  constructor(
    message: string,
    readonly statusCode: number
  ) {
    super(message);
  }
}

const DEFAULT_MAX_BODY_BYTES = 64 * 1024;
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseTaskResult(value: unknown): AdapterTaskResult {
  if (!isRecord(value)) {
    throw new HttpRequestError("Task result must be a JSON object.", 400);
  }

  if (
    value.status !== "succeeded" &&
    value.status !== "partially_succeeded" &&
    value.status !== "failed"
  ) {
    throw new HttpRequestError("Task result status is invalid.", 400);
  }

  if (value.status === "failed") {
    if (
      !isRecord(value.error) ||
      typeof value.error.code !== "string" ||
      typeof value.error.message !== "string"
    ) {
      throw new HttpRequestError(
        "Failed task results require error.code and error.message.",
        400
      );
    }

    return {
      status: "failed",
      error: {
        code: value.error.code,
        message: value.error.message
      }
    };
  }

  if (!Object.prototype.hasOwnProperty.call(value, "output")) {
    throw new HttpRequestError("Successful task results require an output field.", 400);
  }

  return {
    status: value.status,
    output: value.output
  };
}

export class HttpAdapterGateway {
  private server: Server | undefined;

  constructor(
    private readonly adapters: AdapterRegistryGatewayPort,
    private readonly authenticator: AdapterAuthenticator,
    private readonly options: HttpAdapterGatewayOptions = {},
    private readonly tasks?: AdapterTaskQueueGatewayPort,
    private readonly operations?: AdapterOperationLedgerPort
  ) {}

  async listen(
    port = 8787,
    host = "127.0.0.1"
  ): Promise<{ host: string; port: number }> {
    if (this.server) {
      throw new Error("HTTP adapter gateway is already listening.");
    }

    const server = createServer((request, response) => {
      void this.handleRequest(request, response);
    });

    server.requestTimeout = this.options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    server.headersTimeout = Math.min(server.requestTimeout, 10_000);
    server.keepAliveTimeout = 5_000;

    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, () => {
        server.removeListener("error", reject);
        resolve();
      });
    });

    this.server = server;
    const address = server.address();

    if (!address || typeof address === "string") {
      await this.close();
      throw new Error("HTTP adapter gateway could not determine its bound address.");
    }

    return { host, port: address.port };
  }

  async close(): Promise<void> {
    const server = this.server;
    if (!server) return;

    this.server = undefined;

    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
    });
  }

  private async handleRequest(
    request: IncomingMessage,
    response: ServerResponse
  ): Promise<void> {
    const url = new URL(request.url ?? "/", "http://localhost");
    const path = url.pathname;
    const taskRoute = /^\/v1\/adapters\/tasks\/([0-9a-f-]{36})\/(renew|result)$/i.exec(path);
    const operationRoute = /^\/v1\/adapters\/operations\/([0-9a-f-]{36})\/(begin|complete)$/i.exec(path);
    const isTaskRoute =
      path === "/v1/adapters/tasks/next" ||
      taskRoute !== null;
    const isOperationRoute = operationRoute !== null;

    if (request.method === "GET" && path === "/health") {
      this.sendJson(response, 200, {
        ok: true,
        service: "samp-ai-adapter-gateway"
      });
      return;
    }

    if (
      path !== "/v1/adapters/hello" &&
      path !== "/v1/adapters/heartbeat" &&
      path !== "/v1/adapters/me" &&
      !isTaskRoute &&
      !isOperationRoute
    ) {
      this.sendJson(response, 404, {
        error: { code: "NOT_FOUND", message: "Route not found." }
      });
      return;
    }

    let identity: AuthenticatedAdapterIdentity | undefined;
    try {
      identity = await this.authenticator.authenticate(
        request.headers.authorization
      );
    } catch {
      this.sendJson(response, 401, {
        error: { code: "AUTHENTICATION_FAILED", message: "Adapter authentication failed." }
      });
      return;
    }

    if (!identity) {
      this.sendJson(response, 401, {
        error: { code: "AUTHENTICATION_REQUIRED", message: "Valid adapter credentials are required." }
      });
      return;
    }

    try {
      if (request.method === "POST" && path === "/v1/adapters/hello") {
        this.assertJsonContentType(request);
        const payload = await this.readJsonBody(request);
        const registered = await this.adapters.registerHello(payload, identity);

        this.sendJson(response, 201, {
          ok: true,
          adapter: {
            adapter_id: registered.adapterId,
            server_instance_id: registered.serverInstanceId,
            runtime: registered.runtime,
            version: registered.version,
            protocol: registered.protocol,
            capabilities: registered.capabilities,
            limits: registered.limits,
            connected_at: registered.connectedAt,
            last_seen_at: registered.lastSeenAt
          }
        });
        return;
      }

      if (request.method === "POST" && path === "/v1/adapters/heartbeat") {
        const registered = await this.adapters.touch(
          identity.serverInstanceId,
          identity.adapterId
        );

        this.sendJson(response, 200, {
          ok: true,
          server_instance_id: registered.serverInstanceId,
          adapter_id: registered.adapterId,
          last_seen_at: registered.lastSeenAt
        });
        return;
      }

      if (request.method === "GET" && path === "/v1/adapters/me") {
        const registered = await this.adapters.getAdapter(
          identity.serverInstanceId,
          identity.adapterId
        );

        this.sendJson(response, 200, {
          ok: true,
          adapter_id: registered.adapterId,
          server_instance_id: registered.serverInstanceId,
          protocol: registered.protocol,
          runtime: registered.runtime,
          capabilities: registered.capabilities
        });
        return;
      }

      if (request.method === "DELETE" && path === "/v1/adapters/me") {
        const removed = await this.adapters.unregister(
          identity.serverInstanceId,
          identity.adapterId
        );

        this.sendJson(response, 200, { ok: true, removed });
        return;
      }

      if (isTaskRoute && !this.tasks) {
        this.sendJson(response, 503, {
          error: {
            code: "TASK_QUEUE_UNAVAILABLE",
            message: "Adapter task queue is not configured."
          }
        });
        return;
      }

      if (request.method === "GET" && path === "/v1/adapters/tasks/next") {
        // Polling also refreshes the adapter's liveness.
        await this.adapters.touch(identity.serverInstanceId, identity.adapterId);

        const task = await this.tasks!.claimNext(
          identity.serverInstanceId,
          identity.adapterId
        );

        if (!task) {
          response.writeHead(204, {
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff"
          });
          response.end();
          return;
        }

        this.sendJson(response, 200, { ok: true, task });
        return;
      }

      if (isOperationRoute && request.method === "POST") {
        if (!this.tasks || !this.operations) {
          this.sendJson(response, 503, {
            error: {
              code: "OPERATION_LEDGER_UNAVAILABLE",
              message: "Durable adapter operation ledger is not configured."
            }
          });
          return;
        }

        this.assertJsonContentType(request);
        const body = await this.readJsonBody(request);
        if (
          !isRecord(body) ||
          typeof body.lease_token !== "string" ||
          typeof body.worker_session_id !== "string"
        ) {
          throw new HttpRequestError(
            "Operation request requires lease_token and worker_session_id.",
            400
          );
        }

        const operationId = operationRoute![1]!;
        const operation = operationRoute![2]!;
        // Renew validates task ownership and the current lease before any ledger mutation.
        const leasedTask = await this.tasks.renewLease(
          identity.serverInstanceId,
          identity.adapterId,
          operationId,
          body.lease_token
        );

        if (operation === "begin") {
          const begun = await this.operations.begin(
            identity,
            leasedTask,
            body.worker_session_id
          );
          this.sendJson(response, 200, {
            ok: true,
            operation_id: operationId,
            disposition: begun.disposition,
            tracked: begun.tracked,
            ...(begun.result ? {
              result: begun.result,
              result_json: JSON.stringify(begun.result)
            } : {})
          });
          return;
        }

        const result = parseTaskResult(body.result);
        const completed = await this.operations.complete(
          identity,
          leasedTask,
          body.worker_session_id,
          result
        );
        this.sendJson(response, 200, {
          ok: true,
          operation_id: operationId,
          disposition: completed.disposition,
          tracked: completed.tracked,
          result: completed.result,
          result_json: JSON.stringify(completed.result)
        });
        return;
      }

      if (taskRoute && request.method === "POST") {
        this.assertJsonContentType(request);
        const body = await this.readJsonBody(request);

        if (!isRecord(body) || typeof body.lease_token !== "string") {
          throw new HttpRequestError("Request requires a lease_token.", 400);
        }

        const taskId = taskRoute[1]!;
        const operation = taskRoute[2]!;

        if (operation === "renew") {
          const task = await this.tasks!.renewLease(
            identity.serverInstanceId,
            identity.adapterId,
            taskId,
            body.lease_token
          );

          this.sendJson(response, 200, { ok: true, task });
          return;
        }

        const result = parseTaskResult(body.result);
        const completed = await this.tasks!.complete(
          identity.serverInstanceId,
          identity.adapterId,
          taskId,
          body.lease_token,
          result
        );

        this.sendJson(response, 200, { ok: true, task: completed });
        return;
      }

      this.sendJson(response, 405, {
        error: { code: "METHOD_NOT_ALLOWED", message: "Method not allowed." }
      });
    } catch (error) {
      if (error instanceof HttpRequestError) {
        this.sendJson(response, error.statusCode, {
          error: { code: "INVALID_REQUEST", message: error.message }
        });
        return;
      }

      if (error instanceof SampAiError) {
        const statusCode =
          error.code === "ADAPTER_IDENTITY_MISMATCH" ? 403 :
          error.code === "ADAPTER_NOT_CONNECTED" ? 404 :
          error.code === "ADAPTER_STALE" ? 503 :
          error.code === "TASK_QUEUE_FULL" ? 429 :
          error.code === "TASK_NOT_FOUND" ? 404 :
          error.code === "TASK_LEASE_INVALID" ? 409 :
          error.code === "TASK_EXPIRED" ? 409 :
          error.code === "OPERATION_NOT_FOUND" ? 404 :
          error.code === "OPERATION_IDENTITY_MISMATCH" ? 403 :
          error.code === "OPERATION_PAYLOAD_INVALID" ||
          error.code === "OPERATION_WORKER_SESSION_INVALID" ||
          error.code === "OPERATION_RESULT_INVALID" ? 400 :
          error.code.startsWith("OPERATION_") ? 409 :
          error.code === "PROTOCOL_VERSION_UNSUPPORTED" ? 426 : 400;

        this.sendJson(response, statusCode, {
          error: { code: error.code, message: error.message }
        });
        return;
      }

      this.sendJson(response, 500, {
        error: {
          code: "INTERNAL_ERROR",
          message: "The adapter gateway could not process the request."
        }
      });
    }
  }

  private assertJsonContentType(request: IncomingMessage): void {
    const contentType = request.headers["content-type"] ?? "";
    if (!/^application\/json(?:\s*;|$)/i.test(contentType)) {
      throw new HttpRequestError("Content-Type must be application/json.", 415);
    }
  }

  private async readJsonBody(request: IncomingMessage): Promise<unknown> {
    const maxBytes = this.options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
    const declaredLength = Number(request.headers["content-length"] ?? 0);

    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      throw new HttpRequestError("Request body is too large.", 413);
    }

    const chunks: Buffer[] = [];
    let totalBytes = 0;

    for await (const chunk of request) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buffer.byteLength;

      if (totalBytes > maxBytes) {
        throw new HttpRequestError("Request body is too large.", 413);
      }

      chunks.push(buffer);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
    } catch {
      throw new HttpRequestError("Request body must contain valid JSON.", 400);
    }

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new HttpRequestError("Request body must be a JSON object.", 400);
    }

    return parsed;
  }

  private sendJson(
    response: ServerResponse,
    statusCode: number,
    body: Record<string, unknown>
  ): void {
    if (response.headersSent || response.destroyed) return;

    const serialized = JSON.stringify(body);
    response.writeHead(statusCode, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": Buffer.byteLength(serialized),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    });
    response.end(serialized);
  }
}
