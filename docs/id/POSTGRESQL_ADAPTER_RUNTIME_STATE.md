# Penyimpanan Registry Adapter dan Credential PostgreSQL

> **Bahasa:** [Indonesia](POSTGRESQL_ADAPTER_RUNTIME_STATE.md) | [English](../POSTGRESQL_ADAPTER_RUNTIME_STATE.md) · [Indeks dokumentasi](INDEX.md) · [Pilihan bahasa](LANGUAGES.md)

## Cakupan

Backend asinkron opsional ini memungkinkan beberapa proses SAMP.AI gateway berbagi status adapter dan bearer credential melalui satu database PostgreSQL.

- `PostgresAdapterRegistry` menyimpan identitas adapter, metadata protokol/runtime, capability, limits, dan waktu heartbeat.
- `PostgresBearerAdapterAuthenticator` memeriksa token terhadap digest SHA-256 dan mendukung expiry, revokasi, serta rotasi transaksional.
- `HttpAdapterGateway` menerima `AdapterRegistry` sinkron yang sudah ada atau registry PostgreSQL asinkron.
- `PostgresAdapterTaskQueue` menerima lookup adapter asinkron sehingga pemeriksaan capability dapat memakai registry bersama yang sama.

TypeScript core tidak mengimpor driver PostgreSQL sebagai dependency runtime. Berikan pool yang kompatibel dengan interface `PostgresPoolLike` yang diekspor. Aplikasi host dapat menggunakan `pg` atau driver lain yang kompatibel.

## Migration

Terapkan seluruh migration secara berurutan:

1. `migrations/0001_adapter_task_queue.sql`
2. `migrations/0002_adapter_operation_ledger.sql`
3. `migrations/0003_adapter_registry_and_credentials.sql`

Migration ketiga membuat:

- `samp_ai_adapters`: satu registrasi terkini untuk setiap kombinasi identitas server-instance dan adapter.
- `samp_ai_adapter_credentials`: metadata token yang diterbitkan, digest SHA-256, expiry opsional, dan timestamp revokasi.

Gunakan database role dengan hak akses terbatas. Tabel ini berisi identitas server dan digest autentikasi sehingga aksesnya harus dianggap sensitif.

## Wiring

~~~ts
import { randomBytes } from "node:crypto";
import {
  HttpAdapterGateway,
  PostgresAdapterRegistry,
  PostgresBearerAdapterAuthenticator,
  ProtocolValidator,
  createDefaultSchemaValidator
} from "samp-ai";

const protocol = new ProtocolValidator(createDefaultSchemaValidator());
const registry = new PostgresAdapterRegistry(pool, protocol);
const authenticator = new PostgresBearerAdapterAuthenticator(pool);

// Buat token acak kriptografis dengan entropi tinggi.
const adapterToken = randomBytes(32).toString("base64url");
await authenticator.addCredential(adapterToken, {
  serverInstanceId: "production-server-01",
  adapterId: "sampai-pawn"
}, { label: "production Pawn adapter" });

const gateway = new HttpAdapterGateway(registry, authenticator);
await gateway.listen(8787, "127.0.0.1");
~~~

Host harus mengirim token plaintext kepada adapter melalui jalur terlindungi. Authenticator tidak pernah mengembalikan atau menyimpan token mentah; hanya digest SHA-256 yang disimpan. Jangan masukkan token ke source control, log, crash report, atau konfigurasi publik.

## Registry bersama dan liveness

Registry menggunakan `clock_timestamp()` PostgreSQL untuk timestamp heartbeat dan pemeriksaan stale. Interval default adalah 60 detik dan dapat diubah melalui argumen constructor keempat. Adapter yang heartbeat-nya kedaluwarsa harus mengirim handshake `adapter.hello` baru sebelum dapat di-touch atau dibaca sebagai adapter aktif.

- `registerHello` membuat registrasi atau memperbarui metadata dan heartbeat.
- `touch` memperbarui heartbeat registrasi yang belum stale.
- `getAdapter` menolak registrasi yang hilang atau stale.
- `getServerCapabilities` menggabungkan capability dari adapter aktif dalam satu server.
- `list(serverInstanceId?, includeStale?)` membaca registrasi bersama.
- `pruneStale()` menghapus baris registrasi yang stale.
- `unregister` menghapus registrasi, tetapi tidak mencabut credential.

Semua gateway yang memakai database sama akan melihat registry dan status heartbeat yang sama. Jam database menghindari perbedaan status akibat clock host gateway yang tidak sinkron.

## Siklus credential

~~~ts
// Cabut token yang tidak lagi dipercaya.
await authenticator.revokeCredential(adapterToken);

// Ganti token dan cabut token lama secara atomik.
const replacementToken = randomBytes(32).toString("base64url");
await authenticator.rotateCredential(
  currentToken,
  replacementToken,
  { label: "rotated Pawn adapter credential" }
);
~~~

Rotasi credential memasukkan token pengganti dan mencabut token saat ini dalam satu transaksi. Jika salah satu operasi database gagal, seluruh transaksi dibatalkan. Token yang kedaluwarsa atau dicabut akan gagal saat autentikasi. Baris token yang dicabut tetap tersimpan untuk jejak lifecycle; digest token unik secara global dan tidak dapat digunakan ulang.

## Batas keamanan dan keterbatasan

- Token harus berupa secret acak kriptografis dengan entropi tinggi. SHA-256 digunakan karena token adapter adalah bearer secret acak; SHA-256 bukan skema hashing password.
- Lindungi credential database, transport jaringan, backup, dan akses database. Penyimpanan digest saja tidak menggantikan kontrol akses atau kebijakan enkripsi.
- Autentikasi adapter hanya mengidentifikasi mesin server. Itu bukan autentikasi admin manusia dan tidak memberi izin untuk mempublikasikan perubahan mapping.
- Belum ada endpoint HTTP publik untuk provisioning, rotasi, atau revokasi credential. Jalankan operasi tersebut hanya dari host code tepercaya atau layanan admin terlindungi.
- Penyimpanan mapping revision, approval request/receipt, autentikasi actor produksi, dan audit event masih menjadi pekerjaan berikutnya.
- Live PostgreSQL integration test untuk fitur ini tersedia pada branch PR #8. Verifikasi CI terbaru sebelum menyatakan tes lulus.

Lihat [snapshot state adapter lokal](ADAPTER_STATE_STORAGE.md), [PostgreSQL task queue](../POSTGRESQL_TASK_QUEUE.md), dan [worker operation ledger](../WORKER_OPERATION_LEDGER.md).
