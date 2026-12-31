#!/usr/bin/env node
import { createHash } from "node:crypto";
import { readFile, realpath, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { parseTextDrawPawnBuildInfo } from "../dist/src/textdraw/build-provenance.js";
import { validateTextDrawRuntimeEvidence } from "../dist/src/textdraw/runtime-evidence.js";

const SCRIPT_DIRECTORY = dirname(fileURLToPath(import.meta.url));
const ROOT_DIRECTORY = resolve(SCRIPT_DIRECTORY, "..");
const EXPECTED_CASES = Object.freeze([
  "global-left",
  "global-center",
  "global-right",
  "player-left",
  "player-center",
  "player-right"
]);
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function printUsage() {
  console.log([
    "Create a six-case pixel-measurement template from a verified TextDraw evidence report.",
    "",
    "Usage:",
    "  npm run textdraw:geometry:measurements:create -- --evidence-root <directory>",
    "    --report <relative-report.json> --viewport <left,top,width,height>",
    "    [--output <relative-output.json>]",
    "",
    "The command verifies report/log/build/screenshot hashes and reads PNG dimensions.",
    "It fills report hash, screenshot IDs, and image dimensions automatically.",
    "Pixel rectangles remain placeholders and require manual measurement.",
    "The viewport rectangle must be measured by the operator; it is never inferred."
  ].join("\n"));
}

function parseArguments(argv) {
  const values = new Map();
  const valueOptions = new Set(["--evidence-root", "--report", "--viewport", "--output"]);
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

  for (const required of ["--evidence-root", "--report", "--viewport"]) {
    if (!values.has(required)) throw new Error("Missing required option: " + required);
  }
  return { help: false, values };
}

function sha256(content) {
  return createHash("sha256").update(content).digest("hex");
}

function ensureRelativePath(path, label) {
  if (
    typeof path !== "string" ||
    path.length === 0 ||
    isAbsolute(path) ||
    path.includes("\\") ||
    path.includes("\0") ||
    path.split("/").some((part) => part === "" || part === "." || part === "..")
  ) {
    throw new Error(label + " must be a safe relative path using forward slashes.");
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

function parseViewport(value) {
  const parts = value.split(",");
  if (parts.length !== 4 || parts.some((part) => part.trim() === "")) {
    throw new Error("--viewport must use left,top,width,height.");
  }
  const [left, top, width, height] = parts.map((part) => Number(part.trim()));
  if (
    ![left, top, width, height].every(Number.isFinite) ||
    left < 0 || top < 0 || width <= 0 || height <= 0
  ) {
    throw new Error("--viewport values must be finite; left/top cannot be negative and width/height must be positive.");
  }
  return { left, top, width, height };
}

function readPngDimensions(buffer, label) {
  if (
    buffer.length < 24 ||
    !buffer.subarray(0, 8).equals(PNG_SIGNATURE) ||
    buffer.readUInt32BE(8) !== 13 ||
    buffer.toString("ascii", 12, 16) !== "IHDR"
  ) {
    throw new Error(label + " must be a PNG with an IHDR header.");
  }
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  if (width < 1 || height < 1 || width > 32768 || height > 32768) {
    throw new Error(label + " has unsupported PNG dimensions.");
  }
  return { width, height };
}

async function verifyBuildProvenance(root, report) {
  const artifacts = report.artifacts;
  if (!artifacts.buildInfo || !artifacts.compilerInput || !artifacts.probeBinary) {
    throw new Error("Measurement template creation requires complete CI build provenance.");
  }

  const buildInfoBuffer = await verifyDescriptor(root, artifacts.buildInfo, "Build provenance");
  const compilerInputBuffer = await verifyDescriptor(root, artifacts.compilerInput, "Generated Pawn compiler input");
  const probeBinaryBuffer = await verifyDescriptor(root, artifacts.probeBinary, "Compiled TextDraw probe");
  const buildInfoText = new TextDecoder("utf-8", { fatal: true }).decode(buildInfoBuffer);
  const provenance = parseTextDrawPawnBuildInfo(buildInfoText);
  const target = provenance.targets[report.probe.buildTarget];
  if (!target) throw new Error("Build manifest does not contain the report's probe target.");

  const mismatches = [];
  if (report.probe.sourceCommit !== provenance.sourceCommit) mismatches.push("sourceCommit");
  if (report.probe.sourceSha256 !== provenance.probeSourceSha256) mismatches.push("sourceSha256");
  if (report.probe.pawnCompilerVersion !== provenance.pawnCompilerVersion) mismatches.push("pawnCompilerVersion");
  if (report.probe.compilerInputSha256 !== target.compilerInputSha256) mismatches.push("compilerInputSha256");
  if (report.probe.probeArtifactSha256 !== target.artifactSha256) mismatches.push("probeArtifactSha256");
  if (artifacts.compilerInput.path !== target.compilerInputPath) mismatches.push("compilerInput.path");
  if (sha256(compilerInputBuffer) !== target.compilerInputSha256) mismatches.push("compilerInput file hash");
  if (artifacts.probeBinary.path !== target.artifactPath) mismatches.push("probeBinary.path");
  if (sha256(probeBinaryBuffer) !== target.artifactSha256) mismatches.push("probeBinary file hash");
  if (mismatches.length > 0) {
    throw new Error("Runtime evidence does not match the build manifest: " + mismatches.join(", ") + ".");
  }
}

function createPlaceholderRect() {
  return { left: 0, top: 0, width: 1, height: 1 };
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
  const reportBuffer = await readContainedFile(evidenceRoot, reportPath, "Runtime evidence report");
  const report = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(reportBuffer));

  const ajv = new Ajv2020({ allErrors: true, strict: false, validateFormats: true });
  addFormats(ajv);
  const evidenceSchema = JSON.parse(await readFile(
    resolve(ROOT_DIRECTORY, "schemas/textdraw-runtime-evidence.schema.json"),
    "utf8"
  ));
  const measurementsSchema = JSON.parse(await readFile(
    resolve(ROOT_DIRECTORY, "schemas/textdraw-geometry-measurements.schema.json"),
    "utf8"
  ));
  validateSchema(ajv, evidenceSchema, report, "Runtime evidence report");

  const serverLogBuffer = await verifyDescriptor(evidenceRoot, report.artifacts.serverLog, "Server log");
  const serverLogText = new TextDecoder("utf-8", { fatal: true }).decode(serverLogBuffer);
  const evidenceValidation = validateTextDrawRuntimeEvidence(report, serverLogText);
  if (!evidenceValidation.valid) {
    throw new Error(
      "Runtime evidence does not match its probe log:\n" +
      evidenceValidation.errors.map((error) => " - " + error).join("\n")
    );
  }
  await verifyBuildProvenance(evidenceRoot, report);

  const screenshotsById = new Map();
  for (const screenshot of report.artifacts.screenshots) {
    if (screenshotsById.has(screenshot.id)) throw new Error("Duplicate screenshot ID: " + screenshot.id + ".");
    const imageBuffer = await verifyDescriptor(evidenceRoot, screenshot, "Screenshot " + screenshot.id);
    const dimensions = readPngDimensions(imageBuffer, "Screenshot " + screenshot.id);
    screenshotsById.set(screenshot.id, dimensions);
  }

  const reportCases = new Map(report.cases.map((item) => [item.caseId, item]));
  const usedScreenshotIds = new Set(EXPECTED_CASES.map((caseId) => {
    const item = reportCases.get(caseId);
    if (!item) throw new Error("Runtime report is missing case " + caseId + ".");
    if (!screenshotsById.has(item.screenshotId)) {
      throw new Error("Case " + caseId + " references an unknown screenshot ID.");
    }
    return item.screenshotId;
  }));

  const usedDimensions = [...usedScreenshotIds].map((id) => ({ id, ...screenshotsById.get(id) }));
  const firstDimensions = usedDimensions[0];
  if (usedDimensions.some((item) =>
    item.width !== firstDimensions.width || item.height !== firstDimensions.height
  )) {
    throw new Error("All screenshots referenced by the six cases must have identical dimensions.");
  }

  const viewport = parseViewport(values.get("--viewport"));
  if (
    viewport.left + viewport.width > firstDimensions.width ||
    viewport.top + viewport.height > firstDimensions.height
  ) {
    throw new Error("The supplied game viewport must fit inside the screenshot dimensions.");
  }

  const measurements = {
    schemaVersion: 1,
    measuredAt: new Date().toISOString(),
    measurementMethod: "pixel-ruler",
    evidenceReportSha256: sha256(reportBuffer),
    screenshotWidth: firstDimensions.width,
    screenshotHeight: firstDimensions.height,
    gameViewportPx: viewport,
    cases: EXPECTED_CASES.map((caseId) => {
      const item = reportCases.get(caseId);
      return {
        caseId,
        screenshotId: item.screenshotId,
        textBoundsPx: createPlaceholderRect(),
        boxBoundsPx: createPlaceholderRect()
      };
    }),
    operatorNotes: [
      "AUTO-GENERATED TEMPLATE ONLY. The pixel rectangles are placeholders, not measurements.",
      "Replace every textBoundsPx and boxBoundsPx rectangle using the exact referenced screenshots.",
      "The viewport was supplied by the operator and must be independently checked.",
      "Do not run geometry analysis until every rectangle has been measured and reviewed."
    ].join(" ")
  };
  validateSchema(ajv, measurementsSchema, measurements, "Generated geometry measurement set");

  const outputPath = values.get("--output") ?? "measurements.json";
  ensureRelativePath(outputPath, "Output path");
  if (!outputPath.endsWith(".json")) throw new Error("Output path must end in .json.");
  const resolvedOutput = resolve(evidenceRoot, outputPath);
  assertContained(evidenceRoot, resolvedOutput, "Output path");
  const outputParent = await realpath(dirname(resolvedOutput));
  assertContained(evidenceRoot, outputParent, "Output directory symlink");
  await writeFile(resolvedOutput, JSON.stringify(measurements, null, 2) + "\n", { flag: "wx" });

  console.log("[created] " + resolvedOutput);
  console.log("Evidence report SHA-256: " + measurements.evidenceReportSha256);
  console.log("Screenshot dimensions: " + measurements.screenshotWidth + "x" + measurements.screenshotHeight);
  console.log("Game viewport: left=" + viewport.left + " top=" + viewport.top +
    " width=" + viewport.width + " height=" + viewport.height);
  console.log("Cases mapped: " + measurements.cases.length + "/6");
  console.log("Pixel rectangles: placeholders only; manual measurement required.");
}

main().catch((error) => {
  console.error("[textdraw-geometry:measurements:create] " +
    (error instanceof Error ? error.message : String(error)));
  process.exitCode = 1;
});
