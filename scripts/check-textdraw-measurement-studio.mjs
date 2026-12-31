import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const studio = join(root, "tools", "textdraw-measurement-studio");
const [html, app, model, server, css] = await Promise.all([
  readFile(join(studio, "index.html"), "utf8"),
  readFile(join(studio, "app.js"), "utf8"),
  readFile(join(studio, "model.js"), "utf8"),
  readFile(join(studio, "server.mjs"), "utf8"),
  readFile(join(studio, "styles.css"), "utf8")
]);

assert.match(html, /<script type="module" src="\.\/app\.js"><\/script>/);
assert.match(html, /webkitdirectory/);
assert.match(html, /id="measurement-canvas"/);
assert.match(html, /id="pixel-magnifier"/);
assert.match(html, /id="pixel-coordinate-readout"/);
assert.match(html, /8×/);
assert.match(html, /id="export-button"/);
assert.match(html, /id="undo-button"/);
assert.match(html, /id="redo-button"/);
assert.doesNotMatch(html, /<script\b(?![^>]*\bsrc=)/i);
assert.doesNotMatch(html, /\son[a-z]+\s*=/i);
assert.match(app, /validateStudioInputs/);
assert.match(app, /collectMeasurementErrors/);
assert.match(app, /drawMagnifier/);
assert.match(app, /createSnapshotHistory/);
assert.match(app, /handleHistoryShortcut/);
assert.match(app, /commitMeasurementSnapshot/);
assert.match(model, /createSnapshotHistory/);
assert.match(app, /imageSmoothingEnabled = false/);
assert.match(app, /pixel-coordinate-readout/);
assert.match(model, /getMagnifierSourceRect/);
assert.match(app, /URL\.createObjectURL/);
assert.match(app, /anchor\.download = "measurements\.json"/);
assert.match(app, /The analyzer will still verify/);
assert.match(model, /different screenshot ID/);
assert.match(model, /outside the declared game viewport/);
assert.doesNotMatch(app + model, /\.(?:innerHTML|outerHTML)\s*=/);
assert.doesNotMatch(app + model, /\b(?:eval|Function)\s*\(/);
assert.doesNotMatch(app + model, /\b(?:fetch|XMLHttpRequest|localStorage|sessionStorage)\b/);
assert.match(server, /server\.listen\(port, "127\.0\.0\.1"/);
assert.match(server, /connect-src 'none'/);
assert.doesNotMatch(server, /0\.0\.0\.0/);
assert.ok(css.includes("#measurement-canvas"));

for (const relativePath of [
  "tools/textdraw-measurement-studio/app.js",
  "tools/textdraw-measurement-studio/model.js",
  "tools/textdraw-measurement-studio/server.mjs"
]) {
  const result = spawnSync(process.execPath, ["--check", join(root, relativePath)], {
    cwd: root,
    encoding: "utf8"
  });
  assert.equal(result.status, 0, result.stderr || "Syntax validation failed for " + relativePath);
}

console.log("TextDraw measurement studio assets and local-only security invariants are valid.");
