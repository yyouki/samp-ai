# Mapping Object Groups and Reusable Templates

> Language: English | Bahasa Indonesia (id/MAPPING_OBJECT_GROUP_TEMPLATES.md) · Documentation index (INDEX.md)

## Purpose

A mapping object-group template is a declarative, versioned collection of model IDs and anchor-relative transforms. It lets a server owner reuse a scene layout at another anchor without copying raw coordinates by hand.

Templates contain data only. They cannot include scripts, executable expressions, callbacks, or arbitrary adapter actions.

## Template shape

Each template includes:
- a stable template ID, name, and semantic version;
- a source name and license label, plus an optional HTTPS reference URI;
- between 1 and 1,000 object entries;
- a unique key for each entry, a model ID, a local position offset, and an optional rotation offset.

The host owns template storage and review. `InMemoryMappingTemplateCatalog` is included for tests and small host-managed catalogs. A production host can implement `MappingTemplateCatalog` using its preferred persistent store.

## Expansion

`MappingTemplateExpansionService` takes a template ID, server/project scope, a new draft ID, an object ID prefix, and a trusted anchor. It converts local offsets into world placements through the existing anchor-relative layout planner, generates deterministic object IDs from the prefix and entry keys, then passes the complete draft batch through `MappingDraftValidator`.

The validator checks every expanded model against the host-supplied object catalog and applies the same coordinate, world-scope, count, and duplicate-placement rules used by the preview-editor workflow. The result includes template ID/version/source metadata and the expanded draft objects.

```ts
import {
  InMemoryMappingObjectCatalog,
  InMemoryMappingTemplateCatalog,
  MappingDraftValidator,
  MappingTemplateExpansionService
} from "samp-ai";

const templates = new InMemoryMappingTemplateCatalog(hostReviewedTemplates);
const models = new InMemoryMappingObjectCatalog(hostCuratedModels);
const expander = new MappingTemplateExpansionService(
  templates,
  new MappingDraftValidator(models)
);

const result = await expander.expand("hospital-entry", {
  serverInstanceId: "roleplay-server",
  projectId: "hospital",
  draftId: "hospital-entry-draft-02",
  objectIdPrefix: "hospital-entry-east",
  anchor: trustedEditorAnchor
});
```

The expansion service does not apply or publish objects. Its output is a validated draft batch for the existing revision, preview, approval, and apply workflow.

## Boundaries

- Template source metadata records provenance but does not prove a license grants a particular use. The host must review rights before enabling a template.
- The in-memory catalog is for tests/small host-managed sets. Use [PostgreSQL Mapping Template Catalog](POSTGRESQL_MAPPING_TEMPLATES.md) for shared persistent revisions and publication.
- Model IDs must exist in the host-curated object catalog; a template cannot authorize an unknown model.
- Template expansion does not provide collision detection beyond the draft validator's duplicate-placement checks.
