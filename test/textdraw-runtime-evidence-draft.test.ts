import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createTextDrawRuntimeEvidenceDraft,
  type TextDrawEvidenceDraftInput,
  type TextDrawEvidenceRuntime
} from "../src/textdraw/runtime-evidence-draft.js";
import { validateTextDrawRuntimeEvidence } from "../src/textdraw/runtime-evidence.js";
import { parseTextDrawPawnBuildInfo } from "../src/textdraw/build-provenance.js";

const runId = "1234-2";
const owner = 7;
const buildTarget = "samp-compat";
const vectors = [
  { scope: "global", alignment: "left", createX: 55, createY: 75, textSizeX: 250, textSizeY: 145, handle: 10 },
  { scope: "global", alignment: "center", createX: 320, createY: 155, textSizeX: 95, textSizeY: 40, handle: 11 },
  { scope: "global", alignment: "right", createX: 585, createY: 235, textSizeX: 350, textSizeY: 315, handle: 12 },
  { scope: "player", alignment: "left", createX: 55, createY: 310, textSizeX: 250, textSizeY: 145, handle: 1 },
  { scope: "player", alignment: "center", createX: 320, createY: 365, textSizeX: 95, textSizeY: 40, handle: 2 },
  { scope: "player", alignment: "right", createX: 585, createY: 420, textSizeX: 350, textSizeY: 315, handle: 3 }
] as const;

function createLog(target = buildTarget, selectedRunId = runId): string {
  const lines = [
    "[SAMP.AI.TDPROBE] event=started target=" + target +
      " run_id=" + selectedRunId + " owner=" + owner +
      " global_count=3 player_count=3 timeout_ms=90000"
  ];

  for (const item of vectors) {
    const alignment = item.alignment === "left" ? 1 : item.alignment === "center" ? 2 : 3;
    lines.push(
      "[SAMP.AI.TDPROBE] event=created target=" + target +
      " run_id=" + selectedRunId + " scope=" + item.scope +
      " owner=" + owner + " alignment=" + alignment +
      " create_x=" + item.createX + " create_y=" + item.createY +
      " text_size_x=" + item.textSizeX + " text_size_y=" + item.textSizeY +
      " handle=" + item.handle
    );
  }

  for (const alignment of [1, 2, 3]) {
    const global = vectors.find((item) => item.scope === "global" &&
      (item.alignment === "left" ? 1 : item.alignment === "center" ? 2 : 3) === alignment)!;
    const player = vectors.find((item) => item.scope === "player" &&
      (item.alignment === "left" ? 1 : item.alignment === "center" ? 2 : 3) === alignment)!;
    lines.push(
      "[SAMP.AI.TDPROBE] event=show_requested target=" + target +
      " run_id=" + selectedRunId + " owner=" + owner +
      " alignment=" + alignment +
      " global_handle=" + global.handle + " player_handle=" + player.handle
    );
  }

  lines.push(
    "[SAMP.AI.TDPROBE] event=stopped target=" + target +
      " run_id=" + selectedRunId + " owner=" + owner + " stopped_by=" + owner
  );
  return lines.join("\n");
}

function createBuildInfo(): string {
  return [
    "SAMP.AI Pawn build provenance",
    "Source commit: " + "a".repeat(40),
    "Pawn compiler: openmultiplayer/compiler v3.10.11",
    "SA-MP target: openmultiplayer/omp-stdlib@fixture (SA-MP-compatible native surface)",
    "open.mp target: openmultiplayer/omp-stdlib@fixture",
    "TextDraw probe source SHA-256: " + "b".repeat(64),
    "SA-MP TextDraw probe compiler input: samp/textdraw_native_probe.generated.pwn",
    "SA-MP TextDraw probe compiler input SHA-256: " + "c".repeat(64),
    "SA-MP TextDraw probe artifact: samp/textdraw_native_probe.amx",
    "SA-MP TextDraw probe artifact SHA-256: " + "d".repeat(64),
    "open.mp TextDraw probe compiler input: openmp/textdraw_native_probe.generated.pwn",
    "open.mp TextDraw probe compiler input SHA-256: " + "e".repeat(64),
    "open.mp TextDraw probe artifact: openmp/textdraw_native_probe.amx",
    "open.mp TextDraw probe artifact SHA-256: " + "f".repeat(64)
  ].join("\n") + "\n";
}

function createInput(
  serverLogText = createLog(),
  runtime: TextDrawEvidenceRuntime = "samp",
  buildInfoText = createBuildInfo()
): TextDrawEvidenceDraftInput {
  return {
    runId,
    serverLogText,
    serverLog: {
      path: "server.log",
      sha256: "a".repeat(64)
    },
    buildInfo: {
      path: "build-info.txt",
      sha256: "9".repeat(64)
    },
    buildInfoText,
    compilerInput: {
      path: runtime === "samp" ? "samp/textdraw_native_probe.generated.pwn" : "openmp/textdraw_native_probe.generated.pwn",
      sha256: runtime === "samp" ? "c".repeat(64) : "e".repeat(64)
    },
    probeBinary: {
      path: runtime === "samp" ? "samp/textdraw_native_probe.amx" : "openmp/textdraw_native_probe.amx",
      sha256: runtime === "samp" ? "d".repeat(64) : "f".repeat(64)
    },
    screenshots: [
      { id: "full", path: "screenshots/full.png", sha256: "b".repeat(64) },
      { id: "detail", path: "screenshots/detail.png", sha256: "c".repeat(64) }
    ],
    metadata: {
      runtime,
      runtimeVersion: runtime === "samp" ? "SA-MP 0.3.7-R5" : "open.mp test build",
      serverBuild: "staging-server-2026-12",
      clientVersion: "0.3.7",
      clientPlatform: "windows",
    },
    capturedAt: "2026-12-23T01:00:00.000Z"
  };
}

test("creates six native cases exclusively from one selected probe run", () => {
  const result = createTextDrawRuntimeEvidenceDraft(createInput());
  assert.equal(result.probe.runId, runId);
  assert.equal(result.probe.ownerPlayerId, owner);
  assert.equal(result.probe.buildTarget, "samp-compat");
  assert.equal(result.probe.sourceCommit, "a".repeat(40));
  assert.equal(result.probe.sourceSha256, "b".repeat(64));
  assert.equal(result.probe.pawnCompilerVersion, "3.10.11");
  assert.equal(result.probe.compilerInputSha256, "c".repeat(64));
  assert.equal(result.probe.probeArtifactSha256, "d".repeat(64));
  assert.equal(result.artifacts.buildInfo.path, "build-info.txt");
  assert.equal(result.artifacts.compilerInput.sha256, "c".repeat(64));
  assert.equal(result.artifacts.probeBinary.sha256, "d".repeat(64));
  assert.equal(result.cases.length, 6);
  assert.deepEqual(
    result.cases.map((item) => item.caseId),
    [
      "global-left",
      "global-center",
      "global-right",
      "player-left",
      "player-center",
      "player-right"
    ]
  );
  assert.deepEqual(result.cases[0]!.native, {
    createX: 55,
    createY: 75,
    textSizeX: 250,
    textSizeY: 145,
    handle: 10
  });
  assert.ok(result.cases.every((item) =>
    Object.values(item.visualReview).every((verdict) => verdict === "not-reviewed")
  ));

  const validation = validateTextDrawRuntimeEvidence(result, createLog());
  assert.equal(validation.valid, true, validation.errors.join("\n"));
  assert.equal(validation.visualStatus, "pending");
});

test("selects only matching run_id when one log contains multiple probe runs", () => {
  const otherRun = createLog(buildTarget, "9999-1");
  const selectedRun = createLog();
  const result = createTextDrawRuntimeEvidenceDraft(
    createInput(otherRun + "\n" + selectedRun)
  );
  assert.equal(result.probe.runId, runId);
  assert.equal(result.probe.ownerPlayerId, owner);
});

test("rejects runtime metadata that does not match the build target in the log", () => {
  assert.throws(
    () => createTextDrawRuntimeEvidenceDraft(createInput(createLog(), "open.mp")),
    /does not match the log target/
  );
});

test("rejects a partial run containing create_failed or aborted events", () => {
  const log = createLog() +
    "\n[SAMP.AI.TDPROBE] event=aborted target=samp-compat run_id=" + runId +
    " owner=" + owner + " create_failures=1";
  assert.throws(
    () => createTextDrawRuntimeEvidenceDraft(createInput(log)),
    /failed\/partial creation/
  );
});

test("rejects a show request whose native handles differ from created handles", () => {
  const log = createLog().replace(
    "global_handle=11 player_handle=2",
    "global_handle=999 player_handle=2"
  );
  assert.throws(
    () => createTextDrawRuntimeEvidenceDraft(createInput(log)),
    /matching created handles/
  );
});

test("rejects a run with missing alignment cases", () => {
  const log = createLog().replace(
    "[SAMP.AI.TDPROBE] event=created target=samp-compat run_id=" + runId +
      " scope=player owner=7 alignment=3 create_x=585 create_y=420 text_size_x=350 text_size_y=315 handle=3\n",
    ""
  );
  assert.throws(
    () => createTextDrawRuntimeEvidenceDraft(createInput(log)),
    /exactly six created events/
  );
});

test("rejects cleanup ambiguity and unknown screenshot mappings", () => {
  const duplicateCleanup = createLog() +
    "\n[SAMP.AI.TDPROBE] event=auto_stopped target=samp-compat run_id=" + runId + " owner=7";
  assert.throws(
    () => createTextDrawRuntimeEvidenceDraft(createInput(duplicateCleanup)),
    /exactly one cleanup event/
  );

  const input = {
    ...createInput(),
    caseScreenshotIds: { "global-left": "missing" }
  };
  assert.throws(
    () => createTextDrawRuntimeEvidenceDraft(input),
    /unknown screenshot ID/
  );
});

test("rejects invalid CI build fingerprints and duplicate screenshot IDs", () => {
  const invalidFingerprint = createBuildInfo().replace(
    "TextDraw probe source SHA-256: " + "b".repeat(64),
    "TextDraw probe source SHA-256: not-a-hash"
  );
  assert.throws(
    () => createTextDrawRuntimeEvidenceDraft(createInput(createLog(), "samp", invalidFingerprint)),
    /source SHA-256 is invalid/
  );

  const duplicateScreenshots = {
    ...createInput(),
    screenshots: [
      { id: "same", path: "a.png", sha256: "b".repeat(64) },
      { id: "same", path: "b.png", sha256: "c".repeat(64) }
    ]
  };
  assert.throws(
    () => createTextDrawRuntimeEvidenceDraft(duplicateScreenshots),
    /Duplicate screenshot ID/
  );
});


test("rejects duplicate or unpinned build provenance fields", () => {
  assert.throws(
    () => parseTextDrawPawnBuildInfo(createBuildInfo() + "Source commit: " + "a".repeat(40) + "\n"),
    /duplicate field: Source commit/
  );
  assert.throws(
    () => parseTextDrawPawnBuildInfo(createBuildInfo().replace("Source commit: " + "a".repeat(40), "Source commit: local")),
    /40-character lowercase Git SHA/
  );
});

test("selects the target-specific compiler input and AMX hashes", () => {
  const result = createTextDrawRuntimeEvidenceDraft(
    createInput(createLog("open.mp", runId), "open.mp")
  );
  assert.equal(result.probe.buildTarget, "open.mp");
  assert.equal(result.probe.compilerInputSha256, "e".repeat(64));
  assert.equal(result.probe.probeArtifactSha256, "f".repeat(64));
});
