# PostgreSQL Mapping Template Catalog

> Language: English | Bahasa Indonesia (id/POSTGRESQL_MAPPING_TEMPLATES.md) · Documentation index (INDEX.md)

## Scope

`PostgresMappingTemplateStore` persists versioned object-group templates by exact server/project scope. It implements both the template revision store and the runtime `MappingTemplateCatalog` consumed by `MappingTemplateExpansionService`.

Apply migrations in order through `0011_mapping_object_group_templates.sql`.

## Revision lifecycle

- Create a revision with a semantic version, source request ID, authenticated creator, change reason, and optional parent revision.
- Template content is normalized with the same validation used by `InMemoryMappingTemplateCatalog`, serialized as canonical JSON, and stored with a SHA-256 content hash.
- A template key is unique within a server/project. Each version and source request ID is unique within that template.
- Replaying the same source request with identical content/version/author/parent is idempotent. Reusing it with different content or ancestry is rejected.
- Revisions are immutable snapshots. A later edit creates a new version and can point to its parent revision.
- Creating a revision does **not** make it available to runtime expansion.

Publishing changes the template's current published-revision pointer in a transaction and appends an audit event. Publishing the already-current revision is idempotent. Deprecation clears the published pointer and marks the template unavailable to runtime lookup; all revisions and lifecycle events remain available to administrators. A later revision can be explicitly published again.

## Host authorization

Use `TrustedMappingTemplateAdministrationService` for every administrative operation. It derives `createdBy` / `changedBy` from a host-authenticated `TrustedRequestPrincipal` and requires the exact scoped permission `mapping.template.manage`.

```ts
import {
  MappingDraftValidator,
  MappingTemplateExpansionService,
  PostgresActorPermissionResolver,
  PostgresMappingTemplateStore,
  ScopedMappingTemplatePermissionAuthorizer,
  TrustedMappingTemplateAdministrationService
} from "samp-ai";

const store = new PostgresMappingTemplateStore(pool);
const actorPermissions = new PostgresActorPermissionResolver(pool);
const authorizer = new ScopedMappingTemplatePermissionAuthorizer(actorPermissions);
const templateAdmin = new TrustedMappingTemplateAdministrationService(store, authorizer);

const scope = {
  serverInstanceId: "roleplay-server",
  projectId: "hospital"
};

const revision = await templateAdmin.createRevision(principal, {
  ...scope,
  template: hostReviewedTemplate,
  sourceRequestId: "hospital-entry-template-request-01",
  reason: "Initial reviewed template."
});

await templateAdmin.publishRevision(
  principal,
  scope,
  revision.templateId,
  revision.revisionId,
  "Reviewed and approved for this project."
);

const expander = new MappingTemplateExpansionService(
  store,
  new MappingDraftValidator(hostCuratedModelCatalog)
);
const expanded = await expander.expand("hospital-entry", {
  ...scope,
  draftId: "hospital-entry-draft-02",
  objectIdPrefix: "hospital-entry-east",
  anchor: trustedEditorAnchor
});
```

The runtime catalog requires an exact server/project scope and returns only the currently published, non-deprecated version. Draft revisions are not visible to expansion. Deprecating a template prevents new expansions without deleting its history.

## Audit and database privileges

Migration 0011 creates:
- `samp_ai_mapping_templates`: scoped template identity;
- `samp_ai_mapping_template_revisions`: immutable JSONB snapshots, content hashes, version and parent lineage;
- `samp_ai_mapping_template_state`: current published revision and deprecation status;
- `samp_ai_mapping_template_events`: append-only revision-created, published, and deprecated events.

The application role should be restricted so revision/event content cannot be silently rewritten:

```sql
REVOKE UPDATE, DELETE, TRUNCATE
ON samp_ai_mapping_template_revisions, samp_ai_mapping_template_events
FROM samp_ai_app;
GRANT SELECT, INSERT
ON samp_ai_mapping_template_revisions, samp_ai_mapping_template_events
TO samp_ai_app;
```

The application still needs the minimum INSERT/SELECT privileges on the template series and INSERT/SELECT/UPDATE privileges on the state pointer table. Adapt role names and privileges to the deployment's migration owner.

## Boundaries

- No GTA model catalogue or template dataset is bundled. Template model IDs still pass through the host-curated `MappingDraftValidator` when expanded.
- This module does not add a public HTTP endpoint, production identity provider, UI, or automatic licensing review.
- The storage service requires the same PostgreSQL database for all hosts that share a template namespace.
