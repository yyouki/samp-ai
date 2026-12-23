#!/usr/bin/env node
import { readFile, realpath, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { compareTextDrawRuntimeConformance } from "../dist/src/textdraw/runtime-conformance.js";

const SCRIPT_DIRECTORY = dirname(fileURLToPath(import.meta.url));
const ROOT_DIRECTORY = resolve(SCRIPT_DIRECTORY, "..");
const NEWLINE = String.fromCharCode(10);
const BACKSLASH = String.fromCharCode(92);
const NUL = String.fromCharCode(0);

function parseArguments(argv) {
  const values = new Map();
  const options = new Set(["--samp", "--openmp", "--output"]);
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--help" || argument === "-h") return { help: true };
    if (!options.has(argument)) throw new Error("Unknown option: " + argument);
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) throw new Error(argument + " requires a value.");
    if (values.has(argument)) throw new Error(argument + " may only be supplied once.");
    values.set(argument, value);
    index += 1;
  }
  for (const option of ["--samp", "--openmp"]) {
    if (!values.has(option)) throw new Error("Missing required option: " + option);
  }
  return { help: false, values };
}

function ensureContained(root, candidate, label) {
  const relativePath = relative(root, candidate);
  if (relativePath === ".." || relativePath.startsWith(".." + sep) || isAbsolute(relativePath)) {
    throw new Error(label + " escapes the working directory.");
  }
}

async function readContainedJson(root, path, label) {
  if (!path || isAbsolute(path) || path.includes(BACKSLASH) || path.includes(NUL)) {
    throw new Error(label + " must be a relative path using forward slashes.");
  }
  const candidate = resolve(root, path);
  ensureContained(root, candidate, label);
  const actual = await realpath(candidate);
  ensureContained(root, actual, label + " symlink");
  if (!(await stat(actual)).isFile()) throw new Error(label + " is not a regular file.");
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await readFile(actual)));
}

function validateSchema(ajv, schema, value, label) {
  const validate = ajv.compile(schema);
  if (!validate(value)) {
    const details = (validate.errors ?? []).map((item) =>
      (item.instancePath || "/") + ": " + (item.message ?? "is invalid")
    );
    throw new Error(label + " does not match its JSON Schema: " + details.join("; "));
  }
}

async function main() {
  const parsed = parseArguments(process.argv.slice(2));
  if (parsed.help) {
    console.log([
      "Compare independent SA-MP and open.mp TextDraw geometry calibration candidates.",
      "",
      "Usage:",
      "  npm run textdraw:runtime:conformance -- --samp <samp-calibration.json>",
      "    --openmp <openmp-calibration.json> [--output <comparison.json>]",
      "",
      "Both calibrations must use separate real runtime evidence and the same client context.",
      "The result is diagnostic only and never enables native operations."
    ].join(NEWLINE));
    return;
  }

  const root = await realpath(process.cwd());
  const sampPath = parsed.values.get("--samp");
  const openMpPath = parsed.values.get("--openmp");
  const samp = await readContainedJson(root, sampPath, "SA-MP calibration");
  const openMp = await readContainedJson(root, openMpPath, "open.mp calibration");
  const ajv = new Ajv2020({ allErrors: true, strict: false, validateFormats: true });
  addFormats(ajv);
  const calibrationSchema = JSON.parse(await readFile(
    resolve(ROOT_DIRECTORY, "schemas/textdraw-geometry-calibration.schema.json"), "utf8"
  ));
  const resultSchema = JSON.parse(await readFile(
    resolve(ROOT_DIRECTORY, "schemas/textdraw-runtime-conformance.schema.json"), "utf8"
  ));
  validateSchema(ajv, calibrationSchema, samp, "SA-MP calibration");
  validateSchema(ajv, calibrationSchema, openMp, "open.mp calibration");

  const result = compareTextDrawRuntimeConformance(samp, openMp);
  validateSchema(ajv, resultSchema, result, "Runtime conformance comparison");

  const output = parsed.values.get("--output") ?? "textdraw-runtime-conformance.json";
  if (isAbsolute(output) || output.includes(BACKSLASH) || output.includes(NUL)) {
    throw new Error("Output path must be relative and use forward slashes.");
  }
  const resolvedOutput = resolve(root, output);
  ensureContained(root, resolvedOutput, "Output path");
  if (!output.endsWith(".json")) throw new Error("Output path must end in .json.");
  const parent = await realpath(dirname(resolvedOutput));
  ensureContained(root, parent, "Output directory symlink");
  await writeFile(resolvedOutput, JSON.stringify(result, null, 2) + NEWLINE, { flag: "wx" });

  console.log("[created] " + resolvedOutput);
  console.log("Comparison status: " + result.assessment.status);
  for (const [name, comparison] of Object.entries(result.modelComparisons)) {
    console.log(name + ": slope delta=" + comparison.slopeDifferencePercent.toFixed(3) +
      "% | intercept delta=" + comparison.interceptDifferenceNativeUnits.toFixed(3) +
      " | pass=" + comparison.passesThresholds);
  }
  for (const [alignment, comparison] of Object.entries(result.boxOffsetComparisons)) {
    console.log(alignment + " box offset delta: x=" +
      comparison.xDifferenceReferenceUnits.toFixed(3) + " y=" +
      comparison.yDifferenceReferenceUnits.toFixed(3) + " | pass=" + comparison.passesThresholds);
  }
  for (const blocker of result.assessment.blockers) console.log("[review-required] " + blocker);
  console.log("Production enabled: false | independent review required: true");
}

main().catch((error) => {
  console.error("[textdraw:runtime:conformance] " +
    (error instanceof Error ? error.message : String(error)));
  process.exitCode = 1;
});
