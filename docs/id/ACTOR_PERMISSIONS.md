# Permission Actor Berscope PostgreSQL

> **Bahasa:** [Indonesia](ACTOR_PERMISSIONS.md) | [English](../ACTOR_PERMISSIONS.md) · [Indeks dokumentasi](INDEX.md)

## Cakupan

Modul ini menghubungkan principal actor yang sudah diautentikasi host dengan permission untuk server tertentu dan, secara opsional, satu project:

- `PostgresActorPermissionResolver` mengimplementasikan `ActorPermissionResolver` dan hanya mengambil grant aktif untuk actor/server tersebut.
- `listProjectScopes(actorId, requiredPermissions, limit)` hanya mengembalikan scope project persis yang memiliki seluruh permission aktif yang diminta; grant server-wide tidak diperluas menjadi project yang ditebak.
- Grant tingkat server (`project_id IS NULL`) berlaku untuk project pada server itu. Grant khusus project hanya berlaku untuk project yang sama persis.
- `PostgresApprovalReviewerResolver` mengadaptasi kontrak principal tepercaya yang dipakai authority Ed25519 dan service reviewer.
- `PostgresActorPermissionGrantStore` menyimpan grant/revocation dan menulis audit event yang sesuai dalam transaksi yang sama.
- `TrustedActorPermissionAdministrationService` mewajibkan authorizer administrasi dari host sebelum mengubah grant dan melarang self-grant.

Modul ini tidak menyimpan atau mempercayai password, access token, browser session, maupun permission dari model. Host tetap harus mengautentikasi pengguna dan membuat `TrustedRequestPrincipal`; modul ini hanya mengambil data authorization.

## Migration

Terapkan `migrations/0006_scoped_actor_permissions.sql` setelah migration 0001–0005. Migration ini membuat:

- `samp_ai_actor_permission_grants`: grant permission aktif/dicabut, scope server/project, pemberi grant, alasan, dan timestamp.
- `samp_ai_actor_permission_events`: satu event immutable `granted` dan opsional `revoked` untuk setiap grant.

Partial unique index mengizinkan hanya satu grant aktif bagi kombinasi actor, server, project opsional, dan permission. Revocation tidak menghapus riwayat; grant ulang membuat grant ID baru.

## Wiring

~~~ts
import {
  PostgresActorPermissionGrantStore,
  PostgresActorPermissionResolver,
  PostgresApprovalReviewerResolver,
  TrustedActorPermissionAdministrationService
} from "samp-ai";

const actors = new PostgresActorPermissionResolver(pool);
const reviewers = new PostgresApprovalReviewerResolver(actors);
const grants = new PostgresActorPermissionGrantStore(pool);

// Authorizer host harus mengautentikasi dan mengotorisasi administrator permission secara independen.
const permissionAdmin = new TrustedActorPermissionAdministrationService(
  grants,
  trustedPermissionAdminAuthorizer
);

// Hubungkan actors ke ExecutionContextFactory dan reviewers ke approval services.
const actor = await actors.resolve(principal.subject, serverInstanceId, projectId);
~~~

Host authorizer sengaja diinjeksi. Jangan membuat permission management sebagai route publik sebelum autentikasi host, perlindungan session, CSRF untuk cookie session, rate limiting, dan alur administrator yang diaudit tersedia.

## Wiring discovery project host-admin

Teruskan `PostgresMappingHostAdminScopeDiscovery` ke `TrustedMappingHostAdminService` untuk mengaktifkan pemilih project dashboard:

~~~ts
const scopeDiscovery = new PostgresMappingHostAdminScopeDiscovery(actors);
const hostAdmin = new TrustedMappingHostAdminService({
  approvalReview,
  approvalAuthority,
  approvalDecisions,
  inventory,
  scopeDiscovery
});
~~~

Adapter hanya memakai grant project aktif milik principal terautentikasi dan mensyaratkan kedua permission `mapping.approve` serta `mapping.objects.manage`. Grant server-level tetap dapat digunakan lewat input manual server/project karena permission store ini bukan direktori project.

## Bootstrap dan privilege database

Administrator permission pertama harus dibuat melalui deployment process tepercaya atau operator dengan akses terbatas. Jangan menyediakan endpoint self-service yang memberikan `mapping.permissions.manage`.

Untuk ketahanan perubahan, runtime role aplikasi sebaiknya memiliki SELECT pada grant table dan hanya privilege INSERT/UPDATE/SELECT yang diperlukan untuk administrasi grant. Pada event table, beri INSERT/SELECT tanpa UPDATE/DELETE/TRUNCATE. Simpan credential schema-owner di luar runtime aplikasi.

## Batasan

- Modul ini bukan identity provider, implementasi OIDC, session manager, atau direktori pengguna.
- Modul tidak mempercayai actor ID, daftar role, atau permission array dari output AI, payload adapter, atau request body browser.
- Resolver mengembalikan permission kosong ketika tidak ada grant aktif. Discovery project memvalidasi daftar permission wajib yang dibatasi dan mengembalikan maksimal 200 scope project persis.
- Fitur ini tidak mengubah jaminan terpisah dari approval receipt, audit keputusan, atau operation ledger game-side.
