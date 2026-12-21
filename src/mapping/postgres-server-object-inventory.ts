import { createHash, randomUUID } from "node:crypto";
import { SampAiError } from "../core/errors.js";
import type {
  PostgresClientLike,
  PostgresPoolLike
} from "../adapters/postgres-adapter-task-queue.js";
import type {
  MappingTemplateScope
} from "./object-group-templates.js";
import type {
  MappingServerObjectInventoryEvent,
  MappingServerObjectInventoryPort,
  MappingServerObjectInventoryRecord,
  MappingServerObjectOperationKind,
  MappingServerObjectSnapshot,
  MappingServerObjectStatus,
  ReconcileMappingServerObjectInput,
  RequestMappingServerObjectCreateInput,
  RecordMappingServerObjectRuntimeResultInput,
  MarkMappingServerObjectOutcomeUnknownInput,
  RecordMappingServerRestartInput,
  MappingServerRestartResult,
  RequestMappingServerObjectRecreationInput
} from "./server-object-inventory.js";

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const REQUEST_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH = /^[0-9a-f]{64}$/;
const MAX_LIST_LIMIT = 200;

const STATUSES: readonly MappingServerObjectStatus[] = [
  "create_pending",
  "active",
  "destroy_pending",
  "destroyed",
  "restore_pending",
  "outcome_unknown",
  "not_created",
  "missing_after_restart"
];

const PENDING_STATUSES: readonly MappingServerObjectStatus[] = [
  "create_pending",
  "destroy_pending",
  "restore_pending"
];

function fail(message: string, code: string): never {
  throw new SampAiError(message, code);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      fail("Object inventory data must contain only finite numbers.", "MAPPING_OBJECT_INVENTORY_INVALID");
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map(canonicalJson).join(",") + "]";
  }
  if (typeof value === "object" && value !== null) {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      fail("Object inventory data must contain plain JSON objects.", "MAPPING_OBJECT_INVENTORY_INVALID");
    }
    const record = value as Record<string, unknown>;
    return "{" + Object.keys(record).sort().map((key) =>
      JSON.stringify(key) + ":" + canonicalJson(record[key])
    ).join(",") + "}";
  }
  return fail("Object inventory data must be JSON-compatible.", "MAPPING_OBJECT_INVENTORY_INVALID");
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function assertIdentifier(value: unknown, field: string): string {
  if (typeof value !== "string" || !IDENTIFIER.test(value)) {
    fail(field + " must be a safe identifier of 1-128 characters.", "MAPPING_OBJECT_INVENTORY_INVALID");
  }
  return value;
}

function assertOperationId(value: unknown): string {
  if (typeof value !== "string" || !REQUEST_ID.test(value)) {
    fail("operationId must be a safe identifier of 8-128 characters.", "MAPPING_OBJECT_INVENTORY_INVALID");
  }
  return value;
}

function assertUuid(value: unknown, field: string): string {
  if (typeof value !== "string" || !UUID.test(value)) {
    fail(field + " must be a UUID.", "MAPPING_OBJECT_INVENTORY_INVALID");
  }
  return value;
}

function assertReason(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.trim().length === 0 ||
    value.length > 2048 ||
    /[\u0000-\u001f\u007f]/.test(value)
  ) {
    fail("A non-empty inventory change reason of at most 2048 characters is required.", "MAPPING_OBJECT_INVENTORY_INVALID");
  }
  return value;
}

function assertScope(value: MappingTemplateScope): MappingTemplateScope {
  if (!value || typeof value !== "object") {
    fail("Object inventory server/project scope is required.", "MAPPING_OBJECT_INVENTORY_SCOPE_INVALID");
  }
  return Object.freeze({
    serverInstanceId: assertIdentifier(value.serverInstanceId, "serverInstanceId"),
    projectId: assertIdentifier(value.projectId, "projectId")
  });
}

function assertObjectId(value: unknown): string {
  return assertIdentifier(value, "objectId");
}

function assertRuntimeObjectId(value: unknown): number {
  if (!Number.isInteger(value) || (value as number) < 0 || (value as number) > 2_147_483_647) {
    fail("runtimeObjectId must be a non-negative 32-bit integer.", "MAPPING_OBJECT_INVENTORY_INVALID");
  }
  return value as number;
}

function assertSnapshot(value: unknown, expectedObjectId?: string): MappingServerObjectSnapshot {
  if (!isRecord(value) ||
      Object.keys(value).some((key) => ![
        "objectId", "modelId", "position", "rotation", "interiorId", "virtualWorldId"
      ].includes(key))) {
    fail("Server object snapshot is malformed.", "MAPPING_OBJECT_INVENTORY_INVALID");
  }
  const objectId = assertObjectId(value.objectId);
  if (expectedObjectId !== undefined && objectId !== expectedObjectId) {
    fail("Snapshot objectId does not match the inventory key.", "MAPPING_OBJECT_INVENTORY_INVALID");
  }
  if (!Number.isInteger(value.modelId) || (value.modelId as number) < 1 || (value.modelId as number) > 65535) {
    fail("Snapshot modelId must be an integer between 1 and 65535.", "MAPPING_OBJECT_INVENTORY_INVALID");
  }
  const vector = (raw: unknown, field: string) => {
    if (
      !isRecord(raw) ||
      Object.keys(raw).some((key) => !["x", "y", "z"].includes(key)) ||
      !Number.isFinite(raw.x) ||
      !Number.isFinite(raw.y) ||
      !Number.isFinite(raw.z) ||
      Math.abs(raw.x as number) > 100_000 ||
      Math.abs(raw.y as number) > 100_000 ||
      Math.abs(raw.z as number) > 100_000
    ) {
      fail(field + " must contain finite x/y/z values within ±100000.", "MAPPING_OBJECT_INVENTORY_INVALID");
    }
    return Object.freeze({
      x: raw.x as number,
      y: raw.y as number,
      z: raw.z as number
    });
  };
  if (!Number.isInteger(value.interiorId) || (value.interiorId as number) < 0 || (value.interiorId as number) > 255) {
    fail("Snapshot interiorId must be an integer between 0 and 255.", "MAPPING_OBJECT_INVENTORY_INVALID");
  }
  if (!Number.isInteger(value.virtualWorldId) ||
      (value.virtualWorldId as number) < 0 ||
      (value.virtualWorldId as number) > 2_147_483_647) {
    fail("Snapshot virtualWorldId must be a non-negative 32-bit integer.", "MAPPING_OBJECT_INVENTORY_INVALID");
  }
  return Object.freeze({
    objectId,
    modelId: value.modelId as number,
    position: vector(value.position, "position"),
    rotation: vector(value.rotation, "rotation"),
    interiorId: value.interiorId as number,
    virtualWorldId: value.virtualWorldId as number
  });
}

function parseJson(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    fail("PostgreSQL returned malformed object inventory JSON.", "MAPPING_OBJECT_INVENTORY_ROW_INVALID");
  }
}

function parseTimestamp(value: unknown): string {
  const date = value instanceof Date ? value : new Date(String(value));
  if (!Number.isFinite(date.getTime())) {
    fail("PostgreSQL returned an invalid object inventory timestamp.", "MAPPING_OBJECT_INVENTORY_ROW_INVALID");
  }
  return date.toISOString();
}

function parseStatus(value: unknown): MappingServerObjectStatus {
  if (typeof value !== "string" || !STATUSES.includes(value as MappingServerObjectStatus)) {
    fail("PostgreSQL returned an unknown object inventory status.", "MAPPING_OBJECT_INVENTORY_ROW_INVALID");
  }
  return value as MappingServerObjectStatus;
}

async function withClient<T>(
  pool: PostgresPoolLike,
  operation: (client: PostgresClientLike) => Promise<T>
): Promise<T> {
  const client = await pool.connect();
  try {
    return await operation(client);
  } finally {
    client.release();
  }
}

async function withTransaction<T>(
  pool: PostgresPoolLike,
  operation: (client: PostgresClientLike) => Promise<T>
): Promise<T> {
  const client = await pool.connect();
  let started = false;
  try {
    await client.query("BEGIN");
    started = true;
    const result = await operation(client);
    await client.query("COMMIT");
    started = false;
    return result;
  } catch (error) {
    if (started) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // Preserve the original persistence failure.
      }
    }
    throw error;
  } finally {
    client.release();
  }
}

interface InventoryRow extends Record<string, unknown> {
  server_instance_id: string;
  project_id: string;
  object_id: string;
  revision_id: string;
  snapshot_data: unknown;
  snapshot_hash: string;
  status: string;
  runtime_object_id: number | null;
  generation: number;
  unknown_from_status: string | null;
  created_by: string;
  created_at: Date | string;
  updated_by: string;
  updated_at: Date | string;
  last_operation_id: string;
}

interface EventRow extends Record<string, unknown> {
  event_id: string;
  server_instance_id: string;
  project_id: string;
  object_id: string;
  operation_id: string;
  operation_kind: string;
  previous_status: string | null;
  next_status: string;
  payload_hash: string;
  revision_id: string;
  runtime_object_id: number | null;
  generation: number;
  snapshot_data: unknown;
  snapshot_hash: string;
  actor_id: string;
  reason: string;
  occurred_at: Date | string;
  approval_request_id?: string | null;
  approval_id?: string | null;
  approved_by?: string | null;
}

function mapInventoryRow(row: InventoryRow): MappingServerObjectInventoryRecord {
  const snapshot = assertSnapshot(parseJson(row.snapshot_data), row.object_id);
  const snapshotHash = String(row.snapshot_hash).trim().toLowerCase();
  if (!HASH.test(snapshotHash) || sha256(canonicalJson(snapshot)) !== snapshotHash) {
    fail("Stored server-object snapshot does not match its content hash.", "MAPPING_OBJECT_INVENTORY_HASH_MISMATCH");
  }
  const status = parseStatus(row.status);
  const unknownFromStatus = row.unknown_from_status === null
    ? undefined
    : parseStatus(row.unknown_from_status) as Exclude<MappingServerObjectStatus, "outcome_unknown">;
  if ((status === "outcome_unknown") !== (unknownFromStatus !== undefined) ||
      (unknownFromStatus !== undefined && !PENDING_STATUSES.includes(unknownFromStatus))) {
    fail("Stored object inventory uncertainty state is inconsistent.", "MAPPING_OBJECT_INVENTORY_ROW_INVALID");
  }
  const runtimeObjectId = row.runtime_object_id === null
    ? undefined
    : assertRuntimeObjectId(row.runtime_object_id);
  if ((status === "active" || status === "destroy_pending") && runtimeObjectId === undefined) {
    fail("An active/destroy-pending object must have a runtime object ID.", "MAPPING_OBJECT_INVENTORY_ROW_INVALID");
  }
  if (
    (status === "create_pending" || status === "destroyed" || status === "restore_pending" || status === "not_created" || status === "missing_after_restart") &&
    runtimeObjectId !== undefined
  ) {
    fail("A non-active object inventory status cannot retain a runtime object ID.", "MAPPING_OBJECT_INVENTORY_ROW_INVALID");
  }

  return Object.freeze({
    serverInstanceId: assertIdentifier(row.server_instance_id, "serverInstanceId"),
    projectId: assertIdentifier(row.project_id, "projectId"),
    objectId: assertObjectId(row.object_id),
    revisionId: assertUuid(row.revision_id, "revisionId"),
    snapshot,
    status,
    ...(runtimeObjectId === undefined ? {} : { runtimeObjectId }),
    generation: Number(row.generation),
    ...(unknownFromStatus === undefined ? {} : { unknownFromStatus }),
    createdBy: assertIdentifier(row.created_by, "createdBy"),
    createdAt: parseTimestamp(row.created_at),
    updatedBy: assertIdentifier(row.updated_by, "updatedBy"),
    updatedAt: parseTimestamp(row.updated_at),
    lastOperationId: assertOperationId(row.last_operation_id)
  });
}

function mapEventRow(row: EventRow): MappingServerObjectInventoryEvent {
  const eventId = assertUuid(row.event_id, "eventId");
  const operationId = assertOperationId(row.operation_id);
  const operationKind = row.operation_kind;
  const allowedKinds: readonly MappingServerObjectOperationKind[] = [
    "create_requested", "created", "create_not_applied", "destroy_requested",
    "destroyed", "restore_requested", "restored", "outcome_unknown", "reconciled",
    "server_restart_observed", "recreation_approved"
  ];
  if (typeof operationKind !== "string" || !allowedKinds.includes(operationKind as MappingServerObjectOperationKind)) {
    fail("PostgreSQL returned an unknown object inventory operation.", "MAPPING_OBJECT_INVENTORY_ROW_INVALID");
  }
  const snapshot = assertSnapshot(parseJson(row.snapshot_data), row.object_id);
  const snapshotHash = String(row.snapshot_hash).trim().toLowerCase();
  if (!HASH.test(snapshotHash) || sha256(canonicalJson(snapshot)) !== snapshotHash) {
    fail("Stored object inventory event snapshot does not match its content hash.", "MAPPING_OBJECT_INVENTORY_HASH_MISMATCH");
  }
  const approvalRequestId = row.approval_request_id == null
    ? undefined
    : assertUuid(row.approval_request_id, "approvalRequestId");
  const approvalId = row.approval_id == null
    ? undefined
    : assertUuid(row.approval_id, "approvalId");
  const approvedBy = row.approved_by == null
    ? undefined
    : assertIdentifier(row.approved_by, "approvedBy");
  if (
    (approvalRequestId === undefined) !== (approvalId === undefined) ||
    (approvalRequestId === undefined) !== (approvedBy === undefined) ||
    (operationKind === "recreation_approved") !== (approvalRequestId !== undefined)
  ) {
    fail("Object recreation audit event has inconsistent approval evidence.", "MAPPING_OBJECT_INVENTORY_ROW_INVALID");
  }
  const payloadHash = String(row.payload_hash).trim().toLowerCase();
  if (!HASH.test(payloadHash)) {
    fail("PostgreSQL returned an invalid object inventory event hash.", "MAPPING_OBJECT_INVENTORY_ROW_INVALID");
  }
  return Object.freeze({
    serverInstanceId: assertIdentifier(row.server_instance_id, "serverInstanceId"),
    projectId: assertIdentifier(row.project_id, "projectId"),
    eventId,
    objectId: assertObjectId(row.object_id),
    operationId,
    operationKind: operationKind as MappingServerObjectOperationKind,
    ...(row.previous_status === null ? {} : { previousStatus: parseStatus(row.previous_status) }),
    nextStatus: parseStatus(row.next_status),
    payloadHash,
    snapshot,
    revisionId: assertUuid(row.revision_id, "revisionId"),
    ...(row.runtime_object_id === null ? {} : { runtimeObjectId: assertRuntimeObjectId(row.runtime_object_id) }),
    generation: Number(row.generation),
    actorId: assertIdentifier(row.actor_id, "actorId"),
    reason: assertReason(row.reason),
    occurredAt: parseTimestamp(row.occurred_at),
    ...(approvalRequestId === undefined ? {} : { approvalRequestId, approvalId: approvalId!, approvedBy: approvedBy! })
  });
}


function mapRestartResult(row: Record<string, unknown>, replayed: boolean): MappingServerRestartResult {
  const parseIds = (value: unknown, field: string): readonly string[] => {
    const parsed = parseJson(value);
    if (!Array.isArray(parsed)) {
      fail("Stored server restart " + field + " must be a JSON array.", "MAPPING_OBJECT_INVENTORY_ROW_INVALID");
    }
    return Object.freeze(parsed.map((item) => assertObjectId(item)));
  };
  const payloadHash = String(row.payload_hash ?? "").trim().toLowerCase();
  if (!HASH.test(payloadHash)) {
    fail("Stored server restart event has an invalid payload hash.", "MAPPING_OBJECT_INVENTORY_ROW_INVALID");
  }
  return Object.freeze({
    runtimeInstanceId: assertUuid(row.runtime_instance_id, "runtimeInstanceId"),
    missingObjectIds: parseIds(row.missing_object_ids, "missing_object_ids"),
    uncertainObjectIds: parseIds(row.uncertain_object_ids, "uncertain_object_ids"),
    observedAt: parseTimestamp(row.observed_at),
    replayed
  });
}

interface OperationInput extends MappingTemplateScope {
  readonly objectId: string;
  readonly operationId: string;
  readonly actorId: string;
  readonly reason: string;
}

interface TransitionOptions {
  readonly kind: MappingServerObjectOperationKind;
  readonly nextStatus: MappingServerObjectStatus;
  readonly expectedStatuses?: readonly MappingServerObjectStatus[];
  readonly initial?: boolean;
  readonly snapshot?: MappingServerObjectSnapshot;
  readonly revisionId?: string;
  readonly runtimeObjectId?: number | null;
  readonly unknownFromStatus?: MappingServerObjectStatus | null;
  readonly incrementGeneration?: boolean;
  readonly approvalRequestId?: string;
  readonly approvalId?: string;
  readonly approvedBy?: string;
}

export class PostgresMappingServerObjectInventoryStore
implements MappingServerObjectInventoryPort {
  constructor(private readonly pool: PostgresPoolLike) {}

  requestCreate(input: RequestMappingServerObjectCreateInput): Promise<MappingServerObjectInventoryRecord> {
    const snapshot = assertSnapshot(input.snapshot, input.objectId);
    const revisionId = assertUuid(input.revisionId, "revisionId");
    return this.transition(input, {
      kind: "create_requested",
      nextStatus: "create_pending",
      initial: true,
      snapshot,
      revisionId
    });
  }

  recordCreated(input: RecordMappingServerObjectRuntimeResultInput): Promise<MappingServerObjectInventoryRecord> {
    return this.transition(input, {
      kind: "created",
      nextStatus: "active",
      expectedStatuses: ["create_pending"],
      runtimeObjectId: assertRuntimeObjectId(input.runtimeObjectId)
    });
  }

  recordCreateNotApplied(input: OperationInput): Promise<MappingServerObjectInventoryRecord> {
    return this.transition(input, {
      kind: "create_not_applied",
      nextStatus: "not_created",
      expectedStatuses: ["create_pending"]
    });
  }

  requestDestroy(input: OperationInput): Promise<MappingServerObjectInventoryRecord> {
    return this.transition(input, {
      kind: "destroy_requested",
      nextStatus: "destroy_pending",
      expectedStatuses: ["active"]
    });
  }

  recordDestroyed(input: OperationInput): Promise<MappingServerObjectInventoryRecord> {
    return this.transition(input, {
      kind: "destroyed",
      nextStatus: "destroyed",
      expectedStatuses: ["destroy_pending"],
      runtimeObjectId: null
    });
  }

  requestRestore(input: OperationInput): Promise<MappingServerObjectInventoryRecord> {
    return this.transition(input, {
      kind: "restore_requested",
      nextStatus: "restore_pending",
      expectedStatuses: ["destroyed"],
      runtimeObjectId: null
    });
  }

  requestRecreateAfterRestart(
    input: RequestMappingServerObjectRecreationInput
  ): Promise<MappingServerObjectInventoryRecord> {
    return this.transition(input, {
      kind: "recreation_approved",
      nextStatus: "restore_pending",
      expectedStatuses: ["missing_after_restart"],
      runtimeObjectId: null,
      approvalRequestId: assertUuid(input.approvalRequestId, "approvalRequestId"),
      approvalId: assertUuid(input.approvalId, "approvalId"),
      approvedBy: assertIdentifier(input.approvedBy, "approvedBy")
    });
  }

  recordRestored(input: RecordMappingServerObjectRuntimeResultInput): Promise<MappingServerObjectInventoryRecord> {
    return this.transition(input, {
      kind: "restored",
      nextStatus: "active",
      expectedStatuses: ["restore_pending"],
      runtimeObjectId: assertRuntimeObjectId(input.runtimeObjectId),
      incrementGeneration: true
    });
  }

  markOutcomeUnknown(input: MarkMappingServerObjectOutcomeUnknownInput): Promise<MappingServerObjectInventoryRecord> {
    return this.transition(input, {
      kind: "outcome_unknown",
      nextStatus: "outcome_unknown",
      expectedStatuses: PENDING_STATUSES
    });
  }

  reconcileUnknown(input: ReconcileMappingServerObjectInput): Promise<MappingServerObjectInventoryRecord> {
    const status = input.resolvedStatus;
    if (!["active", "destroyed", "not_created"].includes(status)) {
      fail("Unknown object outcomes can only be reconciled to active, destroyed, or not_created.", "MAPPING_OBJECT_INVENTORY_TRANSITION_INVALID");
    }
    const runtimeObjectId = status === "active"
      ? assertRuntimeObjectId(input.runtimeObjectId)
      : null;
    if (status !== "active" && input.runtimeObjectId !== undefined) {
      fail("runtimeObjectId is only valid when reconciling to active.", "MAPPING_OBJECT_INVENTORY_INVALID");
    }
    return this.transition(input, {
      kind: "reconciled",
      nextStatus: status,
      expectedStatuses: ["outcome_unknown"],
      runtimeObjectId,
      unknownFromStatus: null
    });
  }


  /**
   * Record a host-confirmed full game-server restart.
   * Old runtime handles are invalidated and in-flight operations become uncertain.
   */
  async recordServerRestart(input: RecordMappingServerRestartInput): Promise<MappingServerRestartResult> {
    const scope = assertScope(input);
    const runtimeInstanceId = assertUuid(input.runtimeInstanceId, "runtimeInstanceId");
    const actorId = assertIdentifier(input.actorId, "actorId");
    const reason = assertReason(input.reason);
    const payloadHash = sha256(canonicalJson({
      serverInstanceId: scope.serverInstanceId, projectId: scope.projectId,
      runtimeInstanceId, actorId, reason
    }));

    return withTransaction(this.pool, async (client) => {
      // Shared scope lock prevents restart observation from racing object lifecycle writes.
      const lockKeys = [
        JSON.stringify(["inventory-scope", scope.serverInstanceId, scope.projectId]),
        JSON.stringify(["server-restart", scope.serverInstanceId, scope.projectId, runtimeInstanceId])
      ].sort();
      for (const lockKey of lockKeys) {
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [lockKey]);
      }

      const prior = await client.query(
        "SELECT * FROM samp_ai_mapping_server_restart_events " +
        "WHERE server_instance_id = $1 AND project_id = $2 AND runtime_instance_id = $3::uuid",
        [scope.serverInstanceId, scope.projectId, runtimeInstanceId]
      );
      if (prior.rows[0]) {
        if (prior.rows[0].payload_hash !== payloadHash) {
          fail("A runtimeInstanceId was reused with different restart metadata.",
            "MAPPING_OBJECT_INVENTORY_RESTART_IDEMPOTENCY_CONFLICT");
        }
        return mapRestartResult(prior.rows[0] as Record<string, unknown>, true);
      }

      const selected = await client.query(
        "SELECT * FROM samp_ai_mapping_server_objects " +
        "WHERE server_instance_id = $1 AND project_id = $2 " +
        "AND status IN ('active', 'create_pending', 'destroy_pending', 'restore_pending', 'outcome_unknown') " +
        "ORDER BY object_id ASC FOR UPDATE",
        [scope.serverInstanceId, scope.projectId]
      );
      const missingObjectIds: string[] = [];
      const uncertainObjectIds: string[] = [];

      for (const raw of selected.rows) {
        const previous = mapInventoryRow(raw as InventoryRow);
        const previousStatus = previous.status;
        const nextStatus: MappingServerObjectStatus =
          previousStatus === "active" ? "missing_after_restart" : "outcome_unknown";
        const previousRuntimeObjectId = previous.runtimeObjectId;
        const unknownFromStatus = nextStatus === "outcome_unknown"
          ? previousStatus === "outcome_unknown" ? previous.unknownFromStatus! : previousStatus
          : null;
        const operationId = "restart-" + sha256(canonicalJson([
          scope.serverInstanceId, scope.projectId, runtimeInstanceId, previous.objectId
        ])).slice(0, 48);
        const eventPayloadHash = sha256(canonicalJson({
          serverInstanceId: scope.serverInstanceId,
          projectId: scope.projectId,
          runtimeInstanceId,
          objectId: previous.objectId,
          previousStatus,
          nextStatus,
          previousRuntimeObjectId: previousRuntimeObjectId ?? null,
          unknownFromStatus: unknownFromStatus ?? null,
          revisionId: previous.revisionId,
          snapshot: previous.snapshot,
          generation: previous.generation,
          actorId,
          reason
        }));
        const snapshotJson = canonicalJson(previous.snapshot);
        const snapshotHash = sha256(snapshotJson);

        await client.query(
          "UPDATE samp_ai_mapping_server_objects SET " +
          "status = $4, runtime_object_id = NULL, unknown_from_status = $5, " +
          "updated_by = $6, updated_at = clock_timestamp(), last_operation_id = $7 " +
          "WHERE server_instance_id = $1 AND project_id = $2 AND object_id = $3",
          [scope.serverInstanceId, scope.projectId, previous.objectId,
            nextStatus, unknownFromStatus, actorId, operationId]
        );
        await client.query(
          "INSERT INTO samp_ai_mapping_server_object_events (" +
          "event_id, server_instance_id, project_id, object_id, operation_id, operation_kind, " +
          "previous_status, next_status, payload_hash, revision_id, runtime_object_id, generation, " +
          "snapshot_data, snapshot_hash, actor_id, reason" +
          ") VALUES ($1::uuid, $2, $3, $4, $5, 'server_restart_observed', $6, $7, $8, $9::uuid, $10, $11, $12::jsonb, $13, $14, $15)",
          [randomUUID(), scope.serverInstanceId, scope.projectId, previous.objectId,
            operationId, previousStatus, nextStatus, eventPayloadHash, previous.revisionId,
            previousRuntimeObjectId ?? null, previous.generation, snapshotJson, snapshotHash,
            actorId, reason]
        );
        if (nextStatus === "missing_after_restart") missingObjectIds.push(previous.objectId);
        else uncertainObjectIds.push(previous.objectId);
      }

      const inserted = await client.query(
        "INSERT INTO samp_ai_mapping_server_restart_events (" +
        "server_instance_id, project_id, runtime_instance_id, payload_hash, " +
        "missing_object_ids, uncertain_object_ids, actor_id, reason" +
        ") VALUES ($1, $2, $3::uuid, $4, $5::jsonb, $6::jsonb, $7, $8) " +
        "RETURNING runtime_instance_id, payload_hash, missing_object_ids, uncertain_object_ids, observed_at",
        [scope.serverInstanceId, scope.projectId, runtimeInstanceId, payloadHash,
          canonicalJson(missingObjectIds), canonicalJson(uncertainObjectIds), actorId, reason]
      );
      if (!inserted.rows[0]) {
        fail("PostgreSQL did not return the recorded server restart.", "MAPPING_OBJECT_INVENTORY_STORAGE_FAILED");
      }
      return mapRestartResult(inserted.rows[0] as Record<string, unknown>, false);
    });
  }

  async getObject(
    scopeInput: MappingTemplateScope,
    objectIdInput: string
  ): Promise<MappingServerObjectInventoryRecord | undefined> {
    const scope = assertScope(scopeInput);
    const objectId = assertObjectId(objectIdInput);
    return withClient(this.pool, async (client) => {
      const result = await client.query(
        "SELECT * FROM samp_ai_mapping_server_objects " +
        "WHERE server_instance_id = $1 AND project_id = $2 AND object_id = $3",
        [scope.serverInstanceId, scope.projectId, objectId]
      );
      const row = result.rows[0] as InventoryRow | undefined;
      return row ? mapInventoryRow(row) : undefined;
    });
  }

  async listObjects(
    scopeInput: MappingTemplateScope,
    statusInput?: MappingServerObjectStatus,
    limit = 100
  ): Promise<readonly MappingServerObjectInventoryRecord[]> {
    const scope = assertScope(scopeInput);
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIST_LIMIT) {
      fail("Object inventory list limit must be between 1 and 200.", "MAPPING_OBJECT_INVENTORY_INPUT_INVALID");
    }
    if (statusInput !== undefined && !STATUSES.includes(statusInput)) {
      fail("Object inventory status filter is invalid.", "MAPPING_OBJECT_INVENTORY_INPUT_INVALID");
    }
    return withClient(this.pool, async (client) => {
      const result = await client.query(
        "SELECT * FROM samp_ai_mapping_server_objects " +
        "WHERE server_instance_id = $1 AND project_id = $2 " +
        (statusInput === undefined ? "" : "AND status = $3 ") +
        "ORDER BY updated_at DESC, object_id ASC LIMIT $" + (statusInput === undefined ? "3" : "4"),
        statusInput === undefined
          ? [scope.serverInstanceId, scope.projectId, limit]
          : [scope.serverInstanceId, scope.projectId, statusInput, limit]
      );
      return Object.freeze(result.rows.map((row) => mapInventoryRow(row as InventoryRow)));
    });
  }

  async listEvents(
    scopeInput: MappingTemplateScope,
    objectIdInput: string,
    limit = 100
  ): Promise<readonly MappingServerObjectInventoryEvent[]> {
    const scope = assertScope(scopeInput);
    const objectId = assertObjectId(objectIdInput);
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIST_LIMIT) {
      fail("Object inventory event limit must be between 1 and 200.", "MAPPING_OBJECT_INVENTORY_INPUT_INVALID");
    }
    return withClient(this.pool, async (client) => {
      const result = await client.query(
        "SELECT * FROM samp_ai_mapping_server_object_events " +
        "WHERE server_instance_id = $1 AND project_id = $2 AND object_id = $3 " +
        "ORDER BY occurred_at DESC, event_id DESC LIMIT $4",
        [scope.serverInstanceId, scope.projectId, objectId, limit]
      );
      return Object.freeze(result.rows.map((row) => mapEventRow(row as EventRow)));
    });
  }

  private async transition(
    input: OperationInput,
    options: TransitionOptions & { readonly incrementGeneration?: boolean }
  ): Promise<MappingServerObjectInventoryRecord> {
    const scope = assertScope(input);
    const objectId = assertObjectId(input.objectId);
    const operationId = assertOperationId(input.operationId);
    const actorId = assertIdentifier(input.actorId, "actorId");
    const reason = assertReason(input.reason);
    const snapshotInput = options.snapshot === undefined
      ? undefined
      : assertSnapshot(options.snapshot, objectId);
    const revisionIdInput = options.revisionId === undefined
      ? undefined
      : assertUuid(options.revisionId, "revisionId");
    const runtimeObjectId = options.runtimeObjectId === undefined || options.runtimeObjectId === null
      ? null
      : assertRuntimeObjectId(options.runtimeObjectId);
    const approvalRequestId = options.approvalRequestId === undefined
      ? undefined
      : assertUuid(options.approvalRequestId, "approvalRequestId");
    const approvalId = options.approvalId === undefined
      ? undefined
      : assertUuid(options.approvalId, "approvalId");
    const approvedBy = options.approvedBy === undefined
      ? undefined
      : assertIdentifier(options.approvedBy, "approvedBy");
    if (
      (approvalRequestId === undefined) !== (approvalId === undefined) ||
      (approvalRequestId === undefined) !== (approvedBy === undefined) ||
      (options.kind === "recreation_approved") !== (approvalRequestId !== undefined)
    ) {
      fail("Recreation transitions require both trusted approval identifiers and no other transition may carry them.",
        "MAPPING_OBJECT_INVENTORY_APPROVAL_EVIDENCE_INVALID");
    }

    if (options.initial && (!snapshotInput || !revisionIdInput)) {
      fail("Creating an object inventory record requires a snapshot and mapping revision.", "MAPPING_OBJECT_INVENTORY_INVALID");
    }

    const operationPayload = {
      serverInstanceId: scope.serverInstanceId,
      projectId: scope.projectId,
      objectId,
      operationId,
      operationKind: options.kind,
      nextStatus: options.nextStatus,
      ...(snapshotInput === undefined ? {} : { snapshot: snapshotInput }),
      ...(revisionIdInput === undefined ? {} : { revisionId: revisionIdInput }),
      ...(runtimeObjectId === null ? {} : { runtimeObjectId }),
      ...(approvalRequestId === undefined ? {} : { approvalRequestId, approvalId, approvedBy }),
      actorId,
      reason
    };
    const payloadHash = sha256(canonicalJson(operationPayload));

    return withTransaction(this.pool, async (client) => {
      // Lock both operation identity and object identity in deterministic order.
      // This serializes same-operation retries across objects and object transitions across workers.
      const lockKeys = [
        JSON.stringify(["inventory-scope", scope.serverInstanceId, scope.projectId]),
        JSON.stringify(["operation", scope.serverInstanceId, operationId]),
        JSON.stringify(["object", scope.serverInstanceId, scope.projectId, objectId])
      ].sort();
      for (const lockKey of lockKeys) {
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [lockKey]);
      }

      const priorEvent = await client.query(
        "SELECT payload_hash FROM samp_ai_mapping_server_object_events " +
        "WHERE server_instance_id = $1 AND operation_id = $2",
        [scope.serverInstanceId, operationId]
      );
      if (priorEvent.rows[0]) {
        if (priorEvent.rows[0].payload_hash !== payloadHash) {
          fail("Object inventory operationId was reused with a different payload.", "MAPPING_OBJECT_INVENTORY_IDEMPOTENCY_CONFLICT");
        }
        const current = await client.query(
          "SELECT * FROM samp_ai_mapping_server_objects " +
          "WHERE server_instance_id = $1 AND project_id = $2 AND object_id = $3",
          [scope.serverInstanceId, scope.projectId, objectId]
        );
        const row = current.rows[0] as InventoryRow | undefined;
        if (!row) {
          fail("Object inventory operation replay has no current object row.", "MAPPING_OBJECT_INVENTORY_ROW_INVALID");
        }
        return mapInventoryRow(row);
      }

      const selected = await client.query(
        "SELECT * FROM samp_ai_mapping_server_objects " +
        "WHERE server_instance_id = $1 AND project_id = $2 AND object_id = $3 FOR UPDATE",
        [scope.serverInstanceId, scope.projectId, objectId]
      );
      const previous = selected.rows[0] as InventoryRow | undefined;
      if (options.initial) {
        if (previous) {
          fail("A server object already exists in the inventory; reuse its lifecycle rather than creating another.", "MAPPING_OBJECT_INVENTORY_ALREADY_EXISTS");
        }
        await this.assertRevisionMatches(client, scope, revisionIdInput!, snapshotInput!);
      } else if (!previous) {
        fail("Server object does not exist in this inventory scope.", "MAPPING_OBJECT_INVENTORY_NOT_FOUND");
      }

      let previousRecord: MappingServerObjectInventoryRecord | undefined;
      if (previous) {
        previousRecord = mapInventoryRow(previous);
        if (!options.expectedStatuses?.includes(previousRecord.status)) {
          fail(
            "Object inventory transition from " + previousRecord.status + " to " + options.nextStatus + " is not allowed.",
            "MAPPING_OBJECT_INVENTORY_TRANSITION_INVALID"
          );
        }
      }

      let revisionId = revisionIdInput ?? previousRecord!.revisionId;
      const snapshot = snapshotInput ?? previousRecord!.snapshot;
      if (options.unknownFromStatus === null && previousRecord?.status !== "outcome_unknown") {
        fail("Only an outcome_unknown object can be reconciled.", "MAPPING_OBJECT_INVENTORY_TRANSITION_INVALID");
      }
      if (
        options.kind === "reconciled" &&
        previousRecord?.unknownFromStatus === "create_pending" &&
        options.nextStatus === "destroyed"
      ) {
        fail("A create outcome cannot be reconciled directly to destroyed.", "MAPPING_OBJECT_INVENTORY_TRANSITION_INVALID");
      }

      if (options.kind === "reconciled" && options.nextStatus === "active" && runtimeObjectId === null) {
        fail("Reconciliation to active requires a runtimeObjectId.", "MAPPING_OBJECT_INVENTORY_INVALID");
      }
      if ((options.nextStatus === "destroyed" || options.nextStatus === "not_created" ||
           options.nextStatus === "create_pending" || options.nextStatus === "restore_pending") &&
          runtimeObjectId !== null) {
        fail("This object inventory transition must not carry a runtimeObjectId.", "MAPPING_OBJECT_INVENTORY_INVALID");
      }

      const generation = (previousRecord?.generation ?? 0) + (options.incrementGeneration ? 1 : 0);
      const unknownFromStatus = options.nextStatus === "outcome_unknown"
        ? previousRecord!.status
        : undefined;
      const nextRuntimeId = options.nextStatus === "active"
        ? runtimeObjectId
        : options.nextStatus === "destroy_pending"
          ? previousRecord?.runtimeObjectId ?? null
          : options.nextStatus === "outcome_unknown"
        ? previousRecord?.runtimeObjectId ?? null
        : null;
      if ((options.nextStatus === "active" || options.nextStatus === "destroy_pending") && nextRuntimeId === null) {
        fail("An active/destroy-pending inventory record requires a runtime object ID.", "MAPPING_OBJECT_INVENTORY_INVALID");
      }

      const snapshotJson = canonicalJson(snapshot);
      const snapshotHash = sha256(snapshotJson);

      if (options.initial) {
        await client.query(
          "INSERT INTO samp_ai_mapping_server_objects (" +
            "server_instance_id, project_id, object_id, revision_id, snapshot_data, snapshot_hash, " +
            "status, runtime_object_id, generation, unknown_from_status, created_by, updated_by, last_operation_id" +
          ") VALUES ($1, $2, $3, $4::uuid, $5::jsonb, $6, 'create_pending', NULL, 0, NULL, $7, $7, $8)",
          [
            scope.serverInstanceId, scope.projectId, objectId, revisionId,
            snapshotJson, snapshotHash, actorId, operationId
          ]
        );
      } else {
        const queryResult = await client.query(
          "UPDATE samp_ai_mapping_server_objects SET " +
            "revision_id = $4::uuid, snapshot_data = $5::jsonb, snapshot_hash = $6, status = $7, " +
            "runtime_object_id = $8, generation = $9, unknown_from_status = $10, " +
            "updated_by = $11, updated_at = clock_timestamp(), last_operation_id = $12 " +
          "WHERE server_instance_id = $1 AND project_id = $2 AND object_id = $3",
          [
            scope.serverInstanceId, scope.projectId, objectId, revisionId,
            snapshotJson, snapshotHash, options.nextStatus, nextRuntimeId, generation,
            unknownFromStatus ?? null, actorId, operationId
          ]
        );
        if (queryResult.rowCount !== 1) {
          fail("Object inventory row changed while applying a transition.", "MAPPING_OBJECT_INVENTORY_STORAGE_FAILED");
        }
      }

      const stateResult = await client.query(
        "SELECT * FROM samp_ai_mapping_server_objects " +
        "WHERE server_instance_id = $1 AND project_id = $2 AND object_id = $3",
        [scope.serverInstanceId, scope.projectId, objectId]
      );
      const stateRow = stateResult.rows[0] as InventoryRow | undefined;
      if (!stateRow) {
        fail("PostgreSQL did not return the updated object inventory row.", "MAPPING_OBJECT_INVENTORY_STORAGE_FAILED");
      }
      const state = mapInventoryRow(stateRow);
      await client.query(
        "INSERT INTO samp_ai_mapping_server_object_events (" +
          "event_id, server_instance_id, project_id, object_id, operation_id, operation_kind, " +
          "previous_status, next_status, payload_hash, revision_id, runtime_object_id, generation, " +
          "snapshot_data, snapshot_hash, actor_id, reason, approval_request_id, approval_id, approved_by" +
        ") VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10::uuid, $11, $12, $13::jsonb, $14, $15, $16, $17::uuid, $18::uuid, $19)",
        [
          randomUUID(), scope.serverInstanceId, scope.projectId, objectId, operationId,
          options.kind, previousRecord?.status ?? null, state.status, payloadHash,
          state.revisionId, state.runtimeObjectId ?? null, state.generation,
          snapshotJson, snapshotHash, actorId, reason, approvalRequestId ?? null, approvalId ?? null, approvedBy ?? null
        ]
      );
      return state;
    });
  }

  private async assertRevisionMatches(
    client: PostgresClientLike,
    scope: MappingTemplateScope,
    revisionId: string,
    snapshot: MappingServerObjectSnapshot
  ): Promise<void> {
    const result = await client.query(
      "SELECT content_data, content_hash FROM samp_ai_mapping_draft_revisions " +
      "WHERE server_instance_id = $1 AND project_id = $2 AND revision_id = $3::uuid",
      [scope.serverInstanceId, scope.projectId, revisionId]
    );
    const row = result.rows[0];
    if (!row) {
      fail("Mapping revision does not exist in this server/project scope.", "MAPPING_OBJECT_INVENTORY_REVISION_NOT_FOUND");
    }
    const content = parseJson(row.content_data);
    if (!isRecord(content)) {
      fail("Stored mapping revision content is malformed.", "MAPPING_OBJECT_INVENTORY_REVISION_INVALID");
    }
    const revisionHash = String(row.content_hash).trim().toLowerCase();
    if (!HASH.test(revisionHash) || sha256(canonicalJson(content)) !== revisionHash) {
      fail("Mapping revision content hash is invalid.", "MAPPING_OBJECT_INVENTORY_REVISION_HASH_MISMATCH");
    }
    const expected = {
      objectId: snapshot.objectId,
      modelId: snapshot.modelId,
      position: snapshot.position,
      rotation: snapshot.rotation,
      interiorId: snapshot.interiorId,
      virtualWorldId: snapshot.virtualWorldId
    };
    const actual = {
      objectId: content.objectId,
      modelId: content.modelId,
      position: content.position,
      rotation: content.rotation,
      interiorId: content.interiorId,
      virtualWorldId: content.virtualWorldId
    };
    if (canonicalJson(actual) !== canonicalJson(expected)) {
      fail("Object inventory snapshot must match the immutable mapping revision.", "MAPPING_OBJECT_INVENTORY_REVISION_MISMATCH");
    }
  }
}
