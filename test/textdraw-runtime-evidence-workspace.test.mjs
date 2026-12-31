import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = join(ROOT, "scripts", "prepare-textdraw-runtime-evidence.mjs");

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

async function createBuildArtifact(root) {
  const sampInput = Buffer.from("#define SAMP_AI_PROBE_TARGET_SAMP_COMPAT\n// fixture Pawn input\n");
  const sampAmx = Buffer.from([0x41, 0x4d, 0x58, 0x01, 0x02]);
  const openmpInput = Buffer.from("#define SAMP_AI_PROBE_TARGET_OPEN_MP\n// fixture Pawn input\n");
  const openmpAmx = Buffer.from([0x41, 0x4d, 0x58, 0x03, 0x04]);

  await mkdir(join(root, "samp"), { recursive: true });
  await mkdir(join(root, "openmp"), { recursive: true });
  await writeFile(join(root, "samp", "textdraw_native_probe.generated.pwn"), sampInput);
  await writeFile(join(root, "samp", "textdraw_native_probe.amx"), sampAmx);
  await writeFile(join(root, "openmp", "textdraw_native_probe.generated.pwn"), openmpInput);
  await writeFile(join(root, "openmp", "textdraw_native_probe.amx"), openmpAmx);

  const buildInfo = [
    "SAMP.AI Pawn build provenance",
    "Source commit: " + "a".repeat(40),
    "Pawn compiler: openmultiplayer/compiler v3.10.11",
    "SA-MP target: openmultiplayer/omp-stdlib@fixture",
    "open.mp target: openmultiplayer/omp-stdlib@fixture",
    "TextDraw probe source SHA-256: " + "b".repeat(64),
    "SA-MP TextDraw probe compiler input: samp/textdraw_native_probe.generated.pwn",
    "SA-MP TextDraw probe compiler input SHA-256: " + sha256(sampInput),
    "SA-MP TextDraw probe artifact: samp/textdraw_native_probe.amx",
    "SA-MP TextDraw probe artifact SHA-256: " + sha256(sampAmx),
    "open.mp TextDraw probe compiler input: openmp/textdraw_native_probe.generated.pwn",
    "open.mp TextDraw probe compiler input SHA-256: " + sha256(openmpInput),
    "open.mp TextDraw probe artifact: openmp/textdraw_native_probe.amx",
    "open.mp TextDraw probe artifact SHA-256: " + sha256(openmpAmx)
  ].join("\n") + "\n";
  await writeFile(join(root, "build-info.txt"), buildInfo);
  return { sampInput, sampAmx, openmpInput, openmpAmx };
}

function runCli(args, cwd) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: "utf8"
  });
}

async function makeTemp(t) {
  const root = await mkdtemp(join(ROOT, ".textdraw-evidence-workspace-test-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  return root;
}

test("prepares independent SA-MP and open.mp workspaces with verified artifacts", async (t) => {
  const temp = await makeTemp(t);
  const artifacts = join(temp, "build-artifacts");
  const { sampInput, sampAmx, openmpInput, openmpAmx } = await createBuildArtifact(artifacts);
  const output = join(temp, "prepared");
  const outputArg = relative(ROOT, output);

  const result = runCli([
    "--artifacts-root", artifacts,
    "--output-root", outputArg,
    "--runtime", "both"
  ], ROOT);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /\[created\]/);
  assert.match(result.stdout, /No server, client, filterscript, log, or screenshot was started or fabricated/);

  for (const [folder, input, amx] of [
    ["samp", sampInput, sampAmx],
    ["openmp", openmpInput, openmpAmx]
  ]) {
    const evidenceRoot = join(output, folder);
    assert.equal(await readFile(join(evidenceRoot, folder, "textdraw_native_probe.generated.pwn"), "utf8"), input.toString("utf8"));
    assert.deepEqual(await readFile(join(evidenceRoot, folder, "textdraw_native_probe.amx")), amx);
    assert.ok((await readFile(join(evidenceRoot, "build-info.txt"), "utf8")).includes("Source commit: " + "a".repeat(40)));
    const checklist = await readFile(join(evidenceRoot, "OPERATOR_CHECKLIST.md"), "utf8");
    assert.match(checklist, /disposable\/test server/);
    assert.match(checklist, /\/tdprobe/);
    assert.match(checklist, /\/tdprobe_stop/);
    assert.match(checklist, /--require-visual-pass/);
    assert.ok((await readFile(join(evidenceRoot, "screenshots", "README.md"), "utf8")).includes("original PNG"));
    assert.equal(checklist.includes("event=started"), true);
  }

  const rootReadme = await readFile(join(output, "README.md"), "utf8");
  assert.match(rootReadme, /separate workspace/);
  assert.match(rootReadme, /samp\//);
  assert.match(rootReadme, /openmp\//);
});

test("prepares only the explicitly selected runtime", async (t) => {
  const temp = await makeTemp(t);
  const artifacts = join(temp, "build-artifacts");
  await createBuildArtifact(artifacts);
  const output = join(temp, "samp-only");

  const result = runCli([
    "--artifacts-root", artifacts,
    "--output-root", relative(ROOT, output),
    "--runtime", "samp"
  ], ROOT);
  assert.equal(result.status, 0, result.stderr);
  assert.ok((await readFile(join(output, "samp", "OPERATOR_CHECKLIST.md"), "utf8")).includes("SA-MP"));
  await assert.rejects(readFile(join(output, "openmp", "OPERATOR_CHECKLIST.md")), { code: "ENOENT" });
});

test("rejects a tampered generated compiler input before creating a workspace", async (t) => {
  const temp = await makeTemp(t);
  const artifacts = join(temp, "build-artifacts");
  await createBuildArtifact(artifacts);
  await writeFile(join(artifacts, "samp", "textdraw_native_probe.generated.pwn"), "tampered");
  const output = join(temp, "should-not-exist");

  const result = runCli([
    "--artifacts-root", artifacts,
    "--output-root", relative(ROOT, output),
    "--runtime", "samp"
  ], ROOT);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /SHA-256 does not match build-info/);
  await assert.rejects(readFile(join(output, "README.md")), { code: "ENOENT" });
});

test("rejects build artifacts whose symlink escapes the artifact root", async (t) => {
  const temp = await makeTemp(t);
  const artifacts = join(temp, "build-artifacts");
  const files = await createBuildArtifact(artifacts);
  const outside = join(temp, "outside.amx");
  await writeFile(outside, files.sampAmx);
  await rm(join(artifacts, "samp", "textdraw_native_probe.amx"));
  await symlink(outside, join(artifacts, "samp", "textdraw_native_probe.amx"));
  const output = join(temp, "should-not-exist");

  const result = runCli([
    "--artifacts-root", artifacts,
    "--output-root", relative(ROOT, output),
    "--runtime", "samp"
  ], ROOT);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /symlink escapes its root directory/);
});

test("refuses to overwrite an existing output directory", async (t) => {
  const temp = await makeTemp(t);
  const artifacts = join(temp, "build-artifacts");
  await createBuildArtifact(artifacts);
  const output = join(temp, "existing");
  await mkdir(output);
  await writeFile(join(output, "keep.txt"), "do-not-overwrite");

  const result = runCli([
    "--artifacts-root", artifacts,
    "--output-root", relative(ROOT, output),
    "--runtime", "both"
  ], ROOT);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Output directory already exists/);
  assert.equal(await readFile(join(output, "keep.txt"), "utf8"), "do-not-overwrite");
});

test("rejects unsupported targets and unsafe output paths", async (t) => {
  const temp = await makeTemp(t);
  const artifacts = join(temp, "build-artifacts");
  await createBuildArtifact(artifacts);

  const invalidRuntime = runCli([
    "--artifacts-root", artifacts,
    "--output-root", relative(ROOT, join(temp, "bad-runtime")),
    "--runtime", "gta"
  ], ROOT);
  assert.equal(invalidRuntime.status, 1);
  assert.match(invalidRuntime.stderr, /must be samp, open.mp, or both/);

  const unsafeOutput = runCli([
    "--artifacts-root", artifacts,
    "--output-root", "../outside"
  ], ROOT);
  assert.equal(unsafeOutput.status, 1);
  assert.match(unsafeOutput.stderr, /safe relative path/);
});
