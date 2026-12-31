#!/usr/bin/env node
import { createHash } from "node:crypto";
import { readFile, realpath, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { analyzeTextDrawGeometryCalibration } from "../dist/src/textdraw/geometry-calibration.js";
import { validateTextDrawRuntimeEvidence } from "../dist/src/textdraw/runtime-evidence.js";
import { parseTextDrawPawnBuildInfo } from "../dist/src/textdraw/build-provenance.js";

const SCRIPT_DIRECTORY = dirname(fileURLToPath(import.meta.url));
const ROOT_DIRECTORY = resolve(SCRIPT_DIRECTORY, "..");

function printUsage() {
  console.log([
    "Analyze six manually measured TextDraw screenshots against one verified runtime evidence report.",
    "",
    "Usage:",
    "  npm run textdraw:geometry:analyze -- --evidence-root <directory>",
    "    --report <relative-report.json> --measurements <relative-measurements.json>",
    "    [--output <relative-output.json>] [--max-residual <native-units>] [--min-r2 <0.8..1>]",
    "",
    "The report, its server log, screenshots, build manifest, generated Pawn input, and AMX",
    "binary are hash-verified before calibration. Measurements are manually supplied pixel bounds.",
    "The output is a diagnostic/candidate only; this command never enables native operations."
  ].join("\n"));
}

function parseArguments(argv) {
  const values = new Map();
  const valueOptions = new Set([
    "--evidence-root", "--report", "--measurements", "--output", "--max-residual", "--min-r2"
  ]);
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--help" || argument === "-h") return { help: true };
    if (!valueOptions.has(argument)) throw new Error("Unknown option: " + argument);
    const next = argv[index + 1];
    if (!next || next.startsWith("--")) throw new Error(argument + " requires a value.");
    if (values.has(argument)) throw new Error(argument + " may only be supplied once.");
    values.set(argument, next);
    index += 1;
  }

  for (const required of ["--evidence-root", "--report", "--measurements"]) {
    if (!values.has(required)) throw new Error("Missing required option: " + required);
  }

  const maxResidual = values.has("--max-residual")
    ? Number(values.get("--max-residual"))
    : 8;
  const minR2 = values.has("--min-r2")
    ? Number(values.get("--min-r2"))
    : 0.98;
  if (!Number.isFinite(maxResidual) || maxResidual <= 0 || maxResidual > 64) {
    throw new Error("--max-residual must be greater than 0 and no larger than 64.");
  }
  if (!Number.isFinite(minR2) || minR2 < 0.8 || minR2 > 1) {
    throw new Error("--min-r2 must be between 0.8 and 1.");
  }
  return { help: false, values, thresholds: {
    maxAbsoluteResidualNativeUnits: maxResidual,
    minimumRSquared: minR2
  } };
}

function sha256(content) {
  return createHash("sha256").update(content).digest("hex");
}

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function readPngDimensions(buffer, label) {
  if (
    buffer.length < 24 ||
    !buffer.subarray(0, 8).equals(PNG_SIGNATURE) ||
    buffer.readUInt32BE(8) !== 13 ||
    buffer.toString("ascii", 12, 16) !== "IHDR"
  ) {
    throw new Error(label + " must be a PNG with a valid IHDR header.");
  }
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  if (width < 1 || height < 1 || width > 32768 || height > 32768) {
    throw new Error(label + " has unsupported PNG dimensions.");
  }
  return { width, height };
}

function ensureRelativePath(path, label) {
  if (
    typeof path !== "string" || path.length === 0 || isAbsolute(path) ||
    path.includes("\\") || path.includes("\0")
  ) {
    throw new Error(label + " must be a non-empty relative path using forward slashes.");
  }
}

function assertContained(root, candidate, label) {
  const relativeCandidate = relative(root, candidate);
  if (
    relativeCandidate === ".." ||
    relativeCandidate.startsWith(".." + sep) ||
    isAbsolute(relativeCandidate)
  ) {
    throw new Error(label + " escapes the evidence root.");
  }
}

async function readContainedFile(root, path, label) {
  ensureRelativePath(path, label);
  const candidate = resolve(root, path);
  assertContained(root, candidate, label);
  const actualPath = await realpath(candidate);
  assertContained(root, actualPath, label + " symlink");
  const metadata = await stat(actualPath);
  if (!metadata.isFile()) throw new Error(label + " is not a regular file.");
  return readFile(actualPath);
}

async function verifyDescriptor(root, descriptor, label) {
  if (!descriptor || typeof descriptor.path !== "string" || typeof descriptor.sha256 !== "string") {
    throw new Error(label + " descriptor is malformed.");
  }
  const buffer = await readContainedFile(root, descriptor.path, label);
  const actualHash = sha256(buffer);
  if (actualHash !== descriptor.sha256) {
    throw new Error(label + " SHA-256 mismatch for " + descriptor.path + ".");
  }
  return buffer;
}

function validateSchema(ajv, schema, value, label) {
  const validate = ajv.compile(schema);
  if (!validate(value)) {
    const details = (validate.errors ?? [])
      .map((error) => (error.instancePath || "/") + ": " + (error.message ?? "is invalid"));
    throw new Error(label + " does not match its JSON Schema:\n" + details.join("\n"));
  }
}

async function verifyRuntimeEvidence(root, report, reportObject, measurements) {
  const serverLogBuffer = await verifyDescriptor(root, report.artifacts.serverLog, "Server log");
  const serverLogText = new TextDecoder("utf-8", { fatal: true }).decode(serverLogBuffer);

  const screenshotBuffers = new Map();
  for (const screenshot of report.artifacts.screenshots) {
    const buffer = await verifyDescriptor(root, screenshot, "Screenshot " + screenshot.id);
    if (screenshotBuffers.has(screenshot.id)) {
      throw new Error("Runtime evidence contains duplicate screenshot ID: " + screenshot.id + ".");
    }
    screenshotBuffers.set(screenshot.id, buffer);
  }

  const evidenceCasesById = new Map(report.cases.map((item) => [item.caseId, item]));
  for (const measuredCase of measurements.cases) {
    const evidenceCase = evidenceCasesById.get(measuredCase.caseId);
    if (!evidenceCase || evidenceCase.screenshotId !== measuredCase.screenshotId) {
      throw new Error(
        "Measurement " + measuredCase.caseId +
        " references a different screenshot from its runtime evidence case."
      );
    }
    const screenshotBuffer = screenshotBuffers.get(measuredCase.screenshotId);
    if (!screenshotBuffer) {
      throw new Error("Measurement " + measuredCase.caseId + " references an unknown screenshot ID.");
    }
    const dimensions = readPngDimensions(screenshotBuffer, "Screenshot " + measuredCase.screenshotId);
    if (
      dimensions.width !== measurements.screenshotWidth ||
      dimensions.height !== measurements.screenshotHeight
    ) {
      throw new Error(
        "Screenshot " + measuredCase.screenshotId +
        " dimensions do not match the geometry measurement set."
      );
    }
  }

  if (!report.artifacts.buildInfo || !report.artifacts.compilerInput || !report.artifacts.probeBinary) {
    throw new Error("Geometry calibration requires a report with complete CI build provenance.");
  }

  const buildInfoBuffer = await verifyDescriptor(root, report.artifacts.buildInfo, "Build provenance");
  const compilerInputBuffer = await verifyDescriptor(root, report.artifacts.compilerInput, "Generated Pawn compiler input");
  const probeBinaryBuffer = await verifyDescriptor(root, report.artifacts.probeBinary, "Compiled TextDraw probe");
  const buildInfoText = new TextDecoder("utf-8", { fatal: true }).decode(buildInfoBuffer);
  const provenance = parseTextDrawPawnBuildInfo(buildInfoText);
  const target = provenance.targets[report.probe.buildTarget];

  const mismatches = [];
  if (report.probe.sourceCommit !== provenance.sourceCommit) mismatches.push("sourceCommit");
  if (report.probe.sourceSha256 !== provenance.probeSourceSha256) mismatches.push("sourceSha256");
  if (report.probe.pawnCompilerVersion !== provenance.pawnCompilerVersion) mismatches.push("pawnCompilerVersion");
  if (report.probe.compilerInputSha256 !== target.compilerInputSha256) mismatches.push("compilerInputSha256");
  if (report.probe.probeArtifactSha256 !== target.artifactSha256) mismatches.push("probeArtifactSha256");
  if (report.artifacts.compilerInput.path !== target.compilerInputPath) mismatches.push("compilerInput.path");
  if (sha256(compilerInputBuffer) !== target.compilerInputSha256) mismatches.push("compilerInput file hash");
  if (report.artifacts.probeBinary.path !== target.artifactPath) mismatches.push("probeBinary.path");
  if (sha256(probeBinaryBuffer) !== target.artifactSha256) mismatches.push("probeBinary file hash");
  if (mismatches.length > 0) {
    throw new Error("Runtime evidence does not match the build manifest: " + mismatches.join(", ") + ".");
  }

  const validation = validateTextDrawRuntimeEvidence(reportObject, serverLogText);
  if (!validation.valid) {
    throw new Error(
      "Runtime evidence does not match its probe log:\n" +
      validation.errors.map((error) => " - " + error).join("\n")
    );
  }
  return validation;
}

async function main() {
  const parsed = parseArguments(process.argv.slice(2));
  if (parsed.help) {
    printUsage();
    return;
  }

  const values = parsed.values;
  const evidenceRoot = await realpath(values.get("--evidence-root"));
  const reportPath = values.get("--report");
  const measurementsPath = values.get("--measurements");
  const reportBuffer = await readContainedFile(evidenceRoot, reportPath, "Runtime evidence report");
  const measurementsBuffer = await readContainedFile(evidenceRoot, measurementsPath, "Geometry measurements");
  const report = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(reportBuffer));
  const measurements = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(measurementsBuffer));

  const ajv = new Ajv2020({ allErrors: true, strict: false, validateFormats: true });
  addFormats(ajv);
  const evidenceSchema = JSON.parse(await readFile(resolve(ROOT_DIRECTORY, "schemas/textdraw-runtime-evidence.schema.json"), "utf8"));
  const measurementsSchema = JSON.parse(await readFile(resolve(ROOT_DIRECTORY, "schemas/textdraw-geometry-measurements.schema.json"), "utf8"));
  const calibrationSchema = JSON.parse(await readFile(resolve(ROOT_DIRECTORY, "schemas/textdraw-geometry-calibration.schema.json"), "utf8"));
  validateSchema(ajv, evidenceSchema, report, "Runtime evidence report");
  validateSchema(ajv, measurementsSchema, measurements, "Geometry measurement set");

  await verifyRuntimeEvidence(evidenceRoot, report, report, measurements);
  const reportHash = sha256(reportBuffer);
  const measurementHash = sha256(measurementsBuffer);
  const result = analyzeTextDrawGeometryCalibration(
    report,
    measurements,
    reportHash,
    measurementHash,
    parsed.thresholds
  );
  validateSchema(ajv, calibrationSchema, result, "Geometry calibration result");

  const outputPath = values.get("--output") ?? "geometry-calibration.json";
  ensureRelativePath(outputPath, "Output path");
  const resolvedOutput = resolve(evidenceRoot, outputPath);
  assertContained(evidenceRoot, resolvedOutput, "Output path");
  const outputParent = await realpath(dirname(resolvedOutput));
  assertContained(evidenceRoot, outputParent, "Output directory symlink");
  await writeFile(resolvedOutput, JSON.stringify(result, null, 2) + "\n", { flag: "wx" });

  console.log("[created] " + resolvedOutput);
  console.log("Target: " + result.target.runtime + " | client: " + result.target.clientPlatform + " " + result.target.clientVersion);
  console.log("Calibration status: " + result.assessment.status);
  console.log("Visual review passed: " + result.assessment.visualReviewPassed);
  console.log("Affine models passing: " + Object.values(result.models).filter((model) => model.passesThresholds).length + "/4");
  for (const [name, model] of Object.entries(result.models)) {
    console.log(
      name + ": native = " + model.slope.toFixed(6) + " * reference + " +
      model.intercept.toFixed(6) + " | R²=" + model.rSquared.toFixed(5) +
      " | max residual=" + model.maxAbsoluteResidualNativeUnits.toFixed(3)
    );
  }
  for (const blocker of result.assessment.blockers) console.log("[review-required] " + blocker);
  console.log("Production enabled: false | independent review required: true");
}

main().catch((error) => {
  console.error("[textdraw-geometry:analyze] " + (error instanceof Error ? error.message : String(error)));
  process.exitCode = 1;
});
