# SAMP.AI

> **Bahasa:** [Indonesia](README.md) | [English](../../README.md) · [Indeks dokumentasi](INDEX.md) · [Pilihan bahasa](LANGUAGES.md)

SAMP.AI adalah proyek open-source untuk membantu pengembangan server SA-MP dan open.mp melalui AI. Fokus awalnya adalah mapping, preview objek, koordinat, TextDraw, dan workflow server yang dapat diperluas melalui adapter dan skill.

**Status: early core scaffold.** Repository memiliki TypeScript core, schema protokol, adapter registry, task queue (in-memory atau optional file persistence lokal), Mock Game Adapter, Pawn reference filterscript, serta orkestrasi preview editor dan approval.

Proyek ini belum menjadi aplikasi AI lengkap yang siap dijalankan. Backend host, dashboard admin, autentikasi actor produksi, dan layanan approval manusia tepercaya belum tersedia. Implementasi PostgreSQL menyediakan registry adapter bersama, penyimpanan credential berbasis digest, mapping draft revision immutable, approval request/decision, receipt eksternal, audit event, riwayat percakapan, serta budget token/biaya provider. Snapshot file lokal tetap tersedia untuk satu proses core. Pawn filterscript masih perlu diuji pada server target.

## Komponen saat ini

- **TypeScript core:** tool registry, schema validation, agent runner, permission/autonomy gate, dan abstraksi provider.
- **Adapter gateway:** registrasi, heartbeat, task polling, lease, dan result validation.
- **Mock Game Adapter:** simulasi player state, preview, editor, mapping object, anchor, dan marker.
- **Pawn reference adapter:** membaca player state, membuat global object terbatas, private preview, dan native editor.
- **Preview orchestration:** polling bounded, draft revision setelah edit selesai, approval terpisah sebelum apply.
- **GitHub Actions:** TypeScript validation, build Pawn untuk dua target, workflow artifacts, serta GitHub Release berbasis tag.

## Panduan utama

- [Instalasi](INSTALLATION.md)
- [Pawn Adapter](PAWN_ADAPTER.md)
- [Build dan GitHub Release](RELEASING.md)
- [Preview Editor](MAPPING_PREVIEW_EDITOR.md)
- [Penyimpanan Task Queue](TASK_QUEUE_STORAGE.md)
- [PostgreSQL Task Queue](POSTGRESQL_TASK_QUEUE.md)
- [Registry adapter dan credential PostgreSQL](POSTGRESQL_ADAPTER_RUNTIME_STATE.md)
- [Mapping revision, approval, dan audit PostgreSQL](POSTGRESQL_MAPPING_STORAGE.md)
- [Penyimpanan percakapan PostgreSQL](POSTGRESQL_CONVERSATIONS.md)
- [Anggaran token dan biaya provider](PROVIDER_USAGE_BUDGETS.md)
- [Administrasi budget provider dan audit](PROVIDER_USAGE_BUDGET_ADMIN.md)
- [Durable Worker Operation Ledger](WORKER_OPERATION_LEDGER.md)
- [Penyimpanan Registry Adapter dan Credential](ADAPTER_STATE_STORAGE.md)
- [Roadmap](ROADMAP.md)
- [Project Context](PROJECT_CONTEXT.md)

Core tidak bergantung pada Pawn. Adapter mengiklankan capability yang tersedia; core hanya mengirim action yang tervalidasi, didukung, dan diizinkan.

Model output adalah input tidak tepercaya. Validasi schema, model ID, koordinat, capability, permission actor, dan approval untuk revisi yang tepat sebelum mutasi server. Preview edit bukan persetujuan publikasi.

Lihat [indeks dokumentasi Indonesia](INDEX.md) dan [English index](../INDEX.md).
