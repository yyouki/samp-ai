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

## Privasi dan operasional

Row percakapan berisi teks pengguna, respons assistant, dan output tool. Batasi akses database untuk AI host, aktifkan enkripsi database dan backup melalui kontrol deployment, tetapkan retensi, serta hindari memasukkan secret atau data pribadi pemain yang tidak diperlukan ke prompt dan hasil tool. Batas pesan berlaku per percakapan, bukan kuota global database. Host produksi tetap perlu membatasi total penyimpanan dan menyesuaikan ukuran pool PostgreSQL untuk turn aktif sekaligus query store.

Modul ini belum menyediakan dashboard, pencarian, ekspor, memori lintas project, atau identity provider produksi.
