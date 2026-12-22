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

Store hanya menserialisasi append batch, bukan seluruh siklus model/tool. Host harus menserialisasi pemanggilan AgentRunner.run untuk scope server/actor/project/session yang sama agar dua turn tidak memproses riwayat lama secara bersamaan.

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

InMemoryAgentConversationStore tetap tersedia untuk tes dan pengembangan lokal. PostgresAgentConversationStore.clear(conversationKey) menghapus satu scope percakapan beserta seluruh pesannya. Panggil hanya setelah host mengotorisasi permintaan penghapusan actor.

## Privasi dan operasional

Row percakapan berisi teks pengguna, respons assistant, dan output tool. Batasi akses database untuk AI host, aktifkan enkripsi database dan backup melalui kontrol deployment, tetapkan retensi, serta hindari memasukkan secret atau data pribadi pemain yang tidak diperlukan ke prompt dan hasil tool. Batas pesan berlaku per percakapan, bukan kuota global database. Host produksi juga perlu membatasi total penyimpanan dan menserialisasi turn dalam scope yang sama.

Modul ini belum menyediakan dashboard, pencarian, ekspor, memori lintas project, atau identity provider produksi.

`ConversationStore.acquireTurn()` menserialisasi seluruh turn sebelum history dibaca; PostgreSQL memakai session advisory lock lintas worker dan implementasi in-memory memakai mutex FIFO satu proses.

Inventaris server-created object PostgreSQL tersedia melalui migration `0012_mapping_server_object_inventory.sql`. Store menyimpan snapshot revision-bound, riwayat create/destroy/restore intent dan hasil, serta status `outcome_unknown`; perubahan memakai permission `mapping.objects.manage`. Pawn reference filterscript kini menyediakan action manual `mapping.destroy_object` dan `mapping.restore_object` dengan registry runtime in-memory serta pemeriksaan model/transform. Registry hilang saat filterscript reload dan action belum otomatis terhubung ke inventory/approved apply worker. Lihat [Inventaris Server Object PostgreSQL](POSTGRESQL_SERVER_OBJECT_INVENTORY.md) dan [Pawn Adapter](PAWN_ADAPTER.md).


## Editor visual TextDraw lokal

Tab preview TextDraw kini menyediakan editor elemen lokal di browser. Pengguna yang berwenang dapat menambah elemen text/panel, memilih elemen, mengubah teks, batas visual, font 0–3, alignment, letter size, warna preview RGBA, flag box/proportional, outline, dan shadow. Edit divalidasi saat input dan baru diterapkan ke layout in-memory setelah disimpan dalam keadaan valid; nilai antara yang tidak valid tidak mengganti layout valid terakhir. Pengguna dapat menghapus elemen selama minimal satu elemen tetap ada, lalu mengekspor layout ke JSON. Fitur ini hanya memakai memori browser: tidak menyimpan draft, membuat revision, mengunggah konten, memanggil adapter/fungsi native TextDraw, atau menerapkan/meng-approve perubahan server. Rendering browser tetap perkiraan, bukan emulator client native.


## Interaksi canvas TextDraw

Editor TextDraw lokal kini mendukung manipulasi langsung pada canvas referensi: hit-test urutan terbalik memilih elemen paling atas saat tumpang tindih, drag pointer memindahkan elemen, delapan handle sisi/sudut mengubah ukuran, dan tombol panah menggeser elemen terpilih satu unit desain (Shift + panah memakai sepuluh unit). Operasi geser/resize menjaga batas dalam canvas 640x480, ukuran minimum satu unit, dan mempertahankan layout sumber immutable. Pembatalan pointer mengembalikan layout awal. Semua operasi tetap lokal dan belum disimpan atau diterapkan ke server.


## Riwayat undo/redo TextDraw

Editor browser menyimpan timeline terbatas hingga 100 snapshot immutable secara default (dapat dikonfigurasi hingga 500). Edit properti valid yang disimpan, penambahan/penghapusan elemen, penyelesaian drag/resize pointer, dan keyboard nudge dicatat; nilai form sementara yang tidak valid dan preview pointer saat drag tidak dicatat. Undo/redo memulihkan isi layout sekaligus elemen yang dipilih, pencatatan setelah undo memotong cabang redo, snapshot identik dilewati, dan impor layout baru mereset riwayat. Ctrl/Cmd+Z untuk undo, Ctrl+Y atau Ctrl/Cmd+Shift+Z untuk redo ketika fokus tidak berada pada input form dan panel TextDraw aktif. Timeline hanya berada di memori dan hilang saat reload atau impor baru; tidak memakai localStorage maupun penyimpanan server.


## API host-admin TextDraw

Penyimpanan revision TextDraw PostgreSQL kini tersedia melalui HTTP gateway host-admin yang terautentikasi. Setiap request memeriksa ulang authorizer host untuk scope server/project yang tepat dan permission khusus `textdraw.manage`. Route GET menyediakan daftar layout terbaru, detail layout, riwayat revision, serta revision dan parent-nya. Route POST hanya menerima source request ID, parent revision opsional, dan layout; server ID berasal dari URL dan `createdBy` berasal dari principal host yang terautentikasi. Host authenticator harus menegakkan CSRF untuk POST. Konflik parent stale dikembalikan sebagai HTTP 409; klien harus memuat ulang head terbaru, bukan menimpa riwayat.

Dashboard kini menghubungkan editor browser dengan endpoint host-admin untuk memuat layout terbaru, menyimpan revision baru, membuka riwayat terbatas, membandingkan revision dengan parent, dan memulihkan snapshot lama sebagai revision baru. Jika head server berubah, HTTP 409 mempertahankan draft lokal; pengguna harus secara eksplisit melakukan rebase terhadap revision server terbaru sebelum menyimpan. API tetap hanya menyimpan/membaca revision immutable dan belum melakukan konversi native, negosiasi capability adapter, approval, atau pemanggilan TextDraw pada server live.

## Rencana kompilasi native TextDraw

Core kini mengekspor `compileTextDrawLayout` dan profil ketat `TextDrawNativeAdapterCapabilities`. Compiler memeriksa scope global/player, batas jumlah elemen per scope, daftar font, batas teks/letter-size, dukungan box/background/proportional, serta maksimum outline/shadow. Output-nya adalah plan immutable dengan urutan elemen tetap, nilai alignment 1/2/3, dan warna Pawn RGBA `0xRRGGBBAA`. Compiler tidak mengeksekusi native call.

Koordinat native tidak pernah ditebak dari `rect` visual editor. Setiap adapter harus menginjeksi geometry resolver sinkron untuk nilai `TextDrawCreate` dan `TextDrawTextSize`, karena semantik koordinat `TextDrawTextSize` bergantung pada alignment. Output resolver diperiksa batasnya. Pawn reference adapter saat ini belum mengimplementasikan atau mengiklankan capability TextDraw.

## Langkah TextDraw berikutnya

Implementasikan dan verifikasi geometry resolver terpisah untuk setiap runtime yang didukung, dimulai dari semantik scripting SA-MP/open.mp yang tepat. Tambahkan conformance test untuk alignment anchor, origin box, lifetime/limit global/player, serta perbedaan versi client. Baru setelah adapter terbukti, worker terpisah yang membutuhkan approval boleh menjalankan operasi native create/update/destroy dan mengaudit setiap perubahan live.
