# Provider Budget Administration and Audit

> Language: English | Bahasa Indonesia (id/PROVIDER_USAGE_BUDGET_ADMIN.md) · Documentation index (INDEX.md)

## Scope

This module adds a host-authorized control boundary for provider usage budgets and an immutable PostgreSQL audit trail for every effective policy change.

The required scoped permission is `provider.budget.manage`. The default `ScopedProviderUsageBudgetPermissionAuthorizer` resolves the authenticated actor using `ActorPermissionResolver` for the exact server and optional project scope. Project grants do not grant management rights in another project. A custom authorizer can be injected when the host uses a separate identity or policy service.

## Wiring

Apply migrations in order through `0010_provider_usage_budget_policy_audit.sql`.

```ts
import {
  PostgresActorPermissionResolver,
  PostgresProviderUsageBudgetStore,
  ScopedProviderUsageBudgetPermissionAuthorizer,
  TrustedProviderUsageBudgetAdministrationService
} from "samp-ai";

const actors = new PostgresActorPermissionResolver(pool);
const store = new PostgresProviderUsageBudgetStore(pool);
const authorizer = new ScopedProviderUsageBudgetPermissionAuthorizer(actors);
const budgetAdmin = new TrustedProviderUsageBudgetAdministrationService(store, authorizer);

// 'principal' must come from authenticated host middleware, never request/model fields.
await budgetAdmin.setPolicy(principal, {
  serverInstanceId: "roleplay-server",
  actorId: "mapper-01",
  projectId: "city-map",
  providerId: "openai",
  modelId: "gpt-6",
  maxInputTokensPerRequest: 32_000,
  maxOutputTokensPerRequest: 2_048,
  dailyTokenLimit: 500_000,
  inputCostMicrosPerMillionTokens: 8_000_000,
  cachedInputCostMicrosPerMillionTokens: 4_000_000,
  outputCostMicrosPerMillionTokens: 24_000_000,
  dailyCostLimitMicros: 5_000_000,
  reason: "Approved provider budget."
});
```

The actor subject and permission grants are resolved by the trusted host-side authorization layer. The caller cannot set `updatedBy`; it is derived from the authenticated principal. `setPolicy`, `getPolicy`, `getUsage`, and `listPolicyEvents` are exposed through the administration service, which checks the permission before touching the store.

Do not expose the raw `PostgresProviderUsageBudgetStore` or its `setPolicy` method directly to a public HTTP route. The host must authenticate the principal and map it to the correct server/project scope.

## Immutable policy audit

Migration 0010 adds `samp_ai_provider_usage_policy_events` with:
- the exact server/actor/project/provider/model scope;
- the complete previous and next policy snapshots;
- the authenticated administrator and change reason;
- a database-generated occurrence timestamp.

The current-policy upsert and audit-event insert occur in one PostgreSQL transaction. If the audit insert fails, the policy update rolls back. Repeating an unchanged policy with the same administrator and reason is idempotent and does not append a duplicate event.

`listPolicyEvents(scope, limit)` returns a bounded history (maximum 200, newest first). The administration service requires `provider.budget.manage` for reading that history as well.

For stronger tamper resistance, restrict the application role to the minimum privileges required on the event table:

```sql
REVOKE UPDATE, DELETE, TRUNCATE ON samp_ai_provider_usage_policy_events FROM samp_ai_app;
GRANT INSERT, SELECT ON samp_ai_provider_usage_policy_events TO samp_ai_app;
```

This module does not add a public admin HTTP endpoint or a production authentication provider. Those remain host responsibilities.
