# Trusted Mapping Host Control-Plane Service

> **Language:** [English](MAPPING_HOST_ADMIN_SERVICE.md) | [Bahasa Indonesia](id/MAPPING_HOST_ADMIN_SERVICE.md) · [Documentation index](INDEX.md)

## Purpose

`TrustedMappingHostAdminService` is a framework-independent application-service facade for a future host administration or reviewer interface. It brings the existing approval and server-object inventory services behind one stable API:

- project overview combining a bounded approval snapshot and object inventory;
- approval issuance and rejection;
- object inventory reads and lifecycle-event history;
- explicit reconciliation of an `outcome_unknown` object after an operator has inspected the actual game server.

The facade exposes approval request and decision-history reads separately, so a reviewer with the `mapping.approve` permission does not also need inventory access. The combined overview performs two independently authorized reads and therefore requires both permission domains. It is not a cross-store or point-in-time database transaction.

## Wiring

~~~ts
import {
  Ed25519ApprovalAuthority,
  TrustedMappingApprovalDecisionService,
  TrustedMappingApprovalReviewService,
  TrustedMappingHostAdminService,
  TrustedMappingServerObjectInventoryService
} from "samp-ai";

const hostAdmin = new TrustedMappingHostAdminService({
  approvalReview,
  approvalAuthority,
  approvalDecisions,
  inventory
});

// principal must be created by authenticated host middleware.
const overview = await hostAdmin.getProjectOverview(
  principal,
  { serverInstanceId, projectId },
  {
    approvals: { status: "pending", limit: 100 },
    objectLimit: 100
  }
);
~~~

The injected services must be the configured trusted implementations: the review service and Ed25519 authority use the host's `ApprovalReviewerResolver`; the inventory service enforces `mapping.objects.manage` for the exact server/project scope. The decision service applies the same reviewer permission and requester/reviewer separation rules.

## Approval actions

`approveRequest` issues a receipt through the configured Ed25519 authority but returns only receipt metadata. The signed receipt remains in the trusted host path and must not be serialized to an untrusted browser or game client. `rejectRequest` persists the rejection through the existing transactional approval-decision service.

An approval decision does not apply a mapping. The existing execution path still validates the receipt against the exact tool, immutable revision, hash, server, and project before dispatch.

## Inventory operations

The facade exposes bounded inventory reads and event history. `reconcileUnknownObject` delegates to the inventory service, which derives the audit actor from the trusted principal and persists the reconciliation lifecycle event. Reconciliation is an operator assertion after live inspection, not proof automatically discovered by the core. Use the documented resolved status only when the runtime has been checked.

The service does not automatically retry an unknown native operation, recreate objects, or claim exactly-once game-server execution.

## Security boundary

This is an application service, **not** an HTTP endpoint, login system, or reviewer UI. Every method accepts a `TrustedRequestPrincipal` that must originate from authenticated host middleware. Do not build that principal from request JSON, model output, Pawn adapter payloads, or a caller-provided actor ID.

The lower-level services independently enforce reviewer or inventory permission for the requested server/project. A host deployment must still implement its identity provider/session middleware, CSRF defenses for cookie-based browser sessions, rate limiting, transport security, secret management, and reviewer-visible audit presentation before exposing routes.

Do not confuse machine bearer tokens used by the adapter gateway with human reviewer identity. Adapter authentication alone is not authorization to approve or reconcile mapping objects.

## Limits

- No public admin routes, authentication provider, dashboard, or reviewer UI are added here.
- The overview's approval and inventory reads are not a single atomic snapshot.
- Receipt metadata is returned without signature bytes; the signed receipt stays within the trusted host.
- PostgreSQL audit guarantees remain scoped to their existing transactions and do not provide exactly-once native runtime effects.
