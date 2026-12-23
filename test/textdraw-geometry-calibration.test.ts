import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzeTextDrawGeometryCalibration } from "../src/textdraw/geometry-calibration.js";

const reportHash = "a".repeat(64);
const measurementHash = "b".repeat(64);
const viewport = { left: 100, top: 80, width: 1280, height: 960 };
const screenshotWidth = 1440;
const screenshotHeight = 1120;
const nativeCases = [
  { caseId: "global-left", scope: "global", alignment: "left", createX: 55, createY: 75, textSizeX: 250, textSizeY: 145, handle: 10 },
  { caseId: "global-center", scope: "global", alignment: "center", createX: 320, createY: 155, textSizeX: 95, textSizeY: 40, handle: 11 },
  { caseId: "global-right", scope: "global", alignment: "right", createX: 585, createY: 235, textSizeX: 350, textSizeY: 315, handle: 12 },
  { caseId: "player-left", scope: "player", alignment: "left", createX: 55, createY: 310, textSizeX: 250, textSizeY: 145, handle: 1 },
  { caseId: "player-center", scope: "player", alignment: "center", createX: 320, createY: 365, textSizeX: 95, textSizeY: 40, handle: 2 },
  { caseId: "player-right", scope: "player", alignment: "right", createX: 585, createY: 420, textSizeX: 350, textSizeY: 315, handle: 3 }
] as const;

function createReport() {
  return {
    schemaVersion: 1,
    capturedAt: "2026-12-23T00:00:00.000Z",
    probe: {
      runId: "1000-1",
      ownerPlayerId: 4,
      buildTarget: "samp-compat",
      sourceCommit: "c".repeat(40),
      sourceSha256: "d".repeat(64),
      pawnCompilerVersion: "3.10.11",
      compilerInputSha256: "e".repeat(64),
      probeArtifactSha256: "f".repeat(64)
    },
    environment: {
      runtime: "samp",
      runtimeVersion: "SA-MP 0.3.7-R5",
      serverBuild: "staging-2026-12",
      clientVersion: "SA-MP 0.3.7",
      clientPlatform: "windows"
    },
    artifacts: {
      serverLog: { path: "server.log", sha256: "1".repeat(64) },
      buildInfo: { path: "build-info.txt", sha256: "2".repeat(64) },
      compilerInput: { path: "samp/textdraw_native_probe.generated.pwn", sha256: "e".repeat(64) },
      probeBinary: { path: "samp/textdraw_native_probe.amx", sha256: "f".repeat(64) },
      screenshots: [
        { id: "full", path: "screenshots/full.png", sha256: "3".repeat(64) }
      ]
    },
    cases: nativeCases.map((item) => ({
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

function createMeasurements(report = createReport()) {
  const cases = nativeCases.map((item) => {
    const anchorReferenceX = (item.createX - 5) / 1.25;
    const textTopReferenceY = (item.createY - 10) / 1.1;
    const boxWidthReference = (item.textSizeX - 2) / 1.1;
    const boxHeightReference = (item.textSizeY - 3) / 2.5;
    const anchorPixelX = viewport.left + anchorReferenceX * viewport.width / 640;
    const textTopPixelY = viewport.top + textTopReferenceY * viewport.height / 480;
    const textWidthPx = 22;
    const anchorFraction = item.alignment === "left" ? 0 : item.alignment === "center" ? 0.5 : 1;
    const textLeft = anchorPixelX - textWidthPx * anchorFraction;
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
      textBoundsPx: {
        left: textLeft,
        top: textTopPixelY,
        width: textWidthPx,
        height: 20
      },
      boxBoundsPx: {
        left: boxLeft,
        top: textTopPixelY - 4,
        width: boxWidthPx,
        height: boxHeightPx
      }
    };
  });

  return {
    schemaVersion: 1,
    measuredAt: "2026-12-23T01:00:00.000Z",
    measurementMethod: "pixel-ruler",
    evidenceReportSha256: reportHash,
    screenshotWidth,
    screenshotHeight,
    gameViewportPx: viewport,
    cases
  };
}

test("fits native create and TextSize transforms from six exact pixel measurements", () => {
  const report = createReport();
  const measurements = createMeasurements(report);
  const result = analyzeTextDrawGeometryCalibration(
    report,
    measurements,
    reportHash,
    measurementHash
  );

  assert.equal(result.assessment.status, "candidate");
  assert.equal(result.assessment.visualReviewPassed, true);
  assert.equal(result.assessment.fitQualityPassed, true);
  assert.equal(result.assessment.productionEnabled, false);
  assert.equal(result.assessment.requiresIndependentReview, true);
  assert.equal(result.measurement.measuredCaseCount, 6);
  assert.ok(Math.abs(result.models.createX.slope - 1.25) < 1e-8);
  assert.ok(Math.abs(result.models.createX.intercept - 5) < 1e-8);
  assert.ok(Math.abs(result.models.createY.slope - 1.1) < 1e-8);
  assert.ok(Math.abs(result.models.createY.intercept - 10) < 1e-8);
  assert.ok(Math.abs(result.models.textSizeX.slope - 1.1) < 1e-8);
  assert.ok(Math.abs(result.models.textSizeX.intercept - 2) < 1e-8);
  assert.ok(Math.abs(result.models.textSizeY.slope - 2.5) < 1e-8);
  assert.ok(Math.abs(result.models.textSizeY.intercept - 3) < 1e-8);
  assert.equal(result.boxOriginOffsetsByAlignment.left.sampleCount, 2);
  assert.equal(result.boxOriginOffsetsByAlignment.center.sampleCount, 2);
  assert.equal(result.boxOriginOffsetsByAlignment.right.sampleCount, 2);
});

test("rejects measurements bound to a different evidence report", () => {
  assert.throws(
    () => analyzeTextDrawGeometryCalibration(
      createReport(),
      createMeasurements(),
      "9".repeat(64),
      measurementHash
    ),
    /bound to a different runtime evidence report/
  );
});

test("requires exactly one measurement for each global/player alignment", () => {
  const measurements = createMeasurements();
  measurements.cases[5] = { ...measurements.cases[0]!, caseId: "global-left" };
  assert.throws(
    () => analyzeTextDrawGeometryCalibration(
      createReport(), measurements, reportHash, measurementHash
    ),
    /each global\/player alignment exactly once/
  );
});

test("rejects measurements outside the screenshot viewport", () => {
  const measurements = createMeasurements();
  measurements.cases[0]!.boxBoundsPx.left = 1430;
  assert.throws(
    () => analyzeTextDrawGeometryCalibration(
      createReport(), measurements, reportHash, measurementHash
    ),
    /extends outside the screenshot dimensions/
  );
});

test("rejects pixel measurements outside the actual game viewport even when inside the screenshot", () => {
  const measurements = createMeasurements();
  // This coordinate is inside the full image but outside the viewport's left edge.
  measurements.cases[0]!.textBoundsPx.left = 90;
  assert.throws(
    () => analyzeTextDrawGeometryCalibration(
      createReport(), measurements, reportHash, measurementHash
    ),
    /textBoundsPx extends outside the game viewport/
  );
});

test("rejects generated 1x1 placeholder rectangles before fitting", () => {
  const measurements = createMeasurements();
  measurements.cases[0]!.textBoundsPx = {
    left: 100, top: 80, width: 1, height: 1
  };
  assert.throws(
    () => analyzeTextDrawGeometryCalibration(
      createReport(), measurements, reportHash, measurementHash
    ),
    /still contains placeholder bounds; manually measure/
  );
});

test("keeps incomplete visual reviews diagnostic-only", () => {
  const report = createReport();
  report.cases[4]!.visualReview.box = "not-reviewed";
  const result = analyzeTextDrawGeometryCalibration(
    report, createMeasurements(report), reportHash, measurementHash
  );
  assert.equal(result.assessment.status, "diagnostic-only");
  assert.equal(result.assessment.visualReviewPassed, false);
  assert.ok(result.assessment.blockers.some((blocker) => blocker.includes("24 screenshot visual-review fields")));
  assert.equal(result.assessment.productionEnabled, false);
});

test("marks a poor affine fit diagnostic-only instead of silently accepting it", () => {
  const report = createReport();
  const measurements = createMeasurements(report);
  measurements.cases[5]!.textBoundsPx.left += 90;
  const result = analyzeTextDrawGeometryCalibration(
    report, measurements, reportHash, measurementHash
  );
  assert.equal(result.assessment.status, "diagnostic-only");
  assert.equal(result.assessment.fitQualityPassed, false);
  assert.ok(result.assessment.blockers.some((blocker) => blocker.includes("createX fit")));
});

test("rejects geometry measurements for a different screenshot ID", () => {
  const report = createReport();
  const measurements = createMeasurements(report);
  measurements.cases[0]!.screenshotId = "unknown";
  assert.throws(
    () => analyzeTextDrawGeometryCalibration(
      report, measurements, reportHash, measurementHash
    ),
    /unknown screenshot ID/
  );
});


test("rejects a measurement assigned to a different valid screenshot than its evidence case", () => {
  const report = createReport();
  report.artifacts.screenshots.push({
    id: "alternate",
    path: "screenshots/alternate.png",
    sha256: "4".repeat(64)
  });
  report.cases[0]!.screenshotId = "alternate";
  const measurements = createMeasurements(report);
  // "full" is a valid report screenshot, but not the screenshot assigned to this case.
  assert.throws(
    () => analyzeTextDrawGeometryCalibration(
      report, measurements, reportHash, measurementHash
    ),
    /references a different screenshot from its runtime evidence case/
  );
});
