# Provider Token and Cost Budgets

> Language: English | Bahasa Indonesia (id/PROVIDER_USAGE_BUDGETS.md) · Documentation index (INDEX.md)

## Scope

The optional `PostgresProviderUsageBudgetStore` implements provider-neutral usage reservations and accounting. Policies are scoped by server, actor, optional project, provider ID, and exact model ID. Each policy has per-request input/output ceilings and optional UTC daily/monthly token and cost limits.

A policy is required for every provider/model scope when the budget store is wired into `AgentRunner`. A missing policy or exhausted limit blocks the model request before provider dispatch.

## Usage units and pricing

- Token limits count input plus output tokens.
- Cost is stored in integer USD micro-units (`1 USD = 1,000,000 micro-units`).
- Configure input, cached-input, and output prices as micro-units per one million tokens.
- Cost is rounded up to the next micro-unit.
- Daily/monthly periods are calculated using the PostgreSQL clock in UTC.
- Limits and prices are independent for each provider/model policy; this module does not aggregate usage across different models.

Pricing is deployment configuration. Update model rates through a host-authorized policy-management path whenever the provider changes its published prices. The core does not fetch or guess current model pricing.

## Request lifecycle

For each model completion, `AgentRunner`:

1. Builds the exact instructions, history, and tool schema payload.
2. Estimates input tokens conservatively using the UTF-8 byte size of that serialized payload.
3. Reserves estimated input tokens, the enforced output-token ceiling, and the corresponding estimated cost in PostgreSQL.
4. Calls the provider only after the reservation succeeds.
5. Settles the reservation using provider-reported usage metadata before routing any returned tool calls.

The byte-based estimate is conservative, not a provider tokenizer. It can overestimate and reject some requests that a provider tokenizer would fit. The provider output cap is sent in `ModelProviderRequest.maxOutputTokens`; provider adapters must honor it.

If the provider returns usage metadata, actual input/output/cached-input token counts are charged. If usage metadata is absent, the full reservation is charged and marked as estimated; it is not silently refunded. If the network outcome is unknown, the full reservation is also charged conservatively. A late usage result can adjust a reservation that was conservatively finalized after its one-hour expiry.

## Wiring

Apply migrations in order through `0009_provider_usage_budgets.sql`. Then create a store and pass it as the sixth `AgentRunner` constructor argument:

```ts
import {
  AgentRunner,
  PostgresProviderUsageBudgetStore
} from "samp-ai";

const usageBudgets = new PostgresProviderUsageBudgetStore(pool);

// Only call setPolicy after a trusted host authorization check.
// Rates below are configuration examples, not current provider prices.
await usageBudgets.setPolicy({
  serverInstanceId: "roleplay-server",
  actorId: "admin-01",
  projectId: "city-map",
  providerId: "openai",
  modelId: "gpt-6",
  maxInputTokensPerRequest: 32_000,
  maxOutputTokensPerRequest: 2_048,
  dailyTokenLimit: 500_000,
  monthlyTokenLimit: 10_000_000,
  inputCostMicrosPerMillionTokens: 8_000_000,
  cachedInputCostMicrosPerMillionTokens: 4_000_000,
  outputCostMicrosPerMillionTokens: 24_000_000,
  dailyCostLimitMicros: 5_000_000,
  monthlyCostLimitMicros: 100_000_000,
  updatedBy: "trusted-host-admin",
  reason: "Approved provider budget."
});

const runner = new AgentRunner(
  provider,
  conversations,
  skills,
  dispatcher,
  executionContexts,
  usageBudgets
);
```

The example actor, model, rate, and quotas are placeholders. The host must use the authenticated actor subject and the exact provider/model identifier configured on the adapter.

`setPolicy` is a storage operation, not an admin API. Never expose it directly to an untrusted client. Put it behind `TrustedProviderUsageBudgetAdministrationService`, which requires the scoped `provider.budget.manage` permission and records an immutable policy-change audit event in the same PostgreSQL transaction. See [Provider Budget Administration and Audit](PROVIDER_USAGE_BUDGET_ADMIN.md).

## Operations and limitations

- Reservations and daily/monthly counters are updated transactionally under a policy row lock, so concurrent hosts share the same limits.
- A reservation is held for up to one hour. If a host crashes, the next reservation reconciles it by charging its full estimate rather than refunding it. A late provider usage report adjusts that estimate.
- `getUsage(scope)` returns current UTC day/month used and reserved values.
- `release(reservationId)` is intended only for requests known not to have been dispatched.
- If actual provider usage exceeds the reservation, actual usage is still recorded; future calls are then blocked as required by the configured limits.
- This module does not provide a dashboard, billing system, automatic price synchronization, cross-model aggregate budgets, or a production admin identity provider.
