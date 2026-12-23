# Pawn Adapter (reference integration)

**Status:** the reference adapter and standalone TextDraw probe are compiled in CI with the pinned Pawn toolchain. Neither has been validated against every real server/plugin/client combination or live-tested here. Treat the adapter as an integration starter and the probe as an opt-in test utility, not as a production-ready TextDraw implementation.

The sample is in `adapters/pawn/samp_ai_adapter.pwn`. It uses the same authenticated task routes as the TypeScript gateway and executes nine allowlisted actions:

| Action | Result |
|---|---|
| `context.get_player_state` | Reads position, facing angle, interior, virtual world, and the current connection-session ID for an online player. |
| `mapping.create_object` | Creates a server-wide global `CreateObject` object. The native does not scope it to one interior or virtual world. |
| `mapping.adopt_object` | Re-adopts an existing global object into the current filterscript registry after an explicit host request and model/transform verification against a durable inventory snapshot. It does not create or modify the native object. |
| `mapping.destroy_object` | Destroys a server-created object only when its logical ID, project, runtime ID, model, and current transform match the active filterscript registry. |
| `mapping.restore_object` | Recreates a destroyed object from its saved model/transform snapshot and records the new runtime ID in the active registry. |
| `mapping.preview_player_object` | Creates or replaces one temporary `CreatePlayerObject` preview visible only to the target player session. |
| `mapping.begin_player_preview_edit` | Opens the native editor for the exact active private preview and returns immediately. |
| `mapping.get_player_preview_edit_result` | Reads the editor status and last accepted transform for the matching player session and preview ID. |
| `mapping.clear_player_preview` | Removes the preview only when player ID, connection session, and preview ID still match. |

It deliberately does not advertise marker, TextDraw, global mapping deletion/update, native-world removal, or arbitrary code execution capabilities. The core now provides a capability-aware TextDraw compilation-plan contract, but this Pawn reference script has no TextDraw natives wired and must not advertise TextDraw capability until a separately tested implementation is added.

## Why an external HTTPS transport is required

The built-in open.mp Pawn `HTTP` native exposes the request method, URL, body, and callback, but not a way to set an `Authorization` header. The SAMP.AI gateway requires a Bearer token for adapter routes, so the example uses the third-party [https_samp plugin](https://github.com/NullSablex/https_samp), whose Pawn API provides HTTPS, request headers, and a one-shot Bearer helper.

The example targets the public `https_samp` v1.0.0 API. Install the matching binary and include from that project's official release/documentation. For open.mp, follow its component/legacy-plugin setup instructions; for SA-MP, follow its plugin setup instructions. Do not copy the plugin's implementation into this repository.

The script also uses [pawn-json-parser](https://github.com/NimaBastani/pawn-json-parser) for JSON parsing and serialization. It is a separate pure-Pawn library; copy its `json_parser.inc` into the compiler include directory. Its README notes that `\\uXXXX` Unicode escapes are not fully supported. Keep adapter IDs and operation identifiers in the ASCII range used by the action schemas.

**License note:** the referenced HTTPS plugin declares AGPL-3.0-or-later, while the JSON parser declares MIT. They are optional external dependencies and are not vendored here. Review each project's current license and distribution requirements before including its binary or source with a server package. SAMP.AI itself has not selected a repository license yet.

## Installation

1. Install `https_samp` v1.0.0 or a verified compatible release, and use the matching `https_samp.inc`. For SA-MP, load it as a plugin. For open.mp, prefer its native component mode by placing the binary in `components/`; legacy plugin mode is also supported.
2. Copy `json_parser.inc` from the JSON parser project into the Pawn compiler's include directory.
3. Copy `adapters/pawn/samp_ai_adapter.example.json` to the game server's `scriptfiles/samp_ai_adapter.json`.
4. Configure the gateway URL, per-server adapter token, server instance ID, adapter ID, and runtime in that private file. The sample requires `server_clock_is_utc: true` because its protocol timestamps are emitted with a UTC `Z` suffix; ensure the host clock is actually configured and synchronized to UTC before setting this flag. The token must be bound in the gateway authenticator to the exact same `adapter_id` and `server_instance_id`.
5. Compile `adapters/pawn/samp_ai_adapter.pwn` with the installed includes and load the resulting filterscript.
6. Configure an HTTPS reverse proxy in front of the Node gateway. The sample rejects a non-HTTPS gateway URL and the gateway itself is plain HTTP unless TLS is terminated by a trusted proxy.

The live file `scriptfiles/samp_ai_adapter.json` is ignored by Git. Never put a real adapter token in the Pawn source, a committed JSON file, a game client, or a log. Restrict access to the server-side config file using the host's operating-system permissions.

## Register the server-side action contracts

The Node.js process must register the Pawn-specific action definitions, not the mock adapter's entire action set:

```ts
import {
  AdapterActionRegistry,
  AdapterRegistry,
  AdapterTaskQueue,
  HttpAdapterGateway,
  JsonSchemaValidator,
  ProtocolValidator,
  createDefaultSchemaValidator,
  registerPawnAdapterActions
} from "../src/index.js";

const adapterRegistry = new AdapterRegistry(
  new ProtocolValidator(createDefaultSchemaValidator())
);

const actionRegistry = new AdapterActionRegistry();
registerPawnAdapterActions(actionRegistry);

const taskQueue = new AdapterTaskQueue(
  adapterRegistry,
  actionRegistry,
  new JsonSchemaValidator()
);

// Supply your production authenticator in place of the development example.
const gateway = new HttpAdapterGateway(
  adapterRegistry,
  authenticator,
  {},
  taskQueue
);
```

The application should enqueue a task only after its own actor permission, project scope, draft hash, and approval policy checks have succeeded. Adapter authentication is machine identity; it is not a substitute for an admin's approval.

The snippets below show the individual task shapes, not a batch to enqueue all at once. Wait for and validate each task result before scheduling the next step. In particular, do not clear the preview or queue `mapping.create_object` until the edit result has been read, the draft has been revised and validated, and the authorized reviewer has explicitly approved the final draft.

Example trusted orchestration calls:

```ts
taskQueue.enqueue({
  serverInstanceId: "your-server-instance-id",
  adapterId: "sampai-pawn",
  actionId: "context.get_player_state",
  idempotencyKey: "player-state-request-0001",
  payload: { player_id: 7 }
});

// First request the target player's current state and connection session.
taskQueue.enqueue({
  serverInstanceId: "your-server-instance-id",
  adapterId: "sampai-pawn",
  actionId: "context.get_player_state",
  idempotencyKey: "reviewer-state-0001",
  payload: { player_id: 7 }
});

// After the context result reports found=true, use its session_id to bind the preview.
// Do not guess or cache a player session ID across reconnects.
taskQueue.enqueue({
  serverInstanceId: "your-server-instance-id",
  adapterId: "sampai-pawn",
  actionId: "mapping.preview_player_object",
  idempotencyKey: "hospital-preview-0001",
  payload: {
    preview_id: "hospital-preview-wall-01",
    project_id: "hospital",
    player_id: 7,
    player_session_id: "<session_id from context.get_player_state>",
    model_id: 19377,
    position: { x: 100, y: 200, z: 5 },
    rotation: { x: 0, y: 0, z: 90 }
  }
});

  // Start the native editor for this exact player session and preview.
  taskQueue.enqueue({
    serverInstanceId: "your-server-instance-id",
    adapterId: "sampai-pawn",
    actionId: "mapping.begin_player_preview_edit",
    idempotencyKey: "hospital-preview-edit-start-0001",
    payload: {
      preview_id: "hospital-preview-wall-01",
      player_id: 7,
      player_session_id: "<same session_id>"
    }
  });

  // Read this action until its result is completed or cancelled.
  taskQueue.enqueue({
    serverInstanceId: "your-server-instance-id",
    adapterId: "sampai-pawn",
    actionId: "mapping.get_player_preview_edit_result",
    idempotencyKey: "hospital-preview-edit-read-0001",
    payload: {
      preview_id: "hospital-preview-wall-01",
      player_id: 7,
      player_session_id: "<same session_id>"
    }
  });

// Clear only this exact preview for the same connection session.
taskQueue.enqueue({
  serverInstanceId: "your-server-instance-id",
  adapterId: "sampai-pawn",
  actionId: "mapping.clear_player_preview",
  idempotencyKey: "hospital-preview-clear-0001",
  payload: {
    preview_id: "hospital-preview-wall-01",
    player_id: 7,
    player_session_id: "<same session_id>"
  }
});

taskQueue.enqueue({
  serverInstanceId: "your-server-instance-id",
  adapterId: "sampai-pawn",
  actionId: "mapping.create_object",
  idempotencyKey: "hospital-wall-create-0001",
  payload: {
    operation_id: "hospital-wall-operation-0001",
    object_id: "hospital-wall-01",
    project_id: "hospital",
    model_id: 19377,
    position: { x: 100, y: 200, z: 5 },
    rotation: { x: 0, y: 0, z: 90 },
    interior_id: 0,
    virtual_world_id: 0
  }
});
```

The action contracts are exported from `src/adapters/pawn/register-pawn-actions.ts`. The adapter handshake advertises exactly `context.player_state`, `mapping.create_object`, `mapping.adopt_object`, `mapping.destroy_object`, `mapping.restore_object`, `mapping.preview_player_object`, `mapping.clear_player_preview`, `mapping.begin_player_preview_edit`, and `mapping.get_player_preview_edit_result`; the queue checks those capabilities before dispatch.

## Runtime behavior and limitations

- The filterscript sends `adapter.hello`, polls `GET /v1/adapters/tasks/next` every 1.5 seconds, and sends an authenticated heartbeat every 15 seconds.
- `CreatePlayerObject` previews are visible only to the targeted player. The adapter keeps at most one preview per player at a time; a successfully created replacement supersedes the previous preview.
- `mapping.begin_player_preview_edit` opens the native `EditPlayerObject` GUI. `OnPlayerEditObject` captures the final transform or restores the previous accepted transform on cancel.
- `mapping.get_player_preview_edit_result` is a separate task. It reports `ready`, `editing`, `completed`, `cancelled`, or `not_found`; no HTTP task lease is held while the player interacts with the GUI.
- The core-side `MappingPreviewEditOrchestrator` polls with a configured limit, creates an in-memory draft revision only for `completed`, and requests separate approval. It does not publish the draft automatically. See [Mapping Preview Editor](MAPPING_PREVIEW_EDITOR.md).
- Re-preview, clear, disconnect, or filterscript unload invalidates the editor state. The state is in memory only.
- The preview payload includes `player_session_id`, returned by `context.get_player_state`. This prevents a delayed task for a disconnected player from applying to a different person who later receives the same player ID.
- The filterscript destroys tracked previews on `OnPlayerDisconnect` and on filterscript unload. `mapping.clear_player_preview` also requires the matching preview ID and session ID; stale clear tasks cannot delete a newer preview.
- Its UTC timestamps rely on the host clock being correctly configured to UTC. The config flag is an operator assertion, not an automatic timezone detector.
- It handles one task at a time. The result is posted with the lease token returned by the claim endpoint.
- Before a task action, the filterscript calls the durable operations/begin endpoint with the task UUID and a worker-session ID created when the filterscript starts. It executes only when the ledger returns execute/bypass; a replay uses the stored result and an unknown/in-progress operation is not executed again.
- After a native action returns, the filterscript calls operations/complete and waits for HTTP 200 before submitting the same result to the task queue. The queue result callback must also confirm HTTP 200 before the adapter polls another task. If either operation completion or task result submission is uncertain, the adapter pauses instead of processing another task.
- `mapping.create_object`, `mapping.destroy_object`, and `mapping.restore_object` are non-idempotent with manual compensation. The operation ledger stops automatic repeat attempts after an unfinished operation is taken over by another worker session; it cannot prove the game-side outcome when the worker loses its result.
- `mapping.adopt_object` is an explicit host-driven re-adoption path after filterscript reload. The host must load the object identity and immutable snapshot from trusted inventory; the adapter verifies that the runtime ID is valid and the native model/position/rotation match before adding a process-local registry entry. Repeating the same adoption is safe only while the same object still matches; conflicting logical/runtime identities are rejected.
- `mapping.destroy_object` requires the exact logical ID/project/runtime ID tuple in the current filterscript registry. Before calling `DestroyObject`, it verifies `IsValidObject`, `GetObjectModel`, and the current position/rotation against the recorded snapshot. If any check fails, it refuses the destructive call and reports ownership/identity uncertainty.
- `DestroyObject` has no documented result value. The adapter reports success only after `IsValidObject` confirms that the runtime ID no longer exists. Otherwise it reports an uncertain failure for operator reconciliation.
- `mapping.restore_object` is limited to global objects in interior 0 / virtual world 0, and only when the logical object is not already tracked by the active filterscript.
- The object registry is process-local and capped at 400 tracked objects. It is lost when the filterscript reloads even though global objects may remain in the game. After a reload, a trusted host may explicitly re-adopt a still-existing object with `mapping.adopt_object` after checking its durable inventory snapshot. A full game-server restart removes the native objects; this action cannot recreate them, and saved runtime IDs must not be assumed durable.
- The native identity guard checks model and transform as well as the numeric handle, using a 0.5 tolerance for each floating-point coordinate/rotation component. It cannot provide a cryptographic ownership proof if another script destroys/reuses the same handle for an indistinguishable object. Adoption is a guarded consistency check, not proof of historical creation or exclusive ownership. Hosts should avoid other scripts mutating these objects and retain the manual-reconciliation path.
- The task UUID is used as the durable operation ID. With `PostgresAdapterOperationLedger` configured, non-idempotent operations persist intent and result in PostgreSQL. The Pawn filterscript uses a process-specific worker-session ID; if it restarts while an operation is still started, the next begin returns outcome_unknown and the native action is not repeated.
- The sample accepts only requests with `interior_id: 0` and `virtual_world_id: 0` as a conservative precondition. **This does not scope the created object to those values.** `CreateObject` creates a global server object; it has no player/interior/virtual-world selector. The result therefore reports `scope: "global"` and echoes the requested context under `requested_interior_id` / `requested_virtual_world_id`. Do not use this action when the object must be isolated to a particular interior or virtual world. A future adapter action must use player-specific objects or a runtime/streamer integration with tested context scoping.
- It caps its own concurrently tracked server-created objects at 400. Confirmed destroys free a registry slot; the game runtime's native object pool can impose its own separate limit.
- `runtime_object_id` is the numeric handle returned by `CreateObject`; `object_id` remains the project's logical object identifier.
- It does not implement task lease renewal, mapping inspection/update, object streaming, TextDraw, native-world removal, durable project/revision storage, durable preview/editor state, or automatic inventory/approved-apply orchestration. Destroy/restore are manual adapter primitives, not a complete undo workflow.
- Keep the filterscript loaded continuously while tasks are in flight. Restarting or reloading during an operation can leave the queue with an unknown outcome; inspect server state before re-enabling mutations.

For a production adapter, add a recoverable mapping-object index, bounded per-tick native work, object catalog validation, runtime-aware interior/virtual-world support, explicit compensation, and live integration tests against the exact PostgreSQL, SA-MP/open.mp runtime, and plugin versions being deployed. The operation ledger prevents automatic duplicate attempts but cannot prove whether an external native effect happened when a worker stops before its result is committed.


## GitHub Actions build

The repository workflow compiles this filterscript as separate SA-MP and open.mp targets using the pinned toolchain in `scripts/build-pawn.sh`. Download the successful workflow artifact `samp-ai-pawn-build` for temporary builds, or use the versioned files attached to a GitHub Release. Compilation is not a substitute for live runtime testing. See [Build and GitHub Releases](RELEASING.md) and [Installation](INSTALLATION.md).

## Standalone TextDraw native probe

The optional filterscript `adapters/pawn/textdraw_native_probe.pwn` is a test-only probe. It is separate from `samp_ai_adapter.pwn` and is not advertised as a SAMP.AI adapter capability.

Load it only on a disposable or staging server. An RCON administrator starts it with `/tdprobe`. It creates three global TextDraws and three player TextDraws covering alignment values 1/2/3, with explicit `TextDrawCreate` / `CreatePlayerTextDraw` and `TextDrawTextSize` / `PlayerTextDrawTextSize` arguments. Global draws are shown only to the invoking administrator; `TextDrawShowForAll` is never called. The test consumes three global slots and three player slots for that administrator while active.

Use `/tdprobe_status` to inspect the active owner and `/tdprobe_stop` to clean up. The probe also cleans up after 90 seconds, when its owner disconnects, or when the filterscript unloads. Partial creation failures trigger cleanup of every handle that was created successfully.

Server logs use the `[SAMP.AI.TDPROBE]` prefix and record the compile target, a per-run `run_id`, scope, alignment case, exact `create_x`, `create_y`, `text_size_x`, and `text_size_y` arguments, native handle, create failures, and show requests. A successful create handle and a completed show call do **not** prove that the client rendered the layout correctly. Capture a screenshot on each tested client/runtime and compare the left/center/right anchors and box edges manually. The probe intentionally avoids the newer open.mp visibility-query natives that are not available in older SA-MP-compatible runtimes.

The pinned Pawn build compiles separate `samp` and `openmp` probe artifacts and includes them in the `samp-ai-pawn-build` Actions artifact and versioned release bundle. Compilation is not a live runtime conformance result.


## Run-correlated runtime evidence reports

Every probe run now gets a `run_id` in its structured server-log events. This lets a report select one exact run even when the server log contains older probe attempts. The report format is defined in [textdraw-runtime-evidence.schema.json](../schemas/textdraw-runtime-evidence.schema.json), and a starting file is available at [runtime-evidence.template.json](../examples/textdraw/runtime-evidence.template.json).

For one SA-MP-compatible or open.mp run:

1. Copy the template into a dedicated evidence folder. Record the exact server runtime/build, client version/platform, probe build target, source commit, Pawn compiler version, and probe source SHA-256.
2. Copy the server log and a full-screen screenshot into that folder. Keep the screenshot large enough to inspect all six probe elements. Record SHA-256 hashes for both files.
3. Read the six `event=created` records for the selected `run_id`. Copy each scope/alignment pair, native handle, `create_x`, `create_y`, `text_size_x`, and `text_size_y` into the matching report case. Add the corresponding `event=show_requested` records and the final cleanup event by recording the actual cleanup method.
4. Review the screenshot manually and mark text visibility, alignment, box, and clipping as `pass`, `fail`, or `not-reviewed`. Do not mark a visual result as pass merely because a native returned a handle.

Run the verifier from the repository root:

```sh
npm run textdraw:evidence:check -- evidence/samp-report.json --evidence-root evidence
```

Add `--require-visual-pass` when the report must contain a pass for every visual review field:

```sh
npm run textdraw:evidence:check -- evidence/samp-report.json --evidence-root evidence --require-visual-pass
```

The command validates the JSON Schema, verifies screenshot and server-log SHA-256 values, checks that the six scope/alignment cases match the exact create coordinates and handles in the selected log run, checks all three show requests, and requires a matching cleanup event. A structurally valid report may still have `visualStatus: pending`; only an operator's recorded review can produce `visualStatus: passed`. A report and its hashes are evidence packaging, not cryptographic attestation that the server or screenshot is authentic.

Keep one report per runtime/client combination. A SA-MP report does not validate open.mp, and one client platform/version does not establish compatibility with another.


## Generate a runtime evidence draft

Use the log-derived report generator to populate a draft from one real probe run, calculate evidence-file hashes, and leave visual verdicts pending for manual review. Follow [TextDraw Evidence Report Generator](TEXTDRAW_EVIDENCE_GENERATOR.md). The tool does not inspect screenshots or infer native geometry.


## CI build provenance for the native TextDraw probe

The pinned build emits a `build-info.txt` manifest containing the source commit, Pawn compiler version, checked-in probe source SHA-256, target-specific generated compiler-input SHA-256 values, and final AMX SHA-256 values. The exact generated Pawn compiler input is preserved beside each target's `textdraw_native_probe.amx` in the `samp-ai-pawn-build` artifact. Keep the manifest and matching target folder from the same CI artifact together when producing a runtime evidence report.

See [TextDraw Evidence Report Generator](TEXTDRAW_EVIDENCE_GENERATOR.md) for report generation and verification. The manifest ties the report to the CI build files; it is not a cryptographic attestation of server or client authenticity.
