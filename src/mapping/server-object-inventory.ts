import type { MappingTemplateScope } from "./object-group-templates.js";

export type MappingServerObjectStatus =
  | "create_pending"
  | "active"
  | "destroy_pending"
  | "destroyed"
  | "restore_pending"
  | "outcome_unknown"
  | "not_created";

export type MappingServerObjectOperationKind =
  | "create_requested"
  | "created"
  | "create_not_applied"
  | "destroy_requested"
  | "destroyed"
  | "restore_requested"
  | "restored"
  | "outcome_unknown"
  | "reconciled";

export interface MappingServerObjectSnapshot {
  readonly objectId: string;
  readonly modelId: number;
  readonly position: {
    readonly x: number;
    readonly y: number;
    readonly z: number;
  };
  readonly rotation: {
    readonly x: number;
    readonly y: number;
    readonly z: number;
  };
  readonly interiorId: number;
  readonly virtualWorldId: number;
}

export interface MappingServerObjectOperationInput extends MappingTemplateScope {
  readonly objectId: string;
  /** Stable operation ID reused only for a replay of the same exact operation. */
  readonly operationId: string;
  readonly actorId: string;
  readonly reason: string;
}

export interface RequestMappingServerObjectCreateInput
extends MappingServerObjectOperationInput {
  readonly revisionId: string;
  readonly snapshot: MappingServerObjectSnapshot;
}

export interface RecordMappingServerObjectRuntimeResultInput
extends MappingServerObjectOperationInput {
  readonly runtimeObjectId: number;
}

export interface MarkMappingServerObjectOutcomeUnknownInput
extends MappingServerObjectOperationInput {
  readonly reason: string;
}

export type MappingServerObjectReconciliationStatus = "active" | "destroyed" | "not_created";

export interface ReconcileMappingServerObjectInput
extends MappingServerObjectOperationInput {
  readonly resolvedStatus: MappingServerObjectReconciliationStatus;
  readonly runtimeObjectId?: number;
}

export interface MappingServerObjectInventoryRecord extends MappingTemplateScope {
  readonly objectId: string;
  readonly revisionId: string;
  readonly snapshot: MappingServerObjectSnapshot;
  readonly status: MappingServerObjectStatus;
  readonly runtimeObjectId?: number;
  readonly generation: number;
  readonly unknownFromStatus?: Exclude<MappingServerObjectStatus, "outcome_unknown">;
  readonly createdBy: string;
  readonly createdAt: string;
  readonly updatedBy: string;
  readonly updatedAt: string;
  readonly lastOperationId: string;
}

export interface MappingServerObjectInventoryEvent extends MappingTemplateScope {
  readonly eventId: string;
  readonly objectId: string;
  readonly operationId: string;
  readonly operationKind: MappingServerObjectOperationKind;
  readonly previousStatus?: MappingServerObjectStatus;
  readonly nextStatus: MappingServerObjectStatus;
  readonly payloadHash: string;
  readonly snapshot: MappingServerObjectSnapshot;
  readonly revisionId: string;
  readonly runtimeObjectId?: number;
  readonly generation: number;
  readonly actorId: string;
  readonly reason: string;
  readonly occurredAt: string;
}

export interface MappingServerObjectInventoryPort {
  requestCreate(
    input: RequestMappingServerObjectCreateInput
  ): Promise<MappingServerObjectInventoryRecord>;
  recordCreated(
    input: MappingServerObjectRuntimeResultInput
  ): Promise<MappingServerObjectInventoryRecord>;
  recordCreateNotApplied(
    input: MappingServerObjectOperationInput
  ): Promise<MappingServerObjectInventoryRecord>;
  requestDestroy(
    input: MappingServerObjectOperationInput
  ): Promise<MappingServerObjectInventoryRecord>;
  recordDestroyed(
    input: MappingServerObjectOperationInput
  ): Promise<MappingServerObjectInventoryRecord>;
  requestRestore(
    input: MappingServerObjectOperationInput
  ): Promise<MappingServerObjectInventoryRecord>;
  recordRestored(
    input: MappingServerObjectRuntimeResultInput
  ): Promise<MappingServerObjectInventoryRecord>;
  markOutcomeUnknown(
    input: MarkMappingServerObjectOutcomeUnknownInput
  ): Promise<MappingServerObjectInventoryRecord>;
  reconcileUnknown(
    input: ReconcileMappingServerObjectInput
  ): Promise<MappingServerObjectInventoryRecord>;
  getObject(
    scope: MappingTemplateScope,
    objectId: string
  ): Promise<MappingServerObjectInventoryRecord | undefined>;
  listObjects(
    scope: MappingTemplateScope,
    status?: MappingServerObjectStatus,
    limit?: number
  ): Promise<readonly MappingServerObjectInventoryRecord[]>;
  listEvents(
    scope: MappingTemplateScope,
    objectId: string,
    limit?: number
  ): Promise<readonly MappingServerObjectInventoryEvent[]>;
}

// Alias shared by confirmed create/restore results.
export type MappingServerObjectRuntimeResultInput = RecordMappingServerObjectRuntimeResultInput;
