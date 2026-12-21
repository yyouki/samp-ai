import { createHash, randomUUID } from "node:crypto";
import { SampAiError } from "../core/errors.js";
import type {
  ApprovalReceipt,
  ExecutionContext,
  ToolDefinition,
  ToolEffect,
  RiskLevel
} from "../shared/contracts.js";
import { PermissionEngine } from "../security/permission-engine.js";
import { AdapterActionRegistry } from "../adapters/adapter-action-registry.js";
import {
  AdapterTaskQueue
} from "../adapters/adapter-task-queue.js";
import type { AdapterTaskSnapshot } from "../adapters/adapter-task-queue.js";
import { JsonSchemaValidator } from "../validation/json-schema-validator.js";
import type { MappingDraftValidatorPort } from "./draft-validator.js";
import type {
  MappingServerObjectInventoryPort,
  MappingServerObjectInventoryRecord
} from "./server-object-inventory.js";

export interface MappingVector3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface MappingDraftContent {
  readonly draftId: string;
  readonly projectId: string;
  readonly objectId: string;
  readonly modelId: number;
  readonly position: MappingVector3;
  readonly rotation: MappingVector3;
  readonly interiorId: number;
  readonly virtualWorldId: number;
}

export interface MappingDraftSceneSummary {
  readonly draftId: string;
  readonly objectCount: number;
  readonly updatedAt: string;
}

export interface MappingDraftRevision extends MappingDraftContent {
  readonly serverInstanceId: string;
  readonly revisionId: string;
  readonly parentRevisionId?: string;
  readonly sourceRequestId: string;
  readonly contentHash: string;
  readonly createdBy: string;
  readonly createdAt: string;
}

export interface CreateMappingDraftRevisionInput {
  readonly serverInstanceId: string;
  readonly sourceRequestId: string;
  readonly createdBy: string;
  readonly parentRevisionId?: string;
  readonly content: MappingDraftContent;
}

export interface MappingDraftRevisionStore {
  createRevision(input: CreateMappingDraftRevisionInput): Promise<MappingDraftRevision>;
  getRevision(revisionId: string): Promise<MappingDraftRevision | undefined>;
}

export interface ApprovalRequestInput {
  /** Must be idempotent for a repeated source request ID. */
  readonly requestId: string;
  readonly toolId: string;
  readonly revisionId: string;
  readonly draftHash: string;
  readonly serverInstanceId: string;
  readonly projectId: string;
  readonly requestedBy: string;
}

export interface ApprovalRequestResult {
  readonly approvalRequestId: string;
}

export interface MappingApprovalRequestPort {
  requestApproval(input: ApprovalRequestInput): Promise<ApprovalRequestResult>;
}

export interface AdapterTaskWaiter {
  waitForTerminalTask(
    queue: AdapterTaskQueue,
    taskId: string,
    serverInstanceId: string,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<AdapterTaskSnapshot>;
}

export class QueuePollingAdapterTaskWaiter implements AdapterTaskWaiter {
  constructor(private readonly pollIntervalMs = 100) {
    if (!Number.isInteger(pollIntervalMs) || pollIntervalMs < 10 || pollIntervalMs > 5000) {
      throw new Error("Task waiter poll interval must be between 10ms and 5000ms.");
    }
  }

  async waitForTerminalTask(
    queue: AdapterTaskQueue,
    taskId: string,
    serverInstanceId: string,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<AdapterTaskSnapshot> {
    const deadline = Date.now() + timeoutMs;

    while (true) {
      if (signal?.aborted) {
        throw new SampAiError("Waiting for the adapter task was cancelled.", "ORCHESTRATION_CANCELLED");
      }

      const task = queue.getTask(taskId, serverInstanceId);
      if (task.state !== "queued" && task.state !== "leased") {
        return task;
      }

      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        throw new SampAiError(
          "Timed out waiting for adapter task " + taskId + ".",
          "ADAPTER_TASK_WAIT_TIMEOUT"
        );
      }

      await abortableDelay(Math.min(this.pollIntervalMs, remainingMs), signal);
    }
  }
}

export interface MappingPreviewEditOrchestratorOptions {
  readonly pollIntervalMs?: number;
  readonly maxPolls?: number;
  readonly taskTimeoutMs?: number;
  readonly taskWaiter?: AdapterTaskWaiter;
  /** Optional host-curated catalog/geometry validation before revision creation. */
  readonly draftValidator?: MappingDraftValidatorPort;
  /** Optional durable inventory used by the tracked approved-apply API. */
  readonly serverObjectInventory?: MappingServerObjectInventoryPort;
}

export interface EditPlayerPreviewInput {
  readonly context: ExecutionContext;
  readonly adapterId: string;
  readonly requestId: string;
  readonly previewId: string;
  readonly playerId: number;
  readonly playerSessionId: string;
  readonly draft: MappingDraftContent;
  readonly parentRevisionId?: string;
}

export type EditPlayerPreviewResult =
  | {
      readonly status: "awaiting_approval";
      readonly revision: MappingDraftRevision;
      readonly approvalRequestId: string;
      readonly polls: number;
    }
  | {
      readonly status: "cancelled" | "not_found" | "timed_out";
      readonly previewId: string;
      readonly playerId: number;
      readonly polls: number;
    };

export interface RequestMappingObjectRecreationApprovalInput {
  readonly context: ExecutionContext;
  readonly objectId: string;
  readonly requestId: string;
}

export interface RequestMappingObjectRecreationApprovalResult {
  readonly status: "awaiting_approval";
  readonly approvalRequestId: string;
  readonly revision: MappingDraftRevision;
  readonly inventory: MappingServerObjectInventoryRecord;
}

export interface EnqueueApprovedMappingObjectRecreationInput {
  readonly context: ExecutionContext;
  readonly adapterId: string;
  readonly revisionId: string;
  readonly approval: ApprovalReceipt;
  readonly operationId: string;
  readonly idempotencyKey: string;
}

export interface EnqueueApprovedMappingApplyInput {
  readonly context: ExecutionContext;
  readonly adapterId: string;
  readonly revisionId: string;
  readonly approval: ApprovalReceipt;
  readonly operationId: string;
  readonly idempotencyKey: string;
}

const draftContentSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    draftId: { type: "string", minLength: 1, maxLength: 100, pattern: "^[A-Za-z0-9][A-Za-z0-9._:-]*$" },
    projectId: { type: "string", minLength: 1, maxLength: 100, pattern: "^[A-Za-z0-9][A-Za-z0-9._:-]*$" },
    objectId: { type: "string", minLength: 1, maxLength: 100, pattern: "^[A-Za-z0-9][A-Za-z0-9._:-]*$" },
    modelId: { type: "integer", minimum: 1, maximum: 65535 },
    position: {
      type: "object",
      additionalProperties: false,
      properties: {
        x: { type: "number", minimum: -100000, maximum: 100000 },
        y: { type: "number", minimum: -100000, maximum: 100000 },
        z: { type: "number", minimum: -100000, maximum: 100000 }
      },
      required: ["x", "y", "z"]
    },
    rotation: {
      type: "object",
      additionalProperties: false,
      properties: {
        x: { type: "number", minimum: -100000, maximum: 100000 },
        y: { type: "number", minimum: -100000, maximum: 100000 },
        z: { type: "number", minimum: -100000, maximum: 100000 }
      },
      required: ["x", "y", "z"]
    },
    interiorId: { type: "integer", minimum: 0, maximum: 255 },
    virtualWorldId: { type: "integer", minimum: 0, maximum: 2147483647 }
  },
  required: [
    "draftId", "projectId", "objectId", "modelId",
    "position", "rotation", "interiorId", "virtualWorldId"
  ]
} as const;

const PREVIEW_BEGIN_ACTION = "mapping.begin_player_preview_edit";
const PREVIEW_RESULT_ACTION = "mapping.get_player_preview_edit_result";
const CREATE_OBJECT_ACTION = "mapping.create_object";
const RESTORE_OBJECT_ACTION = "mapping.restore_object";
export const MAPPING_APPLY_APPROVAL_TOOL_ID = "mapping.apply_draft";
export const MAPPING_RECREATE_APPROVAL_TOOL_ID = "mapping.recreate_after_restart";

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return "[" + value.map(canonicalJson).join(",") + "]";
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return "{" + Object.keys(record).sort()
      .map((key) => JSON.stringify(key) + ":" + canonicalJson(record[key]))
      .join(",") + "}";
  }
  return JSON.stringify(value) ?? "null";
}

function assertSafeToken(value: string, field: string, min = 8, max = 100): void {
  if (!new RegExp("^[A-Za-z0-9][A-Za-z0-9._:-]{" + (min - 1) + "," + (max - 1) + "}$").test(value)) {
    throw new SampAiError(field + " must be a safe identifier between " + min + " and " + max + " characters.", "ORCHESTRATION_IDENTIFIER_INVALID");
  }
}

function assertProjectContext(
  context: ExecutionContext,
  serverInstanceId: string,
  projectId: string
): void {
  if (context.serverInstanceId !== serverInstanceId || context.projectId !== projectId) {
    throw new SampAiError(
      "Trusted execution context does not match the requested server and project scope.",
      "ORCHESTRATION_SCOPE_MISMATCH"
    );
  }
}

function assertRecreationPermissions(context: ExecutionContext): void {
  for (const permission of ["mapping.apply", "mapping.objects.manage"]) {
    if (!context.actor.permissions.includes(permission)) {
      throw new SampAiError(
        "The trusted actor requires " + permission + " for server-object recreation.",
        "PERMISSION_DENIED"
      );
    }
  }
  if (context.autonomy !== "apply_with_approval" && context.autonomy !== "restricted_automation") {
    throw new SampAiError(
      "Server-object recreation requires an approval-based autonomy mode.",
      "AUTONOMY_MODE_DENIED"
    );
  }
}

function assertSignedRecreationReceipt(
  approval: ApprovalReceipt,
  revision: MappingDraftRevision,
  requesterId: string
): asserts approval is ApprovalReceipt & {
  approvalRequestId: string;
  revisionId: string;
  keyId: string;
  expiresAt: string;
} {
  if (
    approval.toolId !== MAPPING_RECREATE_APPROVAL_TOOL_ID ||
    !approval.approvalId ||
    !approval.approvalRequestId ||
    approval.revisionId !== revision.revisionId ||
    !approval.keyId ||
    !approval.expiresAt ||
    approval.approvedBy === requesterId
  ) {
    throw new SampAiError(
      "Recreation requires a distinct reviewer's signed receipt bound to this request, tool, and immutable revision.",
      "APPROVAL_INVALID"
    );
  }
}

function createPolicyTool(
  id: string,
  action: ReturnType<AdapterActionRegistry["get"]>,
  effect: ToolEffect,
  risk: RiskLevel,
  requiredPermissions: readonly string[]
): ToolDefinition {
  return {
    id,
    implementationId: id,
    description: action.description,
    effect,
    risk,
    requiredPermissions,
    requiredCapabilities: action.requiredCapabilities,
    inputSchema: action.payloadSchema,
    outputSchema: action.resultSchema,
    timeoutMs: 10_000,
    idempotent: action.idempotent,
    compensation: action.compensation,
    handler: async () => {
      throw new SampAiError("Internal orchestration policy tools cannot be called directly.", "INTERNAL_POLICY_TOOL");
    }
  };
}

function taskOutput(task: AdapterTaskSnapshot): unknown {
  if (task.state !== "succeeded" || task.result?.status !== "succeeded") {
    const code = task.result?.error?.code ??
      (task.state === "expired" ? "ADAPTER_TASK_EXPIRED" : "ADAPTER_TASK_FAILED");
    const message = task.result?.error?.message ??
      ("Adapter task finished in state " + task.state + ".");
    throw new SampAiError(message, code);
  }
  return task.result.output;
}

function isSafeTerminalState(task: AdapterTaskSnapshot): boolean {
  return task.state === "succeeded" ||
    task.state === "partially_succeeded" ||
    task.state === "failed" ||
    task.state === "expired";
}

function deriveInventoryOperationId(operationId: string, phase: string): string {
  const digest = createHash("sha256")
    .update(phase + ":" + operationId, "utf8")
    .digest("hex")
    .slice(0, 48);
  return "apply-" + phase + "-" + digest;
}

function sameVector(left: unknown, right: MappingVector3, tolerance = 0.01): boolean {
  if (typeof left !== "object" || left === null || Array.isArray(left)) return false;
  const vector = left as Record<string, unknown>;
  return ["x", "y", "z"].every((axis) =>
    typeof vector[axis] === "number" &&
    Number.isFinite(vector[axis]) &&
    Math.abs((vector[axis] as number) - right[axis as keyof MappingVector3]) <= tolerance
  );
}

function assertTrackedCreateResult(output: unknown, revision: MappingDraftRevision): number {
  if (typeof output !== "object" || output === null || Array.isArray(output)) {
    throw new SampAiError("Adapter create result must be an object.", "MAPPING_APPLY_RESULT_MISMATCH");
  }
  const result = output as Record<string, unknown>;
  const runtimeObjectId = result.runtime_object_id;
  const interiorId = result.requested_interior_id ?? result.interior_id;
  const virtualWorldId = result.requested_virtual_world_id ?? result.virtual_world_id;
  const validRuntimeId = typeof runtimeObjectId === "number" &&
    Number.isInteger(runtimeObjectId) && runtimeObjectId >= 0 && runtimeObjectId <= 65535;
  const validScope = result.scope === undefined
    ? interiorId === 0 && virtualWorldId === 0
    : result.scope === "global" &&
      (interiorId === undefined || interiorId === 0) &&
      (virtualWorldId === undefined || virtualWorldId === 0);

  if (
    result.object_id !== revision.objectId ||
    result.project_id !== revision.projectId ||
    result.model_id !== revision.modelId ||
    !validRuntimeId ||
    !validScope ||
    !sameVector(result.position, revision.position) ||
    !sameVector(result.rotation, revision.rotation)
  ) {
    throw new SampAiError(
      "Adapter create result does not match the approved object identity, global scope, or transform.",
      "MAPPING_APPLY_RESULT_MISMATCH"
    );
  }
  return runtimeObjectId as number;
}

function assertInventoryMatchesRevision(
  record: MappingServerObjectInventoryRecord,
  revision: MappingDraftRevision
): void {
  const snapshot = record.snapshot;
  if (
    record.revisionId !== revision.revisionId ||
    record.serverInstanceId !== revision.serverInstanceId ||
    record.projectId !== revision.projectId ||
    record.objectId !== revision.objectId ||
    snapshot.objectId !== revision.objectId ||
    snapshot.modelId !== revision.modelId ||
    snapshot.interiorId !== revision.interiorId ||
    snapshot.virtualWorldId !== revision.virtualWorldId ||
    !sameVector(snapshot.position, revision.position, 0) ||
    !sameVector(snapshot.rotation, revision.rotation, 0)
  ) {
    throw new SampAiError(
      "The existing server-object inventory entry belongs to a different mapping revision or snapshot.",
      "MAPPING_OBJECT_INVENTORY_CONFLICT"
    );
  }
}

function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new SampAiError("Waiting was cancelled.", "ORCHESTRATION_CANCELLED"));
  }
  if (ms <= 0) return Promise.resolve();

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      reject(new SampAiError("Waiting was cancelled.", "ORCHESTRATION_CANCELLED"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * In-memory reference store. Replace with a durable implementation before
 * using the editor workflow across process restarts or multiple core instances.
 */
export class InMemoryMappingDraftRevisionStore implements MappingDraftRevisionStore {
  private readonly revisions = new Map<string, MappingDraftRevision>();
  private readonly sourceRequests = new Map<string, string>();

  async createRevision(input: CreateMappingDraftRevisionInput): Promise<MappingDraftRevision> {
    const content = structuredClone(input.content);
    const contentHash = createHash("sha256")
      .update(canonicalJson(content), "utf8")
      .digest("hex");
    const requestKey = input.serverInstanceId + "::" + content.projectId + "::" + input.sourceRequestId;
    const priorRevisionId = this.sourceRequests.get(requestKey);

    if (priorRevisionId) {
      const prior = this.revisions.get(priorRevisionId);
      if (!prior || prior.contentHash !== contentHash) {
        throw new SampAiError(
          "The same editor request attempted to create a different draft revision.",
          "DRAFT_REVISION_IDEMPOTENCY_CONFLICT"
        );
      }
      return structuredClone(prior);
    }

    const revision: MappingDraftRevision = Object.freeze({
      ...content,
      serverInstanceId: input.serverInstanceId,
      revisionId: randomUUID(),
      ...(input.parentRevisionId ? { parentRevisionId: input.parentRevisionId } : {}),
      sourceRequestId: input.sourceRequestId,
      contentHash,
      createdBy: input.createdBy,
      createdAt: new Date().toISOString()
    });
    this.revisions.set(revision.revisionId, revision);
    this.sourceRequests.set(requestKey, revision.revisionId);
    return structuredClone(revision);
  }

  async getRevision(revisionId: string): Promise<MappingDraftRevision | undefined> {
    const revision = this.revisions.get(revisionId);
    return revision ? structuredClone(revision) : undefined;
  }
}

/**
 * Coordinates private preview editing, draft revision creation, and explicit
 * approval. It never publishes an edited preview by itself.
 */
export class MappingPreviewEditOrchestrator {
  private readonly pollIntervalMs: number;
  private readonly maxPolls: number;
  private readonly taskTimeoutMs: number;
  private readonly waiter: AdapterTaskWaiter;
  private readonly draftValidator: MappingDraftValidatorPort | undefined;
  private readonly serverObjectInventory: MappingServerObjectInventoryPort | undefined;
  private readonly trackedApplyRequests = new Map<string, { fingerprint: string; promise: Promise<MappingServerObjectInventoryRecord> }>();
  private readonly trackedRecreationRequests = new Map<string, { fingerprint: string; promise: Promise<MappingServerObjectInventoryRecord> }>();
  private readonly requests = new Map<string, { fingerprint: string; promise: Promise<EditPlayerPreviewResult> }>();

  constructor(
    private readonly queue: AdapterTaskQueue,
    private readonly actions: AdapterActionRegistry,
    private readonly schemas: JsonSchemaValidator,
    private readonly permissions: PermissionEngine,
    private readonly revisions: MappingDraftRevisionStore,
    private readonly approvals: MappingApprovalRequestPort,
    options: MappingPreviewEditOrchestratorOptions = {}
  ) {
    this.pollIntervalMs = options.pollIntervalMs ?? 1000;
    this.maxPolls = options.maxPolls ?? 120;
    this.taskTimeoutMs = options.taskTimeoutMs ?? 15_000;
    this.waiter = options.taskWaiter ?? new QueuePollingAdapterTaskWaiter();
    this.draftValidator = options.draftValidator;
    this.serverObjectInventory = options.serverObjectInventory;

    if (!Number.isInteger(this.pollIntervalMs) || this.pollIntervalMs < 0 || this.pollIntervalMs > 60_000) {
      throw new Error("Editor poll interval must be between 0ms and 60000ms.");
    }
    if (!Number.isInteger(this.maxPolls) || this.maxPolls < 1 || this.maxPolls > 600) {
      throw new Error("Editor maxPolls must be between 1 and 600.");
    }
    if (!Number.isInteger(this.taskTimeoutMs) || this.taskTimeoutMs < 1000 || this.taskTimeoutMs > 120_000) {
      throw new Error("Adapter task timeout must be between 1000ms and 120000ms.");
    }
  }

  editPreview(input: EditPlayerPreviewInput): Promise<EditPlayerPreviewResult> {
    assertSafeToken(input.requestId, "requestId", 8, 80);
    const fingerprint = createHash("sha256")
      .update(canonicalJson({
        serverInstanceId: input.context.serverInstanceId,
        projectId: input.draft.projectId,
        actorId: input.context.actor.id,
        adapterId: input.adapterId,
        previewId: input.previewId,
        playerId: input.playerId,
        playerSessionId: input.playerSessionId,
        draft: input.draft
      }), "utf8")
      .digest("hex");

    const prior = this.requests.get(input.requestId);
    if (prior) {
      if (prior.fingerprint !== fingerprint) {
        return Promise.reject(new SampAiError(
          "requestId was reused for a different editor request.",
          "ORCHESTRATION_IDEMPOTENCY_CONFLICT"
        ));
      }
      return prior.promise;
    }

    const promise = this.runEditPreview(input).catch((error: unknown) => {
      this.requests.delete(input.requestId);
      throw error;
    });
    this.requests.set(input.requestId, { fingerprint, promise });
    return promise;
  }

  private async runEditPreview(input: EditPlayerPreviewInput): Promise<EditPlayerPreviewResult> {
    assertProjectContext(input.context, input.context.serverInstanceId, input.draft.projectId);
    this.schemas.assert(draftContentSchema, input.draft, "mapping draft content");
    const validatedInitialDraft = this.draftValidator
      ? (await this.draftValidator.validate([input.draft], {
          serverInstanceId: input.context.serverInstanceId,
          projectId: input.draft.projectId
        }))[0]
      : input.draft;
    if (!validatedInitialDraft) {
      throw new SampAiError("Mapping draft validator returned no validated object.", "MAPPING_DRAFT_VALIDATION_FAILED");
    }

    const beginAction = this.actions.get(PREVIEW_BEGIN_ACTION);
    const readAction = this.actions.get(PREVIEW_RESULT_ACTION);
    const beginTool = createPolicyTool(
      "mapping.preview.begin_edit",
      beginAction,
      "draft",
      "low",
      ["mapping.edit"]
    );
    const readTool = createPolicyTool(
      "mapping.preview.read_edit_result",
      readAction,
      "read",
      "low",
      ["mapping.edit"]
    );
    await this.permissions.assertAuthorized(beginTool, input.context);
    await this.permissions.assertAuthorized(readTool, input.context);

    const beginPayload = {
      preview_id: input.previewId,
      player_id: input.playerId,
      player_session_id: input.playerSessionId
    };
    this.schemas.assert(beginAction.payloadSchema, beginPayload, "preview editor start payload");

    const beginTask = this.queue.enqueue({
      serverInstanceId: input.context.serverInstanceId,
      adapterId: input.adapterId,
      actionId: PREVIEW_BEGIN_ACTION,
      idempotencyKey: "preview-edit-" + input.requestId + "-start",
      payload: beginPayload
    });
    const beginCompleted = await this.waitForTask(beginTask.taskId, input.context);
    const beginOutput = taskOutput(beginCompleted);
    this.schemas.assert(beginAction.resultSchema, beginOutput, "preview editor start result");
    const beginResult = beginOutput as { readonly preview_id: string; readonly player_id: number; readonly player_session_id: string; readonly started: boolean; readonly scope: string };
    if (
      beginResult.preview_id !== input.previewId ||
      beginResult.player_id !== input.playerId ||
      beginResult.player_session_id !== input.playerSessionId ||
      beginResult.scope !== "player"
    ) {
      throw new SampAiError("Adapter editor-start result did not match the requested preview session.", "PREVIEW_EDITOR_RESULT_SCOPE_MISMATCH");
    }

    for (let poll = 0; poll < this.maxPolls; poll += 1) {
      if (input.context.signal?.aborted) {
        throw new SampAiError("Preview editing was cancelled by the caller.", "ORCHESTRATION_CANCELLED");
      }

      const readPayload = beginPayload;
      const readTask = this.queue.enqueue({
        serverInstanceId: input.context.serverInstanceId,
        adapterId: input.adapterId,
        actionId: PREVIEW_RESULT_ACTION,
        idempotencyKey: "preview-edit-" + input.requestId + "-read-" + (poll + 1),
        payload: readPayload
      });
      const readCompleted = await this.waitForTask(readTask.taskId, input.context);
      const readOutput = taskOutput(readCompleted);
      this.schemas.assert(readAction.resultSchema, readOutput, "preview editor result");
      const result = readOutput as {
        readonly preview_id: string;
        readonly player_id: number;
        readonly player_session_id: string;
        readonly found: boolean;
        readonly status: "ready" | "editing" | "completed" | "cancelled" | "not_found";
        readonly position: MappingVector3;
        readonly rotation: MappingVector3;
        readonly scope: string;
      };

      if (
        result.preview_id !== input.previewId ||
        result.player_id !== input.playerId ||
        result.player_session_id !== input.playerSessionId ||
        result.scope !== "player"
      ) {
        throw new SampAiError("Adapter edit result did not match the requested preview session.", "PREVIEW_EDITOR_RESULT_SCOPE_MISMATCH");
      }

      if (!result.found || result.status === "not_found") {
        return {
          status: "not_found",
          previewId: input.previewId,
          playerId: input.playerId,
          polls: poll + 1
        };
      }

      if (result.status === "cancelled") {
        return {
          status: "cancelled",
          previewId: input.previewId,
          playerId: input.playerId,
          polls: poll + 1
        };
      }

      if (result.status === "completed") {
        const updatedDraft: MappingDraftContent = {
          ...structuredClone(validatedInitialDraft),
          position: structuredClone(result.position),
          rotation: structuredClone(result.rotation)
        };
        const validatedUpdatedDraft = this.draftValidator
          ? (await this.draftValidator.validate([updatedDraft], {
              serverInstanceId: input.context.serverInstanceId,
              projectId: input.draft.projectId
            }))[0]
          : updatedDraft;
        if (!validatedUpdatedDraft) {
          throw new SampAiError("Mapping draft validator returned no edited object.", "MAPPING_DRAFT_VALIDATION_FAILED");
        }
        const revision = await this.revisions.createRevision({
          serverInstanceId: input.context.serverInstanceId,
          sourceRequestId: input.requestId,
          createdBy: input.context.actor.id,
          ...(input.parentRevisionId ? { parentRevisionId: input.parentRevisionId } : {}),
          content: validatedUpdatedDraft
        });
        const approvalRequest = await this.approvals.requestApproval({
          requestId: input.requestId,
          toolId: MAPPING_APPLY_APPROVAL_TOOL_ID,
          revisionId: revision.revisionId,
          draftHash: revision.contentHash,
          serverInstanceId: input.context.serverInstanceId,
          projectId: input.draft.projectId,
          requestedBy: input.context.actor.id
        });
        return {
          status: "awaiting_approval",
          revision,
          approvalRequestId: approvalRequest.approvalRequestId,
          polls: poll + 1
        };
      }

      if (poll + 1 < this.maxPolls && this.pollIntervalMs > 0) {
        await abortableDelay(this.pollIntervalMs, input.context.signal);
      }
    }

    return {
      status: "timed_out",
      previewId: input.previewId,
      playerId: input.playerId,
      polls: this.maxPolls
    };
  }

  /**
   * Request a second-person approval to recreate one object invalidated by a full server restart.
   * The request is bound to the object's immutable revision and exact server/project scope.
   */
  async requestRecreationApproval(
    input: RequestMappingObjectRecreationApprovalInput
  ): Promise<RequestMappingObjectRecreationApprovalResult> {
    assertSafeToken(input.requestId, "requestId", 8, 80);
    assertSafeToken(input.objectId, "objectId", 1, 100);
    assertRecreationPermissions(input.context);
    const inventory = this.serverObjectInventory;
    if (!inventory) {
      throw new SampAiError(
        "A server-object inventory store is required for approved recreation.",
        "MAPPING_OBJECT_INVENTORY_NOT_CONFIGURED"
      );
    }
    if (!input.context.projectId) {
      throw new SampAiError("A trusted project context is required.", "ORCHESTRATION_SCOPE_MISMATCH");
    }
    const scope = {
      serverInstanceId: input.context.serverInstanceId,
      projectId: input.context.projectId
    };
    const record = await inventory.getObject(scope, input.objectId);
    if (!record) {
      throw new SampAiError("The server object inventory entry was not found.", "MAPPING_OBJECT_INVENTORY_NOT_FOUND");
    }
    if (record.status !== "missing_after_restart") {
      throw new SampAiError(
        "Only an object marked missing_after_restart can enter the approved recreation workflow.",
        "MAPPING_OBJECT_INVENTORY_STATE_CONFLICT"
      );
    }
    const revision = await this.revisions.getRevision(record.revisionId);
    if (!revision) {
      throw new SampAiError("The immutable mapping revision was not found.", "DRAFT_REVISION_NOT_FOUND");
    }
    assertProjectContext(input.context, revision.serverInstanceId, revision.projectId);
    assertInventoryMatchesRevision(record, revision);
    if (revision.interiorId !== 0 || revision.virtualWorldId !== 0) {
      throw new SampAiError(
        "The Pawn reference restore action currently supports only global objects in interior 0 / virtual world 0.",
        "MAPPING_SCOPE_UNSUPPORTED"
      );
    }
    if (this.draftValidator) {
      await this.draftValidator.validate([revision], {
        serverInstanceId: revision.serverInstanceId,
        projectId: revision.projectId
      });
    }

    const request = await this.approvals.requestApproval({
      requestId: input.requestId,
      toolId: MAPPING_RECREATE_APPROVAL_TOOL_ID,
      revisionId: revision.revisionId,
      draftHash: revision.contentHash,
      serverInstanceId: revision.serverInstanceId,
      projectId: revision.projectId,
      requestedBy: input.context.actor.id
    });
    return {
      status: "awaiting_approval",
      approvalRequestId: request.approvalRequestId,
      revision,
      inventory: record
    };
  }

  /**
   * Verify the signed recreation approval before persisting restore intent or dispatching
   * the non-idempotent native restore action. Ambiguous results become outcome_unknown.
   */
  async enqueueApprovedRecreationAndTrack(
    input: EnqueueApprovedMappingObjectRecreationInput
  ): Promise<MappingServerObjectInventoryRecord> {
    assertSafeToken(input.operationId, "operationId", 8, 128);
    assertSafeToken(input.idempotencyKey, "idempotencyKey", 8, 128);
    const inventory = this.serverObjectInventory;
    if (!inventory) {
      throw new SampAiError(
        "A server-object inventory store is required for approved recreation.",
        "MAPPING_OBJECT_INVENTORY_NOT_CONFIGURED"
      );
    }
    const revision = await this.revisions.getRevision(input.revisionId);
    if (!revision) {
      throw new SampAiError("Mapping draft revision was not found.", "DRAFT_REVISION_NOT_FOUND");
    }
    assertProjectContext(input.context, revision.serverInstanceId, revision.projectId);
    assertRecreationPermissions(input.context);
    assertSignedRecreationReceipt(input.approval, revision, input.context.actor.id);
    if (revision.interiorId !== 0 || revision.virtualWorldId !== 0) {
      throw new SampAiError(
        "The Pawn reference restore action currently supports only global objects in interior 0 / virtual world 0.",
        "MAPPING_SCOPE_UNSUPPORTED"
      );
    }
    if (this.draftValidator) {
      await this.draftValidator.validate([revision], {
        serverInstanceId: revision.serverInstanceId,
        projectId: revision.projectId
      });
    }

    const restoreAction = this.actions.get(RESTORE_OBJECT_ACTION);
    const recreateTool = createPolicyTool(
      MAPPING_RECREATE_APPROVAL_TOOL_ID,
      restoreAction,
      "mutate",
      "high",
      ["mapping.apply", "mapping.objects.manage"]
    );
    const authorizedContext: ExecutionContext = {
      ...input.context,
      draftHash: revision.contentHash,
      revisionId: revision.revisionId,
      approval: input.approval
    };
    // Ed25519ApprovalAuthority verifies request status, key trust/revocation, signature and exact scope.
    await this.permissions.assertAuthorized(recreateTool, authorizedContext);

    const payload = {
      operation_id: input.operationId,
      object_id: revision.objectId,
      project_id: revision.projectId,
      model_id: revision.modelId,
      position: structuredClone(revision.position),
      rotation: structuredClone(revision.rotation),
      interior_id: 0,
      virtual_world_id: 0
    };
    this.schemas.assert(restoreAction.payloadSchema, payload, "approved mapping recreation payload");

    const requestKey = [
      revision.serverInstanceId,
      revision.projectId,
      revision.objectId,
      input.operationId
    ].join("::");
    const fingerprint = createHash("sha256").update(canonicalJson({
      adapterId: input.adapterId,
      revisionId: revision.revisionId,
      approvalRequestId: input.approval.approvalRequestId,
      approvalId: input.approval.approvalId,
      draftHash: input.approval.draftHash,
      idempotencyKey: input.idempotencyKey
    }), "utf8").digest("hex");
    const prior = this.trackedRecreationRequests.get(requestKey);
    if (prior) {
      if (prior.fingerprint !== fingerprint) {
        throw new SampAiError(
          "The tracked recreation operation ID was reused with different input.",
          "ORCHESTRATION_IDEMPOTENCY_CONFLICT"
        );
      }
      return prior.promise;
    }
    const promise = this.runTrackedApprovedRecreation(
      inventory, input, revision, restoreAction, payload
    );
    this.trackedRecreationRequests.set(requestKey, { fingerprint, promise });
    try {
      return await promise;
    } finally {
      const current = this.trackedRecreationRequests.get(requestKey);
      if (current?.promise === promise) this.trackedRecreationRequests.delete(requestKey);
    }
  }

  /**
   * Enqueue a global CreateObject only after verifying an approval receipt
   * bound to the exact stored revision, server, project, and apply tool.
   */
  async enqueueApprovedApply(
    input: EnqueueApprovedMappingApplyInput
  ): Promise<AdapterTaskSnapshot> {
    assertSafeToken(input.operationId, "operationId", 8, 128);
    assertSafeToken(input.idempotencyKey, "idempotencyKey", 8, 128);

    const revision = await this.revisions.getRevision(input.revisionId);
    if (!revision) {
      throw new SampAiError("Mapping draft revision was not found.", "DRAFT_REVISION_NOT_FOUND");
    }
    assertProjectContext(input.context, revision.serverInstanceId, revision.projectId);
    if (this.draftValidator) {
      await this.draftValidator.validate([revision], {
        serverInstanceId: revision.serverInstanceId,
        projectId: revision.projectId
      });
    }

    if (revision.interiorId !== 0 || revision.virtualWorldId !== 0) {
      throw new SampAiError(
        "The Pawn reference adapter creates global objects and currently accepts only interior 0 / virtual world 0.",
        "MAPPING_SCOPE_UNSUPPORTED"
      );
    }

    const createAction = this.actions.get(CREATE_OBJECT_ACTION);
    const applyTool = createPolicyTool(
      MAPPING_APPLY_APPROVAL_TOOL_ID,
      createAction,
      "mutate",
      "high",
      ["mapping.apply"]
    );
    const authorizedContext: ExecutionContext = {
      ...input.context,
      draftHash: revision.contentHash,
      revisionId: revision.revisionId,
      approval: input.approval
    };
    await this.permissions.assertAuthorized(applyTool, authorizedContext);

    const payload = {
      operation_id: input.operationId,
      object_id: revision.objectId,
      project_id: revision.projectId,
      model_id: revision.modelId,
      position: structuredClone(revision.position),
      rotation: structuredClone(revision.rotation),
      interior_id: revision.interiorId,
      virtual_world_id: revision.virtualWorldId
    };
    this.schemas.assert(createAction.payloadSchema, payload, "approved mapping apply payload");

    return this.queue.enqueue({
      serverInstanceId: input.context.serverInstanceId,
      adapterId: input.adapterId,
      actionId: CREATE_OBJECT_ACTION,
      idempotencyKey: input.idempotencyKey,
      payload
    });
  }


  /**
   * Apply an approved immutable revision and persist its server-object lifecycle.
   * Ambiguous task outcomes are recorded as outcome_unknown and are never retried here.
   */
  async enqueueApprovedApplyAndTrack(
    input: EnqueueApprovedMappingApplyInput
  ): Promise<MappingServerObjectInventoryRecord> {
    assertSafeToken(input.operationId, "operationId", 8, 128);
    assertSafeToken(input.idempotencyKey, "idempotencyKey", 8, 128);
    const inventory = this.serverObjectInventory;
    if (!inventory) {
      throw new SampAiError(
        "A server-object inventory store is required for tracked approved apply.",
        "MAPPING_OBJECT_INVENTORY_NOT_CONFIGURED"
      );
    }

    const revision = await this.revisions.getRevision(input.revisionId);
    if (!revision) {
      throw new SampAiError("Mapping draft revision was not found.", "DRAFT_REVISION_NOT_FOUND");
    }
    assertProjectContext(input.context, revision.serverInstanceId, revision.projectId);
    if (this.draftValidator) {
      await this.draftValidator.validate([revision], {
        serverInstanceId: revision.serverInstanceId,
        projectId: revision.projectId
      });
    }
    if (revision.interiorId !== 0 || revision.virtualWorldId !== 0) {
      throw new SampAiError(
        "The Pawn reference adapter creates global objects and currently accepts only interior 0 / virtual world 0.",
        "MAPPING_SCOPE_UNSUPPORTED"
      );
    }

    const createAction = this.actions.get(CREATE_OBJECT_ACTION);
    const applyTool = createPolicyTool(
      MAPPING_APPLY_APPROVAL_TOOL_ID,
      createAction,
      "mutate",
      "high",
      ["mapping.apply"]
    );
    const authorizedContext: ExecutionContext = {
      ...input.context,
      draftHash: revision.contentHash,
      revisionId: revision.revisionId,
      approval: input.approval
    };
    await this.permissions.assertAuthorized(applyTool, authorizedContext);

    const payload = {
      operation_id: input.operationId,
      object_id: revision.objectId,
      project_id: revision.projectId,
      model_id: revision.modelId,
      position: structuredClone(revision.position),
      rotation: structuredClone(revision.rotation),
      interior_id: revision.interiorId,
      virtual_world_id: revision.virtualWorldId
    };
    this.schemas.assert(createAction.payloadSchema, payload, "approved mapping apply payload");

    const requestKey = [
      revision.serverInstanceId,
      revision.projectId,
      revision.objectId,
      input.operationId
    ].join("::");
    const fingerprint = createHash("sha256")
      .update(canonicalJson({
        adapterId: input.adapterId,
        revisionId: revision.revisionId,
        approvalId: input.approval.approvalId,
        draftHash: input.approval.draftHash,
        idempotencyKey: input.idempotencyKey
      }), "utf8")
      .digest("hex");
    const prior = this.trackedApplyRequests.get(requestKey);
    if (prior) {
      if (prior.fingerprint !== fingerprint) {
        throw new SampAiError(
          "The tracked apply operation ID was reused with different input.",
          "ORCHESTRATION_IDEMPOTENCY_CONFLICT"
        );
      }
      return prior.promise;
    }

    const promise = this.runTrackedApprovedApply(
      inventory,
      input,
      revision,
      createAction,
      payload
    );
    this.trackedApplyRequests.set(requestKey, { fingerprint, promise });
    try {
      return await promise;
    } finally {
      const current = this.trackedApplyRequests.get(requestKey);
      if (current?.promise === promise) this.trackedApplyRequests.delete(requestKey);
    }
  }

  private async runTrackedApprovedRecreation(
    inventory: MappingServerObjectInventoryPort,
    input: EnqueueApprovedMappingObjectRecreationInput,
    revision: MappingDraftRevision,
    restoreAction: ReturnType<AdapterActionRegistry["get"]>,
    payload: Record<string, unknown>
  ): Promise<MappingServerObjectInventoryRecord> {
    const scope = {
      serverInstanceId: revision.serverInstanceId,
      projectId: revision.projectId
    };
    const existing = await inventory.getObject(scope, revision.objectId);
    if (!existing) {
      throw new SampAiError("The object must exist in inventory before recreation.", "MAPPING_OBJECT_INVENTORY_NOT_FOUND");
    }
    assertInventoryMatchesRevision(existing, revision);
    if (existing.status === "active") return existing;
    if (existing.status === "restore_pending" ||
        (existing.status === "outcome_unknown" && existing.unknownFromStatus === "restore_pending")) {
      // Never redispatch a restore whose side effect may already have happened.
      return existing;
    }
    if (existing.status !== "missing_after_restart") {
      throw new SampAiError(
        "Only missing_after_restart objects may be recreated with a new approval.",
        "MAPPING_OBJECT_INVENTORY_STATE_CONFLICT"
      );
    }

    let pending: MappingServerObjectInventoryRecord;
    try {
      pending = await inventory.requestRecreateAfterRestart({
        ...scope,
        objectId: revision.objectId,
        operationId: deriveInventoryOperationId(input.operationId, "recreation-approved"),
        actorId: input.context.actor.id,
        reason: "Persist second-person-approved recreation intent before native restore dispatch.",
        approvalRequestId: input.approval.approvalRequestId!,
        approvalId: input.approval.approvalId,
        approvedBy: input.approval.approvedBy
      });
    } catch (error) {
      const afterFailure = await inventory.getObject(scope, revision.objectId);
      if (afterFailure) {
        assertInventoryMatchesRevision(afterFailure, revision);
        if (afterFailure.status === "active" || afterFailure.status === "restore_pending" ||
            (afterFailure.status === "outcome_unknown" && afterFailure.unknownFromStatus === "restore_pending")) {
          return afterFailure;
        }
      }
      throw error;
    }
    if (pending.status !== "restore_pending") {
      assertInventoryMatchesRevision(pending, revision);
      if (pending.status === "active" || pending.status === "outcome_unknown") return pending;
      throw new SampAiError(
        "The inventory did not enter restore_pending before native restore dispatch.",
        "MAPPING_OBJECT_INVENTORY_STATE_CONFLICT"
      );
    }

    let terminalTask: AdapterTaskSnapshot;
    try {
      const queuedTask = this.queue.enqueue({
        serverInstanceId: input.context.serverInstanceId,
        adapterId: input.adapterId,
        actionId: RESTORE_OBJECT_ACTION,
        idempotencyKey: input.idempotencyKey,
        payload
      });
      terminalTask = await this.waiter.waitForTerminalTask(
        this.queue,
        queuedTask.taskId,
        input.context.serverInstanceId,
        this.taskTimeoutMs,
        input.context.signal
      );
      if (
        terminalTask.taskId !== queuedTask.taskId ||
        terminalTask.serverInstanceId !== input.context.serverInstanceId ||
        terminalTask.actionId !== RESTORE_OBJECT_ACTION ||
        terminalTask.idempotencyKey !== input.idempotencyKey ||
        !isSafeTerminalState(terminalTask) ||
        terminalTask.state !== "succeeded" ||
        terminalTask.result?.status !== "succeeded"
      ) {
        throw new SampAiError(
          "The restore task did not return a matching successful terminal receipt.",
          "ADAPTER_TASK_RESULT_UNCONFIRMED"
        );
      }
    } catch {
      return this.markTrackedRecreationUnknown(
        inventory, scope, revision, input.context.actor.id, input.operationId
      );
    }

    let runtimeObjectId: number;
    try {
      const output = taskOutput(terminalTask);
      this.schemas.assert(restoreAction.resultSchema, output, "approved mapping recreation result");
      runtimeObjectId = assertTrackedCreateResult(output, revision);
    } catch {
      return this.markTrackedRecreationUnknown(
        inventory, scope, revision, input.context.actor.id, input.operationId
      );
    }

    try {
      const active = await inventory.recordRestored({
        ...scope,
        objectId: revision.objectId,
        operationId: deriveInventoryOperationId(input.operationId, "recreated"),
        actorId: input.context.actor.id,
        reason: "Adapter confirmed the approved recreation.",
        runtimeObjectId
      });
      if (active.status === "active" && active.runtimeObjectId === runtimeObjectId) return active;
    } catch {
      const afterFailure = await inventory.getObject(scope, revision.objectId);
      if (afterFailure) {
        assertInventoryMatchesRevision(afterFailure, revision);
        if (afterFailure.status === "active") return afterFailure;
      }
    }
    return this.markTrackedRecreationUnknown(
      inventory, scope, revision, input.context.actor.id, input.operationId
    );
  }

  private async markTrackedRecreationUnknown(
    inventory: MappingServerObjectInventoryPort,
    scope: { readonly serverInstanceId: string; readonly projectId: string },
    revision: MappingDraftRevision,
    actorId: string,
    operationId: string
  ): Promise<MappingServerObjectInventoryRecord> {
    const current = await inventory.getObject(scope, revision.objectId);
    if (!current) {
      throw new SampAiError(
        "The recreation outcome is uncertain, but no inventory record is available.",
        "MAPPING_OBJECT_INVENTORY_TRANSITION_FAILED"
      );
    }
    assertInventoryMatchesRevision(current, revision);
    if (current.status === "active" || current.status === "outcome_unknown") return current;
    if (current.status !== "restore_pending") {
      throw new SampAiError(
        "The recreation outcome is uncertain and inventory is not restore_pending.",
        "MAPPING_OBJECT_INVENTORY_TRANSITION_FAILED"
      );
    }
    try {
      return await inventory.markOutcomeUnknown({
        ...scope,
        objectId: revision.objectId,
        operationId: deriveInventoryOperationId(operationId, "recreation-unknown"),
        actorId,
        reason: "Approved native restore dispatch or confirmation was ambiguous; inspect runtime and reconcile manually."
      });
    } catch {
      const afterFailure = await inventory.getObject(scope, revision.objectId);
      if (afterFailure) {
        assertInventoryMatchesRevision(afterFailure, revision);
        if (afterFailure.status === "active" || afterFailure.status === "outcome_unknown") return afterFailure;
      }
      throw new SampAiError(
        "The recreation outcome is uncertain and inventory could not persist that uncertainty.",
        "MAPPING_OBJECT_INVENTORY_TRANSITION_FAILED"
      );
    }
  }

  private async runTrackedApprovedApply(
    inventory: MappingServerObjectInventoryPort,
    input: EnqueueApprovedMappingApplyInput,
    revision: MappingDraftRevision,
    createAction: ReturnType<AdapterActionRegistry["get"]>,
    payload: Record<string, unknown>
  ): Promise<MappingServerObjectInventoryRecord> {
    const scope = {
      serverInstanceId: revision.serverInstanceId,
      projectId: revision.projectId
    };
    const existing = await inventory.getObject(scope, revision.objectId);
    if (existing) {
      assertInventoryMatchesRevision(existing, revision);
      if (existing.status === "active") return existing;
      if (existing.status === "outcome_unknown" && existing.unknownFromStatus === "create_pending") {
        return existing;
      }
      if (existing.status === "create_pending") {
        return this.markTrackedApplyUnknown(
          inventory,
          scope,
          revision,
          input.context.actor.id,
          input.operationId
        );
      }
      throw new SampAiError(
        "The server object already has a lifecycle state that cannot accept another create operation.",
        "MAPPING_OBJECT_INVENTORY_STATE_CONFLICT"
      );
    }

    const createRequest = {
      ...scope,
      objectId: revision.objectId,
      operationId: deriveInventoryOperationId(input.operationId, "requested"),
      actorId: input.context.actor.id,
      reason: "Persist approved mapping object creation intent before adapter dispatch.",
      revisionId: revision.revisionId,
      snapshot: {
        objectId: revision.objectId,
        modelId: revision.modelId,
        position: structuredClone(revision.position),
        rotation: structuredClone(revision.rotation),
        interiorId: revision.interiorId,
        virtualWorldId: revision.virtualWorldId
      }
    };

    let pending: MappingServerObjectInventoryRecord;
    try {
      pending = await inventory.requestCreate(createRequest);
    } catch (error) {
      const afterFailure = await inventory.getObject(scope, revision.objectId);
      if (afterFailure) {
        assertInventoryMatchesRevision(afterFailure, revision);
        if (afterFailure.status === "active" ||
            (afterFailure.status === "outcome_unknown" && afterFailure.unknownFromStatus === "create_pending")) {
          return afterFailure;
        }
        if (afterFailure.status === "create_pending") {
          return this.markTrackedApplyUnknown(
            inventory,
            scope,
            revision,
            input.context.actor.id,
            input.operationId
          );
        }
      }
      throw error;
    }

    if (pending.status !== "create_pending") {
      assertInventoryMatchesRevision(pending, revision);
      if (pending.status === "active" ||
          (pending.status === "outcome_unknown" && pending.unknownFromStatus === "create_pending")) {
        return pending;
      }
      throw new SampAiError(
        "The inventory did not enter create_pending before adapter dispatch.",
        "MAPPING_OBJECT_INVENTORY_STATE_CONFLICT"
      );
    }

    let terminalTask: AdapterTaskSnapshot;
    try {
      const queuedTask = this.queue.enqueue({
        serverInstanceId: input.context.serverInstanceId,
        adapterId: input.adapterId,
        actionId: CREATE_OBJECT_ACTION,
        idempotencyKey: input.idempotencyKey,
        payload
      });
      terminalTask = await this.waiter.waitForTerminalTask(
        this.queue,
        queuedTask.taskId,
        input.context.serverInstanceId,
        this.taskTimeoutMs,
        input.context.signal
      );
      if (
        terminalTask.taskId !== queuedTask.taskId ||
        terminalTask.serverInstanceId !== input.context.serverInstanceId ||
        terminalTask.actionId !== CREATE_OBJECT_ACTION ||
        terminalTask.idempotencyKey !== input.idempotencyKey ||
        !isSafeTerminalState(terminalTask) ||
        terminalTask.state !== "succeeded" ||
        terminalTask.result?.status !== "succeeded"
      ) {
        throw new SampAiError(
          "The adapter task did not return a matching successful terminal receipt.",
          "ADAPTER_TASK_RESULT_UNCONFIRMED"
        );
      }
    } catch {
      return this.markTrackedApplyUnknown(
        inventory,
        scope,
        revision,
        input.context.actor.id,
        input.operationId
      );
    }

    let runtimeObjectId: number;
    try {
      const output = taskOutput(terminalTask);
      this.schemas.assert(createAction.resultSchema, output, "approved mapping create result");
      runtimeObjectId = assertTrackedCreateResult(output, revision);
    } catch {
      return this.markTrackedApplyUnknown(
        inventory,
        scope,
        revision,
        input.context.actor.id,
        input.operationId
      );
    }

    try {
      const active = await inventory.recordCreated({
        ...scope,
        objectId: revision.objectId,
        operationId: deriveInventoryOperationId(input.operationId, "created"),
        actorId: input.context.actor.id,
        reason: "Adapter confirmed the approved server object creation.",
        runtimeObjectId
      });
      if (active.status === "active" && active.runtimeObjectId === runtimeObjectId) {
        return active;
      }
    } catch {
      // A commit may have succeeded even when its response was lost; read before marking uncertainty.
    }

    return this.markTrackedApplyUnknown(
      inventory,
      scope,
      revision,
      input.context.actor.id,
      input.operationId
    );
  }

  private async markTrackedApplyUnknown(
    inventory: MappingServerObjectInventoryPort,
    scope: { readonly serverInstanceId: string; readonly projectId: string },
    revision: MappingDraftRevision,
    actorId: string,
    operationId: string
  ): Promise<MappingServerObjectInventoryRecord> {
    const current = await inventory.getObject(scope, revision.objectId);
    if (!current) {
      throw new SampAiError(
        "The adapter outcome is uncertain, but no inventory record is available for reconciliation.",
        "MAPPING_OBJECT_INVENTORY_TRANSITION_FAILED"
      );
    }
    assertInventoryMatchesRevision(current, revision);
    if (current.status === "active" || current.status === "outcome_unknown") {
      return current;
    }
    if (current.status !== "create_pending") {
      throw new SampAiError(
        "The adapter outcome is uncertain and the inventory is no longer in create_pending.",
        "MAPPING_OBJECT_INVENTORY_TRANSITION_FAILED"
      );
    }
    try {
      return await inventory.markOutcomeUnknown({
        ...scope,
        objectId: revision.objectId,
        operationId: deriveInventoryOperationId(operationId, "unknown"),
        actorId,
        reason: "Approved create dispatch or confirmation was ambiguous; inspect the runtime and reconcile manually."
      });
    } catch {
      const afterFailure = await inventory.getObject(scope, revision.objectId);
      if (afterFailure) {
        assertInventoryMatchesRevision(afterFailure, revision);
        if (afterFailure.status === "active" || afterFailure.status === "outcome_unknown") {
          return afterFailure;
        }
      }
      throw new SampAiError(
        "The adapter outcome is uncertain and the inventory could not persist that uncertainty.",
        "MAPPING_OBJECT_INVENTORY_TRANSITION_FAILED"
      );
    }
  }

  private async waitForTask(taskId: string, context: ExecutionContext): Promise<AdapterTaskSnapshot> {
    const task = await this.waiter.waitForTerminalTask(
      this.queue,
      taskId,
      context.serverInstanceId,
      this.taskTimeoutMs,
      context.signal
    );
    if (!isSafeTerminalState(task)) {
      throw new SampAiError("Adapter task did not reach a terminal state.", "ADAPTER_TASK_NOT_TERMINAL");
    }
    return task;
  }
}
