#!/usr/bin/env node
import { createHash } from "node:crypto";
import {
  lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, stat, writeFile
} from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseTextDrawPawnBuildInfo } from "../dist/src/textdraw/build-provenance.js";

const TARGETS = Object.freeze({
  samp: Object.freeze({ buildTarget: "samp-compat", directory: "samp", runtime: "samp", label: "SA-MP" }),
  openmp: Object.freeze({ buildTarget: "open.mp", directory: "openmp", runtime: "open.mp", label: "open.mp" })
});

export function parseArguments(argv) {
  const values = new Map();
  const allowed = new Set(["--artifacts-root", "--output-root", "--runtime"]);
  for (let index = 0; index < argv.length; index += 1) {
    const option = argv[index];
    if (option === "--help" || option === "-h") return { help: true };
    if (!allowed.has(option)) throw new Error("Unknown option: " + option);
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) throw new Error(option + " requires a value.");
    if (values.has(option)) throw new Error(option + " may only be supplied once.");
    values.set(option, value);
    index += 1;
  }
  for (const required of ["--artifacts-root", "--output-root"]) {
    if (!values.has(required)) throw new Error("Missing required option: " + required);
  }
  const runtime = values.get("--runtime") ?? "both";
  if (!["samp", "open.mp", "both"].includes(runtime)) {
    throw new Error("--runtime must be samp, open.mp, or both.");
  }
  return { help: false, values, runtime };
}

function printUsage() {
  console.log([
    "Prepare isolated operator workspaces from one verified samp-ai-pawn-build artifact.",
    "",
    "Usage:",
    "  npm run textdraw:evidence:prepare -- --artifacts-root <build-artifact-directory>",
    "    --output-root <new-directory> [--runtime <samp|open.mp|both>]",
    "",
    "The output directory must not already exist. By default, separate samp/ and openmp/",
    "workspaces are prepared. Each includes only its target's verified Pawn input and AMX probe.",
    "No server is started and no log or screenshot is fabricated."
  ].join("\n"));
}

function sha256(content) {
  return createHash("sha256").update(content).digest("hex");
}

function assertContained(root, candidate, label) {
  const relativeCandidate = relative(root, candidate);
  if (relativeCandidate === ".." || relativeCandidate.startsWith(".." + sep) || isAbsolute(relativeCandidate)) {
    throw new Error(label + " escapes its root directory.");
  }
}

function validateRelativePath(value, label) {
  if (
    typeof value !== "string" || value.length === 0 || isAbsolute(value) ||
    value.includes("\\") || value.includes("\0") ||
    value.split("/").some((part) => part === "" || part === "." || part === "..")
  ) {
    throw new Error(label + " must be a safe relative path.");
  }
}

async function readContainedFile(root, relativePath, label) {
  validateRelativePath(relativePath, label);
  const candidate = resolve(root, relativePath);
  assertContained(root, candidate, label);
  const actualPath = await realpath(candidate);
  assertContained(root, actualPath, label + " symlink");
  const metadata = await stat(actualPath);
  if (!metadata.isFile()) throw new Error(label + " is not a regular file: " + relativePath + ".");
  return readFile(actualPath);
}

async function assertPathDoesNotExist(path, message) {
  try {
    await lstat(path);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return;
    throw error;
  }
  throw new Error(message);
}

function operatorChecklist(target) {
  const targetName = target.directory;
  const runtime = target.runtime;
  const label = target.label;
  const tick = String.fromCharCode(96);
  const lines = [
    "# " + label + " TextDraw runtime evidence checklist",
    "",
    "This is an isolated workspace for one " + label + " server/client combination. It contains verified CI probe files only; live evidence still needs to be captured.",
    "",
    "## Included build files",
    "",
    "- " + tick + "build-info.txt" + tick + ": CI build provenance for both targets.",
    "- " + tick + targetName + "/textdraw_native_probe.generated.pwn" + tick + ": exact generated Pawn compiler input.",
    "- " + tick + targetName + "/textdraw_native_probe.amx" + tick + ": compiled opt-in probe filterscript.",
    "- " + tick + "screenshots/" + tick + ": destination for original PNG captures.",
    "",
    "## Live capture procedure",
    "",
    "1. Use a disposable/test server, not a production server.",
    "2. Install " + tick + targetName + "/textdraw_native_probe.amx" + tick + " as a filterscript using the server's normal filterscript configuration. Do not rename or recompile the AMX file.",
    "3. Start the matching " + label + " server and client. Connect with an RCON administrator account.",
    "4. Run " + tick + "/tdprobe" + tick + ". The probe requests all three global and all three player TextDraws to be shown only to the invoking administrator. It automatically cleans up after 90 seconds.",
    "5. While all six cases are visible, capture an original PNG of the game window as " + tick + "screenshots/full.png" + tick + ". Do not crop, resize, annotate, or recompress the image.",
    "6. Run " + tick + "/tdprobe_stop" + tick + " before timeout where possible. Confirm the matching " + tick + "event=stopped" + tick + " log line and zero remaining probe handles.",
    "7. Copy the complete, unfiltered server log containing " + tick + "[SAMP.AI.TDPROBE]" + tick + " records to this folder as " + tick + "server.log" + tick + ". Preserve the original bytes.",
    "8. Record the actual runtime version/build, server build identifier, client version, and client platform. Do not infer or guess these values.",
    "",
    "For additional close-up PNGs, use extra screenshot IDs. All screenshots used in one measurement set must have identical pixel dimensions and the same game viewport rectangle.",
    "",
    "The run ID has the form " + tick + "<tick>-<sequence>" + tick + ". Find the exact value in the selected " + tick + "event=started" + tick + " log line. The expected build target is " + tick + target.buildTarget + tick + ".",
    "",
    "## Generate the evidence report",
    "",
    "From the repository root, replace every placeholder with actual values from this test:",
    "",
    "~~~bash",
    "npm run textdraw:evidence:create -- \\",
    "  --evidence-root evidence/" + targetName + " \\",
    "  --log server.log \\",
    "  --build-info build-info.txt \\",
    "  --run-id \"<run-id-from-event-started>\" \\",
    "  --runtime " + runtime + " \\",
    "  --runtime-version \"<actual-runtime-version>\" \\",
    "  --server-build \"<actual-server-build-identifier>\" \\",
    "  --client-version \"<actual-client-version>\" \\",
    "  --client-platform windows \\",
    "  --screenshot full=screenshots/full.png",
    "~~~",
    "",
    "Use windows, android, linux, or other for the client platform. Add extra screenshot mappings only when those real files exist.",
    "",
    "## Human review and geometry measurement",
    "",
    "The generated report initializes all 24 visual verdicts to " + tick + "not-reviewed" + tick + ". Open the screenshots and manually review text visibility, alignment, box edges, and clipping for every global/player alignment case. Then run:",
    "",
    "~~~bash",
    "npm run textdraw:evidence:check -- evidence/" + targetName + "/report.json --evidence-root evidence/" + targetName + " --require-visual-pass",
    "~~~",
    "",
    "Only after the report passes visual review should you create and complete " + tick + "measurements.json" + tick + ", use the local TextDraw Measurement Studio if desired, and run the geometry analyzer. Keep this workspace separate from the other runtime's workspace.",
    "",
    "## Limits",
    "",
    "Hashes verify file consistency, not authenticity. A successful report or calibration is evidence-bound and still requires independent review. The probe does not activate a production native TextDraw resolver or modify live server content.",
    ""
  ];
  return lines.join("\n");
}

function workspaceReadme(runtimeKeys) {
  const lines = [
    "# TextDraw runtime evidence workspaces",
    "",
    "Each subfolder is a separate workspace for one runtime. Do not combine SA-MP and open.mp files or screenshots into the same report.",
    ""
  ];
  for (const key of runtimeKeys) {
    const target = TARGETS[key];
    lines.push("- " + target.directory + "/: independent " + target.label + " evidence workspace; follow its OPERATOR_CHECKLIST.md.");
  }
  lines.push(
    "",
    "These folders contain verified probe build files only. Live server logs, screenshots, runtime/client versions, visual review, and manual pixel measurements must come from real test runs.",
    ""
  );
  return lines.join("\n");
}

async function createOneWorkspace(stageRoot, artifactRoot, buildInfoBuffer, provenance, target) {
  const outputDirectory = join(stageRoot, target.directory);
  await mkdir(join(outputDirectory, "screenshots"), { recursive: true });

  const targetProvenance = provenance.targets[target.buildTarget];
  const compilerInput = await readContainedFile(
    artifactRoot, targetProvenance.compilerInputPath, target.label + " generated Pawn compiler input"
  );
  const probeArtifact = await readContainedFile(
    artifactRoot, targetProvenance.artifactPath, target.label + " compiled probe"
  );
  if (sha256(compilerInput) !== targetProvenance.compilerInputSha256) {
    throw new Error(target.label + " generated Pawn compiler input SHA-256 does not match build-info.txt.");
  }
  if (sha256(probeArtifact) !== targetProvenance.artifactSha256) {
    throw new Error(target.label + " probe AMX SHA-256 does not match build-info.txt.");
  }

  await writeFile(join(outputDirectory, "build-info.txt"), buildInfoBuffer, { flag: "wx" });
  const compilerPath = join(outputDirectory, targetProvenance.compilerInputPath);
  const probePath = join(outputDirectory, targetProvenance.artifactPath);
  await mkdir(dirname(compilerPath), { recursive: true });
  await mkdir(dirname(probePath), { recursive: true });
  await writeFile(compilerPath, compilerInput, { flag: "wx" });
  await writeFile(probePath, probeArtifact, { flag: "wx" });
  await writeFile(join(outputDirectory, "OPERATOR_CHECKLIST.md"), operatorChecklist(target), { flag: "wx" });
  await writeFile(join(outputDirectory, "screenshots", "README.md"), [
    "# Screenshot captures",
    "",
    "Save original PNG captures from this exact runtime/client here.",
    "Do not crop, resize, annotate, or recompress originals. Keep all screenshots in one measurement set at identical pixel dimensions and viewport.",
    "The default evidence command expects screenshots/full.png. This README is not a screenshot.",
    ""
  ].join("\n"), { flag: "wx" });

  return {
    runtime: target.runtime,
    evidenceRoot: target.directory,
    compilerInputSha256: sha256(compilerInput),
    probeArtifactSha256: sha256(probeArtifact)
  };
}

async function main() {
  const parsed = parseArguments(process.argv.slice(2));
  if (parsed.help) {
    printUsage();
    return;
  }

  const values = parsed.values;
  const artifactRoot = await realpath(values.get("--artifacts-root"));
  const buildInfoBuffer = await readContainedFile(artifactRoot, "build-info.txt", "Build provenance");
  const buildInfoText = new TextDecoder("utf-8", { fatal: true }).decode(buildInfoBuffer);
  const provenance = parseTextDrawPawnBuildInfo(buildInfoText);
  const selectedTargets = parsed.runtime === "both"
    ? ["samp", "openmp"]
    : [parsed.runtime === "samp" ? "samp" : "openmp"];

  const outputArgument = values.get("--output-root");
  validateRelativePath(outputArgument, "--output-root");
  const outputCandidate = resolve(process.cwd(), outputArgument);
  const outputParent = dirname(outputCandidate);
  await mkdir(outputParent, { recursive: true });
  const realOutputParent = await realpath(outputParent);
  const outputRoot = join(realOutputParent, basename(outputCandidate));
  await assertPathDoesNotExist(outputRoot, "Output directory already exists; choose a new --output-root.");

  const temporaryRoot = await mkdtemp(join(realOutputParent, "." + basename(outputRoot) + ".tmp-"));
  try {
    const prepared = [];
    for (const key of selectedTargets) {
      prepared.push(await createOneWorkspace(
        temporaryRoot, artifactRoot, buildInfoBuffer, provenance, TARGETS[key]
      ));
    }
    await writeFile(join(temporaryRoot, "README.md"), workspaceReadme(selectedTargets), { flag: "wx" });
    await assertPathDoesNotExist(outputRoot, "Output directory appeared while preparing; nothing was overwritten.");
    await rename(temporaryRoot, outputRoot);

    console.log("[created] " + outputRoot);
    for (const item of prepared) {
      console.log("- " + item.runtime + ": " + join(outputRoot, item.evidenceRoot));
      console.log("  compiler input SHA-256: " + item.compilerInputSha256);
      console.log("  probe AMX SHA-256: " + item.probeArtifactSha256);
    }
    console.log("Next: run the matching server/client probe and complete each OPERATOR_CHECKLIST.md.");
    console.log("No server, client, filterscript, log, or screenshot was started or fabricated.");
  } catch (error) {
    await rm(temporaryRoot, { recursive: true, force: true });
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error("[textdraw:evidence:prepare] " + (error instanceof Error ? error.message : String(error)));
    process.exitCode = 1;
  });
}
