import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

const cliPath = resolve("scripts/compare-textdraw-runtime-conformance.mjs");

function calibration(runtime) {
  const samp = runtime === "samp";
  return {
    schemaVersion: 1,
    calibrationId: samp ? "textdraw-geometry-aaaaaaaaaaaa" : "textdraw-geometry-bbbbbbbbbbbb",
    evidenceReportSha256: samp ? "1".repeat(64) : "2".repeat(64),
    measurementSetSha256: samp ? "3".repeat(64) : "4".repeat(64),
    target: {
      runtime,
      runtimeVersion: samp ? "SA-MP 0.3.7-R5" : "open.mp 1.4",
      serverBuild: samp ? "samp-staging" : "omp-staging",
      clientVersion: "GTA San Andreas 1.0",
      clientPlatform: "windows",
      buildTarget: samp ? "samp-compat" : "open.mp",
      sourceCommit: "a".repeat(40),
      sourceSha256: "5".repeat(64)
    },
    measurement: {
      measuredAt: "2026-12-23T00:00:00.000Z",
      screenshotWidth: 1440,
      screenshotHeight: 1120,
      gameViewportPx: { left: 100, top: 80, width: 1280, height: 960 },
      measuredCaseCount: 6
    },
    models: Object.fromEntries(["createX", "createY", "textSizeX", "textSizeY"].map((name, index) => [
      name, {
        input: "reference",
        output: "native",
        slope: [1.25, 1.1, 1.1, 2.5][index] + (samp ? 0 : [0.01, 0.01, 0.02, 0.05][index]),
        intercept: [5, 10, 2, 3][index] + (samp ? 0 : 1),
        rSquared: 0.999,
        rootMeanSquareErrorNativeUnits: 0.1,
        maxAbsoluteResidualNativeUnits: 0.2,
        distinctInputCount: 6,
        sampleCount: 6,
        passesThresholds: true
      }
    ])),
    boxOriginOffsetsByAlignment: {
      left: { xReferenceUnits: 0, yReferenceUnits: -4, sampleCount: 2 },
      center: { xReferenceUnits: samp ? -1 : -1.5, yReferenceUnits: -4, sampleCount: 2 },
      right: { xReferenceUnits: samp ? -2 : -2.5, yReferenceUnits: -4, sampleCount: 2 }
    },
    assessment: {
      status: "candidate",
      visualReviewPassed: true,
      fitQualityPassed: true,
      thresholds: { maxAbsoluteResidualNativeUnits: 8, minimumRSquared: 0.98 },
      blockers: [],
      requiresIndependentReview: true,
      productionEnabled: false
    }
  };
}

async function setup(root) {
  await writeFile(join(root, "samp.json"), JSON.stringify(calibration("samp"), null, 2) + String.fromCharCode(10));
  await writeFile(join(root, "openmp.json"), JSON.stringify(calibration("open.mp"), null, 2) + String.fromCharCode(10));
}

test("runtime conformance CLI writes a schema-valid comparison without enabling production", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "samp-ai-runtime-conformance-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await setup(root);
  const output = execFileSync(process.execPath, [
    cliPath, "--samp", "samp.json", "--openmp", "openmp.json",
    "--output", "comparison.json"
  ], { cwd: root, encoding: "utf8" });
  assert.match(output, /Comparison status: comparable/);
  const result = JSON.parse(await readFile(join(root, "comparison.json"), "utf8"));
  assert.equal(result.assessment.status, "comparable");
  assert.equal(result.assessment.productionEnabled, false);
  assert.equal(result.assessment.requiresIndependentReview, true);
});

test("runtime conformance CLI rejects swapped runtime inputs", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "samp-ai-runtime-conformance-order-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await setup(root);
  const samp = JSON.parse(await readFile(join(root, "samp.json"), "utf8"));
  const openMp = JSON.parse(await readFile(join(root, "openmp.json"), "utf8"));
  await writeFile(join(root, "samp.json"), JSON.stringify(openMp));
  await writeFile(join(root, "openmp.json"), JSON.stringify(samp));
  const result = spawnSync(process.execPath, [
    cliPath, "--samp", "samp.json", "--openmp", "openmp.json"
  ], { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Expected a SA-MP calibration followed by an open.mp calibration/);
});
