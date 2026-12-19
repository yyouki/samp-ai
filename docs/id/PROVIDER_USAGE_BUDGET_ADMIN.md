# Administrasi dan Audit Budget Provider

> Bahasa: Indonesia | English (../PROVIDER_USAGE_BUDGET_ADMIN.md) · Indeks dokumentasi (INDEX.md)

## Cakupan

Modul ini menambahkan batas administrasi host yang terotorisasi untuk budget penggunaan provider serta audit PostgreSQL immutable bagi setiap perubahan policy yang benar-benar diterapkan.

Permission berscope yang diperlukan adalah `provider.budget.manage`. `ScopedProviderUsageBudgetPermissionAuthorizer` secara default mengambil permission actor terautentikasi melalui `ActorPermissionResolver` pada scope server dan project yang tepat. Grant project tidak memberi hak mengelola project lain. Host dapat menginjeksi authorizer sendiri jika menggunakan identity/policy service terpisah.

## Integrasi

Jalankan migration secara berurutan sampai `0010_provider_usage_budget_policy_audit.sql`.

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

// 'principal' wajib berasal dari middleware autentikasi host, bukan dari request/model.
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

Subject actor dan permission grant di-resolve oleh lapisan otorisasi host. Caller tidak dapat mengisi `updatedBy`; field tersebut berasal dari principal terautentikasi. `setPolicy`, `getPolicy`, `getUsage`, dan `listPolicyEvents` tersedia melalui administration service yang memeriksa permission sebelum mengakses store.

Jangan mengekspos `PostgresProviderUsageBudgetStore` atau method `setPolicy` secara langsung ke route HTTP publik. Host wajib mengautentikasi principal dan memastikan scope server/project yang benar.

## Audit policy immutable

Migration 0010 menambahkan `samp_ai_provider_usage_policy_events` berisi:
- scope server/actor/project/provider/model;
- snapshot policy sebelum dan sesudah perubahan;
- administrator terautentikasi dan alasan perubahan;
- timestamp yang dibuat database.

Upsert policy aktif dan insert audit berjalan dalam satu transaksi PostgreSQL. Jika insert audit gagal, perubahan policy ikut di-rollback. Pengulangan policy yang tidak berubah dengan administrator dan alasan yang sama bersifat idempotent dan tidak membuat event duplikat.

`listPolicyEvents(scope, limit)` mengembalikan riwayat terbatas (maksimum 200), dari yang terbaru. Administration service juga memerlukan `provider.budget.manage` untuk membaca riwayat tersebut.

Untuk perlindungan tambahan terhadap perubahan audit, batasi privilege database:

```sql
REVOKE UPDATE, DELETE, TRUNCATE ON samp_ai_provider_usage_policy_events FROM samp_ai_app;
GRANT INSERT, SELECT ON samp_ai_provider_usage_policy_events TO samp_ai_app;
```

Modul ini belum menambahkan endpoint admin HTTP publik atau identity provider produksi. Keduanya tetap menjadi tanggung jawab host.
