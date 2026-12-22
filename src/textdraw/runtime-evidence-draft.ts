import { parseTextDrawPawnBuildInfo } from "./build-provenance.js";

export type TextDrawEvidenceRuntime = "samp" | "open.mp";
export type TextDrawEvidenceClientPlatform = "windows" | "android" | "linux" | "other";
export type TextDrawEvidenceScope = "global" | "player";
export type TextDrawEvidenceAlignment = "left" | "center" | "right";

export interface TextDrawEvidenceDraftMetadata {
  readonly runtime: TextDrawEvidenceRuntime;
  readonly runtimeVersion: string;
  readonly serverBuild: string;
  readonly clientVersion: string;
  readonly clientPlatform: TextDrawEvidenceClientPlatform;
}

export interface TextDrawEvidenceDraftFile {
  readonly id?: string;
  readonly path: string;
  readonly sha256: string;
}

export interface TextDrawEvidenceDraftInput {
  readonly runId: string;
  readonly serverLogText: string;
  readonly serverLog: TextDrawEvidenceDraftFile;
  readonly buildInfo: TextDrawEvidenceDraftFile;
  readonly buildInfoText: string;
  readonly compilerInput: TextDrawEvidenceDraftFile;
  readonly probeBinary: TextDrawEvidenceDraftFile;
  readonly screenshots: readonly TextDrawEvidenceDraftFile[];
  readonly metadata: TextDrawEvidenceDraftMetadata;
  readonly capturedAt?: string;
  readonly caseScreenshotIds?: Readonly<Record<string, string>>;
}

interface ProbeLogEvent {
  readonly event: string;
  readonly fields: Readonly<Record<string, string>>;
}

interface NativeProbeCase {
  readonly scope: TextDrawEvidenceScope;
  readonly alignment: TextDrawEvidenceAlignment;
  readonly createX: number;
  readonly createY: number;
  readonly textSizeX: number;
  readonly textSizeY: number;
  readonly handle: number;
}

const LOG_MARKER = "[SAMP.AI.TDPROBE]";
const ALIGNMENT_BY_NATIVE_VALUE: Readonly<Record<string, TextDrawEvidenceAlignment>> = Object.freeze({
  "1": "left",
  "2": "center",
  "3": "right"
});
const NATIVE_VALUE_BY_ALIGNMENT: Readonly<Record<TextDrawEvidenceAlignment, number>> = Object.freeze({
  left: 1,
  center: 2,
  right: 3
});
const EXPECTED_CASES: readonly string[] = Object.freeze([
  "global:left",
  "global:center",
  "global:right",
  "player:left",
  "player:center",
  "player:right"
]);
const CLEANUP_METHOD_BY_EVENT: Readonly<Record<string, string>> = Object.freeze({
  stopped: "manual_stop",
  auto_stopped: "auto_timeout",
  owner_disconnected: "owner_disconnect",
  unloaded: "filterscript_unload"
});
const BUILD_TARGET_BY_RUNTIME: Readonly<Record<TextDrawEvidenceRuntime, string>> = Object.freeze({
  samp: "samp-compat",
  "open.mp": "open.mp"
});

function parseProbeEvents(serverLogText: string): ProbeLogEvent[] {
  const events: ProbeLogEvent[] = [];

  for (const line of serverLogText.split(/\r?\n/)) {
    const markerIndex = line.indexOf(LOG_MARKER);
    if (markerIndex < 0) continue;

    const payload = line.slice(markerIndex + LOG_MARKER.length).trim();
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

function parseIntegerField(fields: Readonly<Record<string, string>>, key: string): number | undefined {
  const value = fields[key];
  if (value === undefined || !/^-?\d+$/.test(value)) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

function requireText(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(label + " must be a non-empty string.");
  }
}

function requireHash(value: unknown, pattern: RegExp, label: string): asserts value is string {
  if (typeof value !== "string" || !pattern.test(value)) {
    throw new Error(label + " has an invalid SHA-256 or commit fingerprint.");
  }
}

function caseKey(scope: string, alignment: string): string {
  return scope + ":" + alignment;
}

/**
 * Create an evidence-report draft using only values present in one real probe log run.
 *
 * Environment metadata and artifact paths are supplied by the operator. Native
 * arguments, handles, owner, build target, and cleanup method are read from the log.
 * All visual verdicts remain "not-reviewed"; screenshots are never interpreted here.
 */
export function createTextDrawRuntimeEvidenceDraft(input: TextDrawEvidenceDraftInput) {
  requireText(input.runId, "runId");
  if (!/^\d+-\d+$/.test(input.runId)) {
    throw new Error("runId must use the probe format <positive tick>-<sequence>.");
  }
  requireText(input.serverLogText, "serverLogText");
  requireHash(input.serverLog.sha256, /^[a-f0-9]{64}$/, "Server log SHA-256");
  requireText(input.serverLog.path, "Server log path");
  requireText(input.buildInfo.path, "Build provenance path");
  requireHash(input.buildInfo.sha256, /^[a-f0-9]{64}$/, "Build provenance SHA-256");
  requireText(input.buildInfoText, "Build provenance contents");
  requireText(input.compilerInput.path, "Compiler input path");
  requireHash(input.compilerInput.sha256, /^[a-f0-9]{64}$/, "Compiler input SHA-256");
  requireText(input.probeBinary.path, "Probe binary path");
  requireHash(input.probeBinary.sha256, /^[a-f0-9]{64}$/, "Probe binary SHA-256");

  const metadata = input.metadata;
  requireText(metadata.runtimeVersion, "runtimeVersion");
  requireText(metadata.serverBuild, "serverBuild");
  requireText(metadata.clientVersion, "clientVersion");
  if (metadata.runtime !== "samp" && metadata.runtime !== "open.mp") {
    throw new Error("runtime must be either samp or open.mp.");
  }
  if (!["windows", "android", "linux", "other"].includes(metadata.clientPlatform)) {
    throw new Error("clientPlatform must be windows, android, linux, or other.");
  }

  if (input.screenshots.length < 1 || input.screenshots.length > 12) {
    throw new Error("Provide between one and twelve screenshot artifacts.");
  }

  const screenshotIds = new Set<string>();
  const screenshots = input.screenshots.map((screenshot) => {
    requireText(screenshot.id, "Screenshot ID");
    requireText(screenshot.path, "Screenshot path");
    requireHash(screenshot.sha256, /^[a-f0-9]{64}$/, "Screenshot SHA-256");
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(screenshot.id)) {
      throw new Error("Screenshot ID is not schema-safe: " + screenshot.id);
    }
    if (screenshotIds.has(screenshot.id)) {
      throw new Error("Duplicate screenshot ID: " + screenshot.id);
    }
    screenshotIds.add(screenshot.id);
    return {
      id: screenshot.id,
      path: screenshot.path,
      sha256: screenshot.sha256
    };
  });

  const defaultScreenshotId = screenshots[0]!.id;
  const capturedAt = input.capturedAt ?? new Date().toISOString();
  requireText(capturedAt, "capturedAt");
  if (Number.isNaN(Date.parse(capturedAt))) {
    throw new Error("capturedAt must be a valid ISO date-time.");
  }

  const runEvents = parseProbeEvents(input.serverLogText)
    .filter((event) => event.fields.run_id === input.runId);
  if (runEvents.length === 0) {
    throw new Error("No [SAMP.AI.TDPROBE] events were found for run_id " + input.runId + ".");
  }

  const startedEvents = runEvents.filter((event) => event.event === "started");
  if (startedEvents.length !== 1) {
    throw new Error("The selected run must contain exactly one started event.");
  }

  const started = startedEvents[0]!;
  const buildTarget = started.fields.target;
  const ownerPlayerId = parseIntegerField(started.fields, "owner");
  if (
    (buildTarget !== "samp-compat" && buildTarget !== "open.mp") ||
    ownerPlayerId === undefined ||
    ownerPlayerId < 0 ||
    ownerPlayerId > 65535
  ) {
    throw new Error("The started event has an invalid target or owner player ID.");
  }
  if (buildTarget !== BUILD_TARGET_BY_RUNTIME[metadata.runtime]) {
    throw new Error(
      "The selected runtime does not match the log target " + buildTarget + "."
    );
  }

  // Derive fingerprints from the exact CI build-info artifact, not free-form CLI values.
  const buildProvenance = parseTextDrawPawnBuildInfo(input.buildInfoText);
  const targetProvenance = buildProvenance.targets[buildTarget];
  if (input.compilerInput.path !== targetProvenance.compilerInputPath) {
    throw new Error("Compiler input path does not match the selected build target.");
  }
  if (input.compilerInput.sha256 !== targetProvenance.compilerInputSha256) {
    throw new Error("Compiler input file SHA-256 does not match build-info.txt.");
  }
  if (input.probeBinary.path !== targetProvenance.artifactPath) {
    throw new Error("Probe binary path does not match the selected build target.");
  }
  if (input.probeBinary.sha256 !== targetProvenance.artifactSha256) {
    throw new Error("Probe binary SHA-256 does not match build-info.txt.");
  }
  if (started.fields.global_count !== "3" || started.fields.player_count !== "3") {
    throw new Error("The started event does not declare three global and three player TextDraws.");
  }

  for (const event of runEvents) {
    if (
      event.fields.target !== buildTarget ||
      parseIntegerField(event.fields, "owner") !== ownerPlayerId
    ) {
      throw new Error("Run events disagree about build target or owner player ID.");
    }
  }

  if (runEvents.some((event) => event.event === "aborted" || event.event === "create_failed")) {
    throw new Error("The selected run contains a failed/partial creation event and cannot form a complete draft.");
  }

  const createdEvents = runEvents.filter((event) => event.event === "created");
  if (createdEvents.length !== 6) {
    throw new Error("The selected run must contain exactly six created events; found " + createdEvents.length + ".");
  }

  const casesByKey = new Map<string, NativeProbeCase>();
  for (const event of createdEvents) {
    const scope = event.fields.scope;
    const alignment = ALIGNMENT_BY_NATIVE_VALUE[event.fields.alignment ?? ""];
    if ((scope !== "global" && scope !== "player") || !alignment) {
      throw new Error("A created event has an invalid scope or native alignment value.");
    }

    const nativeCase: NativeProbeCase = {
      scope,
      alignment,
      createX: parseIntegerField(event.fields, "create_x") ?? -1,
      createY: parseIntegerField(event.fields, "create_y") ?? -1,
      textSizeX: parseIntegerField(event.fields, "text_size_x") ?? -1,
      textSizeY: parseIntegerField(event.fields, "text_size_y") ?? -1,
      handle: parseIntegerField(event.fields, "handle") ?? -1
    };
    if (
      nativeCase.createX < 0 || nativeCase.createX > 640 ||
      nativeCase.createY < 0 || nativeCase.createY > 480 ||
      nativeCase.textSizeX < 0 || nativeCase.textSizeX > 640 ||
      nativeCase.textSizeY < 0 || nativeCase.textSizeY > 480 ||
      nativeCase.handle < 0 || nativeCase.handle > 65535
    ) {
      throw new Error("A created event contains native coordinates or a handle outside report bounds.");
    }

    const key = caseKey(scope, alignment);
    if (casesByKey.has(key)) {
      throw new Error("The selected run contains a duplicate created case: " + key + ".");
    }
    casesByKey.set(key, nativeCase);
  }

  for (const expected of EXPECTED_CASES) {
    const [scope, alignment] = expected.split(":");
    if (!casesByKey.has(expected)) {
      throw new Error("The selected run is missing created case " + expected + ".");
    }
    // Keep the expected-case list as the source of deterministic report ordering.
    if (scope !== "global" && scope !== "player") {
      throw new Error("Internal case definition is invalid.");
    }
    if (alignment !== "left" && alignment !== "center" && alignment !== "right") {
      throw new Error("Internal alignment definition is invalid.");
    }
  }

  const showEvents = runEvents.filter((event) => event.event === "show_requested");
  if (showEvents.length !== 3) {
    throw new Error("The selected run must contain exactly three show_requested events.");
  }
  const shownAlignments = new Set<string>();
  for (const event of showEvents) {
    const alignment = ALIGNMENT_BY_NATIVE_VALUE[event.fields.alignment ?? ""];
    if (!alignment || shownAlignments.has(alignment)) {
      throw new Error("The selected run contains an invalid or duplicate show-request alignment.");
    }
    shownAlignments.add(alignment);

    const globalCase = casesByKey.get(caseKey("global", alignment));
    const playerCase = casesByKey.get(caseKey("player", alignment));
    if (
      parseIntegerField(event.fields, "global_handle") !== globalCase?.handle ||
      parseIntegerField(event.fields, "player_handle") !== playerCase?.handle
    ) {
      throw new Error("A show_requested event does not reference the matching created handles for " + alignment + ".");
    }
  }
  if (shownAlignments.size !== 3) {
    throw new Error("The selected run does not contain all left/center/right show requests.");
  }

  const cleanupEvents = runEvents.filter((event) =>
    Object.hasOwn(CLEANUP_METHOD_BY_EVENT, event.event)
  );
  if (cleanupEvents.length !== 1) {
    throw new Error("The selected run must contain exactly one cleanup event.");
  }
  const cleanupMethod = CLEANUP_METHOD_BY_EVENT[cleanupEvents[0]!.event]!;

  const caseScreenshotIds = input.caseScreenshotIds ?? {};
  const cases = EXPECTED_CASES.map((key) => {
    const [scope, alignment] = key.split(":") as [TextDrawEvidenceScope, TextDrawEvidenceAlignment];
    const native = casesByKey.get(key)!;
    const screenshotId = caseScreenshotIds[scope + "-" + alignment] ?? defaultScreenshotId;
    if (!screenshotIds.has(screenshotId)) {
      throw new Error("Case " + scope + "-" + alignment + " references unknown screenshot ID " + screenshotId + ".");
    }

    return {
      caseId: scope + "-" + alignment,
      scope,
      alignment,
      native: {
        createX: native.createX,
        createY: native.createY,
        textSizeX: native.textSizeX,
        textSizeY: native.textSizeY,
        handle: native.handle
      },
      screenshotId,
      visualReview: {
        textVisible: "not-reviewed" as const,
        alignment: "not-reviewed" as const,
        box: "not-reviewed" as const,
        clipping: "not-reviewed" as const
      }
    };
  });

  return {
    schemaVersion: 1 as const,
    capturedAt,
    probe: {
      runId: input.runId,
      ownerPlayerId,
      buildTarget,
      sourceCommit: buildProvenance.sourceCommit,
      sourceSha256: buildProvenance.probeSourceSha256,
      pawnCompilerVersion: buildProvenance.pawnCompilerVersion,
      compilerInputSha256: targetProvenance.compilerInputSha256,
      probeArtifactSha256: targetProvenance.artifactSha256
    },
    environment: {
      runtime: metadata.runtime,
      runtimeVersion: metadata.runtimeVersion,
      serverBuild: metadata.serverBuild,
      clientVersion: metadata.clientVersion,
      clientPlatform: metadata.clientPlatform
    },
    artifacts: {
      serverLog: {
        path: input.serverLog.path,
        sha256: input.serverLog.sha256
      },
      buildInfo: {
        path: input.buildInfo.path,
        sha256: input.buildInfo.sha256
      },
      compilerInput: {
        path: input.compilerInput.path,
        sha256: input.compilerInput.sha256
      },
      probeBinary: {
        path: input.probeBinary.path,
        sha256: input.probeBinary.sha256
      },
      screenshots
    },
    cases,
    cleanup: {
      method: cleanupMethod,
      confirmed: true as const,
      remainingGlobalHandles: 0 as const,
      remainingPlayerHandles: 0 as const
    }
  };
}
