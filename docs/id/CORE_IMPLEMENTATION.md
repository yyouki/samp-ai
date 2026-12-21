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

Task queue dapat memakai `FileAdapterTaskQueuePersistence` untuk snapshot atomik pada satu proses lokal; mode default tetap in-memory. Adapter registry, mock world, dan sebagian approval integration masih memerlukan wiring host. Penyimpanan percakapan PostgreSQL opsional tersedia melalui PostgresAgentConversationStore dengan scope server/actor/project/session, append transaksional, retensi terbatas, dan penghapusan scope tepat. Belum ada transactional database multi-instance, production audit sink, signed approval service, atau runnable backend host lengkap. Lihat [Task Queue Storage](TASK_QUEUE_STORAGE.md). Lihat [Installation](INSTALLATION.md).


Lihat [Penyimpanan Percakapan PostgreSQL](POSTGRESQL_CONVERSATIONS.md). Host harus menserialisasi seluruh agent turn untuk scope yang sama.


Budget provider opsional tersedia melalui `PostgresProviderUsageBudgetStore`. Reservasi token/biaya dilakukan sebelum provider dipanggil, usage metadata dinormalisasi setelah respons, dan limit harian/bulanan berscope server/actor/project/provider/model. Lihat [Anggaran Token dan Biaya Provider](PROVIDER_USAGE_BUDGETS.md).


Pengaturan budget kini melalui `TrustedProviderUsageBudgetAdministrationService` dengan permission `provider.budget.manage`. Perubahan policy memiliki snapshot audit immutable yang disimpan dalam transaksi PostgreSQL yang sama. Lihat [Administrasi dan Audit Budget Provider](PROVIDER_USAGE_BUDGET_ADMIN.md).
