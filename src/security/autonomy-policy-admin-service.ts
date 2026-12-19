import { SampAiError } from "../core/errors.js";
import type { TrustedRequestPrincipal } from "./execution-context-factory.js";
import type { AutonomyMode } from "../shared/contracts.js";
import type {
  AutonomyPolicyStore,
  StoredAutonomyPolicy
} from "./postgres-autonomy-policy.js";

const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const TOOL_ID_PATTERN = /^[a-z][a-z0-9]*(\.[a-z][a-z0-9_-]*)+$/;
const AUTONOMY_MODES = new Set<AutonomyMode>([
  "observe", "suggest", "draft_only", "apply_with_approval", "restricted_automation"
]);

export interface AutonomyPolicyAdministrationAuthorizer {
  assertCanManage(
    principal: TrustedRequestPrincipal,
    serverInstanceId: string,
    projectId?: string
  ): Promise<void>;
}

function fail(message: string, code: string): never {
  throw new SampAiError(message, code);
}

function isSafeActorId(value: unknown): value is string {
  return typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= 128 &&
    !Array.from(value).some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    });
}

function validatePolicy(
  mode: AutonomyMode,
  toolIds: readonly string[],
  reason: string
): void {
  if (!AUTONOMY_MODES.has(mode) || !Array.isArray(toolIds) || toolIds.length > 200) {
    fail("Autonomy policy configuration is invalid.", "AUTONOMY_POLICY_INPUT_INVALID");
  }
  if (toolIds.some((toolId) => typeof toolId !== "string" || !TOOL_ID_PATTERN.test(toolId))) {
    fail("Autonomy policy contains an invalid tool ID.", "AUTONOMY_POLICY_INPUT_INVALID");
  }
  if (new Set(toolIds).size !== toolIds.length) {
    fail("Autonomy policy cannot contain duplicate tool IDs.", "AUTONOMY_POLICY_INPUT_INVALID");
  }
  if (mode !== "restricted_automation" && toolIds.length > 0) {
    fail("Only restricted_automation mode may have an automatic tool allowlist.", "AUTONOMY_POLICY_INPUT_INVALID");
  }
  if (
    typeof reason !== "string" ||
    reason.trim().length === 0 ||
    reason.length > 2048 ||
    Array.from(reason).some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  ) {
    fail("Autonomy policy change reason must contain 1-2048 characters.", "AUTONOMY_POLICY_INPUT_INVALID");
  }
}

/** Host-authorized configuration path for server and project autonomy policies. */
export class TrustedAutonomyPolicyAdministrationService {
  constructor(
    private readonly store: AutonomyPolicyStore,
    private readonly authorizer: AutonomyPolicyAdministrationAuthorizer
  ) {}

  async setPolicy(
    principal: TrustedRequestPrincipal,
    input: {
      readonly serverInstanceId: string;
      readonly projectId?: string;
      readonly mode: AutonomyMode;
      readonly autoAllowedToolIds: readonly string[];
      readonly reason: string;
    }
  ): Promise<StoredAutonomyPolicy> {
    if (
      !principal ||
      !isSafeActorId(principal.subject) ||
      typeof input.serverInstanceId !== "string" ||
      !IDENTIFIER_PATTERN.test(input.serverInstanceId) ||
      (input.projectId !== undefined &&
        (typeof input.projectId !== "string" || !IDENTIFIER_PATTERN.test(input.projectId)))
    ) {
      fail("Authenticated principal and valid autonomy policy scope are required.", "AUTONOMY_POLICY_IDENTITY_INVALID");
    }
    validatePolicy(input.mode, input.autoAllowedToolIds, input.reason);
    await this.authorizer.assertCanManage(principal, input.serverInstanceId, input.projectId);
    return this.store.setPolicy({
      ...input,
      updatedBy: principal.subject
    });
  }
}
