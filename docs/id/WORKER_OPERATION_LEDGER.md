# Durable Worker Operation Ledger

> **Bahasa:** [Indonesia](WORKER_OPERATION_LEDGER.md) | [English](../WORKER_OPERATION_LEDGER.md) · [Indeks dokumentasi](INDEX.md)

## Tujuan

Task queue melindungi pengiriman task dan lease. Queue saja tidak dapat mencegah game adapter menjalankan native side effect dua kali ketika request diulang atau hasil HTTP hilang. Durable worker operation ledger menyimpan intent sebelum worker menjalankan action non-idempotent dan menyimpan hasil sebelum task difinalisasi.

Operation ID menggunakan UUID task yang stabil. Database juga mengikatnya dengan identitas server/adapter yang terautentikasi, action ID, hash payload kanonis, dan ID sesi proses worker.

## Persiapan database

Jalankan migration secara berurutan:

~~~sh
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/0001_adapter_task_queue.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/0002_adapter_operation_ledger.sql
~~~

Tabel operasi memiliki unique key pada (server_instance_id, adapter_id, operation_id). Hasil disimpan sebagai JSONB beserta digest SHA-256 kanonis. Lease token tidak disimpan.

## Konfigurasi

Backend host memberikan satu PostgreSQL pool kepada task queue dan operation ledger. HttpAdapterGateway menerima queue sinkron lokal dan queue PostgreSQL asinkron melalui queue port yang sama.

~~~ts
import { Pool } from "pg";
import {
  AdapterActionRegistry,
  AdapterRegistry,
  HttpAdapterGateway,
  InMemoryBearerAdapterAuthenticator,
  JsonSchemaValidator,
  PostgresAdapterOperationLedger,
  PostgresAdapterTaskQueue,
  ProtocolValidator,
  createDefaultSchemaValidator,
  registerPawnAdapterActions
} from "samp-ai";

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 10,
  ssl: { rejectUnauthorized: true }
});

const schemas = new JsonSchemaValidator();
const actions = new AdapterActionRegistry();
registerPawnAdapterActions(actions);

const adapters = new AdapterRegistry(
  new ProtocolValidator(createDefaultSchemaValidator())
);
const tasks = new PostgresAdapterTaskQueue(pool, adapters, actions, schemas);
const operations = new PostgresAdapterOperationLedger(pool, actions, schemas);
const authenticator = new InMemoryBearerAdapterAuthenticator();

const gateway = new HttpAdapterGateway(
  adapters,
  authenticator,
  {},
  tasks,
  operations
);
~~~

Authenticator pada contoh tetap menggunakan memori kecuali opsi file persistence diaktifkan. Deployment produksi masih membutuhkan credential database atau secret manager yang dibagikan dan adapter registry yang sinkron antarproses.

## Protokol worker

Sebelum menjalankan task, adapter memanggil:

POST /v1/adapters/operations/{taskId}/begin

~~~json
{
  "lease_token": "lease-token-task-saat-ini",
  "worker_session_id": "id-unik-yang-dibuat-saat-worker-dimulai"
}
~~~

Gateway memvalidasi lease dengan memperbaruinya, mengambil task dari queue yang dikonfigurasi, lalu memanggil operation ledger menggunakan identitas adapter/server tepercaya dan payload task dari sisi server. Adapter tidak dapat mengganti action ID atau payload melalui request ini.

Respons begin memiliki salah satu disposition berikut:

| Disposition | Perilaku worker |
|---|---|
| execute | Intent operasi berhasil disimpan secara durable. Jalankan native action satu kali. |
| bypass | Action read-only atau dideklarasikan idempotent. Jalankan sesuai kontrak action. |
| replay | Hasil selesai sudah tersedia. Jangan jalankan native; kirim hasil tersimpan sebagai task result. |
| in_progress | Sesi worker ini sudah memulai operasi. Jangan menjalankannya lagi; tahan task untuk rekonsiliasi. |
| outcome_unknown | Sesi worker lain memulai operasi tetapi belum menyimpan hasil. Jangan jalankan lagi; laporkan TASK_OUTCOME_UNKNOWN dan periksa kondisi game. |

Setelah eksekusi, adapter memanggil:

POST /v1/adapters/operations/{taskId}/complete

dengan lease token dan worker session ID yang sama beserta hasil task:

~~~json
{
  "lease_token": "lease-token-task-saat-ini",
  "worker_session_id": "id-unik-yang-dibuat-saat-worker-dimulai",
  "result": {
    "status": "succeeded",
    "output": {
      "runtime_object_id": 42
    }
  }
}
~~~

Ledger memvalidasi dan menyimpan hasil dalam transaksi. Adapter hanya boleh mengirim hasil yang sama ke POST /v1/adapters/tasks/{taskId}/result setelah endpoint complete mengembalikan sukses.

Request complete berulang dengan hasil yang sama menghasilkan replay. Hasil berbeda untuk operasi yang sudah selesai akan ditolak.

## State machine

~~~text
                  begin (operasi baru)
                         |
                         v
                      started
                    /   |   \
   sesi sama      /     |    \ sesi worker berbeda
                 v      |     v
            in_progress | outcome_unknown
                         |
             complete(hasil valid)
                         |
                         v
                     completed
                         |
                 retry begin / complete
                         |
                         v
                       replay
~~~

Operasi dengan record started tidak pernah otomatis dijalankan ulang. Ketika sesi worker berbeda melihat record itu, ledger mengubahnya menjadi outcome_unknown. Record completed dapat mengembalikan hasil tersimpan.

## Keamanan dan batasan

- **At-most-once attempt, bukan exactly-once effect:** native action bisa berhasil lalu worker berhenti sebelum menyimpan hasil. Ledger akan melaporkan outcome_unknown; database tidak dapat mengetahui kondisi internal game server.
- **Unknown konservatif:** worker juga bisa berhenti setelah intent tersimpan tetapi sebelum native dipanggil. Operasi tetap menjadi outcome_unknown meskipun belum ada efek game. Ini mencegah side effect ganda dengan konsekuensi kemungkinan pemulihan manual.
- **Tidak ada pemulihan otomatis untuk efek yang tidak diketahui:** periksa kondisi game server dan object inventory sebelum memutuskan apakah task baru aman.
- **Hanya action non-idempotent yang dicatat:** action read dan action yang dideklarasikan idempotent melewati ledger. Definisi action harus sesuai dengan perilaku native sebenarnya.
- **Identitas task stabil:** retry harus menggunakan UUID task yang sama. UUID task baru dianggap operasi baru dan tidak dideduplikasi terhadap task lama.
- **Identitas sesi worker:** setiap proses worker harus membuat session ID baru dengan keunikan tinggi saat startup dan hanya menggunakannya selama proses tersebut berjalan. Ini bukan credential autentikasi.
- **Retensi:** implementasi awal tidak menghapus record operasi secara otomatis. Simpan setidaknya selama histori task/idempotency dan ekspor data audit sebelum pembersihan manual.
- **Cakupan database:** record operasi tersimpan di PostgreSQL. Native object pool pada game server bukan bagian dari transaksi database.

Pawn reference filterscript memakai UUID task sebagai operation ID, memanggil begin sebelum native dispatcher, menyimpan hasil melalui complete, dan baru mengirim task result setelah itu. Pawn reference tetap memerlukan validasi live-runtime seperti yang dijelaskan pada dokumentasi Pawn.
