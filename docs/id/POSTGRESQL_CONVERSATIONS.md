# Penyimpanan Percakapan PostgreSQL

> Bahasa: Indonesia | English (../POSTGRESQL_CONVERSATIONS.md) · Indeks dokumentasi (INDEX.md)

## Cakupan

PostgresAgentConversationStore mengimplementasikan interface ConversationStore yang netral terhadap provider. Pesan agent disimpan melalui pool PostgreSQL yang diinjeksi; core tidak menambahkan dependency driver database.

Jalankan migration secara berurutan sampai 0008_postgres_conversations.sql setelah 0007_scoped_autonomy_policies.sql.

## Pemisahan scope

AgentRunner membentuk conversation key dari tuple JSON berikut:

    JSON.stringify([serverInstanceId, actorSubject, projectId ?? null, sessionId])

Store memvalidasi key dan memisahkan server, actor, project opsional, serta session. Session ID yang sama pada project atau actor berbeda tidak akan membuka riwayat yang salah.

## Append dan retensi

Setiap append berjalan dalam satu transaksi PostgreSQL. Store membuat atau mengunci row percakapan, mengalokasikan nomor sequence berurutan, menyimpan seluruh batch, memperbarui sequence, lalu menghapus pesan yang melewati batas retensi. Batch append bersamaan tidak akan saling menyela. Hasil load dikembalikan dalam urutan kronologis.

Default: 500 pesan per load, 5.000 pesan tersimpan per percakapan, 100 pesan per append, 256 KiB per batch, dan 20.000 karakter per pesan. Opsi constructor dapat mengubah nilai dalam batas maksimum.

Interface ConversationStore sekarang memiliki `acquireTurn(conversationKey, signal)`. AgentRunner memperoleh lock eksklusif sebelum membaca riwayat dan menahannya sampai pemanggilan provider, dispatch tool, serta append akhir selesai. Implementasi PostgreSQL menggunakan session-level advisory lock pada koneksi pool khusus, sehingga beberapa proses Node.js berbagi koordinasi melalui database yang sama. Penantian lock mendukung cancellation dan dibatasi 30 detik; jika lock tidak diperoleh, run menghasilkan status timeout/cancelled tanpa memanggil provider. Karena satu turn menahan satu koneksi sementara operasi store memakai koneksi pool lainnya, kapasitas pool harus cukup untuk jumlah turn aktif ditambah query databasenya (minimal dua koneksi untuk satu turn aktif). Implementasi in-memory memakai mutex FIFO per key dan hanya mengoordinasikan satu proses.

## Wiring

    import { AgentRunner, PostgresAgentConversationStore } from "samp-ai";

    const conversations = new PostgresAgentConversationStore(pool);
    const runner = new AgentRunner(
      provider,
      conversations,
      skills,
      dispatcher,
      executionContexts
    );

InMemoryAgentConversationStore tetap tersedia untuk tes dan pengembangan lokal. PostgresAgentConversationStore.clear(conversationKey) memperoleh turn lock yang sama sebelum menghapus satu scope percakapan beserta seluruh pesannya. Panggil hanya setelah host mengotorisasi permintaan penghapusan actor.

## Riwayat read-only host-admin

`PostgresAgentConversationStore.listConversations(serverInstanceId, actorId, projectId, limit)` mengembalikan daftar terbatas, terbaru lebih dahulu, untuk satu actor dan project persis. Hasil memuat judul dan preview pesan terbaru yang dipotong menjadi 240 karakter, jumlah pesan, serta waktu pembaruan. Method `load(conversationKey)` yang sudah ada dipakai untuk mengambil transkrip satu session secara persis.

Dashboard host-admin menyediakan route read-only:

- `GET /v1/host-admin/servers/{server}/projects/{project}/conversations?limit=50` — daftar session milik actor yang sedang login.
- `GET /v1/host-admin/servers/{server}/projects/{project}/conversations?sessionId={id}&limit=100` — membaca transkrip satu session persis.

Hubungkan conversation store dan permission-backed scope discovery ke host-admin service:

~~~ts
import {
  PostgresAgentConversationStore,
  PostgresMappingHostAdminScopeDiscovery,
  TrustedMappingHostAdminService
} from "samp-ai";

const conversations = new PostgresAgentConversationStore(pool);
const scopeDiscovery = new PostgresMappingHostAdminScopeDiscovery(actors);
const hostAdmin = new TrustedMappingHostAdminService({
  ...existingHostAdminPorts,
  scopeDiscovery,
  conversationHistory: conversations
});
~~~

Setiap pembacaan memeriksa ulang kedua permission `mapping.approve` dan `mapping.objects.manage` pada effective project scope persis, termasuk grant server-wide yang berlaku. Actor ID selalu diambil dari principal host-admin terautentikasi; client tidak dapat memilih actor lain. Dashboard ini hanya menampilkan percakapan milik actor tersebut, bukan transkrip semua pengguna. Route detail mengembalikan maksimal 100 pesan. Tidak ada route untuk mutasi, penghapusan, pencarian, atau ekspor percakapan.

## Privasi dan operasional

Row percakapan berisi teks pengguna, respons assistant, dan output tool. Batasi akses database untuk AI host, aktifkan enkripsi database dan backup melalui kontrol deployment, tetapkan retensi, serta hindari memasukkan secret atau data pribadi pemain yang tidak diperlukan ke prompt dan hasil tool. Batas pesan berlaku per percakapan, bukan kuota global database. Host produksi tetap perlu membatasi total penyimpanan dan menyesuaikan ukuran pool PostgreSQL untuk turn aktif sekaligus query store.

Modul ini belum menyediakan dashboard, pencarian, ekspor, memori lintas project, atau identity provider produksi.
