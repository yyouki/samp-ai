import assert from "node:assert/strict";
import test from "node:test";
import {
  collectMeasurementErrors,
  createSnapshotHistory,
  getMagnifierSourceRect,
  indexEvidenceFiles,
  normalizeSelectedFilePath,
  rectangleFromDrag,
  validateImageDimensions,
  validateMeasurementRect,
  validateStudioInputs,
  validateViewport
} from "../tools/textdraw-measurement-studio/model.js";
import {
  createMeasurementStudioServer,
  parsePort
} from "../tools/textdraw-measurement-studio/server.mjs";

const CASE_IDS = [
  "global-left", "global-center", "global-right",
  "player-left", "player-center", "player-right"
];

function createFixture() {
  const report = {
    schemaVersion: 1,
    environment: { runtime: "samp", runtimeVersion: "SA-MP 0.3.7-R5", clientVersion: "SA-MP 0.3.7" },
    artifacts: {
      screenshots: [{ id: "full", path: "screenshots/full.png", sha256: "a".repeat(64) }]
    },
    cases: CASE_IDS.map((caseId) => ({ caseId, screenshotId: "full" }))
  };
  const measurements = {
    schemaVersion: 1,
    measuredAt: "2026-12-23T00:00:00.000Z",
    measurementMethod: "pixel-ruler",
    evidenceReportSha256: "b".repeat(64),
    screenshotWidth: 1440,
    screenshotHeight: 1120,
    gameViewportPx: { left: 100, top: 80, width: 1280, height: 960 },
    cases: CASE_IDS.map((caseId) => ({
      caseId,
      screenshotId: "full",
      textBoundsPx: { left: 0, top: 0, width: 1, height: 1 },
      boxBoundsPx: { left: 0, top: 0, width: 1, height: 1 }
    }))
  };
  const files = [
    { name: "report.json", webkitRelativePath: "evidence/report.json" },
    { name: "measurements.json", webkitRelativePath: "evidence/measurements.json" },
    { name: "full.png", webkitRelativePath: "evidence/screenshots/full.png" }
  ];
  return { report, measurements, files };
}

test("normalizes selected evidence paths without allowing traversal", () => {
  assert.equal(normalizeSelectedFilePath("evidence/screenshots/full.png"), "screenshots/full.png");
  assert.equal(normalizeSelectedFilePath("report.json"), "report.json");
  assert.throws(() => normalizeSelectedFilePath("evidence/../secret.json"), /unsafe segment/);
  assert.throws(() => normalizeSelectedFilePath("evidence\\secret.json"), /invalid relative path/);
});

test("indexes one selected evidence folder and rejects ambiguous paths", () => {
  const { files } = createFixture();
  const index = indexEvidenceFiles(files);
  assert.equal(index.get("screenshots/full.png"), files[2]);
  assert.throws(() => indexEvidenceFiles([...files, files[2]]), /ambiguous path/);
  assert.throws(() => indexEvidenceFiles([]), /complete evidence folder/);
});

test("binds all six measurements to the exact evidence screenshot paths", () => {
  const { report, measurements, files } = createFixture();
  const model = validateStudioInputs(report, measurements, indexEvidenceFiles(files));
  assert.equal(model.cases.length, 6);
  assert.ok(model.cases.every((item) => item.screenshotId === "full"));
  assert.ok(model.cases.every((item) => item.screenshotPath === "screenshots/full.png"));
  assert.equal(model.screenshotWidth, 1440);
  assert.equal(model.screenshotHeight, 1120);
  validateImageDimensions(model, 1440, 1120);
  assert.throws(() => validateImageDimensions(model, 1920, 1080), /expected 1440x1120/);
});

test("rejects a screenshot ID that differs from the matching runtime evidence case", () => {
  const { report, measurements, files } = createFixture();
  measurements.cases[3].screenshotId = "different";
  assert.throws(
    () => validateStudioInputs(report, measurements, indexEvidenceFiles(files)),
    /uses a different screenshot ID/
  );
});

test("rejects missing screenshots and duplicate case IDs", () => {
  const { report, measurements, files } = createFixture();
  assert.throws(
    () => validateStudioInputs(report, measurements, indexEvidenceFiles(files.slice(0, 2))),
    /missing screenshot/
  );
  const duplicateReport = structuredClone(report);
  duplicateReport.cases[5].caseId = "player-left";
  assert.throws(
    () => validateStudioInputs(duplicateReport, measurements, indexEvidenceFiles(files)),
    /duplicate, or unknown case ID/
  );
});

test("centers the pixel magnifier and clamps its source window at screenshot edges", () => {
  assert.deepEqual(
    getMagnifierSourceRect({ x: 200, y: 200 }, 500, 400),
    { left: 180, top: 185, width: 40, height: 30 }
  );
  assert.deepEqual(
    getMagnifierSourceRect({ x: 0, y: 0 }, 500, 400),
    { left: 0, top: 0, width: 40, height: 30 }
  );
  assert.deepEqual(
    getMagnifierSourceRect({ x: 499, y: 399 }, 500, 400),
    { left: 460, top: 370, width: 40, height: 30 }
  );
  assert.deepEqual(
    getMagnifierSourceRect({ x: 5, y: 5 }, 20, 15),
    { left: 0, top: 0, width: 20, height: 15 }
  );
});

test("rejects invalid pixel magnifier dimensions and coordinates", () => {
  assert.throws(() => getMagnifierSourceRect({ x: Number.NaN, y: 1 }, 100, 100), /finite positive values/);
  assert.throws(() => getMagnifierSourceRect({ x: 1, y: 1 }, 0, 100), /finite positive values/);
  assert.throws(() => getMagnifierSourceRect({ x: 1, y: 1 }, 100, 100, 0, 30), /finite positive values/);
});

test("tracks measurement snapshots with undo, redo, and defensive copies", () => {
  const initial = { viewport: { left: 0 }, cases: [{ id: "global-left", bounds: { width: 1 } }] };
  const history = createSnapshotHistory(initial, 3);
  initial.cases[0].bounds.width = 99;
  assert.equal(history.canUndo(), false);
  assert.equal(history.canRedo(), false);
  assert.equal(history.current().cases[0].bounds.width, 1);

  const first = { viewport: { left: 10 }, cases: [{ id: "global-left", bounds: { width: 20 } }] };
  assert.equal(history.commit(first), true);
  first.cases[0].bounds.width = 500;
  assert.equal(history.current().cases[0].bounds.width, 20);
  assert.equal(history.commit(history.current()), false);

  assert.deepEqual(history.undo(), {
    viewport: { left: 0 },
    cases: [{ id: "global-left", bounds: { width: 1 } }]
  });
  assert.equal(history.canRedo(), true);
  const restored = history.redo();
  assert.equal(restored.cases[0].bounds.width, 20);
  restored.cases[0].bounds.width = -1;
  assert.equal(history.current().cases[0].bounds.width, 20);
});

test("clears redo after a new edit and enforces the bounded undo limit", () => {
  const history = createSnapshotHistory({ value: 0 }, 2);
  history.commit({ value: 1 });
  history.commit({ value: 2 });
  history.commit({ value: 3 });
  assert.equal(history.undo().value, 2);
  assert.equal(history.undo().value, 1);
  assert.equal(history.undo(), null);

  history.undo(); // A no-op at the oldest retained state; the next commit must discard redo.
  assert.equal(history.commit({ value: 7 }), true);
  assert.equal(history.canRedo(), false);
  assert.equal(history.redo(), null);
});

test("resets snapshot history and rejects invalid history limits", () => {
  const history = createSnapshotHistory({ value: 0 });
  history.commit({ value: 1 });
  history.reset({ value: 9 });
  assert.equal(history.current().value, 9);
  assert.equal(history.canUndo(), false);
  assert.equal(history.canRedo(), false);
  assert.throws(() => createSnapshotHistory({}, 0), /between 1 and 1000/);
  assert.throws(() => createSnapshotHistory(null), /must be an object/);
});

test("creates normalized rectangles for reverse-direction pointer drags", () => {
  assert.deepEqual(
    rectangleFromDrag({ x: 220.6, y: 160.3 }, { x: 100.2, y: 80.4 }),
    { left: 100, top: 80, width: 121, height: 80 }
  );
});

test("requires measured rectangles to be larger than one pixel and inside the viewport", () => {
  const viewport = { left: 100, top: 80, width: 1280, height: 960 };
  assert.doesNotThrow(() => validateMeasurementRect(
    { left: 120, top: 100, width: 40, height: 20 }, "text", viewport
  ));
  assert.throws(() => validateMeasurementRect(
    { left: 120, top: 100, width: 1, height: 20 }, "text", viewport
  ), /greater than one pixel/);
  assert.throws(() => validateMeasurementRect(
    { left: 99, top: 100, width: 40, height: 20 }, "text", viewport
  ), /outside the declared game viewport/);
});

test("reports unfinished measurements and accepts six completed cases", () => {
  const { measurements } = createFixture();
  assert.equal(collectMeasurementErrors(measurements).length, 12);
  for (const item of measurements.cases) {
    item.textBoundsPx = { left: 120, top: 100, width: 30, height: 18 };
    item.boxBoundsPx = { left: 112, top: 96, width: 140, height: 42 };
  }
  assert.deepEqual(collectMeasurementErrors(measurements), []);
});

test("validates an operator-supplied viewport against the full screenshot", () => {
  const { measurements } = createFixture();
  assert.deepEqual(
    validateViewport(measurements, { left: "100", top: "80", width: "1280", height: "960" }),
    { left: 100, top: 80, width: 1280, height: 960 }
  );
  assert.throws(
    () => validateViewport(measurements, { left: "100", top: "80", width: "1400", height: "960" }),
    /inside the full screenshot/
  );
});

test("validates the local server port", () => {
  assert.equal(parsePort(undefined), 4173);
  assert.equal(parsePort("8080"), 8080);
  assert.throws(() => parsePort("80"), /between 1024 and 65535/);
  assert.throws(() => parsePort("not-a-port"), /integer/);
});

test("serves only the local studio assets with restrictive browser security headers", async (t) => {
  const server = createMeasurementStudioServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = "http://127.0.0.1:" + address.port;
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  const page = await fetch(origin + "/");
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-type"), /text\/html/);
  assert.match(page.headers.get("content-security-policy"), /connect-src 'none'/);
  assert.equal(page.headers.get("x-content-type-options"), "nosniff");

  const script = await fetch(origin + "/app.js");
  assert.equal(script.status, 200);
  assert.match(script.headers.get("content-type"), /javascript/);

  const hiddenPath = await fetch(origin + "/package.json");
  assert.equal(hiddenPath.status, 404);

  const unsupportedMethod = await fetch(origin + "/", { method: "POST" });
  assert.equal(unsupportedMethod.status, 405);
  assert.equal(unsupportedMethod.headers.get("allow"), "GET, HEAD");
});
