# HTTP Gateway Administrasi Host Mapping Tepercaya

> **Bahasa:** [Indonesia](MAPPING_HOST_ADMIN_HTTP_GATEWAY.md) | [English](../MAPPING_HOST_ADMIN_HTTP_GATEWAY.md) · [Indeks dokumentasi](INDEX.md)

## Tujuan

`HttpMappingHostAdminGateway` menyediakan HTTP API Node.js untuk layanan control-plane host mapping tepercaya. Gateway ini terpisah dari `HttpAdapterGateway`: bearer token adapter mengautentikasi runtime mesin, bukan reviewer manusia.

Gateway menerima `HostAdminAuthenticator` yang disediakan host aplikasi. Authenticator tersebut wajib memvalidasi session manusia/host yang nyata dan mengembalikan `TrustedRequestPrincipal`. Identitas tidak boleh diambil dari JSON request, output AI, Pawn client, atau bearer token adapter.

## Endpoint

Route awal login dan callback OIDC hanya aktif ketika opsi `oidcLogin` diberikan. Keduanya berjalan sebelum session admin tersedia. Semua route administrasi mapping selain `GET /health` tetap memerlukan autentikator host yang diinjeksi.

| Method | Path | Tujuan |
|---|---|---|
| GET | `/auth/oidc/start` | Memulai login OIDC Authorization Code + PKCE; memasang transaction cookie dan redirect ke provider |
| GET | Path persis dari `redirectUri` OIDC (contoh: `/auth/oidc/callback`) | Memvalidasi callback OIDC, memasang cookie session/CSRF host-admin, lalu redirect ke path pasca-login |
| GET | `/auth/session` | Mengembalikan subject terautentikasi untuk bootstrap browser session; tidak pernah mengembalikan rahasia session atau CSRF |
| GET | `/v1/host-admin/scopes?limit=200` | Mencantumkan scope project persis saat actor memiliki izin `mapping.approve` dan `mapping.objects.manage` |
| POST | `/auth/logout` | Mencabut browser session milik pemanggil dan menghapus cookie session/CSRF (memerlukan autentikasi session, Origin persis, dan CSRF) |
| POST | `/auth/logout-all` | Mencabut semua browser session aktif milik subject terautentikasi, lalu menghapus cookie session/CSRF (memerlukan autentikasi session, Origin persis, dan CSRF) |
| GET | `/v1/host-admin/servers/{server}/projects/{project}/overview` | Overview approval dan object dengan batas jumlah |
| GET | `.../approvals?status=pending&limit=100` | Antrean approval |
| GET | `.../approvals/decisions?limit=100` | Riwayat keputusan |
| POST | `.../approvals/{approvalRequestId}/approve` | Menerbitkan approval receipt; body wajib `{}` |
| POST | `.../approvals/{approvalRequestId}/reject` | Menolak dengan `{ "reason": "..." }` |
| GET | `.../objects?status=outcome_unknown&limit=100` | Inventory object |
| GET | `.../objects/{objectId}` | Satu record object |
| GET | `.../objects/{objectId}/events?limit=100` | Riwayat lifecycle event |
| POST | `.../objects/{objectId}/reconcile` | Rekonsiliasi eksplisit oleh operator |

Batas query approval adalah 1–500. Batas query inventory object dan event adalah 1–200 agar sesuai dengan PostgreSQL inventory store. Body request berupa JSON object dengan ukuran maksimum default 16 KiB; body terkompresi ditolak. Body mutasi hanya menerima field yang didokumentasikan. Identitas actor dan scope resource selalu berasal dari principal terautentikasi dan path route.

## Integrasi

~~~ts
import {
  HttpMappingHostAdminGateway,
  TrustedMappingHostAdminService
} from "samp-ai";

const hostAdmin = new TrustedMappingHostAdminService({
  approvalReview,
  approvalAuthority,
  approvalDecisions,
  inventory
});

const gateway = new HttpMappingHostAdminGateway(
  hostAdmin,
  hostAdminSessionAuthenticator,
  { oidcLogin } // Opsional: memasang route awal login dan callback yang dikonfigurasi.
);

// Default bind ke loopback. Host harus menyediakan authenticator tepercaya.
await gateway.listen(8788);
~~~

Host authenticator menerima request masuk dan authentication context. Untuk request yang mengubah state, `csrfRequired` bernilai true. Bila menggunakan cookie browser, authenticator atau middleware upstream tepercaya wajib memeriksa CSRF token dan origin sebelum mengembalikan principal. Gateway menolak akses saat autentikasi melempar error, tidak mengembalikan principal, atau mengembalikan subject tidak valid.

Ketika `oidcLogin` dikonfigurasi, `GET /auth/oidc/start` membuat transaction cookie terenkripsi berumur pendek dan mengarahkan browser ke provider. `GET /auth/session` memvalidasi host-admin session yang sama dan hanya mengembalikan subject terautentikasi, sehingga dapat dipakai untuk pemeriksaan bootstrap dashboard; endpoint ini bersifat no-store dan tidak membuka session token, CSRF token, nilai cookie, atau ID token. `POST /auth/logout` menggunakan host authenticator yang diinjeksi dengan `csrfRequired: true`, mencabut session yang digest cookie-nya cocok dengan subject terautentikasi, menulis audit event dalam transaksi PostgreSQL yang sama, dan menghapus cookie session serta CSRF hanya setelah revocation berhasil. `POST /auth/logout-all` memakai konteks autentikasi dengan CSRF yang sama dan mencabut semua session aktif milik subject principal; endpoint ini tidak menerima subject dari body request. Path callback diambil dari `redirectUri` persis yang dikonfigurasi pada login service. Gateway membangun URL callback dari konfigurasi tepercaya tersebut, bukan dari header `Host` atau forwarded-host yang dikirim request. Callback hanya menerima parameter OIDC terbatas, menolak parameter/cookie duplikat, memasang setiap header `Set-Cookie` secara terpisah, lalu redirect hanya ke path pasca-login same-origin yang sudah dikonfigurasi. Callback yang gagal memberikan error generik dan menghapus transaction cookie. Route awal login tidak menerima query parameter, sehingga pemanggil tidak dapat memasok tujuan `returnTo` sembarang.

Route OIDC tidak otomatis mengautentikasi request ke API administrasi mapping. Setelah callback sukses, `HostAdminAuthenticator` yang diinjeksi tetap harus memvalidasi session cookie yang diterbitkan (misalnya menggunakan `PostgresHostAdminSessionAuthenticator`) dan terus menegakkan Origin/CSRF untuk mutasi.

## Persyaratan keamanan

- Gunakan identity provider/session middleware host yang nyata. Repository ini belum menyediakan sistem login atau session store produksi.
- Pisahkan autentikasi reviewer dari bearer authentication adapter. Credential adapter hanya membuktikan identitas mesin server.
- Jangan membangun `TrustedRequestPrincipal` dari body/query parameter atau payload model/adapter.
- Terapkan CSRF/origin check untuk POST berbasis cookie di dalam batas autentikasi yang diinjeksi.
- Gunakan reverse proxy tepercaya dengan TLS untuk akses jarak jauh; pertahankan gateway di loopback/jaringan privat.
- Terapkan rate limit, session revocation, trusted proxy configuration, dan audit monitoring di boundary host/proxy.
- Lindungi private key Ed25519 dan seluruh secret session menggunakan secret manager.
- Gateway mengirim header `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, serta kebijakan frame/referrer yang ketat. CORS tidak diaktifkan.

## Penanganan error dan jaminan

Kegagalan autentikasi menghasilkan 401; kegagalan otorisasi 403; record tidak ditemukan 404; konflik state 409; request tidak valid menghasilkan respons 4xx. Exception tak terduga menghasilkan 500 generik tanpa stack trace.

Ini adalah transport adapter, bukan identity provider atau reviewer UI. Metadata approval receipt dikembalikan tanpa byte signature. Rekonsiliasi manual merupakan pernyataan operator setelah memeriksa game server aktif. Efek native yang tidak diketahui tidak di-retry otomatis dan tidak dijamin exactly-once.

## Batasan

- Belum ada registrasi user, pengelolaan password, provisioning akun, kebijakan MFA provider, integrasi logout, atau dashboard reviewer bawaan.
- Belum ada dashboard reviewer, browser UI, CORS policy, rate limiter, atau TLS termination.
- Session authenticator yang diinjeksi bertanggung jawab atas validasi session dan penegakan CSRF/origin. OIDC login service opsional menangani login provider dan penerbitan session, tetapi siklus hidup akun dan logout tetap menjadi tanggung jawab host.
- Overview project gabungan bukan snapshot lintas-store yang atomik.
