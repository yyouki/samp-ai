#!/usr/bin/env node
import { createHash } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { validateTextDrawRuntimeEvidence } from "../dist/src/textdraw/runtime-evidence.js";
import { parseTextDrawPawnBuildInfo } from "../dist/src/textdraw/build-provenance.js";

const SCRIPT_DIRECTORY = dirname(fileURLToPath(import.meta.url));
const SCHEMA_PATH = resolve(SCRIPT_DIRECTORY, "../schemas/textdraw-runtime-evidence.schema.json");

function printUsage() {
  console.log([
    "Usage:",
    "  npm run textdraw:evidence:check -- <report.json> [--evidence-root <directory>] [--require-visual-pass]",
    "",
    "The evidence root contains all server log, build-info, generated compiler input, AMX, and screenshot files referenced by the report.",
    "A structurally valid report can still have visualStatus=pending until a human reviews its screenshots."
  ].join("\n"));
}

function parseArguments(argv) {
  let reportPath;
  let evidenceRoot;
  let requireVisualPass = false;

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--help" || argument === "-h") {
      return { help: true };
    }
    if (argument === "--require-visual-pass") {
      requireVisualPass = true;
      continue;
    }
    if (argument === "--evidence-root") {
      const next = argv[index + 1];
      if (!next || next.startsWith("--")) throw new Error("--evidence-root requires a directory path.");
      evidenceRoot = next;
      index += 1;
      continue;
    }
    if (argument.startsWith("--")) throw new Error("Unknown option: " + argument);
    if (reportPath) throw new Error("Only one report file may be supplied.");
    reportPath = argument;
  }

  if (!reportPath) throw new Error("A report JSON path is required.");
  return { reportPath, evidenceRoot, requireVisualPass, help: false };
}

async function resolveEvidencePath(root, relativePath) {
  if (
    typeof relativePath !== "string" ||
    relativePath.length === 0 ||
    isAbsolute(relativePath) ||
    relativePath.includes("\\") ||
    relativePath.includes("\0")
  ) {
    throw new Error("Evidence file paths must be non-empty relative paths using forward slashes.");
  }

  const resolvedRoot = await realpath(root);
  const candidate = resolve(resolvedRoot, relativePath);
  const relativeCandidate = relative(resolvedRoot, candidate);
  if (
    relativeCandidate === ".." ||
    relativeCandidate.startsWith(".." + sep) ||
    isAbsolute(relativeCandidate)
  ) {
    throw new Error("Evidence file path escapes the evidence root: " + relativePath);
  }

  // Resolve symlinks before reading so a file inside the evidence folder cannot point outside it.
  const actualPath = await realpath(candidate);
  const actualRelative = relative(resolvedRoot, actualPath);
  if (
    actualRelative === ".." ||
    actualRelative.startsWith(".." + sep) ||
    isAbsolute(actualRelative)
  ) {
    throw new Error("Evidence symlink escapes the evidence root: " + relativePath);
  }

  const metadata = await stat(actualPath);
  if (!metadata.isFile()) throw new Error("Evidence path is not a regular file: " + relativePath);
  return actualPath;
}

async function verifyEvidenceFile(root, descriptor, label) {
  const actualPath = await resolveEvidencePath(root, descriptor.path);
  const content = await readFile(actualPath);
  const actualHash = createHash("sha256").update(content).digest("hex");
  if (actualHash !== descriptor.sha256) {
    throw new Error(label + " SHA-256 mismatch for " + descriptor.path + ".");
  }
  return content;
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  if (options.help) {
    printUsage();
    return;
  }

  const reportPath = resolve(process.cwd(), options.reportPath);
  const report = JSON.parse(await readFile(reportPath, "utf8"));
  const evidenceRoot = resolve(
    process.cwd(),
    options.evidenceRoot ?? dirname(reportPath)
  );

  const schema = JSON.parse(await readFile(SCHEMA_PATH, "utf8"));
  const ajv = new Ajv2020({ allErrors: true, strict: false, validateFormats: true });
  addFormats(ajv);
  const validateSchema = ajv.compile(schema);
  if (!validateSchema(report)) {
    const details = (validateSchema.errors ?? [])
      .map((error) => (error.instancePath || "/") + ": " + (error.message ?? "is invalid"));
    throw new Error("Report does not match its JSON Schema:\n" + details.join("\n"));
  }

  const serverLogBuffer = await verifyEvidenceFile(
    evidenceRoot,
    report.artifacts.serverLog,
    "Server log"
  );
  const serverLogText = serverLogBuffer.toString("utf8");

  if (report.artifacts.buildInfo) {
    const buildInfoBuffer = await verifyEvidenceFile(
      evidenceRoot,
      report.artifacts.buildInfo,
      "Build provenance"
    );
    const buildInfoText = new TextDecoder("utf-8", { fatal: true }).decode(buildInfoBuffer);
    const provenance = parseTextDrawPawnBuildInfo(buildInfoText);
    const target = provenance.targets[report.probe.buildTarget];
    const compilerInputBuffer = await verifyEvidenceFile(
      evidenceRoot,
      report.artifacts.compilerInput,
      "Generated Pawn compiler input"
    );
    const probeBinaryBuffer = await verifyEvidenceFile(
      evidenceRoot,
      report.artifacts.probeBinary,
      "Compiled TextDraw probe"
    );
    const compilerInputSha256 = createHash("sha256").update(compilerInputBuffer).digest("hex");
    const probeArtifactSha256 = createHash("sha256").update(probeBinaryBuffer).digest("hex");
    const mismatches = [];
    if (report.probe.sourceCommit !== provenance.sourceCommit) mismatches.push("sourceCommit");
    if (report.probe.sourceSha256 !== provenance.probeSourceSha256) mismatches.push("sourceSha256");
    if (report.probe.pawnCompilerVersion !== provenance.pawnCompilerVersion) mismatches.push("pawnCompilerVersion");
    if (report.probe.compilerInputSha256 !== target.compilerInputSha256) mismatches.push("compilerInputSha256");
    if (report.probe.probeArtifactSha256 !== target.artifactSha256) mismatches.push("probeArtifactSha256");
    if (report.artifacts.compilerInput.path !== target.compilerInputPath) mismatches.push("compilerInput.path");
    if (report.artifacts.compilerInput.sha256 !== compilerInputSha256) mismatches.push("compilerInput.sha256");
    if (compilerInputSha256 !== target.compilerInputSha256) mismatches.push("compilerInput file hash");
    if (report.artifacts.probeBinary.path !== target.artifactPath) mismatches.push("probeBinary.path");
    if (report.artifacts.probeBinary.sha256 !== probeArtifactSha256) mismatches.push("probeBinary.sha256");
    if (probeArtifactSha256 !== target.artifactSha256) mismatches.push("probeBinary file hash");
    if (mismatches.length > 0) {
      throw new Error("Report probe provenance does not match build-info.txt or its files: " + mismatches.join(", ") + ".");
    }
  }

  for (const screenshot of report.artifacts.screenshots) {
    await verifyEvidenceFile(evidenceRoot, screenshot, "Screenshot " + screenshot.id);
  }

  const result = validateTextDrawRuntimeEvidence(report, serverLogText);
  if (!result.valid) {
    console.error("[invalid] Runtime evidence report did not match the probe log:");
    for (const error of result.errors) console.error(" - " + error);
    process.exitCode = 1;
    return;
  }

  console.log("[valid] Runtime evidence structure and probe log match.");
  console.log("Runtime: " + report.environment.runtime + " " + report.environment.runtimeVersion);
  console.log("Client: " + report.environment.clientPlatform + " " + report.environment.clientVersion);
  console.log("Cases checked: " + result.checkedCases + "/6");
  console.log("Visual status: " + result.visualStatus);

  if (result.visualStatus === "failed") {
    console.error("[not-conformant] One or more visual checks were marked fail.");
    process.exitCode = 1;
  } else if (options.requireVisualPass && result.visualStatus !== "passed") {
    console.error("[review-required] --require-visual-pass was supplied but visual review is incomplete.");
    process.exitCode = 1;
  } else if (result.visualStatus === "pending") {
    console.log("[review-required] Screenshots are hash-verified, but visual assessment is still pending.");
  } else {
    console.log("[conformant] All six cases passed the recorded visual review.");
  }
}

main().catch((error) => {
  console.error("[textdraw-evidence] " + (error instanceof Error ? error.message : String(error)));
  process.exitCode = 1;
});
