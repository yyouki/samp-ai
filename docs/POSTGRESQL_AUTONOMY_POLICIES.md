# PostgreSQL Autonomy Policies

> **Language:** [English](POSTGRESQL_AUTONOMY_POLICIES.md) | [Bahasa Indonesia](id/POSTGRESQL_AUTONOMY_POLICIES.md) · [Documentation index](INDEX.md)

## Scope

`PostgresAutonomyPolicyResolver` persists and resolves server/project autonomy policies for `ExecutionContextFactory`. It implements the existing `AutonomyPolicyResolver` interface.

Policy precedence is deterministic:

1. An exact project policy overrides the server-level policy.
2. If no project override exists, the server-level policy applies.
3. If neither exists, the resolver returns `draft_only` with an empty tool allowlist.

The project policy replaces the server policy; allowlists are not merged. Tool allowlists are accepted only with `restricted_automation`, are unique, and are bounded to 200 tool IDs. The existing `PermissionEngine` still applies permission, risk, effect, capability, and approval checks independently.

## Migration

Apply `migrations/0007_scoped_autonomy_policies.sql` after migrations 0001–0006. It creates:

- `samp_ai_autonomy_policies`: one policy per server or exact project scope.
- `samp_ai_autonomy_policy_events`: append-oriented previous/next policy snapshots with actor, reason, and timestamp.

Policy changes and their audit event are inserted or updated in one transaction. An audit failure rolls the policy change back. Replaying the exact same change is idempotent and does not append a duplicate event.

## Wiring

~~~ts
import {
  PostgresAutonomyPolicyResolver,
  TrustedAutonomyPolicyAdministrationService
} from "samp-ai";

const autonomy = new PostgresAutonomyPolicyResolver(pool);
const administration = new TrustedAutonomyPolicyAdministrationService(
  autonomy,
  trustedAutonomyPolicyAuthorizer
);

// Inject autonomy into ExecutionContextFactory.
// Use administration.setPolicy(principal, input) from a protected host control plane.
~~~

The authorizer must use a host-authenticated principal and independently verify policy-management authority for the requested server/project. Do not accept actor identities or allowlists from model output or game-adapter payloads. No public HTTP route or dashboard is added.

## Mode behavior

- `observe`: read-only behavior.
- `suggest`: discussion and suggestion behavior, without creating drafts or mutating the server.
- `draft_only`: drafts and previews may be created, but mutations are not permitted by the autonomy gate.
- `apply_with_approval`: mutating operations remain subject to the exact-revision approval gate.
- `restricted_automation`: only low-risk tools explicitly allowlisted for automation can run without approval; high-risk/destructive operations still require verified approval.

A configured allowlist never grants permissions by itself. Actor permissions, adapter capabilities, tool-risk policy, and approval verification remain separate checks.

## Limitations

This is a storage/resolver and host-authorized configuration service, not a production admin UI or authentication system. The host must provide secure identity/session handling, a protected administrative workflow, and restricted database credentials. This does not provide exactly-once game-side execution.
