import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { symlink } from "node:fs/promises";
import { test } from "node:test";

const cliPath = resolve("scripts/analyze-textdraw-geometry-calibration.mjs");
const reportPath = "report.json";
const measurementsPath = "measurements.json";
const viewport = { left: 100, top: 80, width: 1280, height: 960 };
const screenshotWidth = 1440;
const screenshotHeight = 1120;
const vectors = [
  { caseId: "global-left", scope: "global", alignment: "left", createX: 55, createY: 75, textSizeX: 250, textSizeY: 145, handle: 10 },
  { caseId: "global-center", scope: "global", alignment: "center", createX: 320, createY: 155, textSizeX: 95, textSizeY: 40, handle: 11 },
  { caseId: "global-right", scope: "global", alignment: "right", createX: 585, createY: 235, textSizeX: 350, textSizeY: 315, handle: 12 },
  { caseId: "player-left", scope: "player", alignment: "left", createX: 55, createY: 310, textSizeX: 250, textSizeY: 145, handle: 1 },
  { caseId: "player-center", scope: "player", alignment: "center", createX: 320, createY: 365, textSizeX: 95, textSizeY: 40, handle: 2 },
  { caseId: "player-right", scope: "player", alignment: "right", createX: 585, createY: 420, textSizeX: 350, textSizeY: 315, handle: 3 }
];

const hash = (content) => createHash("sha256").update(content).digest("hex");
const runId = "999-1";
const sourceCommit = "a".repeat(40);
const sourceSha256 = "b".repeat(64);
const compilerInputBytes = Buffer.from("synthetic-generated-pawn-input");
const probeBinaryBytes = Buffer.from("synthetic-compiled-probe-amx");

function createBuildInfo() {
  return [
    "SAMP.AI Pawn build provenance",
    "Source commit: " + sourceCommit,
    "Pawn compiler: openmultiplayer/compiler v3.10.11",
    "SA-MP target: openmultiplayer/omp-stdlib@fixture (SA-MP-compatible native surface)",
    "open.mp target: openmultiplayer/omp-stdlib@fixture",
    "TextDraw probe source SHA-256: " + sourceSha256,
    "SA-MP TextDraw probe compiler input: samp/textdraw_native_probe.generated.pwn",
    "SA-MP TextDraw probe compiler input SHA-256: " + hash(compilerInputBytes),
    "SA-MP TextDraw probe artifact: samp/textdraw_native_probe.amx",
    "SA-MP TextDraw probe artifact SHA-256: " + hash(probeBinaryBytes),
    "open.mp TextDraw probe compiler input: openmp/textdraw_native_probe.generated.pwn",
    "open.mp TextDraw probe compiler input SHA-256: " + "c".repeat(64),
    "open.mp TextDraw probe artifact: openmp/textdraw_native_probe.amx",
    "open.mp TextDraw probe artifact SHA-256: " + "d".repeat(64)
  ].join("\n") + "\n";
}

function createLog() {
  const lines = [
    "[SAMP.AI.TDPROBE] event=started target=samp-compat run_id=" + runId +
      " owner=4 global_count=3 player_count=3 timeout_ms=90000"
  ];
  for (const item of vectors) {
    const alignment = item.alignment === "left" ? 1 : item.alignment === "center" ? 2 : 3;
    lines.push(
      "[SAMP.AI.TDPROBE] event=created target=samp-compat run_id=" + runId +
      " scope=" + item.scope + " owner=4 alignment=" + alignment +
      " create_x=" + item.createX + " create_y=" + item.createY +
      " text_size_x=" + item.textSizeX + " text_size_y=" + item.textSizeY +
      " handle=" + item.handle
    );
  }
  for (const alignment of [1, 2, 3]) {
    const global = vectors.find((item) => item.scope === "global" &&
      (item.alignment === "left" ? 1 : item.alignment === "center" ? 2 : 3) === alignment);
    const player = vectors.find((item) => item.scope === "player" &&
      (item.alignment === "left" ? 1 : item.alignment === "center" ? 2 : 3) === alignment);
    lines.push(
      "[SAMP.AI.TDPROBE] event=show_requested target=samp-compat run_id=" + runId +
      " owner=4 alignment=" + alignment +
      " global_handle=" + global.handle + " player_handle=" + player.handle
    );
  }
  lines.push("[SAMP.AI.TDPROBE] event=stopped target=samp-compat run_id=" + runId + " owner=4 stopped_by=4");
  return lines.join("\n") + "\n";
}

function createEvidenceReport(logBytes, buildInfoBytes, screenshotBytes) {
  return {
    schemaVersion: 1,
    capturedAt: "2026-12-23T00:00:00.000Z",
    probe: {
      runId,
      ownerPlayerId: 4,
      buildTarget: "samp-compat",
      sourceCommit,
      sourceSha256,
      pawnCompilerVersion: "3.10.11",
      compilerInputSha256: hash(compilerInputBytes),
      probeArtifactSha256: hash(probeBinaryBytes)
    },
    environment: {
      runtime: "samp",
      runtimeVersion: "SA-MP 0.3.7-R5",
      serverBuild: "staging-2026-12",
      clientVersion: "SA-MP 0.3.7",
      clientPlatform: "windows"
    },
    artifacts: {
      serverLog: { path: "server.log", sha256: hash(logBytes) },
      buildInfo: { path: "build-info.txt", sha256: hash(buildInfoBytes) },
      compilerInput: {
        path: "samp/textdraw_native_probe.generated.pwn",
        sha256: hash(compilerInputBytes)
      },
      probeBinary: { path: "samp/textdraw_native_probe.amx", sha256: hash(probeBinaryBytes) },
      screenshots: [{ id: "full", path: "screenshots/full.png", sha256: hash(screenshotBytes) }]
    },
    cases: vectors.map((item) => ({
      caseId: item.caseId,
      scope: item.scope,
      alignment: item.alignment,
      native: {
        createX: item.createX,
        createY: item.createY,
        textSizeX: item.textSizeX,
        textSizeY: item.textSizeY,
        handle: item.handle
      },
      screenshotId: "full",
      visualReview: {
        textVisible: "pass",
        alignment: "pass",
        box: "pass",
        clipping: "pass"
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

function createMeasurements(reportBytes) {
  return {
    schemaVersion: 1,
    measuredAt: "2026-12-23T01:00:00.000Z",
    measurementMethod: "pixel-ruler",
    evidenceReportSha256: hash(reportBytes),
    screenshotWidth,
    screenshotHeight,
    gameViewportPx: viewport,
    cases: vectors.map((item) => {
      const anchorReferenceX = (item.createX - 5) / 1.25;
      const textTopReferenceY = (item.createY - 10) / 1.1;
      const boxWidthReference = (item.textSizeX - 2) / 1.1;
      const boxHeightReference = (item.textSizeY - 3) / 2.5;
      const anchorPixelX = viewport.left + anchorReferenceX * viewport.width / 640;
      const textTopPixelY = viewport.top + textTopReferenceY * viewport.height / 480;
      const textWidthPx = 22;
      const fraction = item.alignment === "left" ? 0 : item.alignment === "center" ? 0.5 : 1;
      const textLeft = anchorPixelX - textWidthPx * fraction;
      const boxWidthPx = boxWidthReference * viewport.width / 640;
      const boxHeightPx = boxHeightReference * viewport.height / 480;
      const boxLeft = item.alignment === "left"
        ? anchorPixelX
        : item.alignment === "center"
          ? anchorPixelX - boxWidthPx / 2
          : anchorPixelX - boxWidthPx;
      return {
        caseId: item.caseId,
        screenshotId: "full",
        textBoundsPx: { left: textLeft, top: textTopPixelY, width: textWidthPx, height: 20 },
        boxBoundsPx: { left: boxLeft, top: textTopPixelY - 4, width: boxWidthPx, height: boxHeightPx }
      };
    })
  };
}

async function prepareEvidence(root) {
  await mkdir(join(root, "screenshots"));
  await mkdir(join(root, "samp"));
  const logBytes = Buffer.from(createLog());
  const buildInfoBytes = Buffer.from(createBuildInfo());
  const screenshotBytes = createPng(screenshotWidth, screenshotHeight);
  await writeFile(join(root, "server.log"), logBytes);
  await writeFile(join(root, "build-info.txt"), buildInfoBytes);
  await writeFile(join(root, "screenshots", "full.png"), screenshotBytes);
  await writeFile(join(root, "samp", "textdraw_native_probe.generated.pwn"), compilerInputBytes);
  await writeFile(join(root, "samp", "textdraw_native_probe.amx"), probeBinaryBytes);
  const report = createEvidenceReport(logBytes, buildInfoBytes, screenshotBytes);
  const reportBytes = Buffer.from(JSON.stringify(report, null, 2) + "\n");
  await writeFile(join(root, reportPath), reportBytes);
  await writeFile(
    join(root, measurementsPath),
    JSON.stringify(createMeasurements(reportBytes), null, 2) + "\n"
  );
}

test("CLI verifies evidence provenance and emits a schema-valid calibration candidate", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "samp-ai-geometry-calibration-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await prepareEvidence(root);

  const output = execFileSync(process.execPath, [
    cliPath,
    "--evidence-root", root,
    "--report", reportPath,
    "--measurements", measurementsPath
  ], { cwd: process.cwd(), encoding: "utf8" });

  assert.match(output, /Calibration status: candidate/);
  assert.match(output, /Production enabled: false/);
  const result = JSON.parse(await readFile(join(root, "geometry-calibration.json"), "utf8"));
  assert.equal(result.assessment.status, "candidate");
  assert.equal(result.assessment.productionEnabled, false);
  assert.equal(result.measurement.measuredCaseCount, 6);
  assert.ok(Math.abs(result.models.createX.slope - 1.25) < 1e-8);
});

test("CLI rejects a report modified after its measurement set was recorded", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "samp-ai-geometry-report-hash-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await prepareEvidence(root);
  const report = JSON.parse(await readFile(join(root, reportPath), "utf8"));
  report.environment.clientVersion = "different-client";
  await writeFile(join(root, reportPath), JSON.stringify(report, null, 2) + "\n");

  const result = spawnSync(process.execPath, [
    cliPath,
    "--evidence-root", root,
    "--report", reportPath,
    "--measurements", measurementsPath
  ], { cwd: process.cwd(), encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /bound to a different runtime evidence report/);
});

test("CLI rejects tampered AMX artifacts before fitting geometry", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "samp-ai-geometry-amx-hash-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await prepareEvidence(root);
  await writeFile(join(root, "samp", "textdraw_native_probe.amx"), "tampered-binary");

  const result = spawnSync(process.execPath, [
    cliPath,
    "--evidence-root", root,
    "--report", reportPath,
    "--measurements", measurementsPath
  ], { cwd: process.cwd(), encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /SHA-256 mismatch/);
});

test("CLI rejects output parent symlinks that escape the evidence directory", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "samp-ai-geometry-output-link-"));
  const outside = await mkdtemp(join(tmpdir(), "samp-ai-geometry-output-outside-"));
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });
  await prepareEvidence(root);
  await symlink(outside, join(root, "outside-link"), "dir");

  const result = spawnSync(process.execPath, [
    cliPath,
    "--evidence-root", root,
    "--report", reportPath,
    "--measurements", measurementsPath,
    "--output", "outside-link/calibration.json"
  ], { cwd: process.cwd(), encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Output path escapes the evidence root|Output directory symlink escapes/);
});


const measurementCliPath = resolve("scripts/create-textdraw-geometry-measurements.mjs");

function createPng(width, height) {
  const buffer = Buffer.alloc(33);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(buffer, 0);
  buffer.writeUInt32BE(13, 8);
  buffer.write("IHDR", 12, "ascii");
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  buffer[24] = 8; // Bit depth.
  buffer[25] = 6; // RGBA color type.
  return buffer;
}

async function replaceFixtureScreenshotWithPng(root, width = 1440, height = 1120) {
  const screenshotBytes = createPng(width, height);
  await writeFile(join(root, "screenshots", "full.png"), screenshotBytes);
  const report = JSON.parse(await readFile(join(root, reportPath), "utf8"));
  report.artifacts.screenshots[0].sha256 = hash(screenshotBytes);
  const reportBytes = Buffer.from(JSON.stringify(report, null, 2) + "\n");
  await writeFile(join(root, reportPath), reportBytes);
  return reportBytes;
}

test("measurement template CLI binds the report, screenshot dimensions, viewport, and six cases", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "samp-ai-measurement-template-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await prepareEvidence(root);
  const reportBytes = await replaceFixtureScreenshotWithPng(root);

  const output = execFileSync(process.execPath, [
    measurementCliPath,
    "--evidence-root", root,
    "--report", reportPath,
    "--viewport", "100,80,1280,960",
    "--output", "generated-measurements.json"
  ], { cwd: process.cwd(), encoding: "utf8" });

  assert.match(output, /Screenshot dimensions: 1440x1120/);
  assert.match(output, /Cases mapped: 6\/6/);
  assert.match(output, /placeholders only/);
  const measurements = JSON.parse(await readFile(join(root, "generated-measurements.json"), "utf8"));
  assert.equal(measurements.evidenceReportSha256, hash(reportBytes));
  assert.equal(measurements.screenshotWidth, 1440);
  assert.equal(measurements.screenshotHeight, 1120);
  assert.deepEqual(measurements.gameViewportPx, { left: 100, top: 80, width: 1280, height: 960 });
  assert.deepEqual(measurements.cases.map((item) => item.caseId), [
    "global-left", "global-center", "global-right",
    "player-left", "player-center", "player-right"
  ]);
  assert.ok(measurements.cases.every((item) => item.screenshotId === "full"));
  assert.ok(measurements.cases.every((item) =>
    item.textBoundsPx.width === 1 &&
    item.textBoundsPx.height === 1 &&
    item.boxBoundsPx.width === 1 &&
    item.boxBoundsPx.height === 1
  ));
});

test("measurement template CLI rejects a viewport outside the screenshot", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "samp-ai-measurement-viewport-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await prepareEvidence(root);
  await replaceFixtureScreenshotWithPng(root);

  const result = spawnSync(process.execPath, [
    measurementCliPath,
    "--evidence-root", root,
    "--report", reportPath,
    "--viewport", "100,80,1400,960"
  ], { cwd: process.cwd(), encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /viewport must fit inside the screenshot dimensions/);
});

test("measurement template CLI rejects screenshot bytes that are not a PNG", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "samp-ai-measurement-non-png-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await prepareEvidence(root);

  // Replace the PNG fixture and keep the evidence descriptor hash consistent.
  const invalidScreenshotBytes = Buffer.from("not a PNG image");
  await writeFile(join(root, "screenshots", "full.png"), invalidScreenshotBytes);
  const report = JSON.parse(await readFile(join(root, reportPath), "utf8"));
  report.artifacts.screenshots[0].sha256 = hash(invalidScreenshotBytes);
  await writeFile(join(root, reportPath), JSON.stringify(report, null, 2) + "\n");

  const result = spawnSync(process.execPath, [
    measurementCliPath,
    "--evidence-root", root,
    "--report", reportPath,
    "--viewport", "0,0,1280,960",
    "--output", "generated-measurements.json"
  ], { cwd: process.cwd(), encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /must be a PNG with an IHDR header/);
});


test("CLI rejects pixel bounds outside the game viewport but inside the screenshot", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "samp-ai-geometry-outside-viewport-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await prepareEvidence(root);
  const measurements = JSON.parse(await readFile(join(root, measurementsPath), "utf8"));
  measurements.cases[0].textBoundsPx.left = 90; // Screenshot starts at 0; game viewport starts at 100.
  await writeFile(join(root, measurementsPath), JSON.stringify(measurements, null, 2) + "\\n");

  const result = spawnSync(process.execPath, [
    cliPath,
    "--evidence-root", root,
    "--report", reportPath,
    "--measurements", measurementsPath
  ], { cwd: process.cwd(), encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /textBoundsPx extends outside the game viewport/);
});

test("CLI rejects untouched 1x1 template placeholders before fitting", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "samp-ai-geometry-placeholders-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await prepareEvidence(root);
  const measurements = JSON.parse(await readFile(join(root, measurementsPath), "utf8"));
  measurements.cases[0].textBoundsPx = { left: 100, top: 80, width: 1, height: 1 };
  await writeFile(join(root, measurementsPath), JSON.stringify(measurements, null, 2) + "\\n");

  const result = spawnSync(process.execPath, [
    cliPath,
    "--evidence-root", root,
    "--report", reportPath,
    "--measurements", measurementsPath
  ], { cwd: process.cwd(), encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /still contains placeholder bounds; manually measure/);
});

test("CLI rejects measurement dimensions that differ from the actual PNG screenshot", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "samp-ai-geometry-png-dimensions-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await prepareEvidence(root);
  const measurements = JSON.parse(await readFile(join(root, measurementsPath), "utf8"));
  measurements.screenshotWidth += 1;
  await writeFile(join(root, measurementsPath), JSON.stringify(measurements, null, 2) + "\n");

  const result = spawnSync(process.execPath, [
    cliPath,
    "--evidence-root", root,
    "--report", reportPath,
    "--measurements", measurementsPath
  ], { cwd: process.cwd(), encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /dimensions do not match the geometry measurement set/);
});
