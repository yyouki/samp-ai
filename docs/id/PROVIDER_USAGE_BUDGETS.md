# Anggaran Token dan Biaya Provider

> Bahasa: Indonesia | English (../PROVIDER_USAGE_BUDGETS.md) · Indeks dokumentasi (INDEX.md)

## Cakupan

`PostgresProviderUsageBudgetStore` menyediakan reservasi dan pencatatan usage yang netral terhadap provider. Policy dipisahkan berdasarkan server, actor, project opsional, provider ID, dan model ID. Setiap policy memiliki batas input/output per request serta batas token dan biaya harian/bulanan opsional.

Saat budget store dipasang pada `AgentRunner`, policy wajib tersedia untuk setiap scope provider/model. Policy yang tidak ada atau limit yang habis akan memblokir request sebelum dikirim ke provider.

## Satuan usage dan harga

- Batas token menghitung input ditambah output.
- Biaya disimpan sebagai integer mikro-USD (`1 USD = 1.000.000 mikro-USD`).
- Harga input, cached-input, dan output diatur dalam mikro-USD per satu juta token.
- Biaya dibulatkan ke atas ke mikro-USD berikutnya.
- Periode harian/bulanan menggunakan jam PostgreSQL dalam UTC.
- Limit dan harga terpisah untuk setiap policy provider/model; modul ini tidak menggabungkan penggunaan antar-model.

Harga adalah konfigurasi deployment. Perbarui rate model melalui jalur administrasi host yang terotorisasi ketika provider mengubah harga resminya. Core tidak mengambil atau menebak harga model terbaru.

## Siklus request

Untuk setiap penyelesaian model, `AgentRunner`:

1. Menyiapkan instruksi, riwayat, dan schema tool yang akan dikirim.
2. Memperkirakan token input secara konservatif dari ukuran byte UTF-8 payload yang diserialisasi.
3. Mereservasi estimasi token input, batas token output, dan estimasi biaya terkait ke PostgreSQL.
4. Memanggil provider hanya setelah reservasi berhasil.
5. Menyelesaikan reservasi menggunakan metadata usage provider sebelum tool call model diteruskan.

Estimasi berbasis byte bukan tokenizer provider. Nilainya dapat lebih besar dari token sebenarnya sehingga beberapa request yang sebenarnya muat menurut tokenizer provider bisa ditolak. Batas output dikirim melalui `ModelProviderRequest.maxOutputTokens`; adapter provider wajib mematuhinya.

Jika provider mengirim metadata usage, sistem mencatat jumlah input/output/cached-input sebenarnya. Jika metadata tidak tersedia, seluruh reservasi dibukukan sebagai estimasi dan tidak otomatis dikembalikan. Jika hasil network tidak diketahui, seluruh reservasi juga dibebankan secara konservatif. Usage yang datang terlambat dapat mengoreksi reservasi yang sebelumnya dibukukan setelah kedaluwarsa satu jam.

## Integrasi

Jalankan migration berurutan sampai `0009_provider_usage_budgets.sql`. Buat store lalu berikan sebagai argumen keenam constructor `AgentRunner`:

```ts
import {
  AgentRunner,
  PostgresProviderUsageBudgetStore
} from "samp-ai";

const usageBudgets = new PostgresProviderUsageBudgetStore(pool);

// Panggil setPolicy hanya setelah pemeriksaan otorisasi host yang tepercaya.
// Rate berikut hanya contoh konfigurasi, bukan harga provider terkini.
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

Actor, model, rate, dan kuota pada contoh adalah placeholder. Host harus memakai subject actor hasil autentikasi dan identitas provider/model yang persis sama dengan konfigurasi adapter.

`setPolicy` adalah operasi storage, bukan admin API. Jangan mengeksposnya langsung ke client yang tidak tepercaya. Gunakan `TrustedProviderUsageBudgetAdministrationService`, yang memerlukan permission berscope `provider.budget.manage` dan mencatat audit perubahan policy immutable dalam transaksi PostgreSQL yang sama. Lihat [Administrasi dan Audit Budget Provider](PROVIDER_USAGE_BUDGET_ADMIN.md).

## Operasional dan batasan

- Reservasi dan counter harian/bulanan diperbarui secara transaksional dengan row lock policy, sehingga beberapa host berbagi limit yang sama.
- Reservasi berlaku sampai satu jam. Jika host crash, reservasi direkonsiliasi pada request berikutnya dengan membebankan estimasi penuh, bukan mengembalikannya. Laporan usage yang datang terlambat dapat mengoreksi estimasi tersebut.
- `getUsage(scope)` mengembalikan nilai terpakai dan tereservasi untuk hari/bulan UTC saat ini.
- `release(reservationId)` hanya untuk request yang diketahui belum dikirim ke provider.
- Jika usage sebenarnya melebihi reservasi, nilai sebenarnya tetap dicatat; request berikutnya akan diblokir sesuai limit.
- Modul ini belum menyediakan dashboard, sistem billing, sinkronisasi harga otomatis, budget gabungan antar-model, atau identity provider admin produksi.
