# Kebijakan Otonomi PostgreSQL

> **Bahasa:** [Indonesia](POSTGRESQL_AUTONOMY_POLICIES.md) | [English](../POSTGRESQL_AUTONOMY_POLICIES.md) · [Indeks dokumentasi](INDEX.md)

## Cakupan

`PostgresAutonomyPolicyResolver` menyimpan dan mengambil kebijakan otonomi server/project untuk `ExecutionContextFactory`. Class ini mengimplementasikan interface `AutonomyPolicyResolver` yang sudah ada.

Prioritas kebijakan ditentukan sebagai berikut:

1. Kebijakan project yang cocok persis mengesampingkan kebijakan tingkat server.
2. Jika tidak ada override project, kebijakan server digunakan.
3. Jika keduanya tidak ada, resolver mengembalikan `draft_only` dengan allowlist tool kosong.

Kebijakan project mengganti kebijakan server; allowlist tidak digabungkan. Allowlist hanya diterima bersama mode `restricted_automation`, setiap tool ID harus unik, dan jumlahnya dibatasi 200. `PermissionEngine` tetap menerapkan pemeriksaan permission, risk, effect, capability, dan approval secara terpisah.

## Migration

Terapkan `migrations/0007_scoped_autonomy_policies.sql` setelah migration 0001–0006. Migration ini membuat:

- `samp_ai_autonomy_policies`: satu kebijakan per scope server atau project tertentu.
- `samp_ai_autonomy_policy_events`: snapshot kebijakan sebelum/sesudah perubahan beserta actor, alasan, dan timestamp.

Perubahan kebijakan dan audit event ditulis/diperbarui dalam satu transaksi. Kegagalan audit membatalkan perubahan kebijakan. Pengulangan perubahan yang identik bersifat idempotent dan tidak membuat event duplikat.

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

// Injeksi autonomy ke ExecutionContextFactory.
// Gunakan administration.setPolicy(principal, input) dari control plane host yang terlindungi.
~~~

Authorizer harus menggunakan principal yang diautentikasi host dan memverifikasi otoritas pengelolaan policy untuk server/project yang diminta. Jangan menerima identitas actor atau allowlist dari output model maupun payload game adapter. Tidak ada route HTTP publik atau dashboard yang ditambahkan.

## Perilaku mode

- `observe`: perilaku hanya-baca.
- `suggest`: diskusi dan saran tanpa membuat draft atau memutasi server.
- `draft_only`: draft dan preview boleh dibuat, tetapi mutation tidak diizinkan oleh autonomy gate.
- `apply_with_approval`: operasi mutasi tetap wajib melalui approval untuk revision yang tepat.
- `restricted_automation`: hanya tool berisiko rendah yang tercantum eksplisit dalam allowlist otomatisasi yang dapat berjalan tanpa approval; operasi high-risk/destruktif tetap memerlukan approval terverifikasi.

Allowlist yang dikonfigurasi tidak otomatis memberikan permission. Actor permission, adapter capability, kebijakan risiko tool, dan verifikasi approval tetap merupakan pemeriksaan terpisah.

## Batasan

Ini adalah storage/resolver dan layanan konfigurasi yang diotorisasi host, bukan UI admin produksi atau sistem autentikasi. Host harus menyediakan identity/session aman, workflow administrasi terlindungi, dan credential database terbatas. Fitur ini tidak menjamin game-side exactly-once execution.
