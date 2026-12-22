import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

const generatorPath = resolve("scripts/create-textdraw-runtime-evidence.mjs");
const validatorPath = resolve("scripts/validate-textdraw-runtime-evidence.mjs");
const runId = "4321-1";
const vectors = [
  { scope: "global", alignment: 1, createX: 55, createY: 75, textSizeX: 250, textSizeY: 145, handle: 10 },
  { scope: "global", alignment: 2, createX: 320, createY: 155, textSizeX: 95, textSizeY: 40, handle: 11 },
  { scope: "global", alignment: 3, createX: 585, createY: 235, textSizeX: 350, textSizeY: 315, handle: 12 },
  { scope: "player", alignment: 1, createX: 55, createY: 310, textSizeX: 250, textSizeY: 145, handle: 1 },
  { scope: "player", alignment: 2, createX: 320, createY: 365, textSizeX: 95, textSizeY: 40, handle: 2 },
  { scope: "player", alignment: 3, createX: 585, createY: 420, textSizeX: 350, textSizeY: 315, handle: 3 }
];

function createLog() {
  const lines = [
    "[SAMP.AI.TDPROBE] event=started target=samp-compat run_id=" + runId +
      " owner=7 global_count=3 player_count=3 timeout_ms=90000"
  ];

  for (const item of vectors) {
    lines.push(
      "[SAMP.AI.TDPROBE] event=created target=samp-compat run_id=" + runId +
      " scope=" + item.scope + " owner=7 alignment=" + item.alignment +
      " create_x=" + item.createX + " create_y=" + item.createY +
      " text_size_x=" + item.textSizeX + " text_size_y=" + item.textSizeY +
      " handle=" + item.handle
    );
  }

  for (const alignment of [1, 2, 3]) {
    const global = vectors.find((item) => item.scope === "global" && item.alignment === alignment);
    const player = vectors.find((item) => item.scope === "player" && item.alignment === alignment);
    lines.push(
      "[SAMP.AI.TDPROBE] event=show_requested target=samp-compat run_id=" + runId +
      " owner=7 alignment=" + alignment +
      " global_handle=" + global.handle + " player_handle=" + player.handle
    );
  }

  lines.push(
    "[SAMP.AI.TDPROBE] event=stopped target=samp-compat run_id=" + runId +
      " owner=7 stopped_by=7"
  );
  return lines.join("\n") + "\n";
}

const compilerInputBytes = Buffer.from("generated-pawn-compiler-input", "utf8");
const probeBinaryBytes = Buffer.from("compiled-textdraw-probe-amx", "utf8");
const fingerprint = (content) => createHash("sha256").update(content).digest("hex");

function createBuildInfo() {
  return [
    "SAMP.AI Pawn build provenance",
    "Source commit: " + "d".repeat(40),
    "Pawn compiler: openmultiplayer/compiler v3.10.11",
    "SA-MP target: openmultiplayer/omp-stdlib@fixture (SA-MP-compatible native surface)",
    "open.mp target: openmultiplayer/omp-stdlib@fixture",
    "TextDraw probe source SHA-256: " + "e".repeat(64),
    "SA-MP TextDraw probe compiler input: samp/textdraw_native_probe.generated.pwn",
    "SA-MP TextDraw probe compiler input SHA-256: " + fingerprint(compilerInputBytes),
    "SA-MP TextDraw probe artifact: samp/textdraw_native_probe.amx",
    "SA-MP TextDraw probe artifact SHA-256: " + fingerprint(probeBinaryBytes),
    "open.mp TextDraw probe compiler input: openmp/textdraw_native_probe.generated.pwn",
    "open.mp TextDraw probe compiler input SHA-256: " + "b".repeat(64),
    "open.mp TextDraw probe artifact: openmp/textdraw_native_probe.amx",
    "open.mp TextDraw probe artifact SHA-256: " + "c".repeat(64)
  ].join("\n") + "\n";
}

function commonArguments(root) {
  return [
    "--evidence-root", root,
    "--log", "server.log",
    "--build-info", "build-info.txt",
    "--run-id", runId,
    "--runtime", "samp",
    "--runtime-version", "SA-MP 0.3.7-R5",
    "--server-build", "integration-test-build",
    "--client-version", "SA-MP 0.3.7",
    "--client-platform", "windows",
    "--screenshot", "full=screenshots/full-screen.png",
    "--screenshot", "detail=screenshots/alignment-detail.png",
    "--case-screenshot", "player-right=detail"
  ];
}

test("CLI creates a hash-verified report that the evidence validator accepts", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "samp-ai-textdraw-evidence-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "screenshots"));
  await mkdir(join(root, "samp"));
  const logBuffer = Buffer.from(createLog(), "utf8");
  const fullScreenshot = Buffer.from("fake-image-bytes-full");
  const detailScreenshot = Buffer.from("fake-image-bytes-detail");

  const buildInfoBuffer = Buffer.from(createBuildInfo(), "utf8");
  await writeFile(join(root, "server.log"), logBuffer);
  await writeFile(join(root, "build-info.txt"), buildInfoBuffer);
  await writeFile(join(root, "samp", "textdraw_native_probe.generated.pwn"), compilerInputBytes);
  await writeFile(join(root, "samp", "textdraw_native_probe.amx"), probeBinaryBytes);
  await writeFile(join(root, "screenshots", "full-screen.png"), fullScreenshot);
  await writeFile(join(root, "screenshots", "alignment-detail.png"), detailScreenshot);

  const generatedOutput = execFileSync(
    process.execPath,
    [generatorPath, ...commonArguments(root)],
    { cwd: process.cwd(), encoding: "utf8" }
  );
  assert.match(generatedOutput, /\[created\]/);
  assert.match(generatedOutput, /visual status: pending/i);

  const reportPath = join(root, "report.json");
  const report = JSON.parse(await readFile(reportPath, "utf8"));
  const hash = (content) => createHash("sha256").update(content).digest("hex");
  assert.equal(report.artifacts.serverLog.sha256, hash(logBuffer));
  assert.equal(report.artifacts.buildInfo.sha256, hash(buildInfoBuffer));
  assert.equal(report.artifacts.compilerInput.sha256, hash(compilerInputBytes));
  assert.equal(report.artifacts.probeBinary.sha256, hash(probeBinaryBytes));
  assert.equal(report.probe.sourceCommit, "d".repeat(40));
  assert.equal(report.probe.sourceSha256, "e".repeat(64));
  assert.equal(report.probe.compilerInputSha256, hash(compilerInputBytes));
  assert.equal(report.probe.probeArtifactSha256, hash(probeBinaryBytes));
  assert.equal(report.artifacts.screenshots[0].sha256, hash(fullScreenshot));
  assert.equal(report.artifacts.screenshots[1].sha256, hash(detailScreenshot));
  assert.equal(report.cases.length, 6);
  assert.equal(
    report.cases.find((item) => item.caseId === "player-right").screenshotId,
    "detail"
  );
  assert.ok(report.cases.every((item) =>
    Object.values(item.visualReview).every((verdict) => verdict === "not-reviewed")
  ));

  const validatorResult = execFileSync(
    process.execPath,
    [validatorPath, reportPath, "--evidence-root", root],
    { cwd: process.cwd(), encoding: "utf8" }
  );
  assert.match(validatorResult, /\[valid\]/);
  assert.match(validatorResult, /Visual status: pending/);

  // Editing report fingerprints without changing the referenced CI manifest must fail.
  const originalSourceCommit = report.probe.sourceCommit;
  report.probe.sourceCommit = "9".repeat(40);
  await writeFile(reportPath, JSON.stringify(report, null, 2) + "\n");
  const provenanceMismatch = spawnSync(
    process.execPath,
    [validatorPath, reportPath, "--evidence-root", root],
    { cwd: process.cwd(), encoding: "utf8" }
  );
  assert.equal(provenanceMismatch.status, 1);
  assert.match(provenanceMismatch.stderr, /provenance does not match build-info/);
  report.probe.sourceCommit = originalSourceCommit;
  await writeFile(reportPath, JSON.stringify(report, null, 2) + "\n");

  const pendingResult = spawnSync(
    process.execPath,
    [validatorPath, reportPath, "--evidence-root", root, "--require-visual-pass"],
    { cwd: process.cwd(), encoding: "utf8" }
  );
  assert.equal(pendingResult.status, 1);
  assert.match(pendingResult.stderr, /\[review-required\]/);

  for (const item of report.cases) {
    item.visualReview.textVisible = "pass";
    item.visualReview.alignment = "pass";
    item.visualReview.box = "pass";
    item.visualReview.clipping = "pass";
  }
  await writeFile(reportPath, JSON.stringify(report, null, 2) + "\n");

  const passedResult = execFileSync(
    process.execPath,
    [validatorPath, reportPath, "--evidence-root", root, "--require-visual-pass"],
    { cwd: process.cwd(), encoding: "utf8" }
  );
  assert.match(passedResult, /\[conformant\]/);
});

test("CLI rejects log paths that escape the evidence root", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "samp-ai-textdraw-evidence-path-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "outside.log"), createLog());

  const argumentsList = commonArguments(root);
  const logIndex = argumentsList.indexOf("--log") + 1;
  argumentsList[logIndex] = "../outside.log";
  const result = spawnSync(
    process.execPath,
    [generatorPath, ...argumentsList],
    { cwd: process.cwd(), encoding: "utf8" }
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /escapes the evidence root/);
});
