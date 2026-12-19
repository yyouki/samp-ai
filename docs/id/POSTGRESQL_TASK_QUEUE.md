# PostgreSQL Task Queue

> **Bahasa:** [Indonesia](POSTGRESQL_TASK_QUEUE.md) | [English](../POSTGRESQL_TASK_QUEUE.md) · [Indeks dokumentasi](INDEX.md)

## Cakupan

PostgresAdapterTaskQueue adalah queue asinkron berbasis PostgreSQL untuk deployment yang membutuhkan beberapa proses core atau adapter worker. Implementasi ini terpisah dari AdapterTaskQueue sinkron yang memakai memori/file lokal, sehingga penggunaan lokal yang sudah ada tidak berubah.

Implementasi menerima interface pool/client kecil yang kompatibel dengan node-postgres. Driver PostgreSQL tidak dibundel dan lifecycle connection pool tetap dikelola backend host. Pasang dan konfigurasi driver pada backend host, lalu berikan pool-nya ke queue.

## Persiapan database

Jalankan migration sebelum membuat queue:

~~~sh
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/0001_adapter_task_queue.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/0002_adapter_operation_ledger.sql
~~~

Migration 0001 membuat tabel samp_ai_adapter_tasks, unique constraint untuk idempotency, dan partial index untuk claim task, lease expiry, TTL task, dan retensi task terminal. Migration 0002 membuat worker operation intent/result ledger; lihat [Durable Worker Operation Ledger](WORKER_OPERATION_LEDGER.md).

## Konfigurasi

Backend host dapat memberikan pg.Pool melalui interface struktural PostgresPoolLike:

~~~ts
import { Pool } from "pg";
import {
  PostgresAdapterTaskQueue,
  JsonSchemaValidator
} from "samp-ai";

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 10,
  ssl: process.env.NODE_ENV === "production"
    ? { rejectUnauthorized: true }
    : undefined
});

const queue = new PostgresAdapterTaskQueue(
  pool,
  adapterRegistry,
  actionRegistry,
  new JsonSchemaValidator(),
  {
    leaseMs: 90_000,
    defaultTtlMs: 300_000,
    maxQueuePerAdapter: 100,
    defaultMaxAttempts: 3
  }
);

// Method lifecycle queue bersifat asynchronous.
const task = await queue.enqueue({
  serverInstanceId,
  adapterId,
  actionId: "context.get_player_state",
  payload: { player_id: 7 },
  idempotencyKey: "player-state-read-0001"
});

const leased = await queue.claimNext(serverInstanceId, adapterId);
~~~

Pemanggil bertanggung jawab atas lifecycle pool dan harus menutupnya saat host shutdown. Queue tidak mengelola migration, retry koneksi, kebijakan TLS, atau credential database.

## Jaminan transaksi dan concurrency

- Setiap mutasi queue berjalan dalam transaksi database menggunakan client yang di-checkout.
- Enqueue mengambil transaction-scoped advisory lock untuk pasangan server/adapter sebelum memeriksa batas jumlah task aktif. Ini menserialisasi enqueue bersamaan untuk adapter tersebut.
- Idempotency dilindungi unique constraint database pada (server_instance_id, adapter_id, idempotency_key). Key, action, dan payload identik mengembalikan task yang sama; action atau payload berbeda menghasilkan IDEMPOTENCY_CONFLICT.
- Claim memakai satu statement UPDATE ... RETURNING dengan CTE kandidat yang menggunakan FOR UPDATE SKIP LOCKED. Worker bersaing dapat mengambil task berbeda tanpa menunggu satu lock global queue.
- Renew lease dan completion mengunci row task, memvalidasi identitas adapter serta digest lease token, lalu memperbarui state dalam transaksi yang sama.
- Jam database (clock_timestamp()) digunakan untuk perbandingan TTL dan lease agar tidak bergantung pada sinkronisasi waktu antarmesin core.
- Lease token dibuat untuk respons adapter, tetapi yang disimpan di PostgreSQL hanya digest SHA-256.

## Pemulihan

Sebelum melakukan claim atau memproses task, queue merekonsiliasi record yang kedaluwarsa:

| Kondisi | Perubahan state |
|---|---|
| Task queued atau leased mencapai TTL absolut | expired |
| Task leased dan idempotent kehilangan lease, percobaan masih tersedia | Kembali ke queued |
| Task leased dan idempotent mencapai batas percobaan | failed dengan TASK_LEASE_EXHAUSTED |
| Task leased dan non-idempotent kehilangan lease | failed dengan TASK_OUTCOME_UNKNOWN |

Queue tidak pernah otomatis mengirim ulang action non-idempotent dengan outcome tidak pasti. Operator harus memeriksa kondisi server game sebelum memutuskan apakah operasi baru aman.

## Batas penting

- Ini hanya persistence untuk task queue, bukan seluruh production persistence layer. State adapter registry, credential, conversation, mapping revision, approval, dan audit event belum disimpan oleh class ini. Setiap proses gateway tetap membutuhkan state liveness adapter yang valid; queue ini tidak menyinkronkan registrasi atau perubahan credential antarproses.
- Queue ini tidak menciptakan exactly-once game effects. Konfigurasikan `PostgresAdapterOperationLedger` pada `HttpAdapterGateway` dan wajibkan adapter memanggil operations/begin sebelum native action non-idempotent serta operations/complete sebelum task result. Ledger mencegah eksekusi ulang otomatis untuk operasi belum selesai setelah sesi worker berubah, tetapi efek yang tidak pasti tetap memerlukan pemeriksaan manual.
- Transaksi PostgreSQL tidak dapat membatalkan native call eksternal SA-MP/open.mp. Adapter mutasi harus memiliki operation ledger sendiri dan melaporkan outcome tidak pasti secara konservatif.
- Belum ada migration runner, pool shutdown, database health endpoint, atau metrics exporter bawaan.
- Gunakan credential database least-privilege, TLS, backup, statement/connection timeout, dan monitoring operasional.

AdapterTaskQueue dan file persistence yang ada tetap berguna untuk development satu proses. Jangan arahkan beberapa proses ke snapshot JSON yang sama.

## Validasi

Unit test menggunakan fake PostgreSQL pool terkontrol untuk memeriksa transaksi queue dan operation ledger, idempotency, locking queue limit, SQL claim SKIP LOCKED, penyimpanan digest lease, transisi worker session, replay hasil, validasi lease, dan rollback.

Job GitHub Actions terpisah menjalankan PostgreSQL 16 dengan migration repository serta driver `node-postgres` yang sebenarnya. Integration suite membuat schema sementara terisolasi untuk setiap kasus dan mencakup migration, idempotency, advisory lock untuk queue limit, concurrent claim, pemulihan lease, transisi operation ledger, serta urutan HTTP gateway begin/complete/result. Jalankan secara lokal dengan `TEST_DATABASE_URL=postgresql://user:password@localhost:5432/database npm run test:postgres`. Perintah `npm test` biasa melewati live cases kecuali `TEST_DATABASE_URL` dikonfigurasi.
