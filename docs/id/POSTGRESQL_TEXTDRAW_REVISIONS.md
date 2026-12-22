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

## API host-admin dengan pemeriksaan permission

Service host-admin kini menyediakan route terautentikasi dengan scope persis di atas store ini. Hubungkan store dan authorizer permission khusus ke komposisi `TrustedMappingHostAdminService` yang sudah ada:

~~~ts
import {
  PostgresActorPermissionResolver,
  PostgresTextDrawLayoutRevisionStore,
  ScopedMappingTemplatePermissionAuthorizer,
  TrustedMappingHostAdminService
} from "samp-ai";

const actorPermissions = new PostgresActorPermissionResolver(pool);
const textDrawHistory = new PostgresTextDrawLayoutRevisionStore(pool);
const textDrawAuthorizer = new ScopedMappingTemplatePermissionAuthorizer(
  actorPermissions,
  "textdraw.manage"
);

const hostAdminService = new TrustedMappingHostAdminService({
  ...existingHostAdminPorts,
  textDrawHistory,
  textDrawAuthorizer
});
~~~

Scoped authorizer bawaan mengharapkan `principal.subject` merupakan actor ID stabil yang dipakai permission store. Jika identity provider menggunakan subject eksternal yang berbeda, injeksikan implementasi `HostAdminTextDrawAuthorizer` yang memetakan subject tersebut ke actor ID internal sebelum memeriksa grant server/project yang tepat.

Route yang tersedia:

- `GET /v1/host-admin/servers/{server}/projects/{project}/textdraw/layouts?limit=100` — revision terbaru setiap layout.
- `GET .../textdraw/layouts/{layoutId}` — revision terbaru satu layout.
- `GET .../textdraw/layouts/{layoutId}/revisions?limit=100` — riwayat immutable dengan batas.
- `GET .../textdraw/revisions/{revisionId}` — revision tertentu dan parent-nya.
- `POST .../textdraw/layouts/{layoutId}/revisions` — menambahkan revision baru.

Body POST hanya menerima `sourceRequestId`, `parentRevisionId` opsional, dan `layout`. Layout ID harus sama dengan route dan project ID-nya harus sama dengan scope URL. Server instance dan `createdBy` diambil dari route/principal terautentikasi; browser tidak dapat mengatur kedua nilai tersebut. Host authenticator menerima `csrfRequired: true` untuk route POST dan wajib menegakkan kebijakan same-origin/CSRF yang dikonfigurasi. Setiap route memeriksa ulang grant khusus `textdraw.manage` pada project yang tepat. Parent yang sudah kedaluwarsa menghasilkan konflik HTTP 409; muat ulang head terbaru sebelum mencoba lagi.

Panel TextDraw dashboard kini menggunakan route tersebut untuk mendaftar dan memuat layout, menambahkan revision, membuka riwayat terbatas, membandingkan revision terpilih dengan parent, serta memulihkan konten lama sebagai revision baru terhadap head terbaru. Parent yang stale menghasilkan HTTP 409; draft lokal dipertahankan dan hanya dapat disimpan setelah tindakan rebase eksplisit. API dan UI ini belum membuat elemen TextDraw native SA-MP/open.mp, menegosiasikan capability adapter, meminta approval apply, atau memutasi server live.
