export type TextDrawEvidenceVerdict = "pass" | "fail" | "not-reviewed";
export type TextDrawEvidenceVisualStatus = "passed" | "pending" | "failed";

export interface TextDrawRuntimeEvidenceValidationResult {
  readonly valid: boolean;
  readonly errors: readonly string[];
  readonly visualStatus: TextDrawEvidenceVisualStatus;
  readonly checkedCases: number;
}

interface ProbeLogEvent {
  readonly event: string;
  readonly fields: Readonly<Record<string, string>>;
}

const ALIGNMENT_BY_NATIVE_VALUE: Readonly<Record<string, "left" | "center" | "right">> = Object.freeze({
  "1": "left",
  "2": "center",
  "3": "right"
});

const EXPECTED_CASES = Object.freeze([
  "global:left",
  "global:center",
  "global:right",
  "player:left",
  "player:center",
  "player:right"
]);

const CLEANUP_EVENT_BY_METHOD: Readonly<Record<string, string>> = Object.freeze({
  manual_stop: "stopped",
  auto_timeout: "auto_stopped",
  owner_disconnect: "owner_disconnected",
  filterscript_unload: "unloaded"
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSafeIntegerInRange(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= minimum &&
    value <= maximum;
}

function parseProbeEvents(serverLogText: string): ProbeLogEvent[] {
  const marker = "[SAMP.AI.TDPROBE]";
  const events: ProbeLogEvent[] = [];

  for (const line of serverLogText.split(/\r?\n/)) {
    const markerIndex = line.indexOf(marker);
    if (markerIndex < 0) continue;

    const payload = line.slice(markerIndex + marker.length).trim();
    const fields: Record<string, string> = {};
    for (const token of payload.split(/\s+/)) {
      const separator = token.indexOf("=");
      if (separator <= 0) continue;
      fields[token.slice(0, separator)] = token.slice(separator + 1);
    }

    if (fields.event) {
      events.push(Object.freeze({
        event: fields.event,
        fields: Object.freeze(fields)
      }));
    }
  }

  return events;
}

function parseIntegerField(
  fields: Readonly<Record<string, string>>,
  key: string
): number | undefined {
  const value = fields[key];
  if (value === undefined || !/^-?\d+$/.test(value)) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

function caseKey(scope: string, alignment: string): string {
  return scope + ":" + alignment;
}

/**
 * Validate one native TextDraw probe report against the server log emitted by that exact run.
 *
 * This verifies report shape, the six native create events, the three show requests,
 * the run identity, and cleanup evidence. It does not inspect screenshot pixels or
 * prove visual correctness; visualReview is an explicit human assessment.
 */
export function validateTextDrawRuntimeEvidence(
  value: unknown,
  serverLogText: string
): TextDrawRuntimeEvidenceValidationResult {
  const errors: string[] = [];

  if (!isRecord(value)) {
    return Object.freeze({
      valid: false,
      errors: Object.freeze(["Evidence report must be a JSON object."]),
      visualStatus: "pending",
      checkedCases: 0
    });
  }

  const probe = value.probe;
  const environment = value.environment;
  const artifacts = value.artifacts;
  const cases = value.cases;
  const cleanup = value.cleanup;

  if (
    value.schemaVersion !== 1 ||
    typeof value.capturedAt !== "string" ||
    Number.isNaN(Date.parse(value.capturedAt))
  ) {
    errors.push("Report schemaVersion must be 1 and capturedAt must be a valid date-time.");
  }

  if (!isRecord(probe)) {
    errors.push("Report probe metadata is missing.");
  }
  if (!isRecord(environment)) {
    errors.push("Report environment metadata is missing.");
  }
  if (!isRecord(artifacts)) {
    errors.push("Report artifacts are missing.");
  }
  if (!Array.isArray(cases)) {
    errors.push("Report cases must be an array.");
  }
  if (!isRecord(cleanup)) {
    errors.push("Report cleanup metadata is missing.");
  }

  if (errors.length > 0) {
    return Object.freeze({
      valid: false,
      errors: Object.freeze(errors),
      visualStatus: "pending",
      checkedCases: 0
    });
  }

  const probeRecord = probe as Record<string, unknown>;
  const environmentRecord = environment as Record<string, unknown>;
  const artifactsRecord = artifacts as Record<string, unknown>;
  const runId = probeRecord.runId;
  const ownerPlayerId = probeRecord.ownerPlayerId;
  const buildTarget = probeRecord.buildTarget;
  const sourceCommit = probeRecord.sourceCommit;
  const sourceSha256 = probeRecord.sourceSha256;
  const runtime = environmentRecord.runtime;

  if (
    typeof runId !== "string" ||
    !/^\d+-\d+$/.test(runId) ||
    !isSafeIntegerInRange(ownerPlayerId, 0, 65535) ||
    (buildTarget !== "samp-compat" && buildTarget !== "open.mp") ||
    typeof sourceCommit !== "string" ||
    !/^[a-f0-9]{40}$/.test(sourceCommit) ||
    typeof sourceSha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(sourceSha256)
  ) {
    errors.push("Probe metadata contains an invalid run ID, owner, build target, or source fingerprint.");
  }

  const hasBuildProvenance =
    Object.hasOwn(probeRecord, "compilerInputSha256") ||
    Object.hasOwn(probeRecord, "probeArtifactSha256") ||
    Object.hasOwn(artifactsRecord, "buildInfo") ||
    Object.hasOwn(artifactsRecord, "compilerInput") ||
    Object.hasOwn(artifactsRecord, "probeBinary");
  if (
    hasBuildProvenance &&
    (
      typeof probeRecord.compilerInputSha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(probeRecord.compilerInputSha256) ||
      typeof probeRecord.probeArtifactSha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(probeRecord.probeArtifactSha256)
    )
  ) {
    errors.push("Build provenance fingerprints must include compiler-input and final probe artifact SHA-256 values.");
  }

  if (
    (runtime !== "samp" && runtime !== "open.mp") ||
    (runtime === "samp" && buildTarget !== "samp-compat") ||
    (runtime === "open.mp" && buildTarget !== "open.mp")
  ) {
    errors.push("Runtime family does not match the probe build target.");
  }

  const screenshots = artifactsRecord.screenshots;
  const screenshotIds = new Set<string>();
  if (!Array.isArray(screenshots) || screenshots.length < 1) {
    errors.push("At least one screenshot artifact is required.");
  } else {
    for (const screenshot of screenshots) {
      if (
        !isRecord(screenshot) ||
        typeof screenshot.id !== "string" ||
        !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(screenshot.id) ||
        typeof screenshot.path !== "string" ||
        typeof screenshot.sha256 !== "string" ||
        !/^[a-f0-9]{64}$/.test(screenshot.sha256)
      ) {
        errors.push("Screenshot metadata must contain a unique ID, relative path, and lowercase SHA-256.");
        continue;
      }
      if (screenshotIds.has(screenshot.id)) {
        errors.push("Duplicate screenshot ID: " + screenshot.id + ".");
      }
      screenshotIds.add(screenshot.id);
    }
  }

  const serverLogArtifact = artifactsRecord.serverLog;
  if (
    !isRecord(serverLogArtifact) ||
    typeof serverLogArtifact.path !== "string" ||
    typeof serverLogArtifact.sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(serverLogArtifact.sha256)
  ) {
    errors.push("Server log artifact must contain a relative path and lowercase SHA-256.");
  }

  const buildInfoArtifact = artifactsRecord.buildInfo;
  const compilerInputArtifact = artifactsRecord.compilerInput;
  const probeBinaryArtifact = artifactsRecord.probeBinary;
  if (
    hasBuildProvenance &&
    (
      !isRecord(buildInfoArtifact) ||
      typeof buildInfoArtifact.path !== "string" ||
      typeof buildInfoArtifact.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(buildInfoArtifact.sha256) ||
      !isRecord(compilerInputArtifact) ||
      typeof compilerInputArtifact.path !== "string" ||
      typeof compilerInputArtifact.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(compilerInputArtifact.sha256) ||
      !isRecord(probeBinaryArtifact) ||
      typeof probeBinaryArtifact.path !== "string" ||
      typeof probeBinaryArtifact.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(probeBinaryArtifact.sha256)
    )
  ) {
    errors.push("Build provenance, compiler input, and probe binary artifacts must contain relative paths and lowercase SHA-256 values.");
  }

  const caseKeys = new Set<string>();
  const handles = new Set<string>();
  const visualVerdicts: string[] = [];

  if (Array.isArray(cases)) {
    if (cases.length !== 6) errors.push("Exactly six probe cases are required: global/player × left/center/right.");

    for (const [index, candidate] of cases.entries()) {
      if (!isRecord(candidate)) {
        errors.push("Case " + index + " must be an object.");
        continue;
      }

      const scope = candidate.scope;
      const alignment = candidate.alignment;
      const key = caseKey(String(scope), String(alignment));
      if (
        (scope !== "global" && scope !== "player") ||
        (alignment !== "left" && alignment !== "center" && alignment !== "right")
      ) {
        errors.push("Case " + index + " has an invalid scope or alignment.");
        continue;
      }

      if (candidate.caseId !== scope + "-" + alignment) {
        errors.push("Case ID must match its scope and alignment: " + scope + "-" + alignment + ".");
      }
      if (caseKeys.has(key)) errors.push("Duplicate probe case: " + key + ".");
      caseKeys.add(key);

      if (!isRecord(candidate.native)) {
        errors.push("Case " + key + " is missing native arguments.");
      } else {
        const native = candidate.native;
        if (
          !isSafeIntegerInRange(native.createX, 0, 640) ||
          !isSafeIntegerInRange(native.createY, 0, 480) ||
          !isSafeIntegerInRange(native.textSizeX, 0, 640) ||
          !isSafeIntegerInRange(native.textSizeY, 0, 480) ||
          !isSafeIntegerInRange(native.handle, 0, 65535)
        ) {
          errors.push("Case " + key + " has invalid native coordinates or handle.");
        } else {
          const handleKey = String(scope) + ":" + String(native.handle);
          if (handles.has(handleKey)) errors.push("Duplicate native handle in " + scope + " scope: " + native.handle + ".");
          handles.add(handleKey);
        }
      }

      if (typeof candidate.screenshotId !== "string" || !screenshotIds.has(candidate.screenshotId)) {
        errors.push("Case " + key + " references an unknown screenshot ID.");
      }

      if (!isRecord(candidate.visualReview)) {
        errors.push("Case " + key + " is missing visual review results.");
      } else {
        for (const field of ["textVisible", "alignment", "box", "clipping"] as const) {
          const verdict = candidate.visualReview[field];
          if (verdict !== "pass" && verdict !== "fail" && verdict !== "not-reviewed") {
            errors.push("Case " + key + " has an invalid visual verdict for " + field + ".");
          } else {
            visualVerdicts.push(verdict);
          }
        }
      }
    }
  }

  for (const expected of EXPECTED_CASES) {
    if (!caseKeys.has(expected)) errors.push("Missing required probe case: " + expected + ".");
  }

  if (!isRecord(cleanup)) {
    errors.push("Cleanup evidence is malformed.");
  } else {
    const method = cleanup.method;
    if (
      typeof method !== "string" ||
      !Object.hasOwn(CLEANUP_EVENT_BY_METHOD, method) ||
      cleanup.confirmed !== true ||
      cleanup.remainingGlobalHandles !== 0 ||
      cleanup.remainingPlayerHandles !== 0
    ) {
      errors.push("Cleanup must be confirmed with zero remaining global and player handles.");
    }
  }

  const allEvents = parseProbeEvents(serverLogText);
  const matchingRunEvents = allEvents.filter((event) => event.fields.run_id === runId);

  const wrongIdentityEvents = matchingRunEvents.filter((event) =>
    event.fields.target !== buildTarget ||
    parseIntegerField(event.fields, "owner") !== ownerPlayerId
  );
  if (wrongIdentityEvents.length > 0) {
    errors.push("One or more probe log events do not match the report's target and owner.");
  }

  const startEvents = matchingRunEvents.filter((event) => event.event === "started");
  if (
    startEvents.length !== 1 ||
    startEvents[0]?.fields.global_count !== "3" ||
    startEvents[0]?.fields.player_count !== "3"
  ) {
    errors.push("Server log must contain exactly one matching started event for three global and three player TextDraws.");
  }

  const createdEvents = matchingRunEvents.filter((event) => event.event === "created");
  const createdByCase = new Map<string, ProbeLogEvent>();
  for (const event of createdEvents) {
    const scope = event.fields.scope;
    const alignment = ALIGNMENT_BY_NATIVE_VALUE[event.fields.alignment ?? ""];
    if ((scope !== "global" && scope !== "player") || !alignment) {
      errors.push("Server log contains a created event with invalid scope or alignment.");
      continue;
    }

    const key = caseKey(scope, alignment);
    if (createdByCase.has(key)) errors.push("Server log contains duplicate created events for " + key + ".");
    createdByCase.set(key, event);
  }

  if (createdEvents.length !== 6 || createdByCase.size !== 6) {
    errors.push("Server log must contain exactly six unique successful create events.");
  }

  if (Array.isArray(cases)) {
    for (const candidate of cases) {
      if (!isRecord(candidate) || !isRecord(candidate.native)) continue;
      if (
        (candidate.scope !== "global" && candidate.scope !== "player") ||
        (candidate.alignment !== "left" && candidate.alignment !== "center" && candidate.alignment !== "right")
      ) continue;

      const key = caseKey(candidate.scope, candidate.alignment);
      const event = createdByCase.get(key);
      if (!event) {
        errors.push("Server log is missing the created event for " + key + ".");
        continue;
      }

      const native = candidate.native;
      const fields = event.fields;
      const loggedCoordinates = [
        parseIntegerField(fields, "create_x"),
        parseIntegerField(fields, "create_y"),
        parseIntegerField(fields, "text_size_x"),
        parseIntegerField(fields, "text_size_y"),
        parseIntegerField(fields, "handle")
      ];
      const reportedCoordinates = [
        native.createX,
        native.createY,
        native.textSizeX,
        native.textSizeY,
        native.handle
      ];
      if (loggedCoordinates.some((value, index) => value !== reportedCoordinates[index])) {
        errors.push("Reported native arguments or handle do not match the server log for " + key + ".");
      }
    }
  }

  const showEvents = matchingRunEvents.filter((event) => event.event === "show_requested");
  const shownAlignments = new Set<string>();
  if (showEvents.length !== 3) {
    errors.push("Server log must contain exactly three show-request events, one per alignment.");
  }
  for (const event of showEvents) {
    const alignment = ALIGNMENT_BY_NATIVE_VALUE[event.fields.alignment ?? ""];
    if (!alignment || shownAlignments.has(alignment)) {
      errors.push("Server log contains an invalid or duplicate show-request alignment.");
      continue;
    }
    shownAlignments.add(alignment);

    const globalCase = createdByCase.get(caseKey("global", alignment));
    const playerCase = createdByCase.get(caseKey("player", alignment));
    const globalHandle = parseIntegerField(event.fields, "global_handle");
    const playerHandle = parseIntegerField(event.fields, "player_handle");
    if (
      globalHandle === undefined ||
      playerHandle === undefined ||
      globalHandle !== parseIntegerField(globalCase?.fields ?? {}, "handle") ||
      playerHandle !== parseIntegerField(playerCase?.fields ?? {}, "handle")
    ) {
      errors.push("Show request does not reference the matching global/player handles for " + alignment + ".");
    }
  }

  const cleanupRecord = isRecord(value.cleanup) ? value.cleanup : undefined;
  const cleanupEventName = typeof cleanupRecord?.method === "string"
    ? CLEANUP_EVENT_BY_METHOD[cleanupRecord.method]
    : undefined;
  const cleanupEvents = matchingRunEvents.filter((event) =>
    event.event === "stopped" ||
    event.event === "auto_stopped" ||
    event.event === "owner_disconnected" ||
    event.event === "unloaded"
  );
  if (cleanupEvents.length !== 1 || cleanupEvents[0]?.event !== cleanupEventName) {
    errors.push("Server log cleanup event does not match the report's cleanup method.");
  }

  if (matchingRunEvents.some((event) => event.event === "aborted" || event.event === "create_failed")) {
    errors.push("Server log records a failed or partial probe creation; it cannot be reported as a complete run.");
  }

  const visualStatus: TextDrawEvidenceVisualStatus =
    visualVerdicts.includes("fail")
      ? "failed"
      : visualVerdicts.length !== 24 || visualVerdicts.includes("not-reviewed")
        ? "pending"
        : "passed";

  return Object.freeze({
    valid: errors.length === 0,
    errors: Object.freeze(errors),
    visualStatus,
    checkedCases: caseKeys.size
  });
}
