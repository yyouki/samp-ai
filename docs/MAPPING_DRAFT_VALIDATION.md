# Catalog-Backed Mapping Draft Validation

> Language: English | Bahasa Indonesia (id/MAPPING_DRAFT_VALIDATION.md) · Documentation index (INDEX.md)

## Purpose

`MappingDraftValidator` checks mapping content against a host-supplied object catalog and bounded geometry rules. The core does not bundle or invent GTA: San Andreas model IDs. The host owns catalog sourcing, provenance, licensing review, updates, and the decision about which models are allowed on each server.

## Catalog contract

Implement `MappingObjectCatalog.getModel(modelId)` or use `InMemoryMappingObjectCatalog` for tests and small host-managed sets. Each catalog entry includes:
- a model ID in the supported integer range 1–65535;
- a display name and stable category;
- a source name and license label;
- an optional HTTPS source URI and optional verification timestamp.

The in-memory catalog rejects duplicate model IDs and malformed provenance. A source URI is metadata only; SAMP.AI does not fetch or trust remote catalog data automatically. A production host should build its catalog from sources it is permitted to use and preserve source/license metadata.

## Validation rules

Default limits:
- up to 1,000 objects per draft batch;
- finite world coordinates within ±100,000;
- finite rotations up to 1,000,000 degrees in magnitude, normalized to 0–360;
- interior IDs from 0 to 255;
- non-negative 32-bit virtual-world IDs;
- duplicate-placement rejection for the same model and world scope when each coordinate is within 0.001 units.

The validator also checks safe project/draft/object identifiers, project-scope equality, a single draft ID per batch, unique object IDs, and catalog membership for every model. Object count, coordinate bound, and duplicate tolerance can be configured within hard limits.

## Preview-editor integration

Pass a validator in the `MappingPreviewEditOrchestrator` options:

```ts
import {
  InMemoryMappingObjectCatalog,
  MappingDraftValidator,
  MappingPreviewEditOrchestrator
} from "samp-ai";

const catalog = new InMemoryMappingObjectCatalog(hostCuratedEntries);
const draftValidator = new MappingDraftValidator(catalog, {
  maxObjectsPerDraft: 500,
  maxCoordinateMagnitude: 20_000
});

const editor = new MappingPreviewEditOrchestrator(
  queue,
  actions,
  schemas,
  permissions,
  revisions,
  approvals,
  { draftValidator }
);
```

When configured, the orchestrator validates the initial draft **before** queuing the player-preview edit action. It validates the returned editor transform again **before** creating an immutable revision or approval request. The approved-apply path validates the stored immutable revision again against the current catalog immediately before authorization and queueing. This catches a model removed from the host catalog after the reviewer approved the draft. A draft that fails validation is rejected without queueing a preview action, creating a revision/approval request, or enqueueing a global apply.

The validator also accepts a batch of `MappingDraftContent` values so hosts can validate a complete scene before calling an apply pipeline.

## Boundaries

- A host-supplied catalog is required when catalog-based model allowlisting is needed. If no validator is wired into the orchestrator, the existing JSON-schema and permission checks still run, but there is no catalog-membership check.
- The included in-memory catalog is for tests and small static host-managed sets; it is not a persistent catalog service.
- This does not provide an object catalog dataset, a native GTA world-object index, or catalog-administration authorization.
- Duplicate-placement detection is deliberately narrow: same model, same interior/virtual world, and positions within the configured tolerance. It is not a full collision or map-geometry engine.
