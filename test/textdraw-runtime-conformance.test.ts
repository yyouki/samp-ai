import assert from "node:assert/strict";
import { test } from "node:test";
import {
  compareTextDrawRuntimeConformance,
  DEFAULT_TEXTDRAW_RUNTIME_CONFORMANCE_THRESHOLDS
} from "../src/textdraw/runtime-conformance.js";

function calibration(runtime: "samp" | "open.mp") {
  const isSamp = runtime === "samp";
  return {
    schemaVersion: 1,
    calibrationId: isSamp ? "textdraw-geometry-aaaaaaaaaaaa" : "textdraw-geometry-bbbbbbbbbbbb",
    evidenceReportSha256: isSamp ? "1".repeat(64) : "2".repeat(64),
    measurementSetSha256: isSamp ? "3".repeat(64) : "4".repeat(64),
    target: {
      runtime,
      runtimeVersion: isSamp ? "SA-MP 0.3.7-R5" : "open.mp 1.4",
      serverBuild: isSamp ? "samp-staging" : "omp-staging",
      clientVersion: "GTA San Andreas 1.0",
      clientPlatform: "windows",
      buildTarget: isSamp ? "samp-compat" : "open.mp",
      sourceSha256: "5".repeat(64)
    },
    measurement: {
      screenshotWidth: 1440,
      screenshotHeight: 1120,
      gameViewportPx: { left: 100, top: 80, width: 1280, height: 960 }
    },
    models: {
      createX: { slope: isSamp ? 1.25 : 1.27, intercept: isSamp ? 5 : 6, passesThresholds: true },
      createY: { slope: isSamp ? 1.1 : 1.11, intercept: isSamp ? 10 : 11, passesThresholds: true },
      textSizeX: { slope: isSamp ? 1.1 : 1.12, intercept: isSamp ? 2 : 3, passesThresholds: true },
      textSizeY: { slope: isSamp ? 2.5 : 2.55, intercept: isSamp ? 3 : 4, passesThresholds: true }
    },
    boxOriginOffsetsByAlignment: {
      left: { xReferenceUnits: 0, yReferenceUnits: -4 },
      center: { xReferenceUnits: isSamp ? -1 : -1.5, yReferenceUnits: -4 },
      right: { xReferenceUnits: isSamp ? -2 : -2.5, yReferenceUnits: -4 }
    },
    assessment: {
      status: "candidate",
      visualReviewPassed: true,
      fitQualityPassed: true,
      blockers: [],
      requiresIndependentReview: true,
      productionEnabled: false
    }
  };
}

test("compares independently measured SA-MP and open.mp candidates", () => {
  const result = compareTextDrawRuntimeConformance(calibration("samp"), calibration("open.mp"));
  assert.equal(result.assessment.status, "comparable");
  assert.equal(result.assessment.blockers.length, 0);
  assert.ok(result.modelComparisons.createX.passesThresholds);
  assert.ok(result.boxOffsetComparisons.center.passesThresholds);
  assert.equal(result.assessment.requiresIndependentReview, true);
  assert.equal(result.assessment.productionEnabled, false);
  assert.deepEqual(result.assessment.thresholds, DEFAULT_TEXTDRAW_RUNTIME_CONFORMANCE_THRESHOLDS);
});

test("marks large transform differences as divergent without merging profiles", () => {
  const openMp = calibration("open.mp");
  openMp.models.createX.slope = 1.8;
  const result = compareTextDrawRuntimeConformance(calibration("samp"), openMp);
  assert.equal(result.assessment.status, "divergent");
  assert.ok(result.assessment.blockers.some((item) => item.includes("createX transform")));
  assert.equal(result.assessment.productionEnabled, false);
});

test("blocks comparisons with different clients, source probes, or evidence sets", () => {
  const samp = calibration("samp");
  const openMp = calibration("open.mp");
  openMp.target.clientVersion = "different client";
  openMp.target.sourceSha256 = "6".repeat(64);
  openMp.measurement.measurementSetSha256 = "7".repeat(64);
  const result = compareTextDrawRuntimeConformance(samp, openMp);
  assert.equal(result.assessment.status, "blocked");
  assert.ok(result.assessment.blockers.some((item) => item.includes("Client versions must match")));
  assert.ok(result.assessment.blockers.some((item) => item.includes("probe source SHA-256")));
});

test("blocks diagnostic-only or visually unreviewed inputs", () => {
  const openMp = calibration("open.mp");
  openMp.assessment.status = "diagnostic-only";
  openMp.assessment.visualReviewPassed = false;
  const result = compareTextDrawRuntimeConformance(calibration("samp"), openMp);
  assert.equal(result.assessment.status, "blocked");
  assert.ok(result.assessment.blockers.some((item) => item.includes("not a fully reviewed candidate")));
});

test("rejects calibration inputs in the wrong runtime order", () => {
  assert.throws(
    () => compareTextDrawRuntimeConformance(calibration("open.mp"), calibration("samp")),
    /Expected a SA-MP calibration followed by an open.mp calibration/
  );
});

test("blocks calibration sets that reuse the same report hash", () => {
  const samp = calibration("samp");
  const openMp = calibration("open.mp");
  openMp.evidenceReportSha256 = samp.evidenceReportSha256;
  const result = compareTextDrawRuntimeConformance(samp, openMp);
  assert.equal(result.assessment.status, "blocked");
  assert.ok(result.assessment.blockers.some((item) => item.includes("distinct evidence reports")));
});
