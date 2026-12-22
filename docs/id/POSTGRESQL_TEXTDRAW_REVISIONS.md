# Revision Layout TextDraw PostgreSQL

> **Bahasa:** [Indonesia](POSTGRESQL_TEXTDRAW_REVISIONS.md) | [English](../POSTGRESQL_TEXTDRAW_REVISIONS.md) · [Indeks dokumentasi](INDEX.md)

## Cakupan

Migration 0016 menambahkan penyimpanan revision layout TextDraw yang hanya dapat ditambahkan. Core TypeScript mengekspor PostgresTextDrawLayoutRevisionStore dan menerima interface PostgresPoolLike yang diinjeksi seperti store PostgreSQL lainnya; core tidak menambahkan dependency driver PostgreSQL.

Setiap revision dipisahkan berdasarkan server instance, project, dan layout ID yang persis. Snapshot JSONB menyimpan layout netral-provider yang telah dinormalisasi, termasuk scope global/player dan urutan elemen. Digest SHA-256 dari canonical JSON diverifikasi pada setiap pembacaan. Migration juga memblokir UPDATE, DELETE, dan TRUNCATE pada level database.

## Migration

Terapkan migration 0001 sampai 0016 secara berurutan. Buat backup database sebelum menerapkan perubahan schema pada deployment.

## API store

```ts
import {
  PostgresTextDrawLayoutRevisionStore,
  validateTextDrawLayout
} from "samp-ai";

const history = new PostgresTextDrawLayoutRevisionStore(pool);
const initialLayout = validateTextDrawLayout(rawLayout).layout;

const first = await history.createRevision({
  serverInstanceId: "server-eu-1",
  sourceRequestId: "textdraw-create-0001",
  createdBy: "reviewer-42",
  layout: initialLayout
});

const editedLayout = {
  ...first.layout,
  elements: first.layout.elements.map((element) =>
    element.elementId === "status"
      ? { ...element, text: "Systems online" }
      : element
  )
};

const second = await history.createRevision({
  serverInstanceId: "server-eu-1",
  sourceRequestId: "textdraw-edit-0002",
  createdBy: "reviewer-42",
  layout: editedLayout,
  parentRevisionId: first.revisionId
});

const latest = await history.getLatestRevision(
  "server-eu-1",
  "hospital",
  "hospital-hud"
);
const revisions = await history.listRevisions(
  "server-eu-1",
  "hospital",
  "hospital-hud",
  100
);
```

Revision pertama tidak memiliki parent. Setiap penulisan setelahnya wajib menunjuk head saat ini sebagai parent. Penulisan diserialisasi dengan PostgreSQL transaction advisory lock per server/project/layout, sehingga dua edit bersamaan dari head lama tidak dapat sama-sama menjadi revision berikutnya. Pemanggil yang kalah harus memuat ulang head dan menyelesaikan konflik.

Source request ID bersifat idempotent di dalam scope server/project/layout. Pengulangan request dengan konten ternormalisasi, author, dan parent yang sama mengembalikan revision semula. Pemakaian ulang key dengan konten atau ancestry berbeda akan menghasilkan konflik eksplisit.

## Restore dan perbandingan

Row revision tidak pernah ditimpa atau dihapus. Untuk memulihkan desain lama, muat layout revision tersebut lalu tambahkan revision baru menggunakan konten itu dan head terbaru sebagai parent. Dengan begitu seluruh urutan tetap tersedia dan tindakan restore juga tercatat sebagai revision baru. Gunakan getRevision untuk revision tertentu, getLatestRevision untuk head aktif, listRevisions untuk riwayat terbatas, dan listLatestLayouts untuk revision terbaru setiap layout dalam satu project.

## Keamanan dan batas integrasi

Store memeriksa bentuk data, konsistensi project/layout, scope query server/project secara persis, integritas konten, idempotency, serta urutan parent linear. Host tetap harus mengautentikasi actor manusia dan mengotorisasi akses ke server/project sebelum memanggil store. createdBy adalah metadata audit dari host tepercaya, bukan mekanisme autentikasi.

PR ini hanya menyediakan komponen penyimpanan dan migration. Belum ada route dashboard untuk save/load, wiring permission actor, review/approval, konversi native SA-MP/open.mp, negosiasi capability adapter, atau pemanggilan TextDraw pada server aktif. Editor browser saat ini tetap lokal sampai integrasi host yang terotorisasi dibuat pada tahap terpisah.
