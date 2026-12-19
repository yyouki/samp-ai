# Penyimpanan Mapping Revision, Approval, dan Audit PostgreSQL

> **Bahasa:** [Indonesia](POSTGRESQL_MAPPING_STORAGE.md) | [English](../POSTGRESQL_MAPPING_STORAGE.md) · [Indeks dokumentasi](INDEX.md) · [Pilihan bahasa](LANGUAGES.md)

## Cakupan

Modul PostgreSQL opsional ini mengimplementasikan port mapping dan audit yang sudah ada tanpa mengikat TypeScript core ke driver database tertentu:

- `PostgresMappingDraftRevisionStore` mengimplementasikan `MappingDraftRevisionStore`.
- `PostgresMappingApprovalStore` mengimplementasikan `MappingApprovalRequestPort` serta menyimpan keputusan approval dan receipt dari layanan eksternal.
- `PostgresAuditSink` mengimplementasikan `AuditSink` untuk `ToolExecutor`.

Class menggunakan interface `PostgresPoolLike` yang diinjeksi. Host dapat memakai `pg` atau driver kompatibel lain; core tidak menambah dependency PostgreSQL runtime.

## Urutan migration

Terapkan migration secara berurutan:

1. `migrations/0001_adapter_task_queue.sql`
2. `migrations/0002_adapter_operation_ledger.sql`
3. `migrations/0003_adapter_registry_and_credentials.sql`
4. `migrations/0004_mapping_revisions_approvals_audit.sql`
5. `migrations/0005_mapping_approval_decision_audit.sql`

Migration keempat membuat:

- `samp_ai_mapping_draft_revisions`: konten draft immutable, hash SHA-256 kanonis, ancestry, scope server/project, author, dan idempotency key source request.
- `samp_ai_mapping_approval_requests`: workflow approval pending/approved/rejected, ikatan ke revision immutable, dan data receipt bertanda tangan dari layanan eksternal.
- `samp_ai_audit_events`: event lifecycle tool dengan scope server/project/actor serta detail JSON.
- `samp_ai_mapping_approval_decisions`: satu baris audit immutable untuk setiap request approved/rejected, termasuk reviewer, revision/hash/scope, waktu keputusan, dan metadata receipt/key atau alasan penolakan.

## Wiring

~~~ts
import {
  PostgresMappingDraftRevisionStore,
  PostgresMappingApprovalStore,
  PostgresAuditSink
} from "samp-ai";

const revisions = new PostgresMappingDraftRevisionStore(pool);
const approvals = new PostgresMappingApprovalStore(pool);
const audit = new PostgresAuditSink(pool);

// Kirim revisions dan approvals ke MappingPreviewEditOrchestrator.
// Kirim audit ke ToolExecutor; tool non-read memerlukan audit sink.
~~~

Revision store dan approval store langsung mengimplementasikan port orkestrasi. Audit sink mengimplementasikan kontrak audit fail-closed yang dipakai `ToolExecutor`.

## Mapping draft revision

Setiap revision menyimpan `serverInstanceId` selain `projectId`. Ini mencegah revision digunakan dari scope server lain. Parent revision harus berada di server/project yang sama; database menegakkannya melalui composite foreign key.

Konten disimpan sebagai JSONB dan di-hash menggunakan canonical JSON dengan key object yang diurutkan secara rekursif. Store memeriksa ulang hash saat membaca record. Revision tidak diperbarui di tempat.

Tuple `(serverInstanceId, projectId, sourceRequestId)` bersifat unik. Pengulangan create request dengan konten, author, dan parent yang sama mengembalikan revision awal. Penggunaan ulang key dengan konten atau ancestry berbeda menghasilkan `DRAFT_REVISION_IDEMPOTENCY_CONFLICT`.

Gunakan `getRevision(revisionId)` untuk membaca revision dan `listRevisions(serverInstanceId, projectId, limit)` untuk mengambil riwayat project secara terbatas. Batas maksimum list adalah 500.

## Siklus approval

`requestApproval` memastikan revision yang dituju ada dalam scope server/project yang sama dan draft hash cocok dengan hash immutable yang tersimpan. Request ID unik per server dan hanya idempotent jika seluruh field yang terikat tetap sama.

Store menyediakan:

- `getApprovalRequest(approvalRequestId)` dan `listApprovalRequests(...)`.
- `recordApprovalReceipt(approvalRequestId, receipt)` untuk menyimpan receipt bertanda tangan dari otoritas eksternal setelah memeriksa ikatan tool, draft hash, server, dan project.
- `rejectRequest(approvalRequestId, rejectedBy, reason)` untuk menyimpan penolakan eksplisit.

Transisi status hanya satu arah: `pending` ke `approved` atau `rejected`. Pengulangan keputusan yang sama idempotent; keputusan yang bertentangan ditolak. Migration 0005 mencatat setiap keputusan final ke `samp_ai_mapping_approval_decisions` dalam transaksi database yang sama. Jika insert audit gagal, perubahan status di-rollback. Gunakan `listApprovalDecisions(serverInstanceId, projectId, limit)` untuk membaca riwayat terbatas. Migration juga melakukan backfill keputusan final yang sudah ada ketika upgrade dari migration 0004.

**Store ini tidak membuat atau memverifikasi tanda tangan secara kriptografis.** Gunakan [Otoritas Approval Mapping Ed25519 Tepercaya](APPROVAL_AUTHORITY.md) sebagai komponen issuer/verifier host. Host tetap harus mengautentikasi reviewer manusia, mengambil permission untuk scope server/project, melindungi private key, dan menyediakan alur approval pengguna. Autentikasi adapter bukan persetujuan manusia.

## Audit events

`PostgresAuditSink.write` menambahkan event `tool.denied`, `tool.started`, `tool.succeeded`, dan `tool.failed`. Event berisi actor, tool, server, project opsional, timestamp event, timestamp pencatatan database, dan detail JSON opsional. Detail dibatasi 64 KiB.

Sink hanya menyediakan operasi tulis; tidak ada method update atau delete. Untuk ketahanan perubahan yang lebih kuat, berikan database role aplikasi hak akses tabel minimum:

~~~sql
REVOKE UPDATE, DELETE, TRUNCATE ON samp_ai_audit_events FROM samp_ai_app;
GRANT INSERT, SELECT ON samp_ai_audit_events TO samp_ai_app;
~~~

`ToolExecutor` mewajibkan audit sink sebelum menjalankan tool non-read dan menyimpan event awal sebelum invoke. Jika event sukses terakhir gagal disimpan, tool mungkin sudah menyelesaikan efeknya; periksa status operasi sebelum mencoba ulang. Durabilitas database tidak membuat efek game-side exactly-once.

## Batas keamanan dan keterbatasan

- Jaga credential dan akses jaringan database tetap privat; gunakan database role terbatas dan backup terlindungi.
- Approval receipt harus diterbitkan dan diverifikasi oleh layanan approval manusia tepercaya. Menyimpan receipt tidak otomatis membuatnya valid.
- Store belum menyediakan endpoint HTTP publik untuk pengelolaan revision, keputusan approval, atau pembacaan audit.
- Autentikasi actor aplikasi, UI reviewer, conversation store, recoverable server-object index, undo/restore, dan backend/dashboard lengkap belum tersedia.
- Live PostgreSQL integration test untuk fitur ini ada pada branch PR #9. Verifikasi CI terbaru sebelum menyatakan fitur tervalidasi.

Lihat [Otoritas Approval Mapping Ed25519 Tepercaya](APPROVAL_AUTHORITY.md), [Keputusan Approval Mapping dan Jejak Audit](APPROVAL_DECISION_AUDIT.md), [Mapping Preview Editor](../MAPPING_PREVIEW_EDITOR.md), [Perilaku AI dan Permission](AI_BEHAVIOR.md), dan [PostgreSQL Adapter Runtime State](../POSTGRESQL_ADAPTER_RUNTIME_STATE.md).
