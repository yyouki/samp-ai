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
- migrations/0001_adapter_task_queue.sql dan 0002_adapter_operation_ledger.sql — schema PostgreSQL.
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

Queue lokal tetap in-memory secara default, dengan opsi snapshot file untuk satu proses. PostgresAdapterTaskQueue menyediakan queue asinkron berbasis transaksi PostgreSQL untuk task dan concurrent worker. PostgresAdapterOperationLedger menyimpan intent dan hasil action non-idempotent serta menolak eksekusi ulang otomatis lintas sesi worker; outcome yang tidak diketahui tetap memerlukan pemeriksaan manual. Metadata registry adapter dan digest bearer credential masih memakai file lokal opsional; hasil pemulihan adapter ditandai stale dan wajib handshake ulang. Database registry/credential, revision/approval/audit storage, backend host lengkap, dashboard, signed approval service, dan installer masih belum tersedia.

Live PostgreSQL integration suite sudah ditambahkan ke CI menggunakan PostgreSQL 16 dan migration yang sama dengan deployment. Setelah hasil CI diverifikasi, langkah berikutnya adalah memindahkan registry/credential/revision/approval/audit ke storage transaksional, lalu melanjutkan backend host/admin UI dan mapping catalog, batch, revision, undo/restore.
