# Query Review Approval Tepercaya

> **Bahasa:** [Indonesia](APPROVAL_REVIEW_QUERIES.md) | [English](../APPROVAL_REVIEW_QUERIES.md) · [Indeks dokumentasi](INDEX.md)

## Cakupan

`TrustedMappingApprovalReviewService` menyediakan akses baca reviewer ke antrean approval mapping dan riwayat keputusan. Service ini ditempatkan di antara middleware request terautentikasi milik host dan PostgreSQL approval store.

Setiap pembacaan memerlukan:

- `TrustedRequestPrincipal` yang dibuat oleh host;
- identitas reviewer yang di-resolve untuk server dan project yang diminta;
- permission `mapping.approve` untuk scope tersebut.

Service memvalidasi semua row terhadap server/project yang diminta dan menolak data duplikat, malformed, atau filter yang tidak diterapkan dengan benar. View request tidak menyertakan signature receipt yang disimpan. Riwayat keputusan menampilkan metadata keputusan dan key ID, bukan byte signature.

## Penggunaan

~~~ts
import {
  PostgresMappingApprovalStore,
  TrustedMappingApprovalReviewService
} from "samp-ai";

const approvals = new PostgresMappingApprovalStore(pool);
const review = new TrustedMappingApprovalReviewService(
  approvals,
  trustedReviewerResolver
);

// principal harus berasal dari middleware autentikasi host.
const snapshot = await review.getSnapshot(
  principal,
  serverInstanceId,
  projectId,
  { limit: 100, status: "pending" }
);
~~~

Filter status request default adalah `pending`. Gunakan `status: "all"` untuk menyertakan request pending, approved, dan rejected. Limit dibatasi 1–500. Riwayat keputusan juga dibatasi dengan limit yang sama.

## Batas keamanan

Jangan menerima actor ID atau daftar permission dari output model, payload adapter, query parameter, atau request body. `principal` harus dibuat middleware autentikasi host dan `ApprovalReviewerResolver` harus mengambil permission dari sumber identitas/authorization tepercaya milik host untuk scope yang diminta.

Ini adalah application service, bukan HTTP route publik atau UI reviewer. Host tetap harus menyediakan login/session aman, CSRF protection untuk browser session berbasis cookie, rate limiting, dan tampilan audit bagi reviewer.

## Batasan

Service menyediakan authorization pembacaan dan validasi scope data, bukan autentikasi pengguna produksi. Service tidak menerbitkan receipt, memutuskan request, atau mempublikasikan perubahan mapping. Gunakan [Otoritas Approval Mapping Ed25519 Tepercaya](APPROVAL_AUTHORITY.md) untuk menerbitkan/memverifikasi approval dan [Keputusan Approval Mapping dan Jejak Audit](APPROVAL_DECISION_AUDIT.md) untuk persistensi keputusan.
