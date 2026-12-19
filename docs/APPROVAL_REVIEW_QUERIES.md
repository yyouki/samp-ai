# Trusted Approval Review Queries

> **Language:** [English](APPROVAL_REVIEW_QUERIES.md) | [Bahasa Indonesia](id/APPROVAL_REVIEW_QUERIES.md) · [Documentation index](INDEX.md)

## Scope

`TrustedMappingApprovalReviewService` provides read-only reviewer access to the mapping approval queue and decision history. It is intended to sit between the host's authenticated request middleware and the PostgreSQL approval store.

Every read requires:

- a `TrustedRequestPrincipal` established by the host;
- a reviewer identity resolved for the requested server and project;
- the `mapping.approve` permission for that exact scope.

The service validates all returned rows against the requested server/project and rejects duplicate, malformed, or incorrectly filtered data. Request views omit the stored signature receipt. Decision history exposes decision metadata and key IDs, not signature bytes.

## Usage

~~~ts
import {
  PostgresMappingApprovalStore,
  TrustedMappingApprovalReviewService
} from "samp-ai";

const approvals = new PostgresMappingApprovalStore(pool);
const review = new TrustedMappingApprovalReviewService(
  approvals,
  trustedReviewerResolver
);

// principal must come from authenticated host middleware.
const snapshot = await review.getSnapshot(
  principal,
  serverInstanceId,
  projectId,
  { limit: 100, status: "pending" }
);
~~~

The default request status filter is `pending`. Use `status: "all"` to include pending, approved, and rejected requests. The limit is bounded to 1–500. Decision history is separately bounded by the same limit.

## Security boundaries

Do not accept actor IDs or permission arrays from model output, adapter payloads, query parameters, or request bodies. The `principal` must be created by the host's authentication middleware, and `ApprovalReviewerResolver` must load permissions from the host's trusted identity/authorization source for the requested scope.

This is an application service, not a public HTTP route or reviewer UI. The host must still provide secure login/session handling, CSRF protection for cookie-based browser sessions, rate limiting, and reviewer-visible audit presentation.

## Limitations

The service provides read authorization and data-scope validation, not production user authentication. It does not issue receipts, decide requests, or publish mapping changes. Use [Trusted Ed25519 Mapping Approval Authority](APPROVAL_AUTHORITY.md) to issue/verify approvals and [Mapping Approval Decisions and Audit Trail](APPROVAL_DECISION_AUDIT.md) for decision persistence.
