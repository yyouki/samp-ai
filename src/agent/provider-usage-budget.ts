import { randomUUID } from "node:crypto";
import { SampAiError } from "../core/errors.js";
import type { PostgresClientLike, PostgresPoolLike } from "../adapters/postgres-adapter-task-queue.js";

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const PROVIDER_ID = /^[a-z][a-z0-9._-]{0,63}$/;
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}$/;
const TOKENS_PER_MILLION = 1_000_000n;
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const RESERVATION_TTL_MINUTES = 60;

export interface ProviderUsageIdentity {
  readonly providerId: string;
  readonly modelId: string;
}

export interface ProviderUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens?: number;
}

export interface ProviderUsageScope {
  readonly serverInstanceId: string;
  readonly actorId: string;
  readonly projectId?: string;
  readonly providerId: string;
  readonly modelId: string;
}

export interface SetProviderUsageBudgetPolicyInput extends ProviderUsageScope {
  readonly maxInputTokensPerRequest: number;
  readonly maxOutputTokensPerRequest: number;
  readonly dailyTokenLimit?: number;
  readonly monthlyTokenLimit?: number;
  /** USD micro-units per one million uncached input tokens. */
  readonly inputCostMicrosPerMillionTokens: number;
  /** USD micro-units per one million cached input tokens. */
  readonly cachedInputCostMicrosPerMillionTokens: number;
  /** USD micro-units per one million output tokens. */
  readonly outputCostMicrosPerMillionTokens: number;
  readonly dailyCostLimitMicros?: number;
  readonly monthlyCostLimitMicros?: number;
  readonly updatedBy: string;
  readonly reason: string;
}

export interface StoredProviderUsageBudgetPolicy extends ProviderUsageScope {
  readonly policyId: string;
  readonly maxInputTokensPerRequest: number;
  readonly maxOutputTokensPerRequest: number;
  readonly dailyTokenLimit?: number;
  readonly monthlyTokenLimit?: number;
  readonly inputCostMicrosPerMillionTokens: number;
  readonly cachedInputCostMicrosPerMillionTokens: number;
  readonly outputCostMicrosPerMillionTokens: number;
  readonly dailyCostLimitMicros?: number;
  readonly monthlyCostLimitMicros?: number;
  readonly updatedBy: string;
  readonly reason: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ProviderUsageBudgetPolicySnapshot {
  readonly maxInputTokensPerRequest: number;
  readonly maxOutputTokensPerRequest: number;
  readonly dailyTokenLimit?: number;
  readonly monthlyTokenLimit?: number;
  readonly inputCostMicrosPerMillionTokens: number;
  readonly cachedInputCostMicrosPerMillionTokens: number;
  readonly outputCostMicrosPerMillionTokens: number;
  readonly dailyCostLimitMicros?: number;
  readonly monthlyCostLimitMicros?: number;
}

export interface ProviderUsageBudgetPolicyEvent {
  readonly eventId: string;
  readonly policyId: string;
  readonly serverInstanceId: string;
  readonly actorId: string;
  readonly projectId?: string;
  readonly providerId: string;
  readonly modelId: string;
  readonly previousPolicy?: ProviderUsageBudgetPolicySnapshot;
  readonly nextPolicy: ProviderUsageBudgetPolicySnapshot;
  readonly changedBy: string;
  readonly reason: string;
  readonly occurredAt: string;
}

export interface ProviderUsageReservationInput extends ProviderUsageScope {
  readonly requestId: string;
  /** Conservative estimate supplied by AgentRunner before the provider request. */
  readonly estimatedInputTokens: number;
  readonly maxOutputTokens: number;
}

export interface ProviderUsageReservation {
  readonly reservationId: string;
  readonly inputTokensReserved: number;
  readonly outputTokensReserved: number;
  readonly costMicrosReserved: number;
  readonly expiresAt: string;
}

export interface ProviderUsageSettlement {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costMicros: number;
  readonly usageReported: boolean;
  /** Actual usage may exceed the reservation; it is still recorded for truthful accounting. */
  readonly exceededReservation: boolean;
}

export interface ProviderUsagePeriodSnapshot {
  readonly period: "day" | "month";
  readonly periodStart: string;
  readonly inputTokensUsed: number;
  readonly outputTokensUsed: number;
  readonly tokensReserved: number;
  readonly costMicrosUsed: number;
  readonly costMicrosReserved: number;
}

export interface ProviderUsageBudgetPort {
  reserve(input: ProviderUsageReservationInput): Promise<ProviderUsageReservation>;
  settle(
    reservationId: string,
    usage?: ProviderUsage
  ): Promise<ProviderUsageSettlement>;
  release(reservationId: string): Promise<void>;
}

interface PolicyRow extends Record<string, unknown> {
  policy_id: string;
  server_instance_id: string;
  actor_id: string;
  project_id: string | null;
  provider_id: string;
  model_id: string;
  max_input_tokens_per_request: string | number;
  max_output_tokens_per_request: string | number;
  daily_token_limit: string | number | null;
  monthly_token_limit: string | number | null;
  input_cost_micros_per_million_tokens: string | number;
  cached_input_cost_micros_per_million_tokens: string | number;
  output_cost_micros_per_million_tokens: string | number;
  daily_cost_limit_micros: string | number | null;
  monthly_cost_limit_micros: string | number | null;
  updated_by: string;
  change_reason: string;
  created_at: Date | string;
  updated_at: Date | string;
}

interface PolicyEventRow extends Record<string, unknown> {
  event_id: string;
  policy_id: string;
  server_instance_id: string;
  actor_id: string;
  project_id: string | null;
  provider_id: string;
  model_id: string;
  previous_policy: unknown;
  next_policy: unknown;
  changed_by: string;
  change_reason: string;
  occurred_at: Date | string;
}

interface PeriodRow extends Record<string, unknown> {
  period_start: Date | string;
  input_tokens_used: string | number;
  output_tokens_used: string | number;
  tokens_reserved: string | number;
  cost_micros_used: string | number;
  cost_micros_reserved: string | number;
}

interface ReservationRow extends Record<string, unknown> {
  reservation_id: string;
  policy_id: string;
  request_id: string;
  day_period_start: Date | string;
  month_period_start: Date | string;
  input_tokens_reserved: string | number;
  output_tokens_reserved: string | number;
  cost_micros_reserved: string | number;
  status: "reserved" | "settled" | "released" | "expired";
  actual_input_tokens: string | number | null;
  actual_output_tokens: string | number | null;
  actual_cost_micros: string | number | null;
  usage_reported: boolean;
  expires_at: Date | string;
}

function fail(message: string, code: string): never {
  throw new SampAiError(message, code);
}

function assertIdentifier(value: unknown, field: string): string {
  if (typeof value !== "string" || !IDENTIFIER.test(value)) {
    fail(field + " must be a safe identifier of 1-128 characters.", "PROVIDER_USAGE_POLICY_INVALID");
  }
  return value;
}

function assertProviderIdentity(value: unknown, field: string, pattern: RegExp): string {
  if (typeof value !== "string" || !pattern.test(value)) {
    fail(field + " has an unsupported format.", "PROVIDER_USAGE_POLICY_INVALID");
  }
  return value;
}

function assertSafeInteger(
  value: unknown,
  field: string,
  minimum = 0,
  maximum = Number.MAX_SAFE_INTEGER
): number {
  if (!Number.isSafeInteger(value) || (value as number) < minimum || (value as number) > maximum) {
    fail(field + " must be a safe integer between " + minimum + " and " + maximum + ".", "PROVIDER_USAGE_INPUT_INVALID");
  }
  return value as number;
}

function optionalLimit(value: number | undefined, field: string): number | undefined {
  return value === undefined ? undefined : assertSafeInteger(value, field, 0);
}

function assertReason(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.trim().length === 0 ||
    value.length > 2048 ||
    Array.from(value).some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  ) {
    fail("Policy reason must contain 1-2048 printable characters.", "PROVIDER_USAGE_POLICY_INVALID");
  }
  return value.trim();
}

function parseSafeInteger(value: unknown, field: string): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    fail("PostgreSQL returned an invalid " + field + ".", "PROVIDER_USAGE_ROW_INVALID");
  }
  return parsed;
}

function parseDate(value: unknown, field: string): string {
  const date = value instanceof Date ? value : new Date(String(value));
  if (!Number.isFinite(date.getTime())) {
    fail("PostgreSQL returned an invalid " + field + ".", "PROVIDER_USAGE_ROW_INVALID");
  }
  return date.toISOString().slice(0, 10);
}

function parseTimestamp(value: unknown, field: string): string {
  const date = value instanceof Date ? value : new Date(String(value));
  if (!Number.isFinite(date.getTime())) {
    fail("PostgreSQL returned an invalid " + field + ".", "PROVIDER_USAGE_ROW_INVALID");
  }
  return date.toISOString();
}

function mapPolicy(row: PolicyRow): StoredProviderUsageBudgetPolicy {
  if (
    typeof row.policy_id !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(row.policy_id)
  ) {
    fail("PostgreSQL returned an invalid provider usage policy ID.", "PROVIDER_USAGE_ROW_INVALID");
  }
  const scope = validateScope({
    serverInstanceId: row.server_instance_id,
    actorId: row.actor_id,
    ...(row.project_id === null ? {} : { projectId: row.project_id }),
    providerId: row.provider_id,
    modelId: row.model_id
  });
  return Object.freeze({
    ...scope,
    policyId: row.policy_id,
    maxInputTokensPerRequest: parseSafeInteger(row.max_input_tokens_per_request, "max input tokens"),
    maxOutputTokensPerRequest: parseSafeInteger(row.max_output_tokens_per_request, "max output tokens"),
    ...(row.daily_token_limit === null ? {} : { dailyTokenLimit: parseSafeInteger(row.daily_token_limit, "daily token limit") }),
    ...(row.monthly_token_limit === null ? {} : { monthlyTokenLimit: parseSafeInteger(row.monthly_token_limit, "monthly token limit") }),
    inputCostMicrosPerMillionTokens: parseSafeInteger(row.input_cost_micros_per_million_tokens, "input token price"),
    cachedInputCostMicrosPerMillionTokens: parseSafeInteger(row.cached_input_cost_micros_per_million_tokens, "cached input token price"),
    outputCostMicrosPerMillionTokens: parseSafeInteger(row.output_cost_micros_per_million_tokens, "output token price"),
    ...(row.daily_cost_limit_micros === null ? {} : { dailyCostLimitMicros: parseSafeInteger(row.daily_cost_limit_micros, "daily cost limit") }),
    ...(row.monthly_cost_limit_micros === null ? {} : { monthlyCostLimitMicros: parseSafeInteger(row.monthly_cost_limit_micros, "monthly cost limit") }),
    updatedBy: assertIdentifier(row.updated_by, "updatedBy"),
    reason: assertReason(row.change_reason),
    createdAt: parseTimestamp(row.created_at, "created_at"),
    updatedAt: parseTimestamp(row.updated_at, "updated_at")
  });
}

function validateScope(input: ProviderUsageScope): ProviderUsageScope {
  return Object.freeze({
    serverInstanceId: assertIdentifier(input.serverInstanceId, "serverInstanceId"),
    actorId: assertIdentifier(input.actorId, "actorId"),
    ...(input.projectId === undefined ? {} : { projectId: assertIdentifier(input.projectId, "projectId") }),
    providerId: assertProviderIdentity(input.providerId, "providerId", PROVIDER_ID),
    modelId: assertProviderIdentity(input.modelId, "modelId", MODEL_ID)
  });
}

function policySnapshot(policy: StoredProviderUsageBudgetPolicy): ProviderUsageBudgetPolicySnapshot {
  return Object.freeze({
    maxInputTokensPerRequest: policy.maxInputTokensPerRequest,
    maxOutputTokensPerRequest: policy.maxOutputTokensPerRequest,
    ...(policy.dailyTokenLimit === undefined ? {} : { dailyTokenLimit: policy.dailyTokenLimit }),
    ...(policy.monthlyTokenLimit === undefined ? {} : { monthlyTokenLimit: policy.monthlyTokenLimit }),
    inputCostMicrosPerMillionTokens: policy.inputCostMicrosPerMillionTokens,
    cachedInputCostMicrosPerMillionTokens: policy.cachedInputCostMicrosPerMillionTokens,
    outputCostMicrosPerMillionTokens: policy.outputCostMicrosPerMillionTokens,
    ...(policy.dailyCostLimitMicros === undefined ? {} : { dailyCostLimitMicros: policy.dailyCostLimitMicros }),
    ...(policy.monthlyCostLimitMicros === undefined ? {} : { monthlyCostLimitMicros: policy.monthlyCostLimitMicros })
  });
}

function snapshotFromInput(input: {
  readonly maxInputTokensPerRequest: number;
  readonly maxOutputTokensPerRequest: number;
  readonly dailyTokenLimit?: number;
  readonly monthlyTokenLimit?: number;
  readonly inputCostMicrosPerMillionTokens: number;
  readonly cachedInputCostMicrosPerMillionTokens: number;
  readonly outputCostMicrosPerMillionTokens: number;
  readonly dailyCostLimitMicros?: number;
  readonly monthlyCostLimitMicros?: number;
}): ProviderUsageBudgetPolicySnapshot {
  return Object.freeze({
    maxInputTokensPerRequest: input.maxInputTokensPerRequest,
    maxOutputTokensPerRequest: input.maxOutputTokensPerRequest,
    ...(input.dailyTokenLimit === undefined ? {} : { dailyTokenLimit: input.dailyTokenLimit }),
    ...(input.monthlyTokenLimit === undefined ? {} : { monthlyTokenLimit: input.monthlyTokenLimit }),
    inputCostMicrosPerMillionTokens: input.inputCostMicrosPerMillionTokens,
    cachedInputCostMicrosPerMillionTokens: input.cachedInputCostMicrosPerMillionTokens,
    outputCostMicrosPerMillionTokens: input.outputCostMicrosPerMillionTokens,
    ...(input.dailyCostLimitMicros === undefined ? {} : { dailyCostLimitMicros: input.dailyCostLimitMicros }),
    ...(input.monthlyCostLimitMicros === undefined ? {} : { monthlyCostLimitMicros: input.monthlyCostLimitMicros })
  });
}

function mapPolicySnapshot(value: unknown): ProviderUsageBudgetPolicySnapshot {
  let parsed = value;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed) as unknown;
    } catch {
      fail("PostgreSQL returned malformed provider budget audit JSON.", "PROVIDER_USAGE_AUDIT_ROW_INVALID");
    }
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    fail("PostgreSQL returned a malformed provider budget policy snapshot.", "PROVIDER_USAGE_AUDIT_ROW_INVALID");
  }
  const row = parsed as Record<string, unknown>;
  try {
    return snapshotFromInput({
      maxInputTokensPerRequest: assertSafeInteger(row.maxInputTokensPerRequest, "audit max input tokens", 1),
      maxOutputTokensPerRequest: assertSafeInteger(row.maxOutputTokensPerRequest, "audit max output tokens", 1),
      ...(row.dailyTokenLimit === undefined ? {} : { dailyTokenLimit: assertSafeInteger(row.dailyTokenLimit, "audit daily token limit") }),
      ...(row.monthlyTokenLimit === undefined ? {} : { monthlyTokenLimit: assertSafeInteger(row.monthlyTokenLimit, "audit monthly token limit") }),
      inputCostMicrosPerMillionTokens: assertSafeInteger(row.inputCostMicrosPerMillionTokens, "audit input price"),
      cachedInputCostMicrosPerMillionTokens: assertSafeInteger(row.cachedInputCostMicrosPerMillionTokens, "audit cached input price"),
      outputCostMicrosPerMillionTokens: assertSafeInteger(row.outputCostMicrosPerMillionTokens, "audit output price"),
      ...(row.dailyCostLimitMicros === undefined ? {} : { dailyCostLimitMicros: assertSafeInteger(row.dailyCostLimitMicros, "audit daily cost limit") }),
      ...(row.monthlyCostLimitMicros === undefined ? {} : { monthlyCostLimitMicros: assertSafeInteger(row.monthlyCostLimitMicros, "audit monthly cost limit") })
    });
  } catch {
    fail("PostgreSQL returned an invalid provider budget policy snapshot.", "PROVIDER_USAGE_AUDIT_ROW_INVALID");
  }
}

function mapPolicyEvent(row: PolicyEventRow): ProviderUsageBudgetPolicyEvent {
  if (
    typeof row.event_id !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(row.event_id) ||
    typeof row.policy_id !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(row.policy_id)
  ) {
    fail("PostgreSQL returned an invalid provider budget audit identity.", "PROVIDER_USAGE_AUDIT_ROW_INVALID");
  }
  const scope = validateScope({
    serverInstanceId: row.server_instance_id,
    actorId: row.actor_id,
    ...(row.project_id === null ? {} : { projectId: row.project_id }),
    providerId: row.provider_id,
    modelId: row.model_id
  });
  if (typeof row.changed_by !== "string" || !IDENTIFIER.test(row.changed_by)) {
    fail("PostgreSQL returned an invalid provider budget audit actor.", "PROVIDER_USAGE_AUDIT_ROW_INVALID");
  }
  return Object.freeze({
    eventId: row.event_id,
    policyId: row.policy_id,
    ...scope,
    ...(row.previous_policy === null ? {} : { previousPolicy: mapPolicySnapshot(row.previous_policy) }),
    nextPolicy: mapPolicySnapshot(row.next_policy),
    changedBy: row.changed_by,
    reason: assertReason(row.change_reason),
    occurredAt: parseTimestamp(row.occurred_at, "provider usage policy audit occurred_at")
  });
}

function costMicros(
  policy: StoredProviderUsageBudgetPolicy,
  inputTokens: number,
  outputTokens: number,
  cachedInputTokens: number
): number {
  const input = BigInt(inputTokens - cachedInputTokens) * BigInt(policy.inputCostMicrosPerMillionTokens);
  const cached = BigInt(cachedInputTokens) * BigInt(policy.cachedInputCostMicrosPerMillionTokens);
  const output = BigInt(outputTokens) * BigInt(policy.outputCostMicrosPerMillionTokens);
  const numerator = input + cached + output;
  const cost = numerator === 0n ? 0n : (numerator + TOKENS_PER_MILLION - 1n) / TOKENS_PER_MILLION;
  if (cost > MAX_SAFE_BIGINT) {
    fail("Estimated provider cost exceeds the safe accounting range.", "PROVIDER_USAGE_COST_OVERFLOW");
  }
  return Number(cost);
}

function getPeriodValue(row: PeriodRow | undefined, field: keyof PeriodRow): number {
  return row ? parseSafeInteger(row[field], String(field)) : 0;
}

async function withClient<T>(
  pool: PostgresPoolLike,
  operation: (client: PostgresClientLike) => Promise<T>
): Promise<T> {
  const client = await pool.connect();
  try {
    return await operation(client);
  } finally {
    client.release();
  }
}

async function withTransaction<T>(
  pool: PostgresPoolLike,
  operation: (client: PostgresClientLike) => Promise<T>
): Promise<T> {
  const client = await pool.connect();
  let started = false;
  try {
    await client.query("BEGIN");
    started = true;
    const result = await operation(client);
    await client.query("COMMIT");
    started = false;
    return result;
  } catch (error) {
    if (started) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // Preserve the original accounting error.
      }
    }
    throw error;
  } finally {
    client.release();
  }
}

async function lockPolicy(
  client: PostgresClientLike,
  policyId: string
): Promise<StoredProviderUsageBudgetPolicy> {
  const result = await client.query(
    "SELECT * FROM samp_ai_provider_usage_policies WHERE policy_id = $1::uuid FOR UPDATE",
    [policyId]
  );
  const row = result.rows[0] as PolicyRow | undefined;
  if (!row) fail("Provider usage policy no longer exists.", "PROVIDER_USAGE_POLICY_NOT_FOUND");
  return mapPolicy(row);
}

async function ensurePeriod(
  client: PostgresClientLike,
  policyId: string,
  period: "day" | "month",
  periodStart: string
): Promise<PeriodRow> {
  await client.query(
    "INSERT INTO samp_ai_provider_usage_periods (policy_id, period_kind, period_start) " +
    "VALUES ($1::uuid, $2, $3::date) ON CONFLICT DO NOTHING",
    [policyId, period, periodStart]
  );
  const result = await client.query(
    "SELECT * FROM samp_ai_provider_usage_periods " +
    "WHERE policy_id = $1::uuid AND period_kind = $2 AND period_start = $3::date FOR UPDATE",
    [policyId, period, periodStart]
  );
  const row = result.rows[0] as PeriodRow | undefined;
  if (!row) fail("PostgreSQL did not return a usage period row.", "PROVIDER_USAGE_STORAGE_FAILED");
  return row;
}

async function updatePeriod(
  client: PostgresClientLike,
  policyId: string,
  period: "day" | "month",
  periodStart: string,
  inputTokensUsedDelta: number,
  outputTokensUsedDelta: number,
  tokensReservedDelta: number,
  costUsedDelta: number,
  costReservedDelta: number
): Promise<void> {
  const result = await client.query(
    "UPDATE samp_ai_provider_usage_periods SET " +
    "input_tokens_used = input_tokens_used + $4::bigint, " +
    "output_tokens_used = output_tokens_used + $5::bigint, " +
    "tokens_reserved = tokens_reserved + $6::bigint, " +
    "cost_micros_used = cost_micros_used + $7::bigint, " +
    "cost_micros_reserved = cost_micros_reserved + $8::bigint " +
    "WHERE policy_id = $1::uuid AND period_kind = $2 AND period_start = $3::date " +
    "AND tokens_reserved + $6::bigint >= 0 " +
    "AND cost_micros_reserved + $8::bigint >= 0 " +
    "RETURNING policy_id",
    [
      policyId,
      period,
      periodStart,
      String(inputTokensUsedDelta),
      String(outputTokensUsedDelta),
      String(tokensReservedDelta),
      String(costUsedDelta),
      String(costReservedDelta)
    ]
  );
  if (!result.rows[0]) {
    fail("Provider usage reservation counters would become negative.", "PROVIDER_USAGE_ACCOUNTING_CONFLICT");
  }
}

async function getCurrentPeriods(client: PostgresClientLike): Promise<{ day: string; month: string }> {
  const result = await client.query(
    "SELECT (clock_timestamp() AT TIME ZONE 'UTC')::date::text AS day_start, " +
    "date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC')::date::text AS month_start"
  );
  const row = result.rows[0];
  if (!row || typeof row.day_start !== "string" || typeof row.month_start !== "string") {
    fail("PostgreSQL did not return current UTC usage periods.", "PROVIDER_USAGE_STORAGE_FAILED");
  }
  return { day: row.day_start, month: row.month_start };
}

/** PostgreSQL-backed provider usage reservations and accounting. */
export class PostgresProviderUsageBudgetStore implements ProviderUsageBudgetPort {
  constructor(private readonly pool: PostgresPoolLike) {}

  async setPolicy(input: SetProviderUsageBudgetPolicyInput): Promise<StoredProviderUsageBudgetPolicy> {
    const scope = validateScope(input);
    const maxInput = assertSafeInteger(input.maxInputTokensPerRequest, "maxInputTokensPerRequest", 1);
    const maxOutput = assertSafeInteger(input.maxOutputTokensPerRequest, "maxOutputTokensPerRequest", 1);
    const dailyTokens = optionalLimit(input.dailyTokenLimit, "dailyTokenLimit");
    const monthlyTokens = optionalLimit(input.monthlyTokenLimit, "monthlyTokenLimit");
    const dailyCost = optionalLimit(input.dailyCostLimitMicros, "dailyCostLimitMicros");
    const monthlyCost = optionalLimit(input.monthlyCostLimitMicros, "monthlyCostLimitMicros");
    const inputPrice = assertSafeInteger(input.inputCostMicrosPerMillionTokens, "input price");
    const cachedPrice = assertSafeInteger(input.cachedInputCostMicrosPerMillionTokens, "cached input price");
    const outputPrice = assertSafeInteger(input.outputCostMicrosPerMillionTokens, "output price");
    const updatedBy = assertIdentifier(input.updatedBy, "updatedBy");
    const reason = assertReason(input.reason);

    return withTransaction(this.pool, async (client) => {
      // Serialize policy creation/updates for the exact provider and actor scope.
      const lockKey = JSON.stringify([
        scope.serverInstanceId, scope.actorId, scope.projectId ?? null,
        scope.providerId, scope.modelId
      ]);
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [lockKey]);
      const existingResult = await client.query(
        "SELECT * FROM samp_ai_provider_usage_policies WHERE server_instance_id = $1 " +
        "AND actor_id = $2 AND project_id IS NOT DISTINCT FROM $3::text " +
        "AND provider_id = $4 AND model_id = $5 FOR UPDATE",
        [scope.serverInstanceId, scope.actorId, scope.projectId ?? null, scope.providerId, scope.modelId]
      );
      const existing = existingResult.rows[0] as PolicyRow | undefined;
      const previous = existing ? mapPolicy(existing) : undefined;
      const nextSnapshot = snapshotFromInput({
        maxInputTokensPerRequest: maxInput,
        maxOutputTokensPerRequest: maxOutput,
        ...(dailyTokens === undefined ? {} : { dailyTokenLimit: dailyTokens }),
        ...(monthlyTokens === undefined ? {} : { monthlyTokenLimit: monthlyTokens }),
        inputCostMicrosPerMillionTokens: inputPrice,
        cachedInputCostMicrosPerMillionTokens: cachedPrice,
        outputCostMicrosPerMillionTokens: outputPrice,
        ...(dailyCost === undefined ? {} : { dailyCostLimitMicros: dailyCost }),
        ...(monthlyCost === undefined ? {} : { monthlyCostLimitMicros: monthlyCost })
      });
      if (
        previous &&
        JSON.stringify(policySnapshot(previous)) === JSON.stringify(nextSnapshot) &&
        previous.updatedBy === updatedBy &&
        previous.reason === reason
      ) {
        return previous;
      }
      const policyId = existing?.policy_id ?? randomUUID();
      const inserted = await client.query(
        "INSERT INTO samp_ai_provider_usage_policies (" +
        "policy_id, server_instance_id, actor_id, project_id, provider_id, model_id, " +
        "max_input_tokens_per_request, max_output_tokens_per_request, daily_token_limit, monthly_token_limit, " +
        "input_cost_micros_per_million_tokens, cached_input_cost_micros_per_million_tokens, " +
        "output_cost_micros_per_million_tokens, daily_cost_limit_micros, monthly_cost_limit_micros, " +
        "updated_by, change_reason" +
        ") VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17) " +
        "ON CONFLICT (policy_id) DO UPDATE SET " +
        "max_input_tokens_per_request = EXCLUDED.max_input_tokens_per_request, " +
        "max_output_tokens_per_request = EXCLUDED.max_output_tokens_per_request, " +
        "daily_token_limit = EXCLUDED.daily_token_limit, monthly_token_limit = EXCLUDED.monthly_token_limit, " +
        "input_cost_micros_per_million_tokens = EXCLUDED.input_cost_micros_per_million_tokens, " +
        "cached_input_cost_micros_per_million_tokens = EXCLUDED.cached_input_cost_micros_per_million_tokens, " +
        "output_cost_micros_per_million_tokens = EXCLUDED.output_cost_micros_per_million_tokens, " +
        "daily_cost_limit_micros = EXCLUDED.daily_cost_limit_micros, monthly_cost_limit_micros = EXCLUDED.monthly_cost_limit_micros, " +
        "updated_by = EXCLUDED.updated_by, change_reason = EXCLUDED.change_reason, updated_at = clock_timestamp() RETURNING *",
        [
          policyId, scope.serverInstanceId, scope.actorId, scope.projectId ?? null, scope.providerId,
          scope.modelId, String(maxInput), String(maxOutput), dailyTokens === undefined ? null : String(dailyTokens),
          monthlyTokens === undefined ? null : String(monthlyTokens), String(inputPrice), String(cachedPrice),
          String(outputPrice), dailyCost === undefined ? null : String(dailyCost),
          monthlyCost === undefined ? null : String(monthlyCost), updatedBy, reason
        ]
      );
      const row = inserted.rows[0] as PolicyRow | undefined;
      if (!row) fail("PostgreSQL did not return the stored provider usage policy.", "PROVIDER_USAGE_STORAGE_FAILED");
      const stored = mapPolicy(row);
      await client.query(
        "INSERT INTO samp_ai_provider_usage_policy_events (" +
          "event_id, policy_id, server_instance_id, actor_id, project_id, provider_id, model_id, " +
          "previous_policy, next_policy, changed_by, change_reason" +
        ") VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10, $11)",
        [
          randomUUID(),
          stored.policyId,
          scope.serverInstanceId,
          scope.actorId,
          scope.projectId ?? null,
          scope.providerId,
          scope.modelId,
          previous ? JSON.stringify(policySnapshot(previous)) : null,
          JSON.stringify(policySnapshot(stored)),
          updatedBy,
          reason
        ]
      );
      return stored;
    });
  }

  async getPolicy(scopeInput: ProviderUsageScope): Promise<StoredProviderUsageBudgetPolicy | undefined> {
    const scope = validateScope(scopeInput);
    return withClient(this.pool, async (client) => {
      const result = await client.query(
        "SELECT * FROM samp_ai_provider_usage_policies WHERE server_instance_id = $1 " +
        "AND actor_id = $2 AND project_id IS NOT DISTINCT FROM $3::text " +
        "AND provider_id = $4 AND model_id = $5",
        [scope.serverInstanceId, scope.actorId, scope.projectId ?? null, scope.providerId, scope.modelId]
      );
      const row = result.rows[0] as PolicyRow | undefined;
      return row ? mapPolicy(row) : undefined;
    });
  }

  async listPolicyEvents(
    scopeInput: ProviderUsageScope,
    limit = 50
  ): Promise<readonly ProviderUsageBudgetPolicyEvent[]> {
    const scope = validateScope(scopeInput);
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
      fail("Provider budget audit limit must be between 1 and 200.", "PROVIDER_USAGE_INPUT_INVALID");
    }
    return withClient(this.pool, async (client) => {
      const policyResult = await client.query(
        "SELECT policy_id FROM samp_ai_provider_usage_policies WHERE server_instance_id = $1 " +
        "AND actor_id = $2 AND project_id IS NOT DISTINCT FROM $3::text " +
        "AND provider_id = $4 AND model_id = $5",
        [scope.serverInstanceId, scope.actorId, scope.projectId ?? null, scope.providerId, scope.modelId]
      );
      const policyId = policyResult.rows[0]?.policy_id;
      if (typeof policyId !== "string") return Object.freeze([]);
      const result = await client.query(
        "SELECT * FROM samp_ai_provider_usage_policy_events WHERE policy_id = $1::uuid " +
        "ORDER BY occurred_at DESC, event_id DESC LIMIT $2",
        [policyId, limit]
      );
      return Object.freeze(result.rows.map((row) => mapPolicyEvent(row as PolicyEventRow)));
    });
  }

  async reserve(input: ProviderUsageReservationInput): Promise<ProviderUsageReservation> {
    const scope = validateScope(input);
    const requestId = assertIdentifier(input.requestId, "requestId");
    const estimatedInputTokens = assertSafeInteger(input.estimatedInputTokens, "estimatedInputTokens", 1);
    const maxOutputTokens = assertSafeInteger(input.maxOutputTokens, "maxOutputTokens", 1);

    return withTransaction(this.pool, async (client) => {
      const policyResult = await client.query(
        "SELECT * FROM samp_ai_provider_usage_policies WHERE server_instance_id = $1 " +
        "AND actor_id = $2 AND project_id IS NOT DISTINCT FROM $3::text " +
        "AND provider_id = $4 AND model_id = $5 FOR UPDATE",
        [scope.serverInstanceId, scope.actorId, scope.projectId ?? null, scope.providerId, scope.modelId]
      );
      const policyRow = policyResult.rows[0] as PolicyRow | undefined;
      if (!policyRow) fail("No provider usage budget is configured for this actor and model.", "PROVIDER_USAGE_POLICY_NOT_FOUND");
      const policy = mapPolicy(policyRow);

      if (estimatedInputTokens > policy.maxInputTokensPerRequest || maxOutputTokens > policy.maxOutputTokensPerRequest) {
        fail("Provider request exceeds the configured per-request token limit.", "PROVIDER_USAGE_REQUEST_LIMIT");
      }

      // Expire abandoned reservations left by a crashed host; late provider usage is still accounted if reported.
      const expiredResult = await client.query(
        "SELECT * FROM samp_ai_provider_usage_reservations WHERE policy_id = $1::uuid " +
        "AND status = 'reserved' AND expires_at <= clock_timestamp() FOR UPDATE SKIP LOCKED",
        [policy.policyId]
      );
      for (const value of expiredResult.rows) {
        const expired = value as ReservationRow;
        const day = parseDate(expired.day_period_start, "day_period_start");
        const month = parseDate(expired.month_period_start, "month_period_start");
        const inTokens = parseSafeInteger(expired.input_tokens_reserved, "reserved input tokens");
        const outTokens = parseSafeInteger(expired.output_tokens_reserved, "reserved output tokens");
        const cost = parseSafeInteger(expired.cost_micros_reserved, "reserved cost");
        await updatePeriod(client, policy.policyId, "day", day, inTokens, outTokens, -(inTokens + outTokens), cost, -cost);
        await updatePeriod(client, policy.policyId, "month", month, inTokens, outTokens, -(inTokens + outTokens), cost, -cost);
        await client.query(
          "UPDATE samp_ai_provider_usage_reservations SET status = 'expired', " +
          "actual_input_tokens = input_tokens_reserved, actual_output_tokens = output_tokens_reserved, " +
          "actual_cost_micros = cost_micros_reserved, usage_reported = FALSE, finalized_at = clock_timestamp() " +
          "WHERE reservation_id = $1::uuid AND status = 'reserved'",
          [expired.reservation_id]
        );
      }

      const priorResult = await client.query(
        "SELECT * FROM samp_ai_provider_usage_reservations WHERE policy_id = $1::uuid AND request_id = $2 FOR UPDATE",
        [policy.policyId, requestId]
      );
      const prior = priorResult.rows[0] as ReservationRow | undefined;
      if (prior) {
        if (
          parseSafeInteger(prior.input_tokens_reserved, "reserved input tokens") === estimatedInputTokens &&
          parseSafeInteger(prior.output_tokens_reserved, "reserved output tokens") === maxOutputTokens &&
          prior.status === "reserved"
        ) {
          return {
            reservationId: prior.reservation_id,
            inputTokensReserved: estimatedInputTokens,
            outputTokensReserved: maxOutputTokens,
            costMicrosReserved: parseSafeInteger(prior.cost_micros_reserved, "reserved cost"),
            expiresAt: parseTimestamp(prior.expires_at, "expires_at")
          };
        }
        fail("Provider usage request ID was already used.", "PROVIDER_USAGE_IDEMPOTENCY_CONFLICT");
      }

      const periods = await getCurrentPeriods(client);
      const reservedTokens = estimatedInputTokens + maxOutputTokens;
      if (!Number.isSafeInteger(reservedTokens)) {
        fail("Estimated provider token reservation exceeds the safe accounting range.", "PROVIDER_USAGE_TOKEN_OVERFLOW");
      }
      const reservedCost = costMicros(policy, estimatedInputTokens, maxOutputTokens, 0);
      for (const period of ["day", "month"] as const) {
        const periodStart = period === "day" ? periods.day : periods.month;
        const row = await ensurePeriod(client, policy.policyId, period, periodStart);
        const usedTokens =
          getPeriodValue(row, "input_tokens_used") +
          getPeriodValue(row, "output_tokens_used");
        const totalReservedTokens = getPeriodValue(row, "tokens_reserved");
        const usedCost = getPeriodValue(row, "cost_micros_used");
        const reservedCostCurrent = getPeriodValue(row, "cost_micros_reserved");
        const tokenLimit = period === "day" ? policy.dailyTokenLimit : policy.monthlyTokenLimit;
        const costLimit = period === "day" ? policy.dailyCostLimitMicros : policy.monthlyCostLimitMicros;

        if (tokenLimit !== undefined && usedTokens + totalReservedTokens + reservedTokens > tokenLimit) {
          fail("Provider token budget is exhausted for the current " + period + ".", "PROVIDER_USAGE_TOKEN_BUDGET_EXCEEDED");
        }
        if (costLimit !== undefined && usedCost + reservedCostCurrent + reservedCost > costLimit) {
          fail("Provider cost budget is exhausted for the current " + period + ".", "PROVIDER_USAGE_COST_BUDGET_EXCEEDED");
        }
      }

      const reservationId = randomUUID();
      const insertedReservation = await client.query(
        "INSERT INTO samp_ai_provider_usage_reservations (" +
        "reservation_id, policy_id, request_id, day_period_start, month_period_start, " +
        "input_tokens_reserved, output_tokens_reserved, cost_micros_reserved, expires_at" +
        ") VALUES ($1::uuid, $2::uuid, $3, $4::date, $5::date, $6, $7, $8, " +
        "clock_timestamp() + ($9::integer * interval '1 minute')) RETURNING expires_at",
        [
          reservationId, policy.policyId, requestId, periods.day, periods.month,
          String(estimatedInputTokens), String(maxOutputTokens), String(reservedCost), RESERVATION_TTL_MINUTES
        ]
      );
      for (const period of ["day", "month"] as const) {
        await updatePeriod(
          client,
          policy.policyId,
          period,
          period === "day" ? periods.day : periods.month,
          0, 0, reservedTokens, 0, reservedCost
        );
      }
      const insertedRow = insertedReservation.rows[0];
      if (!insertedRow) {
        fail("PostgreSQL did not return the inserted provider usage reservation.", "PROVIDER_USAGE_STORAGE_FAILED");
      }
      return Object.freeze({
        reservationId,
        inputTokensReserved: estimatedInputTokens,
        outputTokensReserved: maxOutputTokens,
        costMicrosReserved: reservedCost,
        expiresAt: parseTimestamp(insertedRow.expires_at, "reservation expires_at")
      });
    });
  }

  async settle(
    reservationIdInput: string,
    usage?: ProviderUsage
  ): Promise<ProviderUsageSettlement> {
    const reservationId = assertIdentifier(reservationIdInput, "reservationId");
    return withTransaction(this.pool, async (client) => {
      const located = await client.query(
        "SELECT policy_id FROM samp_ai_provider_usage_reservations WHERE reservation_id = $1::uuid",
        [reservationId]
      );
      const policyId = located.rows[0]?.policy_id;
      if (typeof policyId !== "string") {
        fail("Provider usage reservation was not found.", "PROVIDER_USAGE_RESERVATION_NOT_FOUND");
      }
      const policy = await lockPolicy(client, policyId);
      const selected = await client.query(
        "SELECT * FROM samp_ai_provider_usage_reservations WHERE reservation_id = $1::uuid FOR UPDATE",
        [reservationId]
      );
      const row = selected.rows[0] as ReservationRow | undefined;
      if (!row) fail("Provider usage reservation was not found.", "PROVIDER_USAGE_RESERVATION_NOT_FOUND");

      let inputTokens: number;
      let outputTokens: number;
      let cachedInputTokens: number;
      let usageReported = usage !== undefined;
      if (usage) {
        inputTokens = assertSafeInteger(usage.inputTokens, "usage.inputTokens");
        outputTokens = assertSafeInteger(usage.outputTokens, "usage.outputTokens");
        cachedInputTokens = assertSafeInteger(usage.cachedInputTokens ?? 0, "usage.cachedInputTokens");
        if (cachedInputTokens > inputTokens) {
          fail("Cached input tokens cannot exceed total input tokens.", "PROVIDER_USAGE_INPUT_INVALID");
        }
      } else {
        // Missing metadata or a lost provider response is charged at the full reservation, never silently refunded.
        inputTokens = parseSafeInteger(row.input_tokens_reserved, "reserved input tokens");
        outputTokens = parseSafeInteger(row.output_tokens_reserved, "reserved output tokens");
        cachedInputTokens = 0;
        usageReported = false;
      }
      const actualCost = costMicros(policy, inputTokens, outputTokens, cachedInputTokens);
      const reservedInput = parseSafeInteger(row.input_tokens_reserved, "reserved input tokens");
      const reservedOutput = parseSafeInteger(row.output_tokens_reserved, "reserved output tokens");
      const reservedCost = parseSafeInteger(row.cost_micros_reserved, "reserved cost");

      if (row.status === "settled") {
        const same = parseSafeInteger(row.actual_input_tokens, "actual input tokens") === inputTokens &&
          parseSafeInteger(row.actual_output_tokens, "actual output tokens") === outputTokens &&
          parseSafeInteger(row.actual_cost_micros, "actual cost") === actualCost &&
          row.usage_reported === usageReported;
        if (!same) fail("Provider usage reservation was settled with different usage.", "PROVIDER_USAGE_SETTLEMENT_CONFLICT");
        return Object.freeze({
          inputTokens, outputTokens, costMicros: actualCost, usageReported,
          exceededReservation: inputTokens > reservedInput || outputTokens > reservedOutput || actualCost > reservedCost
        });
      }
      if (row.status !== "reserved" && row.status !== "expired") {
        fail("Provider usage reservation is already finalized.", "PROVIDER_USAGE_RESERVATION_FINALIZED");
      }

      const day = parseDate(row.day_period_start, "day_period_start");
      const month = parseDate(row.month_period_start, "month_period_start");
      const stillReserved = row.status === "reserved";
      const expiredInput = row.status === "expired"
        ? parseSafeInteger(row.actual_input_tokens, "expired estimated input tokens")
        : 0;
      const expiredOutput = row.status === "expired"
        ? parseSafeInteger(row.actual_output_tokens, "expired estimated output tokens")
        : 0;
      const expiredCost = row.status === "expired"
        ? parseSafeInteger(row.actual_cost_micros, "expired estimated cost")
        : 0;
      for (const period of ["day", "month"] as const) {
        await ensurePeriod(client, policy.policyId, period, period === "day" ? day : month);
        await updatePeriod(
          client,
          policy.policyId,
          period,
          period === "day" ? day : month,
          inputTokens - expiredInput,
          outputTokens - expiredOutput,
          stillReserved ? -(reservedInput + reservedOutput) : 0,
          actualCost - expiredCost,
          stillReserved ? -reservedCost : 0
        );
      }
      await client.query(
        "UPDATE samp_ai_provider_usage_reservations SET status = 'settled', " +
        "actual_input_tokens = $2, actual_output_tokens = $3, actual_cost_micros = $4, " +
        "usage_reported = $5, finalized_at = clock_timestamp() WHERE reservation_id = $1::uuid",
        [reservationId, String(inputTokens), String(outputTokens), String(actualCost), usageReported]
      );
      return Object.freeze({
        inputTokens, outputTokens, costMicros: actualCost, usageReported,
        exceededReservation: inputTokens > reservedInput || outputTokens > reservedOutput || actualCost > reservedCost
      });
    });
  }

  async release(reservationIdInput: string): Promise<void> {
    const reservationId = assertIdentifier(reservationIdInput, "reservationId");
    await withTransaction(this.pool, async (client) => {
      const located = await client.query(
        "SELECT policy_id FROM samp_ai_provider_usage_reservations WHERE reservation_id = $1::uuid",
        [reservationId]
      );
      const policyId = located.rows[0]?.policy_id;
      if (typeof policyId !== "string") {
        fail("Provider usage reservation was not found.", "PROVIDER_USAGE_RESERVATION_NOT_FOUND");
      }
      const policy = await lockPolicy(client, policyId);
      const selected = await client.query(
        "SELECT * FROM samp_ai_provider_usage_reservations WHERE reservation_id = $1::uuid FOR UPDATE",
        [reservationId]
      );
      const row = selected.rows[0] as ReservationRow | undefined;
      if (!row) fail("Provider usage reservation was not found.", "PROVIDER_USAGE_RESERVATION_NOT_FOUND");
      if (row.status === "released" || row.status === "expired") return;
      if (row.status !== "reserved") {
        fail("Settled provider usage cannot be released.", "PROVIDER_USAGE_RESERVATION_FINALIZED");
      }
      const inputTokens = parseSafeInteger(row.input_tokens_reserved, "reserved input tokens");
      const outputTokens = parseSafeInteger(row.output_tokens_reserved, "reserved output tokens");
      const cost = parseSafeInteger(row.cost_micros_reserved, "reserved cost");
      const day = parseDate(row.day_period_start, "day_period_start");
      const month = parseDate(row.month_period_start, "month_period_start");
      for (const period of ["day", "month"] as const) {
        await updatePeriod(client, policy.policyId, period, period === "day" ? day : month, 0, 0, -(inputTokens + outputTokens), 0, -cost);
      }
      await client.query(
        "UPDATE samp_ai_provider_usage_reservations SET status = 'released', finalized_at = clock_timestamp() " +
        "WHERE reservation_id = $1::uuid AND status = 'reserved'",
        [reservationId]
      );
    });
  }

  async getUsage(scopeInput: ProviderUsageScope): Promise<readonly ProviderUsagePeriodSnapshot[]> {
    const scope = validateScope(scopeInput);
    return withClient(this.pool, async (client) => {
      const policyResult = await client.query(
        "SELECT policy_id FROM samp_ai_provider_usage_policies WHERE server_instance_id = $1 " +
        "AND actor_id = $2 AND project_id IS NOT DISTINCT FROM $3::text " +
        "AND provider_id = $4 AND model_id = $5",
        [scope.serverInstanceId, scope.actorId, scope.projectId ?? null, scope.providerId, scope.modelId]
      );
      const policyId = policyResult.rows[0]?.policy_id;
      if (typeof policyId !== "string") return Object.freeze([]);
      const periods = await getCurrentPeriods(client);
      const result = await client.query(
        "SELECT * FROM samp_ai_provider_usage_periods WHERE policy_id = $1::uuid " +
        "AND ((period_kind = 'day' AND period_start = $2::date) OR " +
        "(period_kind = 'month' AND period_start = $3::date)) ORDER BY period_kind",
        [policyId, periods.day, periods.month]
      );
      return Object.freeze(result.rows.map((value) => {
        const row = value as PeriodRow & { period_kind: "day" | "month" };
        return Object.freeze({
          period: row.period_kind,
          periodStart: parseDate(row.period_start, "period_start"),
          inputTokensUsed: parseSafeInteger(row.input_tokens_used, "input tokens used"),
          outputTokensUsed: parseSafeInteger(row.output_tokens_used, "output tokens used"),
          tokensReserved: parseSafeInteger(row.tokens_reserved, "reserved tokens"),
          costMicrosUsed: parseSafeInteger(row.cost_micros_used, "cost used"),
          costMicrosReserved: parseSafeInteger(row.cost_micros_reserved, "reserved cost")
        });
      }));
    });
  }
}
