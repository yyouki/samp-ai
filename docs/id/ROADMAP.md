# Roadmap SAMP.AI

> **Bahasa:** [Indonesia](ROADMAP.md) | [English](../ROADMAP.md) · [Indeks](INDEX.md)

Roadmap mengutamakan satu jalur end-to-end yang aman dan dapat diuji.

## Fase 0 — Fondasi

- [x] Ringkasan proyek dan dokumen desain.
- [x] TypeScript/Node.js 22+ untuk core.
- [ ] Lisensi, contribution guide, code of conduct, security reporting.

## Fase 1 — Protokol dan test harness

- [x] Schema protokol, handshake adapter, koordinat.
- [x] Type-check, unit tests, TypeScript build.
- [x] Adapter registry, authenticated HTTP gateway, action registry, in-memory task queue.
- [x] Mock Game Adapter dan kontrak action Pawn.
- [x] CI untuk kompilasi Pawn SA-MP dan open.mp menggunakan toolchain yang dipatok.
- [x] Workflow tag versi untuk GitHub Release setelah semua job validasi sukses.
- [x] File-backed task snapshot atomik dan recovery task lease untuk satu proses core.
- [ ] Transactional database untuk multi-instance, worker-side dedupe, dan conformance test lintas adapter.

## Fase 2 — AI Core

- [x] Agent loop provider-neutral dan OpenAI Responses API provider opsional.
- [x] Tool registry, permission/autonomy gate, approval verifier interface.
- [ ] Provider alternatif untuk menguji portabilitas.
- [x] Penyimpanan percakapan/session PostgreSQL opsional dengan isolasi server/actor/project/session, append transaksional, retensi terbatas, dan penghapusan scope tepat.
- [x] Budget token/biaya provider PostgreSQL berscope provider/model, reservasi sebelum request, pencatatan usage provider, limit harian/bulanan UTC, dan fallback konservatif saat metadata usage tidak tersedia.
- [x] Administrasi budget provider melalui permission actor berscope dan audit snapshot policy append-only dalam transaksi PostgreSQL yang sama.
- [x] Komponen host Ed25519 untuk menerbitkan dan memverifikasi receipt mapping dengan reviewer tepercaya, larangan self-approval, expiry, ikatan revision, dan pemeriksaan revokasi kunci. Identity provider serta UI reviewer produksi tetap menjadi tanggung jawab host.
- [x] Service penolakan tepercaya dan audit keputusan approval PostgreSQL transaksional dengan riwayat terbatas serta backfill migration.
- [x] Service query approval read-only untuk antrean request dan riwayat keputusan dengan scope terikat; identitas reviewer tetap di-resolve host dan query tidak mengekspos byte signature mentah.
- [x] Tambahkan grant/resolver permission actor berscope PostgreSQL, administrasi grant oleh host authorizer, dan audit event grant/revocation append-only dalam transaksi.
- [x] Simpan mode otonomi server/project dan allowlist tool terbatas dengan prioritas override project, fallback aman `draft_only`, serta audit policy transaksional.
- [x] PostgreSQL audit sink untuk lifecycle tool.

## Fase 3 — Adapter Pawn

- [x] Task polling, heartbeat, result submission terautentikasi.
- [x] Player state, global object create terbatas, private preview, native editor, cleanup session.
- [ ] Live test pada server SA-MP dan open.mp.
- [x] PostgreSQL task queue dan worker operation ledger transaksional.
- [x] PostgreSQL adapter registry bersama dengan heartbeat berbasis database clock.
- [x] Credential PostgreSQL dengan penyimpanan digest saja, revokasi, dan rotasi atomik.
- [x] Verifikasi tes live registry/credential pada CI PR #8.
- [x] PostgreSQL storage untuk mapping revision immutable, approval request/decision, receipt eksternal, dan audit event.
- [x] Verifikasi migration 0004 serta live integration test mapping/approval/audit pada CI PR #9 (15/15 tes PostgreSQL live lulus pada run #50517701819).
- [ ] Bounded object queue dan native-world directive.

## Fase 4 — Mapping MVP

- [ ] Katalog object terkurasi beserta sumber/provenance.
- [x] Port katalog model yang dipasok host dan validator draft berbasis katalog; entri model/provenance tetap dikelola host.
- [x] Layout linear/kisi berbasis anchor, offset lokal, rotasi mengikuti heading GTA, spacing, dan grid snapping.
- [x] Validasi model ID via katalog host, koordinat/rotasi, jumlah objek, scope, object ID, dan penempatan duplikat.
- [ ] Object groups dan template yang dapat digunakan ulang.
- [x] Private preview per player dan editor.
- [x] Orkestrasi edit, draft revision, dan approval gate.
- [x] Inventaris PostgreSQL server-created object, snapshot terikat revision, lifecycle event, operation idempotency, dan rekonsiliasi outcome unknown.
- [x] Pawn reference adapter memiliki action mapping.destroy_object / mapping.restore_object dengan pemeriksaan logical/project/runtime ID dan transform, serta hasil unknown yang eksplisit.
- [x] Integrasikan inventory ke approved apply dan buat explicit re-adoption setelah filterscript reload.
- [x] Catat full game-server restart melalui operasi host-authenticated; invalidasi runtime handle lama dan fence operasi pending sebagai outcome_unknown.
- [x] Tambahkan workflow recreation dua orang dengan verifikasi Ed25519 untuk object `missing_after_restart`; simpan bukti reviewer di PostgreSQL dan cegah retry saat hasil restore `outcome_unknown`.
- [x] Tambahkan control-plane service host tepercaya yang netral terhadap framework untuk menggabungkan query/keputusan approval dan operasi inventory server object.
- [x] Tambahkan Node.js host-admin HTTP gateway dengan principal autentikasi manusia yang diinjeksi, allowlist route/body yang ketat, dan kontrak penegakan CSRF yang eksplisit; identity provider produksi, session middleware, implementasi CSRF, rate limit, dan reviewer UI tetap menjadi tanggung jawab host.
- [x] Tambahkan PostgreSQL host-admin session store dengan credential opaque yang di-hash, expiry/idle timeout, audit revocation/rotasi, cookie authenticator, serta pemeriksaan Origin/CSRF.
- [x] Tambahkan OIDC Authorization Code + PKCE login service yang netral terhadap provider, memakai transaction cookie terenkripsi, claims ID token tervalidasi, dan host account policy wajib.
- [ ] Tambahkan contoh deployment provider tertentu, integrasi siklus hidup akun/logout, dan reviewer dashboard produksi; MFA serta account policy tetap dikelola identity provider/host.

## Fase 5–8

- [x] Dashboard reviewer awal untuk antrean approval, riwayat keputusan, scope project, dan inspeksi read-only server object.
- [x] Discovery scope project persis dari grant actor aktif yang memerlukan permission reviewer dan inventory; input manual tetap tersedia untuk grant server-wide.
- [x] Daftar dan transkrip percakapan read-only milik actor terautentikasi, dengan pemeriksaan ulang permission reviewer/inventory pada setiap request.
- [x] Tambahkan preview isometrik hanya-baca untuk revision mapping immutable dan perbandingan parent revision.
- [x] Tambahkan grup scene multi-object berdasarkan draft ID, pemilihan revision terbaru per object, dan perbandingan parent per object.
- [x] Definisikan kontrak TextDraw screen-space netral-provider pada canvas referensi 640x480 dan pisahkan dari koordinat world.
- [x] Validasi batas desain, warning overlap, dan jumlah elemen terbatas di core.
- [x] Preview browser pada canvas 640x480 dengan penilaian risiko aspect ratio viewport target.
- [x] Tambahkan preview visual TextDraw read-only di browser, inspeksi elemen, dan warning overlap.
- [x] Tambahkan editor elemen TextDraw lokal untuk geometri/style, validasi real-time, tambah/hapus elemen, dan ekspor JSON.
- [x] Tambahkan seleksi canvas langsung, drag untuk memindahkan, resize delapan handle, dan keyboard nudge pada bidang desain 640x480.
- [x] Tambahkan timeline undo/redo lokal terbatas untuk geometri, edit teks/style, serta tambah/hapus elemen.
- [x] Tambahkan penyimpanan revision layout PostgreSQL immutable dengan hash canonical, idempotency, pemeriksaan parent chain, serta restore sebagai revision baru.
- [x] Tambahkan route host-admin TextDraw terautentikasi untuk save/load/riwayat dengan otorisasi `textdraw.manage` pada scope persis, write dengan CSRF, identitas creator dari principal, dan konflik parent stale yang eksplisit.
- [x] Hubungkan editor TextDraw browser ke save/load/riwayat host-admin, perbandingan revision, restore sebagai revision baru, dan rebase konflik secara eksplisit.
- [x] Definisikan native compilation plan TypeScript berbasis capability dengan validasi scope/style dan geometry resolver adapter yang diinjeksi; koordinat native tidak ditebak dari rectangle editor.
- [ ] Implementasikan geometry resolver dan operasi TextDraw native khusus runtime untuk setiap adapter, disertai conformance test live atas limit global/player dan perilaku versi client; live apply tetap membutuhkan approval dan audit. Eksplorasi audit terpadu dikerjakan terpisah.
- [ ] TextDraw MVP lengkap (UI editor, native adapter, revisions/approval), project memory, adapter C++/TypeScript/Rust, conformance suite, dan extension manager.

Fitur selesai bila schema/protokol, authorization, capability/fallback, failure tests, dokumentasi pengguna, serta preview/audit mutasi tersedia.

Lihat [Penyimpanan Percakapan PostgreSQL](POSTGRESQL_CONVERSATIONS.md). Host harus menserialisasi seluruh agent turn untuk scope yang sama.

Lihat [Anggaran Token dan Biaya Provider](PROVIDER_USAGE_BUDGETS.md). Harga dan konfigurasi policy harus dikelola melalui otorisasi host yang tepercaya.

Penyimpanan percakapan kini menserialisasi seluruh AgentRunner turn dengan mutex FIFO in-memory atau session advisory lock PostgreSQL lintas worker. Penantian lock mendukung cancellation dan memiliki batas waktu 30 detik.

- [x] Object group deklaratif dan reusable mapping template dengan ekspansi anchor-relative serta validasi katalog host.

- [x] Penyimpanan template mapping PostgreSQL berscope server/project, revision immutable, explicit publish, dan deprecation dengan audit event.
