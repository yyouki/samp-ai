# TextDraw runtime evidence report generator

This page describes the helper added alongside the runtime evidence validator. It turns one real [SAMP.AI.TDPROBE] log run into a draft JSON report. It does not run the probe, generate screenshots, or decide whether the TextDraw rendering is correct.

See also: [Pawn Adapter](PAWN_ADAPTER.md#run-correlated-runtime-evidence-reports) · [TextDraw Layouts](TEXTDRAW_LAYOUTS.md#runtime-conformance-evidence).

## Prepare the evidence directory

Use one directory for one exact server/runtime and client combination. Place the unmodified server log and the screenshots captured from the client inside it. For example:

~~~text
evidence/samp-037/
  server.log
  screenshots/
    full-screen.png
    alignment-detail.png
~~~

Do not combine runs from different runtime builds or clients into one report. The run_id selects one invocation when the server log contains multiple probe runs.

Record the metadata from the build and the actual test environment. In particular, use the source commit from the matching CI build artifact's build-info.txt, calculate the SHA-256 of the exact probe source used for that build, and identify the server/client versions accurately. Do not infer or fill in versions from the probe log: those versions are not emitted by the probe.

## Generate a draft

The command requires Node.js 22+ and the repository dependencies. It copies no evidence files; all log and screenshot paths must already exist underneath --evidence-root.

~~~bash
npm install
npm run textdraw:evidence:create -- \\
  --evidence-root evidence/samp-037 \\
  --log server.log \\
  --run-id 12345-1 \\
  --runtime samp \\
  --runtime-version "SA-MP 0.3.7-R5" \\
  --server-build "staging server build identifier" \\
  --client-version "SA-MP 0.3.7" \\
  --client-platform windows \\
  --source-commit 0123456789abcdef0123456789abcdef01234567 \\
  --source-sha256 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef \\
  --pawn-compiler-version 3.10.11 \\
  --screenshot full=screenshots/full-screen.png \\
  --screenshot detail=screenshots/alignment-detail.png \\
  --case-screenshot global-left=detail
~~~

The identifiers and version strings above are examples only; replace every value with the real evidence metadata. The --source-commit and --source-sha256 arguments must refer to the exact probe source build being tested.

The generator reads the selected run's build target, owner player ID, six create calls and native handles, three show requests, and cleanup event from the server log. It rejects missing/duplicate cases, inconsistent identities, failed/partial runs, mismatched show handles, unknown runtime targets, and ambiguous cleanup. It supports repeated --screenshot id=relative/path arguments. Cases use the first screenshot by default; --case-screenshot case-id=id assigns a different screenshot to an individual case.

A successful command creates report.json inside the evidence root. It hashes the log and screenshots itself, validates the JSON Schema, then cross-checks the generated report against the selected log run. It refuses to overwrite an existing output file. The selected log and screenshots must be regular files, and symbolic links resolving outside the evidence directory are rejected.

## Complete human review and verify

The generator deliberately initializes all 24 visual verdicts (four checks for each of six cases) to not-reviewed. Open the screenshots and manually update each case's visualReview fields:

- textVisible: is the expected text visible?
- alignment: does its left/center/right anchor behave as expected?
- box: are the background box origin and edges correct?
- clipping: is text/box content unexpectedly clipped?

Then validate the report:

~~~bash
npm run textdraw:evidence:check -- evidence/samp-037/report.json --evidence-root evidence/samp-037
~~~

To require all 24 human verdicts to be pass:

~~~bash
npm run textdraw:evidence:check -- evidence/samp-037/report.json --evidence-root evidence/samp-037 --require-visual-pass
~~~

The validator checks the hashes and the report/log correlation again. A structurally valid report with visual review still pending is not a conformance result. A report applies only to its recorded runtime and client combination; repeat the process independently for each SA-MP/open.mp server build and client platform/version.

The generator and validator do not calculate native geometry, inspect screenshot pixels, prove screenshot authenticity, or activate TextDraw natives in the production adapter. Do not use generated drafts as a substitute for human review or real runtime testing.
