import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const html = await readFile(join(root, "dashboard/index.html"), "utf8");
const script = await readFile(join(root, "dashboard/app.js"), "utf8");
const css = await readFile(join(root, "dashboard/styles.css"), "utf8");

assert.match(html, /<script type="module" src="\.\/app\.js"><\/script>/);
assert.match(html, /<link rel="stylesheet" href="\.\/styles\.css">/);
assert.match(html, /name="samp-ai-csrf-cookie"/);
assert.match(html, /name="samp-ai-csrf-header"/);
assert.doesNotMatch(html, /<script\b(?![^>]*\bsrc=)/i);
assert.doesNotMatch(html, /\son[a-z]+\s*=/i);
assert.doesNotMatch(script, /\.(?:innerHTML|outerHTML)\s*=/);
assert.doesNotMatch(script, /\b(?:eval|Function)\s*\(/);
assert.match(script, /credentials:\s*"same-origin"/);
assert.match(script, /cache:\s*"no-store"/);
assert.match(script, /\/auth\/session/);
assert.match(script, /\/v1\/host-admin\/scopes\?limit=200/);
assert.match(script, /project-scope-select/);
assert.match(script, /selectedValue === ""/);
assert.match(script, /discover-projects-button/);
assert.match(script, /\/conversations\?limit=50/);
assert.match(script, /sessionId=/);
assert.match(script, /conversation-list/);
assert.match(html, /data-tab="conversations"/);
assert.match(html, /id="conversation-detail"/);
assert.match(script, /csrfHeaderName/);
assert.ok(css.length > 1000);

process.stdout.write("Dashboard assets and browser security invariants are valid.\n");
