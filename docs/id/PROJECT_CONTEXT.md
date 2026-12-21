# Konteks Proyek dan Catatan Handoff

> **Bahasa:** [Indonesia](PROJECT_CONTEXT.md) | [English](../PROJECT_CONTEXT.md) · [Indeks](INDEX.md)

Dokumen ini adalah memori teknis permanen di repository. Baca sebelum mengubah arsitektur agar pengembangan tidak hanya mengandalkan riwayat chat.

## Repository dan file penting

- URL: https://github.com/yyouki/samp-ai
- Branch: main; TypeScript ESM; Node.js 22+.
- src/adapters/adapter-action-registry.ts — action/schema.
- src/adapters/adapter-task-queue.ts — queue lokal sinkron/lease/idempotency.
- src/adapters/postgres-adapter-task-queue.ts — PostgreSQL queue asinkron dan transactional.
- src/adapters/postgres-adapter-operation-ledger.ts — durable intent/result ledger untuk action non-idempotent.
- migrations/0001_adapter_task_queue.sql, 0002_adapter_operation_ledger.sql, 0003_adapter_registry_and_credentials.sql, dan 0004_mapping_revisions_approvals_audit.sql — schema PostgreSQL.
- src/adapters/postgres-adapter-registry.ts — registry adapter async yang dibagikan melalui PostgreSQL.
- src/adapters/postgres-bearer-adapter-authenticator.ts — autentikasi bearer, revokasi, dan rotasi credential berbasis PostgreSQL.
- src/mapping/postgres-mapping-persistence.ts — PostgreSQL store untuk revision, approval/receipt, audit keputusan, dan audit tool.
src/security/approval-authority.ts — issuer/verifier receipt approval Ed25519 tepercaya.
src/security/approval-decision-service.ts — service reject yang memverifikasi principal dan permission reviewer.
src/security/approval-review-query-service.ts — query read-only antrean approval dan riwayat keputusan dengan otorisasi reviewer.
src/security/postgres-actor-permissions.ts — resolver permission actor PostgreSQL, adapter reviewer, dan grant store transaksional.
src/security/actor-permission-admin-service.ts — orkestrasi grant/revocation dengan authorizer host.
migrations/0006_scoped_actor_permissions.sql — storage grant berscope serta event grant/revocation append-only.
src/security/postgres-autonomy-policy.ts — resolver/store policy otonomi PostgreSQL dengan override project dan fallback aman.
src/security/autonomy-policy-admin-service.ts — konfigurasi policy otonomi yang diotorisasi host.
migrations/0007_scoped_autonomy_policies.sql — policy otonomi server/project dan event perubahan append-only.
migrations/0005_mapping_approval_decision_audit.sql — audit immutable untuk keputusan approval serta backfill riwayat lama.
- test/postgres-live-integration.test.ts — integration tests PostgreSQL live dan gateway.
- src/adapters/adapter-runtime-state-persistence.ts — snapshot file lokal untuk registry dan digest credential.
- src/protocol/http-adapter-gateway.ts — endpoint adapter.
- adapters/pawn/samp_ai_adapter.pwn — reference filterscript.
- src/mapping/preview-edit-orchestrator.ts — edit, revision, approval.
- docs/PROJECT_CONTEXT.md — versi English catatan ini.

## Enam action Pawn

1. context.get_player_state.
2. mapping.create_object — CreateObject global, context permintaan 0/0.
3. mapping.preview_player_object.
4. mapping.clear_player_preview.
5. mapping.begin_player_preview_edit.
6. mapping.get_player_preview_edit_result.

Preview/editor state in-memory. Session baru, disconnect, re-preview, atau filterscript unload membuang state lama. Status completed adalah kandidat revisi draft, bukan approval.

## CI dan release

.github/workflows/ci.yml menjalankan TypeScript check/test/build dan Pawn compile untuk target SA-MP/open.mp. scripts/build-pawn.sh mematok versi compiler/include. Tag v* memicu GitHub Release setelah job validasi sukses.

Release berisi dist, source/config Pawn, schema, docs, dua file AMX, build-info, dan checksum. Ini reference bundle, bukan backend/dashboard lengkap.

## Invariant

1. Model output tidak tepercaya; validasi schema, identifier, numeric range, capability, dan jumlah operasi.
2. Adapter authentication adalah identitas mesin, bukan identitas admin.
3. Preview edit tidak otomatis publish.
4. Task player harus terikat pada player_session_id dan preview_id aktif.
5. CreateObject bersifat global.
6. Jangan retry operasi non-idempotent dengan outcome tidak diketahui sebelum memeriksa server.
7. Jangan mengklaim native world removal memiliki exact undo.
8. Jangan jalankan kode Pawn/C++/shell/database yang dibuat model.

## Keterbatasan dan langkah berikutnya

Queue lokal tetap in-memory secara default, dengan opsi snapshot file untuk satu proses. PostgresAdapterTaskQueue menyediakan queue asinkron berbasis transaksi PostgreSQL untuk task dan concurrent worker. PostgresAdapterOperationLedger menyimpan intent dan hasil action non-idempotent serta menolak eksekusi ulang otomatis lintas sesi worker; outcome yang tidak diketahui tetap memerlukan pemeriksaan manual. PostgresAdapterRegistry menyimpan metadata adapter bersama dan menghitung heartbeat menggunakan jam database. PostgresBearerAdapterAuthenticator menyimpan digest SHA-256 saja, serta mendukung revokasi dan rotasi token atomik lintas gateway. PostgresMappingDraftRevisionStore menyimpan revision immutable dengan scope server/project dan content hash kanonis. PostgresMappingApprovalStore menyimpan request dan receipt eksternal. Ed25519ApprovalAuthority menerbitkan/memverifikasi receipt; TrustedMappingApprovalDecisionService memverifikasi reviewer sebelum penolakan. Migration 0005 menyimpan satu audit row immutable untuk setiap keputusan final. Perubahan status dan insert audit dilakukan dalam satu transaksi PostgreSQL; listApprovalDecisions menyediakan riwayat terbatas. PostgresAuditSink tetap menyimpan event lifecycle tool. Semua implementasi menerima pool PostgreSQL melalui interface sehingga core tidak memerlukan driver database sebagai dependency runtime. Snapshot file lokal tetap tersedia untuk satu proses. Autentikasi actor produksi, UI approval manusia, recoverable object inventory, provider token/cost budget, backend host lengkap, dashboard, dan installer masih belum tersedia. Core sudah menyediakan issuer/verifier receipt Ed25519 dan service penolakan tepercaya, tetapi tetap membutuhkan identity provider, reviewer UI, secret manager, serta integrasi host produksi. Core juga menyediakan query read-only untuk antrean dan riwayat approval yang mewajibkan principal dari host serta permission `mapping.approve` pada scope server/project tepat; view tidak menyertakan byte signature tersimpan. `PostgresActorPermissionResolver` mengambil grant aktif tingkat server dan project tepat, sedangkan `PostgresApprovalReviewerResolver` menggunakan sumber permission yang sama untuk layanan reviewer. Perubahan permission memerlukan authorizer host yang diinjeksi dan menyimpan audit event terkait dalam satu transaksi. `PostgresAutonomyPolicyResolver` memilih policy project yang tepat sebelum policy server dan mengembalikan `draft_only` dengan allowlist kosong jika keduanya tidak ada. Perubahan policy dan snapshot audit sebelum/sesudah disimpan dalam satu transaksi.

Live PostgreSQL integration suite untuk queue dan operation ledger telah lulus pada CI PR #7. PR #8 lulus di [CI run #50514003690](https://github.com/yyouki/samp-ai/actions/runs/50514003690), termasuk tes registry dan credential lintas instance pada PostgreSQL 16. PR #9 lulus di [CI run #50517701819](https://github.com/yyouki/samp-ai/actions/runs/50517701819), head `f93d404dd47013a4fab8d6574ab64f70b106e72f`: 112 unit tests, 15 PostgreSQL live tests, typecheck/build/docs links, serta kompilasi Pawn SA-MP/open.mp sukses. Verifikasi ini berlaku untuk head tersebut. Langkah berikutnya adalah integrasi layanan approval dengan identity provider dan reviewer UI produksi, autentikasi actor produksi, conversation store, serta recoverable object inventory dan workflow mapping undo/restore.

File percakapan: src/agent/postgres-conversation-store.ts; migration 0008_postgres_conversations.sql; [dokumentasi Indonesia](POSTGRESQL_CONVERSATIONS.md).

File budget provider: `src/agent/provider-usage-budget.ts`; migration `0009_provider_usage_budgets.sql`; [dokumentasi Indonesia](PROVIDER_USAGE_BUDGETS.md). Pengaturan policy kini melalui `TrustedProviderUsageBudgetAdministrationService` dengan permission `provider.budget.manage`; audit snapshot sebelum/sesudah tersimpan dalam transaksi yang sama. Identity provider dan endpoint HTTP tetap harus dipasok host.

File administration budget: `src/security/provider-usage-budget-admin-service.ts`; migration `0010_provider_usage_budget_policy_audit.sql`; [dokumentasi](PROVIDER_USAGE_BUDGET_ADMIN.md).
