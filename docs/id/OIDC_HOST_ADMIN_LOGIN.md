# Login Host-Admin OIDC

> **Bahasa:** [Indonesia](OIDC_HOST_ADMIN_LOGIN.md) | [English](../OIDC_HOST_ADMIN_LOGIN.md) · [Indeks dokumentasi](INDEX.md)

## Tujuan

`OidcHostAdminLoginService` menerapkan OpenID Connect Authorization Code flow dengan PKCE pada sisi host. Modul ini memakai library relying-party `openid-client` untuk discovery provider dan validasi ID token. Host tetap menentukan identity provider dan akun terverifikasi mana yang boleh mengelola server.

Modul ini bukan sistem login password dan tidak otomatis memberi akses reviewer kepada semua akun yang bisa masuk ke identity provider.

## Alur keamanan

1. Host melakukan discovery pada issuer HTTPS yang tetap dan mengonfigurasi OIDC client confidential.
2. `startLogin()` membuat state, nonce, dan PKCE verifier yang berbeda, lalu mengembalikan authorization URL.
3. State, nonce, dan PKCE verifier dienkripsi dengan AES-256-GCM ke dalam transaction cookie `__Host-` yang berumur pendek. Cookie bersifat Secure, HttpOnly, SameSite=Lax, dan default kedaluwarsa setelah sepuluh menit.
4. Identity provider mengembalikan browser ke callback URI terdaftar yang persis.
5. `completeLogin()` memeriksa origin/path callback dan state, lalu mendelegasikan pertukaran authorization code, verifikasi PKCE, validasi signature/issuer/audience/expiry ID token, serta nonce kepada `openid-client`.
6. Hanya setelah `HostAdminOidcIdentityPolicy` yang diinjeksi mengizinkan claims terverifikasi, service membuat PostgreSQL host-admin session.
7. Hasilnya menyediakan Set-Cookie untuk session HttpOnly, CSRF token yang dapat dibaca browser, dan penghapusan transaction cookie OIDC. Host kemudian mengarahkan browser ke path post-login same-origin yang dikonfigurasi.

Transaction cookie OIDC berisi material protokol sementara yang terenkripsi dan tidak disimpan sebagai plaintext di PostgreSQL. Simpan kunci AES-256-GCM di secret manager dan bagikan secara aman antar-instance host yang menangani callback yang sama.

## Integrasi

~~~ts
import {
  AllowlistedHostAdminOidcIdentityPolicy,
  OidcHostAdminLoginService,
  PostgresHostAdminSessionStore
} from "samp-ai";

const sessions = new PostgresHostAdminSessionStore(pool);
const identityPolicy = new AllowlistedHostAdminOidcIdentityPolicy(
  process.env.HOST_ADMIN_ALLOWED_SUBJECTS!.split(",")
);

const login = await OidcHostAdminLoginService.discover(
  {
    issuer: "https://identity.example.com",
    clientId: process.env.OIDC_CLIENT_ID!,
    clientSecret: process.env.OIDC_CLIENT_SECRET!,
    redirectUri: "https://admin.example.com/auth/oidc/callback",
    transactionEncryptionKey: Buffer.from(
      process.env.OIDC_TRANSACTION_KEY_BASE64!,
      "base64"
    ),
    postLoginPath: "/mapping/review"
  },
  sessions,
  identityPolicy
);

// GET /auth/oidc/start:
const started = await login.startLogin();
// Redirect browser ke started.authorizationUrl dan pasang started.transactionCookie.

// GET /auth/oidc/callback:
const completed = await login.completeLogin(
  new URL(request.url!, "https://admin.example.com"),
  oidcTransactionCookieValue
);
// Pasang setiap item completed.setCookieHeaders sebagai Set-Cookie terpisah,
// lalu redirect ke completed.redirectPath.
~~~

Gunakan transaction-encryption key acak 32-byte dari secret manager. Contoh lookup environment di atas hanya ilustrasi; jangan commit credential atau key asli.

## Integrasi HTTP gateway

Berikan login service yang sudah dikonfigurasi kepada host-admin gateway yang ada; server HTTP kedua tidak diperlukan:

~~~ts
const gateway = new HttpMappingHostAdminGateway(
  hostAdmin,
  hostAdminSessionAuthenticator,
  { oidcLogin: login }
);
await gateway.listen(8788);
~~~

Ini memasang `GET /auth/oidc/start`, path callback dari `redirectUri` persis milik service, `GET /auth/session`, serta endpoint `POST /auth/logout` dan `POST /auth/logout-all`. Gateway memasang transaction cookie saat redirect awal, memvalidasi callback terhadap origin/path yang dikonfigurasi (bukan header `Host` request), menerapkan setiap cookie session/CSRF/penghapusan transaction secara terpisah, lalu redirect ke `postLoginPath` same-origin yang dikonfigurasi. Parameter callback berulang dan transaction cookie duplikat ditolak. Jangan tambahkan query parameter `returnTo` yang dikendalikan pengguna.

`GET /auth/session` menyediakan respons bootstrap browser minimal yang hanya berisi subject terautentikasi. Session authenticator tetap bertanggung jawab memvalidasi session yang diterbitkan pada request API mapping berikutnya dan menegakkan Origin/CSRF untuk mutasi. Logout lokal memerlukan cookie session yang sama, Origin yang diizinkan, dan CSRF header; store mencabut session berdasarkan SHA-256 token digest serta menulis audit revocation secara atomik sebelum kedua cookie browser dihapus. Ini mengakhiri browser session samp-ai, bukan SSO pengguna yang terpisah pada identity provider. `POST /auth/logout-all` menjadi tindakan keluar dari semua perangkat: endpoint ini mencabut seluruh session PostgreSQL aktif milik subject terautentikasi dan memakai subject yang sama untuk atribusi audit.

## Otorisasi identitas

Helper default `AllowlistedHostAdminOidcIdentityPolicy` hanya mengizinkan nilai OIDC `sub` yang terdaftar secara persis oleh host. Organisasi yang menggunakan group/role claims dapat mengimplementasikan `HostAdminOidcIdentityPolicy` dan memeriksa claims yang dikembalikan oleh ID token yang berhasil divalidasi. Petakan identitas yang diizinkan ke subject lokal yang stabil. Jangan mengandalkan email saja sebagai identitas permanen.

Policy wajib disediakan. Jika akun ditolak, host-admin session tidak diterbitkan. Permission aplikasi seperti `mapping.approve` dan `mapping.objects.manage` tetap diperiksa oleh layanan otorisasi yang sudah ada setelah login.

## Cookie dan deployment

- OIDC transaction cookie: `HttpOnly; Secure; SameSite=Lax; Path=/` agar terkirim pada callback GET tingkat atas dari identity provider.
- Session cookie: `HttpOnly; Secure; SameSite=Strict; Path=/`.
- CSRF cookie dapat dibaca browser, tetapi tetap Secure dan SameSite=Strict; browser menyalinnya ke header `x-samp-ai-csrf`. Jangan gunakan CSRF token sebagai credential session.
- Gunakan issuer HTTPS, callback, dan konfigurasi post-login yang tepat di produksi. HTTP loopback hanya diterima untuk pengembangan lokal.
- Daftarkan callback URI yang persis di provider, lindungi client secret dan transaction-encryption key, serta terapkan rate limit login start/callback di host proxy.
- Host wajib memasang Set-Cookie headers hasil proses dan melakukan redirect akhir. Service ini tidak membuka HTTP listener atau menyajikan halaman login.

## Batasan

Host-admin gateway yang ada dapat memasang route awal login, callback, dan logout session lokal ketika opsi `oidcLogin` diberikan. Komponen ini belum mengimplementasikan dashboard reviewer, provisioning akun, sinkronisasi group, kebijakan MFA provider, pengelolaan user khusus provider, logout/akhiri sesi SSO pada identity provider, atau rate limit. Host menyediakan identity policy, konfigurasi aman, session authenticator, dan integrasi siklus hidup akun. Gunakan MFA serta conditional-access milik identity provider.
