# Trusted Ed25519 Mapping Approval Authority

> **Language:** [English](APPROVAL_AUTHORITY.md) | [Bahasa Indonesia](id/APPROVAL_AUTHORITY.md) · [Documentation index](INDEX.md)

## Scope

`Ed25519ApprovalAuthority` is a host-side building block for issuing and verifying short-lived approval receipts for immutable mapping revisions. It implements the existing `ApprovalVerifier` interface and works with the `PostgresMappingApprovalStore` through a small storage port.

It is not a login system, reviewer dashboard, or public HTTP API. The host must pass a `TrustedRequestPrincipal` established by authenticated middleware and provide a reviewer resolver backed by its own identity/permission database.

## Approval flow

1. A mapping request is created for a specific immutable revision, tool, content hash, server, and project.
2. The host authenticates a human reviewer and resolves their permissions for that exact server/project.
3. The authority requires `mapping.approve` and rejects self-approval when the reviewer is also the requester.
4. The authority signs a canonical, versioned payload with Ed25519. The receipt binds the approval request ID, revision ID, tool ID, draft hash, reviewer, server, project, key ID, issue time, and expiry.
5. The exact receipt is persisted through `recordApprovalReceipt`. The storage state must become `approved`.
6. Before execution, `verify` checks the signature, expiration, current key status, stored approved decision, requester/reviewer separation, and exact target revision scope.

The mapping orchestrator passes the stored revision ID to `PermissionEngine`, so a receipt for another revision cannot authorize the operation.

## Key management

The signing key provider supplies the active Ed25519 private key. The private key must remain in a protected secret manager or protected host process memory; it is never written by this module to PostgreSQL or source control.

The verification-key resolver maps key IDs to Ed25519 public keys and revocation state. Keep old public keys available while their receipts remain valid. Revocation makes all receipts signed by that key fail verification. Key rotation is performed by switching the active key ID while retaining trusted public keys for non-revoked prior IDs.

At issuance time, the authority checks that the active private key matches the configured public key for the same key ID. Receipt lifetime is bounded (five minutes by default; maximum accepted lifetime fifteen minutes by default), and a small clock-skew allowance is applied.

## Wiring

The host supplies four dependencies: `ApprovalAuthorityStore`, `ApprovalReviewerResolver`, `ApprovalSigningKeyProvider`, and `ApprovalVerificationKeyResolver`. `PostgresMappingApprovalStore` provides the storage methods. The resolver must use the authenticated principal, not actor IDs or permission claims supplied by the model, adapter, or browser request body.

The host remains responsible for login/session security, reviewer enrollment, permission administration, key custody, operational monitoring, and a user-facing approval interface. Do not expose a public approval route until those controls are implemented.

## Limitations

- This module signs and verifies mapping receipts; it does not implement a production identity provider or reviewer UI.
- The authority prevents self-approval and requires `mapping.approve`. Organizations may impose stronger separation-of-duties rules in the reviewer resolver.
- Revocation is enforced when the verification-key resolver reports a key as revoked. Propagate key revocation promptly to every host instance.
- A successful database write does not make game-side effects exactly-once. Continue to use the operation ledger and manually reconcile unknown native outcomes.
