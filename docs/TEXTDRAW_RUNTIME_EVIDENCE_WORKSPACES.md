# TextDraw Runtime Evidence Workspaces

This command prepares separate evidence folders from the successful GitHub Actions artifact named \`samp-ai-pawn-build\`. It verifies the exact Pawn build manifest, generated compiler inputs, and probe AMX hashes before copying the selected runtime files.

It removes repetitive folder setup, but it does not run a server or client, install the filterscript, collect a server log, or create screenshots.

## 1. Download the CI artifact

Download the \`samp-ai-pawn-build\` artifact from a successful CI run and extract it into a local directory. The extracted directory must contain:

~~~text
samp-ai-pawn-build/
  build-info.txt
  samp/
    textdraw_native_probe.generated.pwn
    textdraw_native_probe.amx
  openmp/
    textdraw_native_probe.generated.pwn
    textdraw_native_probe.amx
~~~

Use the artifact from the exact repository revision you intend to test. Do not combine artifacts from separate CI runs.

## 2. Prepare isolated workspaces

From the repository root, run:

~~~bash
npm install
npm run textdraw:evidence:prepare -- \
  --artifacts-root path/to/samp-ai-pawn-build \
  --output-root evidence/live-run
~~~

The default creates:

~~~text
evidence/live-run/
  README.md
  samp/
    build-info.txt
    OPERATOR_CHECKLIST.md
    samp/
      textdraw_native_probe.generated.pwn
      textdraw_native_probe.amx
    screenshots/
      README.md
  openmp/
    build-info.txt
    OPERATOR_CHECKLIST.md
    openmp/
      textdraw_native_probe.generated.pwn
      textdraw_native_probe.amx
    screenshots/
      README.md
~~~

Each runtime folder is self-contained for the report generator. The build manifest still records both targets, but each evidence folder contains only the selected target's generated input and AMX probe.

To prepare only one runtime:

~~~bash
npm run textdraw:evidence:prepare -- \
  --artifacts-root path/to/samp-ai-pawn-build \
  --output-root evidence/samp-run \
  --runtime samp
~~~

Use \`--runtime open.mp\` for an open.mp-only workspace. The output directory must not already exist; the command never overwrites existing workspaces. Symlinks that escape the build-artifact root and files whose SHA-256 differs from \`build-info.txt\` are rejected.

## 3. Run each live probe separately

Read the generated \`OPERATOR_CHECKLIST.md\` inside each runtime folder. It lists the target-specific AMX to install, the test sequence, screenshot location, server-log requirements, and report-generation command.

Run SA-MP and open.mp as separate tests. For each runtime:

- Use a disposable/test server and the matching client.
- Install the matching \`textdraw_native_probe.amx\` as a filterscript.
- Connect as an RCON administrator and run \`/tdprobe\`.
- Capture an original PNG while all six global/player alignment cases are visible.
- Run \`/tdprobe_stop\` and confirm cleanup in the log.
- Save the complete original server log as \`server.log\`.
- Record exact server/runtime and client versions; do not guess missing metadata.

The probe only requests display to its invoking administrator and automatically cleans up after 90 seconds. Capture the screenshot before stopping the probe. The workspace generator does not manufacture a log, screenshot, or successful runtime result.

## 4. Generate, review, and measure

After completing the checklist, follow [TextDraw Evidence Generator](TEXTDRAW_EVIDENCE_GENERATOR.md) for the selected runtime folder.

The evidence generator reads the real log run, verifies the copied build provenance and files, hashes the screenshots, and creates \`report.json\`. Complete all 24 human visual verdicts, then require a passing review with:

~~~bash
npm run textdraw:evidence:check -- evidence/live-run/samp/report.json \
  --evidence-root evidence/live-run/samp --require-visual-pass
~~~

Repeat independently for \`evidence/live-run/openmp\`. Only after both runtime reports are complete should you create six-case measurement sets, measure the screenshots, analyze each profile, and run the cross-runtime comparator.

Keep runtime evidence and screenshots separate. A profile is valid only for the exact server/client/build/viewport combination it records. Even comparable profiles remain diagnostic candidates requiring independent review; this workflow does not enable production TextDraw natives.
