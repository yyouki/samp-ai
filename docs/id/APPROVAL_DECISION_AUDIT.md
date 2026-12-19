# Keputusan Approval Mapping dan Jejak Audit

> **Bahasa:** [Indonesia](APPROVAL_DECISION_AUDIT.md) | [English](../APPROVAL_DECISION_AUDIT.md) · [Indeks dokumentasi](INDEX.md)

## Cakupan

Modul ini melengkapi alur keputusan reviewer untuk mapping approval:

- `TrustedMappingApprovalDecisionService` mengautentikasi reviewer melalui `TrustedRequestPrincipal` dan `ApprovalReviewerResolver` yang disediakan host sebelum menerima penolakan.
- Reviewer wajib memiliki permission `mapping.approve` untuk scope server/project yang tepat.
- Pemohon tidak boleh memutuskan request miliknya sendiri. Pengulangan keputusan identik oleh reviewer yang sama dengan alasan sama bersifat idempotent; keputusan yang bertentangan tidak dapat mengganti keputusan final.
- `PostgresMappingApprovalStore` menulis audit keputusan approved/rejected dalam transaksi yang sama dengan perubahan status approval.
- `listApprovalDecisions` menyediakan riwayat keputusan terbatas berdasarkan server/project.

Penerbitan approval tetap dilakukan oleh [Otoritas Approval Mapping Ed25519 Tepercaya](APPROVAL_AUTHORITY.md). Komponen tersebut menandatangani identitas reviewer, approval request, revision immutable, tool, draft hash, scope server/project, key ID, dan batas waktu.

## Jaminan transaksi

Untuk approval atau rejection baru, PostgreSQL mengunci approval request, mengubah status final, lalu memasukkan satu baris ke `samp_ai_mapping_approval_decisions` sebelum commit.

Jika insert audit keputusan gagal, transaksi di-rollback dan request tetap pending. Unique constraint pada `approval_request_id` mencegah catatan keputusan ganda. Pengulangan keputusan identik mengembalikan hasil sebelumnya tanpa menambah baris baru.

Migration `0005_mapping_approval_decision_audit.sql` juga melakukan backfill terhadap request approved/rejected yang sudah ada saat upgrade dari migration 0004.

## Menghubungkan alur rejection tepercaya

Host membuat service dengan PostgreSQL store dan reviewer resolver tepercaya yang sama dengan otoritas approval Ed25519:

~~~ts
import {
  PostgresMappingApprovalStore,
  TrustedMappingApprovalDecisionService
} from "samp-ai";

const approvals = new PostgresMappingApprovalStore(pool);
const decisionService = new TrustedMappingApprovalDecisionService(
  approvals,
  trustedReviewerResolver
);

// principal harus berasal dari middleware autentikasi host, bukan payload model atau adapter.
await decisionService.reject(principal, approvalRequestId, "Perlu preview revisi.");
~~~

Jangan membuka method ini melalui route publik sebelum host memiliki login/session yang aman, authorization, perlindungan CSRF bila memakai cookie browser, rate limiting, dan visibilitas audit reviewer.

## Membaca riwayat keputusan

Gunakan `listApprovalDecisions(serverInstanceId, projectId, limit)`. Batas limit adalah 1–500. Setiap record memuat keputusan, reviewer, revision/hash/scope yang tepat, timestamp keputusan, serta metadata receipt/key untuk approval atau alasan penolakan.

Untuk ketahanan terhadap perubahan, berikan database role aplikasi hanya privilege INSERT/SELECT pada `samp_ai_mapping_approval_decisions`; cabut UPDATE, DELETE, dan TRUNCATE. Lindungi credential pemilik database dan backup secara terpisah.

## Batasan

- Core menyediakan batas trusted principal dan interface reviewer resolver; core tidak mengimplementasikan identity provider produksi, session store, atau UI reviewer.
- Transaksi storage menjamin konsistensi keputusan/audit, bukan game-side exactly-once execution.
- Host tetap bertanggung jawab melindungi private key Ed25519 dan menyebarkan revokasi key dengan cepat.
