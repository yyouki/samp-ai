# Dashboard Reviewer Host-Admin

> **Bahasa:** [Indonesia](HOST_ADMIN_DASHBOARD.md) | [English](../HOST_ADMIN_DASHBOARD.md) · [Indeks dokumentasi](INDEX.md)

## Cakupan

Workspace reviewer pertama adalah aplikasi browser tanpa dependency frontend di direktori `dashboard/`. UI menggunakan HTTP API host-admin yang sudah tersedia dan menyediakan:

- pemeriksaan session terautentikasi dan logout lokal;
- pemilihan scope server instance dan project secara eksplisit;
- antrean approval pending dengan tindakan approve/reject;
- riwayat keputusan approval;
- inventory object server dan inspeksi object/lifecycle secara read-only;
- daftar percakapan dan transkrip read-only milik actor terautentikasi pada project yang dipilih;
- riwayat mapping revision immutable dengan skema isometrik dan perbandingan parent revision;
- grup scene multi-object dengan tampilan isometrik gabungan dan perbandingan parent per object.

Ini merupakan workspace reviewer awal, belum dashboard SAMP.AI lengkap. Riwayat percakapan dan preview revision mapping tersedia ketika host menghubungkan PostgreSQL store terkait. API host-admin TextDraw terautentikasi dan editor browser kini mendukung save/load/riwayat, perbandingan parent, restore sebagai revision baru, serta rebase eksplisit saat head stale; konversi native adapter dan penjelajah audit terpadu masih menjadi pekerjaan berikutnya. Dashboard menemukan scope project persis melalui `GET /v1/host-admin/scopes?limit=200`. Scope hanya muncul jika actor terautentikasi memiliki kedua permission `mapping.approve` dan `mapping.objects.manage` pada project tersebut. Grant server-wide tidak diperluas karena service saat ini belum memiliki direktori project otoritatif; input manual server/project tetap tersedia.

## Deployment same-origin

Sajikan direktori `dashboard/` pada `/dashboard/` dari origin HTTPS yang sama dengan host-admin gateway. Reverse-proxy `/auth/*` dan `/v1/host-admin/*` ke gateway. Jangan sajikan gateway pada origin browser yang berbeda atau mencoba mengganti desain cookie session/CSRF dengan CORS permisif; permintaan browser harus tetap same-origin.

Konfigurasikan OIDC login service dengan:

~~~ts
const loginOptions = {
  ...existingOidcOptions,
  postLoginPath: "/dashboard/"
};
// Teruskan loginOptions ke factory/constructor OIDC login service yang sudah ada.
~~~

Snippet hanya menunjukkan pengaturan khusus dashboard; pertahankan opsi OIDC dan session wajib dari [Login OIDC Host-Admin](OIDC_HOST_ADMIN_LOGIN.md). Callback OIDC mengarahkan browser ke `postLoginPath` yang dikonfigurasi, sedangkan `/auth/oidc/start` tidak menerima URL return yang dikendalikan pemanggil.

Dashboard mengharapkan endpoint berikut pada origin yang sama:

- `GET /auth/session` — hanya subject terautentikasi;
- `POST /auth/logout` — pencabutan session lokal;
- `GET /v1/host-admin/scopes?limit=200` — scope project persis yang dapat diakses actor;
- `GET /v1/host-admin/servers/{server}/projects/{project}/conversations?limit=50` — daftar percakapan milik actor terautentikasi;
- `GET /v1/host-admin/servers/{server}/projects/{project}/conversations?sessionId={id}&limit=100` — membaca satu transkrip;
- `GET /v1/host-admin/servers/{server}/projects/{project}/revisions?limit=100` — daftar revision mapping immutable;
- `GET /v1/host-admin/servers/{server}/projects/{project}/revisions/{revisionId}` — membaca revision dan parent object yang sama;
- `GET /v1/host-admin/servers/{server}/projects/{project}/scenes?limit=50` — daftar grup draft dan jumlah object unik;
- `GET /v1/host-admin/servers/{server}/projects/{project}/scenes/{draftId}?limit=200` — membaca revision terbaru tiap object beserta parent-nya;
- `GET /v1/host-admin/servers/{server}/projects/{project}/textdraw/layouts?limit=100` — daftar revision immutable terbaru setiap layout TextDraw;
- `GET /v1/host-admin/servers/{server}/projects/{project}/textdraw/layouts/{layoutId}` — membaca revision terbaru satu layout;
- `GET /v1/host-admin/servers/{server}/projects/{project}/textdraw/layouts/{layoutId}/revisions?limit=100` — daftar riwayat revision-nya;
- `GET /v1/host-admin/servers/{server}/projects/{project}/textdraw/revisions/{revisionId}` — membaca revision dan parent-nya;
- `POST /v1/host-admin/servers/{server}/projects/{project}/textdraw/layouts/{layoutId}/revisions` — menambahkan revision dengan head saat ini sebagai parent;
- `/v1/host-admin/servers/{server}/projects/{project}/...` — API reviewer dengan scope.

Reverse proxy wajib mempertahankan `Origin` request yang diperiksa session authenticator dan tidak menghapus header CSRF. Metadata dashboard menggunakan cookie `__Host-samp-ai-csrf` dan header `x-samp-ai-csrf` secara default. Bila host mengonfigurasi nama berbeda, ubah nilai meta `samp-ai-csrf-cookie` dan `samp-ai-csrf-header` pada `dashboard/index.html` agar cocok dengan konfigurasi OIDC/session host. Session cookie tetap HttpOnly; JavaScript hanya membaca cookie CSRF terpisah dan menyalinnya ke header request yang dikonfigurasi.

Gunakan HTTPS untuk production. Pertahankan asset dashboard dan API di belakang origin tepercaya yang sama, dan pertimbangkan Content Security Policy ketat seperti `default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'`.

## Perilaku dan keamanan reviewer

Browser tidak mengirim subject atau klaim permission reviewer. Dashboard mengambil subject aktif dari `/auth/session`; setiap request API mapping tetap diautentikasi dan diotorisasi secara mandiri oleh host. Request approve/reject menyertakan header CSRF, dan host authenticator tetap wajib memeriksa `Origin` secara persis serta permission reviewer sesuai scope.

Approve menerbitkan dan mencatat signed approval receipt untuk request/revision tersebut. Tindakan ini **tidak** otomatis menerapkan draft ke game server. Apply tetap merupakan operasi tepercaya terpisah yang harus memvalidasi receipt, hash revision, scope server/project, dan permission `mapping.apply`. Reject wajib menyertakan alasan. Inspeksi object, riwayat percakapan, preview revision mapping, dan scene multi-object bersifat hanya-baca. Query percakapan membutuhkan kedua permission `mapping.approve` dan `mapping.objects.manage` pada effective project scope, serta selalu memfilter berdasarkan subject actor terautentikasi; transkrip pengguna lain tidak pernah dikembalikan. Riwayat revision dan scene menjalankan pemeriksaan permission project yang sama sebelum setiap pembacaan serta memverifikasi scope server/project. Route TextDraw memakai permission terpisah `textdraw.manage` pada server/project persis; POST melewati enforcement CSRF host authenticator dan mengambil `createdBy` dari principal terautentikasi. Route tersebut hanya menambahkan revision dan tidak memanggil fungsi TextDraw native atau mengubah server live. Panel TextDraw memuat layout server dan riwayat revision melalui route ini. Save menambahkan revision immutable baru, restore menambahkan konten historis sebagai revision baru, dan HTTP 409 mempertahankan draft lokal sampai reviewer secara eksplisit melakukan rebase. Aksi UI ini tidak memanggil fungsi TextDraw native atau memutasi server live. Endpoint scene mengelompokkan berdasarkan `draftId`, memilih revision terbaru tiap object, dan membatasi satu scene hingga 200 object. Parent transform merupakan riwayat per-object, bukan snapshot scene atomik. Semua preview isometrik hanya berupa skema: model ID ditampilkan sebagai label tanpa mesh GTA atau state world live. Rekonsiliasi dan mutasi object lain sengaja belum diekspos pada dashboard ini.

Semua nilai API yang tidak tepercaya ditampilkan sebagai teks, bukan HTML. Request API menggunakan credential same-origin dan `no-store`. Dashboard tidak pernah menerima session token atau ID token.

## Validasi

Jalankan:

~~~sh
npm run dashboard:check
~~~

Perintah ini memeriksa sintaks browser module dan invariant asset/keamanan dashboard tanpa menambahkan frontend framework atau runtime dependency.
