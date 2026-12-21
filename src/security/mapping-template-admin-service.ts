import { SampAiError } from "../core/errors.js";
import type {
  ActorPermissionResolver,
  TrustedRequestPrincipal
} from "./execution-context-factory.js";
import type {
  CreateMappingTemplateRevisionInput,
  MappingTemplateRevisionStore,
  StoredMappingTemplateRevision
} from "../mapping/postgres-object-group-templates.js";
import type {
  MappingTemplateLifecycleEvent,
  MappingTemplateScope
} from "../mapping/object-group-templates.js";

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ADMIN_PERMISSION = "mapping.template.manage";

export interface MappingTemplateAdministrationAuthorizer {
  assertCanManage(
    principal: TrustedRequestPrincipal,
    scope: MappingTemplateScope
  ): Promise<void>;
}

function fail(message: string, code: string): never {
  throw new SampAiError(message, code);
}

function assertPrincipal(principal: TrustedRequestPrincipal): string {
  if (
    !principal ||
    typeof principal.subject !== "string" ||
    !IDENTIFIER.test(principal.subject)
  ) {
    fail("An authenticated host principal is required.", "MAPPING_TEMPLATE_ADMIN_IDENTITY_INVALID");
  }
  return principal.subject;
}

function assertScope(value: MappingTemplateScope): MappingTemplateScope {
  if (
    !value ||
    typeof value.serverInstanceId !== "string" ||
    !IDENTIFIER.test(value.serverInstanceId) ||
    typeof value.projectId !== "string" ||
    !IDENTIFIER.test(value.projectId)
  ) {
    fail("Template administration requires a valid server/project scope.", "MAPPING_TEMPLATE_ADMIN_SCOPE_INVALID");
  }
  return Object.freeze({
    serverInstanceId: value.serverInstanceId,
    projectId: value.projectId
  });
}

function assertTemplateId(value: string): string {
  if (typeof value !== "string" || !IDENTIFIER.test(value)) {
    fail("templateId must be a safe identifier.", "MAPPING_TEMPLATE_ADMIN_INPUT_INVALID");
  }
  return value;
}

function assertRevisionId(value: string): string {
  if (typeof value !== "string" || !UUID.test(value)) {
    fail("revisionId must be a UUID.", "MAPPING_TEMPLATE_ADMIN_INPUT_INVALID");
  }
  return value;
}

function assertReason(value: string): string {
  if (
    typeof value !== "string" ||
    value.trim().length === 0 ||
    value.length > 2048 ||
    /[\u0000-\u001f\u007f]/.test(value)
  ) {
    fail("A non-empty change reason of at most 2048 characters is required.", "MAPPING_TEMPLATE_ADMIN_INPUT_INVALID");
  }
  return value;
}

/** Resolves the authenticated actor's exact server/project permission grant. */
export class ScopedMappingTemplatePermissionAuthorizer
implements MappingTemplateAdministrationAuthorizer {
  constructor(
    private readonly actors: ActorPermissionResolver,
    private readonly permission = ADMIN_PERMISSION
  ) {
    if (!/^[a-z][a-z0-9]*(\.[a-z][a-z0-9_-]*)+$/.test(permission)) {
      throw new Error("Mapping template administration permission is invalid.");
    }
  }

  async assertCanManage(
    principal: TrustedRequestPrincipal,
    scopeInput: MappingTemplateScope
  ): Promise<void> {
    const scope = assertScope(scopeInput);
    const actor = await this.actors.resolve(principal.subject, scope.serverInstanceId, scope.projectId);
    if (actor.id !== principal.subject) {
      fail(
        "Template permission resolver returned a different actor identity.",
        "MAPPING_TEMPLATE_ADMIN_IDENTITY_MISMATCH"
      );
    }
    if (!actor.permissions.includes(this.permission)) {
      fail(
        "The authenticated actor cannot manage templates in this server/project scope.",
        "MAPPING_TEMPLATE_ADMIN_DENIED"
      );
    }
  }
}

/**
 * Host-side boundary for creating template revisions and publishing/deprecating them.
 * Never expose the underlying PostgreSQL store directly to an untrusted client.
 */
export class TrustedMappingTemplateAdministrationService {
  constructor(
    private readonly store: MappingTemplateRevisionStore,
    private readonly authorizer: MappingTemplateAdministrationAuthorizer
  ) {}

  async createRevision(
    principal: TrustedRequestPrincipal,
    input: Omit<CreateMappingTemplateRevisionInput, "createdBy">
  ): Promise<StoredMappingTemplateRevision> {
    const createdBy = assertPrincipal(principal);
    const scope = assertScope(input);
    await this.authorizer.assertCanManage(principal, scope);
    return this.store.createRevision({ ...input, ...scope, createdBy });
  }

  async publishRevision(
    principal: TrustedRequestPrincipal,
    scopeInput: MappingTemplateScope,
    templateIdInput: string,
    revisionIdInput: string,
    reasonInput: string
  ): Promise<StoredMappingTemplateRevision> {
    const changedBy = assertPrincipal(principal);
    const scope = assertScope(scopeInput);
    const templateId = assertTemplateId(templateIdInput);
    const revisionId = assertRevisionId(revisionIdInput);
    const reason = assertReason(reasonInput);
    await this.authorizer.assertCanManage(principal, scope);
    return this.store.publishRevision(scope, templateId, revisionId, changedBy, reason);
  }

  async deprecateTemplate(
    principal: TrustedRequestPrincipal,
    scopeInput: MappingTemplateScope,
    templateIdInput: string,
    reasonInput: string
  ): Promise<void> {
    const changedBy = assertPrincipal(principal);
    const scope = assertScope(scopeInput);
    const templateId = assertTemplateId(templateIdInput);
    const reason = assertReason(reasonInput);
    await this.authorizer.assertCanManage(principal, scope);
    await this.store.deprecateTemplate(scope, templateId, changedBy, reason);
  }

  async listRevisions(
    principal: TrustedRequestPrincipal,
    scopeInput: MappingTemplateScope,
    templateIdInput: string,
    limit = 50
  ): Promise<readonly StoredMappingTemplateRevision[]> {
    assertPrincipal(principal);
    const scope = assertScope(scopeInput);
    const templateId = assertTemplateId(templateIdInput);
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
      fail("Template revision list limit must be between 1 and 200.", "MAPPING_TEMPLATE_ADMIN_INPUT_INVALID");
    }
    await this.authorizer.assertCanManage(principal, scope);
    return this.store.listRevisions(scope, templateId, limit);
  }

  async listEvents(
    principal: TrustedRequestPrincipal,
    scopeInput: MappingTemplateScope,
    templateIdInput: string,
    limit = 50
  ): Promise<readonly MappingTemplateLifecycleEvent[]> {
    assertPrincipal(principal);
    const scope = assertScope(scopeInput);
    const templateId = assertTemplateId(templateIdInput);
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
      fail("Template event list limit must be between 1 and 200.", "MAPPING_TEMPLATE_ADMIN_INPUT_INVALID");
    }
    await this.authorizer.assertCanManage(principal, scope);
    return this.store.listEvents(scope, templateId, limit);
  }
}
