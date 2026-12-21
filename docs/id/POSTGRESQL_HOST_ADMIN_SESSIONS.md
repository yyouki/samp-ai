# Session Host-Admin PostgreSQL

> **Bahasa:** [Indonesia](POSTGRESQL_HOST_ADMIN_SESSIONS.md) | [English](../POSTGRESQL_HOST_ADMIN_SESSIONS.md) · [Indeks dokumentasi](INDEX.md)

## Tujuan

Modul ini menyediakan browser session tahan restart untuk host administration gateway. Modul ini tidak membuat login, password, OIDC, atau identity provider. Host wajib mengautentikasi pengguna terlebih dahulu melalui identity provider tepercaya, lalu memanggil `PostgresHostAdminSessionStore.issueSession(subject)`.

Credential session dan CSRF berupa token opaque acak 256-bit. PostgreSQL hanya menyimpan SHA-256 digest. Nilai plaintext dikembalikan sekali kepada host untuk membuat cookie browser dan menyediakan CSRF token ke application shell yang sudah terautentikasi.

## Integrasi

~~~ts
import {
  PostgresHostAdminSessionStore,
  PostgresHostAdminSessionAuthenticator,
  HttpMappingHostAdminGateway,
  buildHostAdminSessionCookie
} from "samp-ai";

const sessions = new PostgresHostAdminSessionStore(pool);
const authenticator = new PostgresHostAdminSessionAuthenticator(sessions, {
  allowedOrigins: ["https://admin.example.com"],
  idleTimeoutMs: 30 * 60 * 1000
});
const gateway = new HttpMappingHostAdminGateway(hostAdminService, authenticator);

await gateway.listen(8788);

// Panggil hanya setelah identity provider eksternal memvalidasi pengguna.
const issued = await sessions.issueSession(verifiedIdentity.subject);
const setCookie = buildHostAdminSessionCookie(issued.sessionToken, 8 * 60 * 60);
~~~

Pasang cookie yang dihasilkan pada response HTTPS host. Helper menetapkan `__Host-`, `Path=/`, `HttpOnly`, `Secure`, dan `SameSite=Strict`. Jangan kembalikan session token lewat JSON, HTML, browser storage, URL, atau log. Kirim CSRF token secara terpisah ke application shell yang sudah terautentikasi dan simpan di memori; kirim sebagai `x-samp-ai-csrf` pada setiap request mutasi.

## Masa berlaku dan revocation

- TTL absolut default delapan jam dan dibatasi 5 menit–24 jam.
- Idle timeout default 30 menit dan dibatasi 1 menit–24 jam. Setiap autentikasi sukses memperbarui `last_seen_at` memakai database clock.
- `rotateSession` mengunci dan mencabut session lama, lalu membuat penggantinya serta kedua audit event dalam satu transaksi PostgreSQL.
- `revokeSession` mencabut satu session berdasarkan UUID internal. `revokeSessionByToken` melakukan hash pada token browser opaque, mencocokkan subject pemilik dan status aktif, lalu mencabutnya tanpa mengekspos session ID kepada browser. `revokeAllSessionsForSubject` mencabut seluruh session aktif untuk satu identitas, misalnya setelah akun dinonaktifkan atau terjadi insiden keamanan. OIDC gateway opsional menyediakan fitur ini melalui `POST /auth/logout-all` dan selalu mengambil subject dari principal request yang telah terautentikasi.
- Event issue, rotasi, dan revocation tersimpan dalam transaksi yang sama dengan perubahan session.

Migration `0015_host_admin_sessions.sql` membuat tabel session dan append-only audit event. Jalankan migrasi berurutan setelah `0014_mapping_server_object_recreation_approvals.sql`.

## Batas browser dan CSRF

Request mutasi memerlukan seluruh kondisi berikut:

1. Cookie session aktif dan valid.
2. Nilai `Origin` sama persis dengan allowlist.
3. Nilai `Sec-Fetch-Site` bukan `cross-site`, bila browser mengirim header tersebut.
4. CSRF token `x-samp-ai-csrf` valid dan cocok dengan digest session, dengan perbandingan constant-time.

Request GET yang hanya membaca data memerlukan session valid tetapi tidak memerlukan CSRF header. Authenticator menolak cookie session duplikat dan tidak menerima bearer token pada Authorization. Credential adapter tetap khusus mesin.

Gunakan origin HTTPS yang tepat di produksi. Origin HTTP hanya diterima untuk loopback saat pengembangan lokal. Pertahankan gateway di loopback/jaringan privat dan terminasi TLS jarak jauh pada reverse proxy tepercaya.

## Tanggung jawab identity provider eksternal

Host tetap bertanggung jawab mengautentikasi pengguna dan memetakan subject identity provider ke actor aplikasi. Panggil `issueSession` hanya setelah login/MFA/pemeriksaan identity provider berhasil. Cabut session saat identity provider melaporkan akun dinonaktifkan, logout-all, atau insiden keamanan. Subject harus stabil, unik dalam namespace identity provider, dan tidak pernah disalin dari JSON request.

Modul session store ini sendiri tidak menyediakan HTTP login/logout route, MFA, provisioning akun, penyimpanan password, jadwal cleanup session, rate limiting, atau browser UI. Host-admin gateway dapat memasang route OIDC dan logout lokal opsional; logout SSO pada identity provider tetap menjadi tanggung jawab host. Atur retensi dan backup yang sesuai untuk tabel audit session. Ini adalah session store dan authenticator, bukan platform identitas produksi yang lengkap.
