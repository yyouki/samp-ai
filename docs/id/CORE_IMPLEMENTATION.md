# Implementasi Core

> **Bahasa:** [Indonesia](CORE_IMPLEMENTATION.md) | [English](../CORE_IMPLEMENTATION.md) · [Indeks](INDEX.md)

Core menggunakan TypeScript ESM di Node.js 22+. Ini hanya untuk service layer; adapter server tetap bebas bahasa.

~~~bash
npm install
npm run typecheck
npm test
npm run build
~~~

Source utama: src/core untuk tool registry/executor; src/security untuk execution context/permission; src/protocol untuk gateway; src/adapters untuk registry/queue/Pawn/mock; src/agent untuk agent runner; src/providers untuk model providers; src/extensions untuk skill manager; src/mapping untuk preview orchestration.

Task queue dapat memakai `FileAdapterTaskQueuePersistence` untuk snapshot atomik pada satu proses lokal; mode default tetap in-memory. Adapter registry, conversation/revision store, mock world, dan approval integration masih in-memory/interface. Belum ada transactional database multi-instance, production audit sink, signed approval service, atau runnable backend host lengkap. Lihat [Task Queue Storage](TASK_QUEUE_STORAGE.md). Lihat [Installation](INSTALLATION.md).
