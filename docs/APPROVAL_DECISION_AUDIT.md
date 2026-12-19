# Mapping Approval Decisions and Audit Trail

> **Language:** [English](APPROVAL_DECISION_AUDIT.md) | [Bahasa Indonesia](id/APPROVAL_DECISION_AUDIT.md) · [Documentation index](INDEX.md)

## Scope

This module completes the reviewer decision side of the mapping approval workflow:

- `TrustedMappingApprovalDecisionService` authenticates the reviewer through the host-provided `TrustedRequestPrincipal` and `ApprovalReviewerResolver` before accepting a rejection.
- Reviewers must have `mapping.approve` permission for the exact server/project scope.
- The requester cannot decide their own request. Exact retries by the same reviewer with the same reason are idempotent; conflicting decisions are immutable.
- `PostgresMappingApprovalStore` writes approved/rejected decision audit records in the same transaction as the approval-state transition.
- `listApprovalDecisions` returns a bounded, server/project-scoped decision history.

Approval issuance remains in [Trusted Ed25519 Mapping Approval Authority](APPROVAL_AUTHORITY.md). It signs the reviewer, approval request, immutable revision, tool, draft hash, server/project scope, key ID, and time bounds.

## Transaction guarantee

For a new approval or rejection, PostgreSQL locks the approval request, changes its terminal state, and inserts one row into `samp_ai_mapping_approval_decisions` before committing.

If the decision-audit insert fails, the transaction rolls back and the request remains pending. A unique constraint on `approval_request_id` prevents duplicate decision records. Exact retries return the existing decision and do not append another row.

Migration `0005_mapping_approval_decision_audit.sql` also backfills existing approved/rejected requests when upgrading from migration 0004.

## Wiring a trusted rejection flow

The host constructs the service with the PostgreSQL store and the same trusted reviewer resolver used by the Ed25519 approval authority:

~~~ts
import {
  PostgresMappingApprovalStore,
  TrustedMappingApprovalDecisionService
} from "samp-ai";

const approvals = new PostgresMappingApprovalStore(pool);
const decisionService = new TrustedMappingApprovalDecisionService(
  approvals,
  trustedReviewerResolver
);

// principal must come from authenticated host middleware, never from the model or adapter payload.
await decisionService.reject(principal, approvalRequestId, "Needs another preview.");
~~~

Do not expose this method through a public route until the host has secure login/session handling, authorization, CSRF protection where browser cookies are used, rate limiting, and reviewer audit visibility.

## Querying the decision history

Use `listApprovalDecisions(serverInstanceId, projectId, limit)`. The limit is bounded to 1–500. Each record includes the decision, reviewer, exact revision/hash/scope, decision timestamp, and receipt/key metadata for approvals or the rejection reason for rejections.

For tamper resistance, grant the application role only the required INSERT/SELECT privileges on `samp_ai_mapping_approval_decisions`; deny UPDATE, DELETE, and TRUNCATE. Restrict database-owner credentials and backups separately.

## Limits

- The core provides a trusted-principal boundary and reviewer resolver interface; it does not implement a production identity provider, session store, or reviewer UI.
- The storage transaction guarantees decision/audit consistency, not game-side exactly-once execution.
- The host remains responsible for protecting the Ed25519 private key and promptly propagating key revocations.
