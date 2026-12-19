# Penyimpanan Adapter Task Queue

> **Bahasa:** [Indonesia](TASK_QUEUE_STORAGE.md) | [English](../TASK_QUEUE_STORAGE.md) · [Indeks dokumentasi](INDEX.md)

## Mode yang tersedia

AdapterTaskQueue tetap menggunakan memori secara default, cocok untuk unit test dan simulasi lokal. Implementasi persistence dapat diberikan melalui AdapterTaskQueueOptions.persistence.

Backend bawaan pertama adalah FileAdapterTaskQueuePersistence. Backend ini ditujukan untuk satu proses core pada filesystem lokal, bukan deployment produksi terdistribusi.

## Konfigurasi

~~~ts
import {
  AdapterActionRegistry,
  AdapterRegistry,
  AdapterTaskQueue,
  FileAdapterTaskQueuePersistence,
  JsonSchemaValidator
} from "samp-ai";

const queue = new AdapterTaskQueue(
  adapterRegistry,
  actionRegistry,
  new JsonSchemaValidator(),
  {
    persistence: new FileAdapterTaskQueuePersistence(
      "./data/adapter-tasks.json"
    )
  }
);
~~~

Letakkan direktori data di luar public web root dan masukkan ke kebijakan backup server yang terlindungi.

## Perilaku penulisan dan pemulihan

Backend file menyimpan snapshot seluruh queue dengan versi format. Untuk setiap mutasi, backend membuat file sementara unik di direktori yang sama, menulis dan melakukan fsync, lalu melakukan rename atomik untuk menggantikan file snapshot. File sementara dibuat dengan izin khusus pemilik.

Mutasi tidak dikembalikan sebagai sukses sebelum pemanggilan persistence selesai. Jika penulisan gagal sebelum penggantian file, mutasi pada memori di-rollback.

Snapshot dibatasi hingga 32 MiB dan 100.000 record task. Saat memuat file yang sudah ada, backend menolak path symlink dan file yang bukan file reguler. Lease token tidak pernah ditulis ke disk.

Saat core dijalankan kembali:

| State tersimpan | Pemulihan |
|---|---|
| queued, belum kedaluwarsa | Tetap queued. |
| queued, sudah kedaluwarsa | Menjadi expired. |
| leased, action idempotent, TTL valid dan percobaan tersisa | Kembali ke queued; claim berikutnya menaikkan attempts dan menerbitkan lease token baru. |
| leased, action non-idempotent | Menjadi failed dengan TASK_OUTCOME_UNKNOWN. Periksa kondisi server game sebelum memutuskan apakah operasi baru aman. |
| leased, action idempotent tetapi attempts habis | Menjadi failed dengan TASK_LEASE_EXHAUSTED. |
| Task terminal | Tetap terminal beserta hasilnya. |

Idempotency key dipulihkan bersama task. Penggunaan ulang key dengan action dan payload identik mengembalikan task yang sama, termasuk hasil TASK_OUTCOME_UNKNOWN. Entri idempotency hanya dihapus ketika task di-prune.

## Batas operasional

- **Satu proses penulis:** jangan arahkan dua proses SAMP.AI core ke file yang sama. Backend ini tidak menyediakan cross-process lock atau transactional claim.
- **Filesystem lokal:** jangan gunakan network filesystem bersama sebagai pengganti database transaksional.
- **I/O sinkron:** setiap mutasi menulis ulang seluruh snapshot pada event loop Node.js. Ini cocok untuk deployment kecil dengan throughput rendah dan pengembangan, bukan queue volume tinggi.
- **State terpisah:** registrasi adapter, bearer credential, conversation, mapping revision, approval, dan mock runtime tidak disimpan backend ini.
- **Tidak menjamin exactly-once worker:** side effect game bisa terjadi sebelum hasilnya tersimpan. Karena itu task non-idempotent yang masih leased tidak pernah dikirim ulang otomatis setelah restart.

Untuk dispatch task multi-proses atau multi-server, gunakan `PostgresAdapterTaskQueue` asinkron opsional dengan migration dan perilaku transaksi yang dijelaskan di [PostgreSQL Task Queue](POSTGRESQL_TASK_QUEUE.md). Backend ini terpisah dari class file sinkron pada halaman ini. Worker-side operation deduplication serta penyimpanan registry adapter, credential, revision, approval, dan audit tetap menjadi kebutuhan terpisah.

## Pruning

pruneCompleted(retentionMs) menghapus task terminal beserta entri idempotency-nya. Pilih retensi lebih panjang daripada waktu investigasi untuk hasil gagal atau tidak pasti. Ekspor atau audit record sebelum pruning jika diperlukan histori permanen.

## Keamanan

File task dapat berisi payload action dan hasil. Lindungi file seperti data server lainnya: batasi akses filesystem, jangan masukkan ke source control atau direktori publik, dan gunakan backup terenkripsi bila sesuai. Adapter bearer credential dan lease token tidak disimpan dalam file ini.
