#!/usr/bin/env node
import { createHash } from "node:crypto";
import { readFile, realpath, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { createTextDrawRuntimeEvidenceDraft } from "../dist/src/textdraw/runtime-evidence-draft.js";
import { validateTextDrawRuntimeEvidence } from "../dist/src/textdraw/runtime-evidence.js";
import { parseTextDrawPawnBuildInfo } from "../dist/src/textdraw/build-provenance.js";

const SCRIPT_DIRECTORY = dirname(fileURLToPath(import.meta.url));
const SCHEMA_PATH = resolve(SCRIPT_DIRECTORY, "../schemas/textdraw-runtime-evidence.schema.json");

function printUsage() {
  console.log([
    "Create a runtime-evidence report draft from one real TextDraw probe run.",
    "",
    "Usage:",
    "  npm run textdraw:evidence:create -- --evidence-root <directory> --log <relative-path> --run-id <id>",
    "    --runtime <samp|open.mp> --runtime-version <version> --server-build <build>",
    "    --client-version <version> --client-platform <windows|android|linux|other>",
    "    --build-info <relative-path> --screenshot <id=relative-path> [options]",
    "",
    "Options:",
    "  --screenshot <id=relative-path>       Repeat for each captured screenshot (1-12).",
    "  --case-screenshot <case-id=id>         Override a case's screenshot (for example global-left=left).",
    "  --captured-at <ISO-date-time>          Defaults to the draft-generation time.",
    "  --output <filename.json>               Defaults to report.json; file must not already exist.",
    "  --help                                 Show this help.",
    "",
    "Log, build-info, generated compiler input, AMX, and screenshot paths are relative to --evidence-root.",
    "The matching compiler input and AMX binary must be present from the same CI artifact as build-info.txt.",
    "Native arguments, handles, owner, build target, and cleanup method come from the selected run.",
    "Visual verdicts are always initialized to not-reviewed and require human screenshot review."
  ].join("\n"));
}

function parseArguments(argv) {
  const values = new Map();
  const repeated = new Map();
  const valueOptions = new Set([
    "--evidence-root",
    "--log",
    "--build-info",
    "--run-id",
    "--runtime",
    "--runtime-version",
    "--server-build",
    "--client-version",
    "--client-platform",
    "--captured-at",
    "--output"
  ]);
  const repeatOptions = new Set(["--screenshot", "--case-screenshot"]);

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--help" || argument === "-h") return { help: true };
    if (valueOptions.has(argument)) {
      const next = argv[index + 1];
      if (!next || next.startsWith("--")) throw new Error(argument + " requires a value.");
      if (values.has(argument)) throw new Error(argument + " may only be supplied once.");
      values.set(argument, next);
      index += 1;
      continue;
    }
    if (repeatOptions.has(argument)) {
      const next = argv[index + 1];
      if (!next || next.startsWith("--")) throw new Error(argument + " requires a value.");
      const current = repeated.get(argument) ?? [];
      current.push(next);
      repeated.set(argument, current);
      index += 1;
      continue;
    }
    throw new Error("Unknown option: " + argument);
  }

  const required = [
    "--evidence-root",
    "--log",
    "--build-info",
    "--run-id",
    "--runtime",
    "--runtime-version",
    "--server-build",
    "--client-version",
    "--client-platform"
  ];
  for (const option of required) {
    if (!values.has(option)) throw new Error("Missing required option: " + option);
  }
  if ((repeated.get("--screenshot") ?? []).length === 0) {
    throw new Error("At least one --screenshot id=relative-path option is required.");
  }

  return { help: false, values, repeated };
}

function parseKeyValue(value, label) {
  const separator = value.indexOf("=");
  if (separator <= 0 || separator === value.length - 1) {
    throw new Error(label + " must use id=value syntax.");
  }
  return [value.slice(0, separator), value.slice(separator + 1)];
}

function ensureRelativeEvidencePath(relativePath, label) {
  if (
    typeof relativePath !== "string" ||
    relativePath.length === 0 ||
    isAbsolute(relativePath) ||
    relativePath.includes("\\") ||
    relativePath.includes("\0")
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

async function readEvidenceFile(root, relativePath, label) {
  ensureRelativeEvidencePath(relativePath, label);
  const candidate = resolve(root, relativePath);
  assertContained(root, candidate, label);

  // Resolve symlinks before reading so an in-root path cannot point outside the evidence folder.
  const actualPath = await realpath(candidate);
  assertContained(root, actualPath, label + " symlink");
  const metadata = await stat(actualPath);
  if (!metadata.isFile()) throw new Error(label + " is not a regular file: " + relativePath);
  return readFile(actualPath);
}

function sha256(content) {
  return createHash("sha256").update(content).digest("hex");
}

async function main() {
  const parsed = parseArguments(process.argv.slice(2));
  if (parsed.help) {
    printUsage();
    return;
  }

  const values = parsed.values;
  const repeated = parsed.repeated;
  const evidenceRoot = await realpath(values.get("--evidence-root"));
  const logPath = values.get("--log");
  const logBuffer = await readEvidenceFile(evidenceRoot, logPath, "Server log");
  const serverLogText = new TextDecoder("utf-8", { fatal: true }).decode(logBuffer);

  const buildInfoPath = values.get("--build-info");
  const buildInfoBuffer = await readEvidenceFile(evidenceRoot, buildInfoPath, "Build provenance");
  const buildInfoText = new TextDecoder("utf-8", { fatal: true }).decode(buildInfoBuffer);
  const buildProvenance = parseTextDrawPawnBuildInfo(buildInfoText);
  const selectedBuildTarget = values.get("--runtime") === "samp" ? "samp-compat" : "open.mp";
  const targetProvenance = buildProvenance.targets[selectedBuildTarget];
  const compilerInputBuffer = await readEvidenceFile(
    evidenceRoot,
    targetProvenance.compilerInputPath,
    "Generated Pawn compiler input"
  );
  const compilerInputSha256 = sha256(compilerInputBuffer);
  if (compilerInputSha256 !== targetProvenance.compilerInputSha256) {
    throw new Error("Generated Pawn compiler input does not match build-info.txt.");
  }

  const probeBinaryBuffer = await readEvidenceFile(
    evidenceRoot,
    targetProvenance.artifactPath,
    "Compiled TextDraw probe"
  );
  const probeBinarySha256 = sha256(probeBinaryBuffer);
  if (probeBinarySha256 !== targetProvenance.artifactSha256) {
    throw new Error("Compiled TextDraw probe does not match build-info.txt.");
  }

  const screenshots = [];
  for (const descriptor of repeated.get("--screenshot") ?? []) {
    const [id, path] = parseKeyValue(descriptor, "--screenshot");
    const imageBuffer = await readEvidenceFile(evidenceRoot, path, "Screenshot " + id);
    screenshots.push({ id, path, sha256: sha256(imageBuffer) });
  }

  const caseScreenshotIds = {};
  for (const descriptor of repeated.get("--case-screenshot") ?? []) {
    const [caseId, screenshotId] = parseKeyValue(descriptor, "--case-screenshot");
    if (!/^(global|player)-(left|center|right)$/.test(caseId)) {
      throw new Error("Invalid case ID in --case-screenshot: " + caseId);
    }
    if (Object.hasOwn(caseScreenshotIds, caseId)) {
      throw new Error("Duplicate --case-screenshot mapping for " + caseId + ".");
    }
    caseScreenshotIds[caseId] = screenshotId;
  }

  const report = createTextDrawRuntimeEvidenceDraft({
    runId: values.get("--run-id"),
    serverLogText,
    serverLog: {
      path: logPath,
      sha256: sha256(logBuffer)
    },
    buildInfo: {
      path: buildInfoPath,
      sha256: sha256(buildInfoBuffer)
    },
    buildInfoText,
    compilerInput: {
      path: targetProvenance.compilerInputPath,
      sha256: compilerInputSha256
    },
    probeBinary: {
      path: targetProvenance.artifactPath,
      sha256: probeBinarySha256
    },
    screenshots,
    metadata: {
      runtime: values.get("--runtime"),
      runtimeVersion: values.get("--runtime-version"),
      serverBuild: values.get("--server-build"),
      clientVersion: values.get("--client-version"),
      clientPlatform: values.get("--client-platform")
    },
    capturedAt: values.get("--captured-at"),
    caseScreenshotIds
  });

  const schema = JSON.parse(await readFile(SCHEMA_PATH, "utf8"));
  const ajv = new Ajv2020({ allErrors: true, strict: false, validateFormats: true });
  addFormats(ajv);
  const validateSchema = ajv.compile(schema);
  if (!validateSchema(report)) {
    const details = (validateSchema.errors ?? [])
      .map((error) => (error.instancePath || "/") + ": " + (error.message ?? "is invalid"));
    throw new Error("Generated report does not match its JSON Schema:\n" + details.join("\n"));
  }

  const validation = validateTextDrawRuntimeEvidence(report, serverLogText);
  if (!validation.valid) {
    throw new Error(
      "Generated report did not pass log correlation:\n" +
      validation.errors.map((error) => " - " + error).join("\n")
    );
  }

  const outputName = values.get("--output") ?? "report.json";
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.json$/.test(outputName)) {
    throw new Error("--output must be a simple JSON filename inside the evidence root.");
  }
  const outputPath = resolve(evidenceRoot, outputName);
  assertContained(evidenceRoot, outputPath, "Report output");
  await writeFile(outputPath, JSON.stringify(report, null, 2) + "\n", { flag: "wx" });

  console.log("[created] " + outputPath);
  console.log("Run: " + report.probe.runId + " | target: " + report.probe.buildTarget);
  console.log("Build commit: " + report.probe.sourceCommit + " | Pawn compiler: " + report.probe.pawnCompilerVersion);
  console.log("Compiler input SHA-256: " + report.probe.compilerInputSha256);
  console.log("Compiler input: " + report.artifacts.compilerInput.path);
  console.log("Probe artifact: " + report.artifacts.probeBinary.path + " | SHA-256: " + report.probe.probeArtifactSha256);
  console.log("Cases populated from log: " + validation.checkedCases + "/6");
  console.log("Screenshots hash-verified: " + report.artifacts.screenshots.length);
  console.log("Visual status: " + validation.visualStatus + " (human review required)");
  console.log("Next: npm run textdraw:evidence:check -- " + outputPath +
    " --evidence-root " + evidenceRoot);
}

main().catch((error) => {
  console.error("[textdraw-evidence:create] " + (error instanceof Error ? error.message : String(error)));
  process.exitCode = 1;
});
