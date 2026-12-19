# PostgreSQL Mapping Revisions, Approvals, and Audit Storage

> **Language:** [English](POSTGRESQL_MAPPING_STORAGE.md) | [Bahasa Indonesia](id/POSTGRESQL_MAPPING_STORAGE.md) · [Documentation index](INDEX.md) · [Language options](LANGUAGES.md)

## Scope

This optional PostgreSQL module implements the existing mapping and audit ports without coupling the TypeScript core to a particular database driver:

- `PostgresMappingDraftRevisionStore` implements `MappingDraftRevisionStore`.
- `PostgresMappingApprovalStore` implements `MappingApprovalRequestPort` and stores approval decisions and externally-issued receipts.
- `PostgresAuditSink` implements `AuditSink` for `ToolExecutor`.

The classes use the injected `PostgresPoolLike` interface. The host can use `pg` or another compatible driver; the core does not add a PostgreSQL runtime dependency.

## Migration order

Apply migrations in order:

1. `migrations/0001_adapter_task_queue.sql`
2. `migrations/0002_adapter_operation_ledger.sql`
3. `migrations/0003_adapter_registry_and_credentials.sql`
4. `migrations/0004_mapping_revisions_approvals_audit.sql`
5. `migrations/0005_mapping_approval_decision_audit.sql`

The fourth migration creates:

- `samp_ai_mapping_draft_revisions`: immutable draft content, canonical SHA-256 hash, ancestry, server/project scope, author, and source-request idempotency key.
- `samp_ai_mapping_approval_requests`: pending/approved/rejected approval workflow, immutable revision binding, and optional signed receipt data.
- `samp_ai_audit_events`: append-oriented tool lifecycle events with server/project/actor scope and JSON details.
- `samp_ai_mapping_approval_decisions`: one immutable audit row for each approved/rejected request, including reviewer, exact revision/hash/scope, decision time, and receipt/key or rejection metadata.

## Wiring

~~~ts
import {
  PostgresMappingDraftRevisionStore,
  PostgresMappingApprovalStore,
  PostgresAuditSink
} from "samp-ai";

const revisions = new PostgresMappingDraftRevisionStore(pool);
const approvals = new PostgresMappingApprovalStore(pool);
const audit = new PostgresAuditSink(pool);

// Pass revisions and approvals to MappingPreviewEditOrchestrator.
// Pass audit to ToolExecutor; non-read tools require a configured audit sink.
~~~

The revision store and approval store implement the orchestration ports directly. The audit sink implements the fail-closed audit contract used by `ToolExecutor`.

## Mapping draft revisions

A revision records `serverInstanceId` as well as `projectId`. This prevents a revision ID from being applied from a different server scope. Parent revisions must exist in the same server and project; the database enforces this with a composite foreign key.

The content is stored as JSONB and hashed using canonical JSON with recursively sorted object keys. The store rechecks the hash when reading a row. Revisions are not updated in place.

The tuple `(serverInstanceId, projectId, sourceRequestId)` is unique. Repeating a create request with the same content, author, and parent returns the original revision. Reusing the key with different content or ancestry returns `DRAFT_REVISION_IDEMPOTENCY_CONFLICT`.

Use `getRevision(revisionId)` to read a revision and `listRevisions(serverInstanceId, projectId, limit)` to read a bounded project history. The maximum list limit is 500.

## Approval lifecycle

`requestApproval` verifies that the referenced revision exists in the same server/project scope and that the supplied draft hash matches its stored immutable hash. Request IDs are unique per server and idempotent only when all bound fields match.

The store supports:

- `getApprovalRequest(approvalRequestId)` and `listApprovalRequests(...)`.
- `recordApprovalReceipt(approvalRequestId, receipt)` to persist an external authority's signed receipt after checking the tool, draft hash, server, and project binding.
- `rejectRequest(approvalRequestId, rejectedBy, reason)` to persist an explicit rejection.

Approval state transitions are one-way: `pending` to `approved` or `rejected`. Replaying the same decision is idempotent; conflicting decisions are rejected. Migration 0005 records each terminal decision in `samp_ai_mapping_approval_decisions` in the same database transaction. If audit insertion fails, the state transition rolls back. Use `listApprovalDecisions(serverInstanceId, projectId, limit)` to retrieve a bounded history. The migration backfills terminal decisions already present when upgrading from migration 0004.

**This store does not create or cryptographically verify signatures.** Use [Trusted Ed25519 Mapping Approval Authority](APPROVAL_AUTHORITY.md) as a host-side issuer/verifier building block. The host must still authenticate the human reviewer, resolve the reviewer's server/project permissions, protect signing keys, and provide a user-facing approval path. Adapter authentication is not human approval.

## Audit events

`PostgresAuditSink.write` appends `tool.denied`, `tool.started`, `tool.succeeded`, and `tool.failed` events. Events contain the actor, tool, server, optional project, event timestamp, database record timestamp, and optional JSON details. Details are limited to 64 KiB.

The sink exposes writes only; it does not provide update or delete methods. For stronger tamper resistance, give the application database role only the minimum table privileges required:

~~~sql
REVOKE UPDATE, DELETE, TRUNCATE ON samp_ai_audit_events FROM samp_ai_app;
GRANT INSERT, SELECT ON samp_ai_audit_events TO samp_ai_app;
~~~

`ToolExecutor` requires an audit sink before running a non-read tool and persists the start event before invoking it. If the final success event cannot be written, the tool may already have completed; inspect operation state before retrying. Database durability does not make the game-side effect exactly-once.

## Security boundaries and limitations

- Keep database credentials and network access private; use a restricted database role and protected backups.
- Approval receipts must be issued and verified by a trusted human approval service. Storing a receipt does not make it valid.
- The store does not expose a public HTTP endpoint for revision management, approval decisions, or audit browsing.
- No application actor authentication, reviewer UI, conversation store, server-object recovery index, undo/restore implementation, or complete runnable backend/dashboard is included.
- Live PostgreSQL integration coverage is present on the PR #9 branch. Verify its current CI run before treating the feature as validated.

See [Trusted Ed25519 Mapping Approval Authority](APPROVAL_AUTHORITY.md), [Mapping Approval Decisions and Audit Trail](APPROVAL_DECISION_AUDIT.md), [Mapping Preview Editor](MAPPING_PREVIEW_EDITOR.md), [AI Behavior and Permissions](AI_BEHAVIOR.md), and [PostgreSQL Adapter Runtime State](POSTGRESQL_ADAPTER_RUNTIME_STATE.md).
