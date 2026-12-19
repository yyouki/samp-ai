# Otoritas Approval Mapping Tepercaya dengan Ed25519

> **Bahasa:** [Indonesia](APPROVAL_AUTHORITY.md) | [English](../APPROVAL_AUTHORITY.md) · [Indeks dokumentasi](INDEX.md)

## Cakupan

`Ed25519ApprovalAuthority` adalah komponen host untuk menerbitkan dan memverifikasi approval receipt berumur pendek bagi mapping revision immutable. Komponen ini mengimplementasikan interface `ApprovalVerifier` dan dapat memakai `PostgresMappingApprovalStore` melalui port storage kecil.

Komponen ini bukan sistem login, dashboard reviewer, atau HTTP API publik. Host harus memberikan `TrustedRequestPrincipal` yang dibuat middleware autentikasi dan reviewer resolver yang terhubung ke database identitas serta permission milik host.

## Alur approval

1. Request mapping dibuat untuk revision immutable, tool, hash konten, server, dan project tertentu.
2. Host mengautentikasi reviewer manusia dan mengambil permission untuk scope server/project tersebut.
3. Authority mewajibkan permission `mapping.approve` dan menolak self-approval ketika reviewer juga merupakan pemohon.
4. Authority menandatangani payload kanonis berversi dengan Ed25519. Receipt mengikat approval request ID, revision ID, tool ID, draft hash, reviewer, server, project, key ID, waktu penerbitan, dan kedaluwarsa.
5. Receipt yang sama disimpan melalui `recordApprovalReceipt`. Status storage harus berubah menjadi `approved`.
6. Sebelum eksekusi, `verify` memeriksa signature, masa berlaku, status kunci, keputusan approved yang tersimpan, pemisahan pemohon/reviewer, dan scope revision target.

Mapping orchestrator meneruskan revision ID tersimpan ke `PermissionEngine`, sehingga receipt untuk revision lain tidak dapat mengotorisasi operasi tersebut.

## Pengelolaan kunci

Signing key provider memasok private key Ed25519 aktif. Private key harus tetap berada di secret manager terlindungi atau memori proses host yang terlindungi; modul ini tidak menyimpannya ke PostgreSQL maupun source control.

Verification-key resolver memetakan key ID ke public key Ed25519 dan status revokasi. Pertahankan public key lama selama receipt yang menggunakannya masih berlaku. Revokasi membuat semua receipt yang ditandatangani kunci tersebut gagal diverifikasi. Rotasi dilakukan dengan mengganti key ID aktif sambil mempertahankan public key tepercaya untuk key ID lama yang belum dicabut.

Saat penerbitan, authority memeriksa bahwa private key aktif cocok dengan public key terkonfigurasi untuk key ID yang sama. Masa berlaku receipt dibatasi (default lima menit; maksimum penerimaan default lima belas menit), dengan toleransi kecil untuk perbedaan jam.

## Wiring

Host menyediakan empat dependency: `ApprovalAuthorityStore`, `ApprovalReviewerResolver`, `ApprovalSigningKeyProvider`, dan `ApprovalVerificationKeyResolver`. `PostgresMappingApprovalStore` menyediakan method storage. Resolver harus menggunakan principal terautentikasi, bukan actor ID atau klaim permission yang berasal dari model, adapter, maupun request body browser.

Host tetap bertanggung jawab atas keamanan login/session, pendaftaran reviewer, administrasi permission, penyimpanan kunci, monitoring operasional, dan UI approval. Jangan membuka route approval publik sebelum kontrol tersebut tersedia.

## Batasan

- Modul ini menandatangani dan memverifikasi receipt mapping; modul ini tidak menyediakan identity provider produksi atau UI reviewer.
- Authority mencegah self-approval dan mewajibkan `mapping.approve`. Organisasi dapat menerapkan aturan pemisahan tugas yang lebih ketat melalui reviewer resolver.
- Revokasi berlaku ketika verification-key resolver melaporkan kunci sebagai revoked. Sebarkan perubahan revokasi ke semua instance host secepatnya.
- Penulisan database yang sukses tidak membuat efek game-side exactly-once. Tetap gunakan operation ledger dan rekonsiliasi manual untuk hasil native yang tidak pasti.
