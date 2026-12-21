# Orkestrasi Mapping Preview Editor

> **Bahasa:** [Indonesia](MAPPING_PREVIEW_EDITOR.md) | [English](../MAPPING_PREVIEW_EDITOR.md) · [Indeks](INDEX.md)

MappingPreviewEditOrchestrator menghubungkan native editor Pawn dengan revisi draft dan approval. Editor tidak langsung membuat objek global.

## Alur

1. Caller memberikan ExecutionContext tepercaya dari autentikasi backend.
2. Core memeriksa mapping.edit dan capability adapter.
3. Core mengantrekan mapping.begin_player_preview_edit dengan preview_id, player_id, player_session_id.
4. Core polling mapping.get_player_preview_edit_result dengan jumlah percobaan dan interval terbatas.
5. Draft revision dibuat hanya saat status completed.
6. Core meminta approval terikat pada hash revisi, server, project, dan tool mapping.apply_draft.
7. Setelah receipt diverifikasi, enqueueApprovedApply mengantrekan mapping.create_object.

## Status

| Status | Tindakan |
|---|---|
| ready / editing | Teruskan polling. |
| completed | Buat revisi dan minta approval. |
| cancelled | Tidak membuat revisi atau approval. |
| not_found | Session/preview tidak cocok; hentikan. |
| timed_out | Batas polling tercapai; tidak apply. |

Default: pollIntervalMs 1000, maxPolls 120, taskTimeoutMs 15000. Setiap polling memakai task tersendiri agar lease tidak ditahan saat pemain memakai GUI.

## Approval dan storage

Apply memerlukan izin mapping.apply dan ApprovalReceipt yang cocok dengan tool ID, hash revisi, server, serta project. Pawn saat ini menolak interior/virtual world selain 0/0 karena CreateObject bersifat global.

InMemoryMappingDraftRevisionStore tersedia untuk tes dan eksperimen lokal. Implementasi PostgreSQL opsional tersedia: PostgresMappingDraftRevisionStore menyimpan revision immutable dalam scope server/project dan PostgresMappingApprovalStore menyimpan approval request, keputusan, serta receipt dari layanan eksternal. Keduanya menegakkan idempotency key di database. Revision membawa serverInstanceId; apply dari server berbeda akan ditolak.

Approval store tidak mengautentikasi reviewer manusia, menandatangani receipt, atau memverifikasi signature. Host harus menghubungkannya ke UI/layanan approval tepercaya dan mengonfigurasi ApprovalVerifier untuk memeriksa permission reviewer serta target receipt secara tepat. Lihat [Penyimpanan Mapping, Approval, dan Audit PostgreSQL](POSTGRESQL_MAPPING_STORAGE.md).


## Preview dashboard hanya-baca

Dashboard host-admin dapat menelusuri revision mapping immutable ketika host memasang PostgreSQL revision store pada service reviewer:

~~~ts
const hostAdmin = new TrustedMappingHostAdminService({
  // Port approval, decision, dan inventory yang sudah ada tetap dipasang.
  scopeDiscovery: new PostgresMappingHostAdminScopeDiscovery(pool, actorResolver),
  revisionHistory: new PostgresMappingDraftRevisionStore(pool)
});
~~~

Dashboard memakai endpoint terautentikasi berikut:

- `GET /v1/host-admin/servers/{server}/projects/{project}/revisions?limit=100` untuk riwayat terbatas;
- `GET /v1/host-admin/servers/{server}/projects/{project}/revisions/{revisionId}` untuk satu revision beserta parent-nya jika tersedia.

Setiap request memeriksa ulang permission project dari principal terautentikasi sebelum membaca storage. ID revision berupa UUID, riwayat dibatasi maksimal 100 entri, dan revision milik server/project lain diperlakukan sebagai tidak ditemukan. Perbandingan parent hanya berlaku dalam project dan object yang sama.

Browser menggambar skema isometrik dari posisi dan rotasi tersimpan. Model ID hanya ditampilkan sebagai label; mesh model GTA tidak dimuat karena katalog host menyimpan metadata/provenance, bukan geometri game. Preview bersifat hanya-baca: tidak mengantrekan task adapter, menerapkan draft, atau membaca world yang sedang berjalan. Approval dan penerapan tetap merupakan alur terpisah.


## Preview scene multi-object

Dashboard reviewer dapat mengelompokkan revision berdasarkan `draftId` yang sama. Port riwayat host-admin menambahkan:

- `listDraftSummaries(serverInstanceId, projectId, limit)` untuk mengembalikan grup terbatas dan jumlah object unik;
- `listLatestRevisions(serverInstanceId, projectId, draftId, limit)` untuk mengambil revision immutable terbaru dari setiap object pada draft terpilih.

Implementasi PostgreSQL memakai agregasi jumlah object dan `DISTINCT ON (object_id)` untuk memilih revision terbaru per object. Service host memeriksa ulang permission project dari principal terautentikasi sebelum setiap pembacaan scene, memvalidasi scope server/project/draft tiap revision, dan membatasi satu respons scene hingga 200 object.

Preview membandingkan revision terbaru tiap object dengan parent revision object tersebut. Relasi parent per-object ini bukan snapshot scene transaksional: skema revision saat ini belum menyimpan satu commit scene multi-object yang atomik. Dashboard menjelaskan batasan ini dan tetap hanya-baca. Tidak ada task adapter yang diantrekan dan tidak ada perubahan object yang diterapkan.
