import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { JsonSchemaValidator } from "../src/validation/json-schema-validator.js";
import {
  validateTextDrawRuntimeEvidence,
  type TextDrawRuntimeEvidenceValidationResult
} from "../src/textdraw/runtime-evidence.js";

const evidenceSchema = JSON.parse(
  readFileSync(new URL("../schemas/textdraw-runtime-evidence.schema.json", import.meta.url), "utf8")
);
const evidenceTemplate = JSON.parse(
  readFileSync(new URL("../examples/textdraw/runtime-evidence.template.json", import.meta.url), "utf8")
);
const evidenceSchemaValidator = new JsonSchemaValidator([evidenceSchema]);

const reportSha = "a".repeat(40);
const probeSha = "b".repeat(64);
const artifactSha = "c".repeat(64);
const runId = "1000-1";
const ownerPlayerId = 4;
const target = "samp-compat";

const vectors = [
  { scope: "global", alignment: "left", createX: 55, createY: 75, textSizeX: 250, textSizeY: 145, handle: 10 },
  { scope: "global", alignment: "center", createX: 320, createY: 155, textSizeX: 95, textSizeY: 40, handle: 11 },
  { scope: "global", alignment: "right", createX: 585, createY: 235, textSizeX: 350, textSizeY: 315, handle: 12 },
  { scope: "player", alignment: "left", createX: 55, createY: 310, textSizeX: 250, textSizeY: 145, handle: 1 },
  { scope: "player", alignment: "center", createX: 320, createY: 365, textSizeX: 95, textSizeY: 40, handle: 2 },
  { scope: "player", alignment: "right", createX: 585, createY: 420, textSizeX: 350, textSizeY: 315, handle: 3 }
] as const;

function createReport() {
  return {
    schemaVersion: 1,
    capturedAt: "2026-12-23T00:00:00.000Z",
    probe: {
      runId,
      ownerPlayerId,
      buildTarget: target,
      sourceCommit: reportSha,
      sourceSha256: probeSha,
      pawnCompilerVersion: "3.10.11",
      compilerInputSha256: artifactSha,
      probeArtifactSha256: "d".repeat(64)
    },
    environment: {
      runtime: "samp",
      runtimeVersion: "SA-MP 0.3.7-R5",
      serverBuild: "test-server-build-1",
      clientVersion: "SA-MP 0.3.7",
      clientPlatform: "windows"
    },
    artifacts: {
      serverLog: { path: "server.log", sha256: artifactSha },
      buildInfo: { path: "build-info.txt", sha256: artifactSha },
      compilerInput: { path: "samp/textdraw_native_probe.generated.pwn", sha256: artifactSha },
      probeBinary: { path: "samp/textdraw_native_probe.amx", sha256: "d".repeat(64) },
      screenshots: [
        { id: "full-screen", path: "screenshots/full-screen.png", sha256: artifactSha }
      ]
    },
    cases: vectors.map((item) => ({
      caseId: item.scope + "-" + item.alignment,
      scope: item.scope,
      alignment: item.alignment,
      native: {
        createX: item.createX,
        createY: item.createY,
        textSizeX: item.textSizeX,
        textSizeY: item.textSizeY,
        handle: item.handle
      },
      screenshotId: "full-screen",
      visualReview: {
        textVisible: "not-reviewed",
        alignment: "not-reviewed",
        box: "not-reviewed",
        clipping: "not-reviewed"
      }
    })),
    cleanup: {
      method: "manual_stop",
      confirmed: true,
      remainingGlobalHandles: 0,
      remainingPlayerHandles: 0
    }
  };
}

function createProbeLog(): string {
  const lines = [
    "[SAMP.AI.TDPROBE] event=started target=samp-compat run_id=1000-1 owner=4 global_count=3 player_count=3 timeout_ms=90000"
  ];

  for (const item of vectors) {
    const alignment = item.alignment === "left" ? 1 : item.alignment === "center" ? 2 : 3;
    lines.push(
      "[SAMP.AI.TDPROBE] event=created target=samp-compat run_id=1000-1 " +
      "scope=" + item.scope + " owner=4 alignment=" + alignment +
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
      "[SAMP.AI.TDPROBE] event=show_requested target=samp-compat run_id=1000-1 " +
      "owner=4 alignment=" + alignment +
      " global_handle=" + global.handle + " player_handle=" + player.handle
    );
  }

  lines.push("[SAMP.AI.TDPROBE] event=stopped target=samp-compat run_id=1000-1 owner=4 stopped_by=4");
  return lines.join("\n");
}

function validate(report: unknown, log = createProbeLog()): TextDrawRuntimeEvidenceValidationResult {
  return validateTextDrawRuntimeEvidence(report, log);
}

test("accepts a complete six-case report correlated to the exact probe run log", () => {
  const result = validate(createReport());
  assert.equal(result.valid, true, result.errors.join("\n"));
  assert.equal(result.checkedCases, 6);
  assert.equal(result.visualStatus, "pending");
});

test("rejects native arguments that differ from the server log", () => {
  const report = createReport();
  report.cases[0]!.native.createX = 320;
  const result = validate(report);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => error.includes("do not match the server log")));
});

test("rejects a missing or duplicated global/player alignment case", () => {
  const report = createReport();
  report.cases.pop();
  const result = validate(report);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => error.includes("Exactly six")));
  assert.ok(result.errors.some((error) => error.includes("Missing required probe case")));
});

test("rejects probe logs that belong to another owner or build target", () => {
  const wrongOwnerLog = createProbeLog().replaceAll("owner=4", "owner=5");
  const result = validate(createReport(), wrongOwnerLog);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => error.includes("target and owner")));
});

test("rejects show requests when one scope/alignment pair was not shown", () => {
  const log = createProbeLog().replace(
    "[SAMP.AI.TDPROBE] event=show_requested target=samp-compat run_id=1000-1 owner=4 alignment=2 global_handle=11 player_handle=2\n",
    ""
  );
  const result = validate(createReport(), log);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => error.includes("exactly three show-request")));
});

test("requires cleanup method and cleanup log event to agree", () => {
  const report = createReport();
  report.cleanup.method = "auto_timeout";
  const result = validate(report);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => error.includes("cleanup event does not match")));
});

test("a visually failed report remains structurally valid but is not conformant", () => {
  const report = createReport();
  report.cases[2]!.visualReview.alignment = "fail";
  const result = validate(report);
  assert.equal(result.valid, true, result.errors.join("\n"));
  assert.equal(result.visualStatus, "failed");
});

test("reports visual pass only after all 24 human review fields pass", () => {
  const report = createReport();
  for (const item of report.cases) {
    item.visualReview.textVisible = "pass";
    item.visualReview.alignment = "pass";
    item.visualReview.box = "pass";
    item.visualReview.clipping = "pass";
  }
  const result = validate(report);
  assert.equal(result.valid, true, result.errors.join("\n"));
  assert.equal(result.visualStatus, "passed");
});

test("rejects missing screenshot references and unconfirmed cleanup", () => {
  const report = createReport();
  report.cases[0]!.screenshotId = "missing";
  report.cleanup.confirmed = false;
  report.cleanup.remainingGlobalHandles = 1;
  const result = validate(report);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => error.includes("unknown screenshot")));
  assert.ok(result.errors.some((error) => error.includes("Cleanup must be confirmed")));
});

test("rejects partial probe runs containing create failures", () => {
  const log = createProbeLog() +
    "\n[SAMP.AI.TDPROBE] event=create_failed target=samp-compat run_id=1000-1 scope=global owner=4 alignment=1";
  const result = validate(createReport(), log);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => error.includes("failed or partial probe creation")));
});

test("checked-in evidence template and generated report match the versioned JSON Schema", () => {
  assert.doesNotThrow(() =>
    evidenceSchemaValidator.assert(evidenceSchema.$id, evidenceTemplate, "TextDraw runtime evidence template")
  );

  const report = createReport();
  assert.doesNotThrow(() =>
    evidenceSchemaValidator.assert(evidenceSchema.$id, report, "TextDraw runtime evidence")
  );
  assert.throws(() =>
    evidenceSchemaValidator.assert(evidenceSchema.$id, {
      ...report,
      cases: report.cases.slice(0, 5)
    }, "TextDraw runtime evidence")
  );
});


test("retains compatibility with earlier version-one reports without CI build provenance", () => {
  const legacy = createReport();
  Reflect.deleteProperty(legacy.probe, "compilerInputSha256");
  Reflect.deleteProperty(legacy.probe, "probeArtifactSha256");
  Reflect.deleteProperty(legacy.artifacts, "buildInfo");
  Reflect.deleteProperty(legacy.artifacts, "compilerInput");
  Reflect.deleteProperty(legacy.artifacts, "probeBinary");
  assert.doesNotThrow(() =>
    evidenceSchemaValidator.assert(evidenceSchema.$id, legacy, "Legacy TextDraw runtime evidence")
  );
  const result = validate(legacy);
  assert.equal(result.valid, true, result.errors.join("\\n"));
});
