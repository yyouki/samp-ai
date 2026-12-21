# Inventaris dan Lifecycle Server Object PostgreSQL

> Bahasa: Indonesia | English (../POSTGRESQL_SERVER_OBJECT_INVENTORY.md) · Indeks dokumentasi (INDEX.md)

## Cakupan

`PostgresMappingServerObjectInventoryStore` menyimpan lifecycle **mapping object yang dibuat oleh server**. Setiap entri dibatasi oleh scope server/project/object ID, terhubung ke mapping draft revision immutable, dan menyimpan snapshot model/transform dengan hash integrity.

Migration: `0012_mapping_server_object_inventory.sql`.

Store ini tetap independen dari adapter. Jika diberikan melalui `MappingPreviewEditOrchestratorOptions.serverObjectInventory`, `enqueueApprovedApplyAndTrack` menghubungkan eksekusi `mapping.create_object` yang sudah disetujui ke lifecycle inventaris: menyimpan `create_pending` sebelum enqueue, mencatat `active` hanya setelah hasil terminal sukses yang cocok, dan mencatat `outcome_unknown` ketika dispatch atau konfirmasi tidak pasti. API lama `enqueueApprovedApply` tetap hanya mengantrekan task.

## Lifecycle

Store mendukung transisi berikut:

```text
create_pending -> active -> destroy_pending -> destroyed
                                      destroyed -> restore_pending -> active
pending operation -> outcome_unknown -> explicit reconciliation
create_pending -> not_created
```

- `requestCreate` mencatat intent dan snapshot sumber immutable **sebelum** request create dikirim ke adapter.
- `recordCreated` mencatat runtime object ID hanya setelah adapter mengonfirmasi objek berhasil dibuat.
- `recordCreateNotApplied` mencatat hasil bahwa objek dipastikan tidak dibuat.
- `requestDestroy` mencatat intent penghancuran sambil mempertahankan runtime ID terakhir yang diketahui.
- `recordDestroyed` menghapus runtime ID hanya setelah adapter mengonfirmasi penghancuran.
- `requestRestore` menandai objek destroyed yang menunggu pembuatan ulang dari snapshot.
- `recordRestored` mencatat runtime ID baru dan menaikkan generation objek.
- `markOutcomeUnknown` mempertahankan runtime ID terakhir dan menyimpan jenis operasi pending yang hasilnya tidak diketahui.
- `reconcileUnknown` membutuhkan keputusan operator yang eksplisit beserta alasan. Status tujuan yang diizinkan tergantung operasi yang menjadi tidak pasti.

Transisi yang tidak valid ditolak. Worker yang gagal atau timeout tidak boleh dianggap otomatis berhasil membuat/menghapus/memulihkan objek. Status tetap `outcome_unknown` sampai host tepercaya memeriksa runtime dan melakukan rekonsiliasi eksplisit.

## Revision, integrity, dan idempotency

Snapshot awal objek harus sama dengan konten mapping revision pada scope server/project yang tepat serta canonical SHA-256 hash-nya. Snapshot yang disimpan memiliki hash tersendiri dan diverifikasi setiap kali dibaca.

Setiap mutasi lifecycle memakai operation ID unik dalam satu server; menyimpan payload hash, actor, alasan, status sebelum/sesudah, revision, snapshot transform, runtime ID, dan generation; serta memperbarui row inventaris dan menambahkan event dalam satu transaksi PostgreSQL. Replay operation ID/payload yang sama tidak menjalankan transisi kedua kali. Pemakaian ulang operation ID dengan data berbeda ditolak.

Tabel event bersifat append-only berdasarkan kebijakan aplikasi. Batasi role database aplikasi ke INSERT/SELECT untuk event serta privilege minimum read/write untuk current state.

## Otorisasi host dan integrasi

Gunakan `TrustedMappingServerObjectInventoryService` untuk operasi yang diekspos ke host. Service mengambil actor dari principal hasil autentikasi host dan mewajibkan permission `mapping.objects.manage` untuk scope server/project yang tepat.

```ts
import {
  PostgresActorPermissionResolver,
  PostgresMappingServerObjectInventoryStore,
  ScopedMappingServerObjectInventoryAuthorizer,
  TrustedMappingServerObjectInventoryService
} from "samp-ai";

const store = new PostgresMappingServerObjectInventoryStore(pool);
const authorizer = new ScopedMappingServerObjectInventoryAuthorizer(
  new PostgresActorPermissionResolver(pool)
);
const inventory = new TrustedMappingServerObjectInventoryService(store, authorizer);

// Simpan intent sebelum dispatch operasi create ke adapter.
await inventory.requestCreate(principal, {
  serverInstanceId: "roleplay-server",
  projectId: "hospital",
  objectId: "hospital-wall-01",
  operationId: "hospital-wall-create-request-01",
  reason: "Record approved server-object creation intent.",
  revisionId,
  snapshot: {
    objectId: "hospital-wall-01",
    modelId: 19377,
    position: { x: 101, y: 202, z: 5 },
    rotation: { x: 0, y: 0, z: 90 },
    interiorId: 0,
    virtualWorldId: 0
  }
});

// Setelah adapter mengonfirmasi hasil, catat runtime ID.
await inventory.recordCreated(principal, {
  serverInstanceId: "roleplay-server",
  projectId: "hospital",
  objectId: "hospital-wall-01",
  operationId: "hospital-wall-create-result-01",
  reason: "Adapter confirmed object creation.",
  runtimeObjectId
});
```

Principal wajib berasal dari autentikasi host tepercaya. Jangan menerima `actorId`, scope server, klaim permission, atau hasil runtime dari output model.

## Integrasi approved apply

`enqueueApprovedApplyAndTrack` membutuhkan inventory port yang dikonfigurasi serta `ExecutionContext` tepercaya dan approval receipt seperti metode queue-only. API ini memvalidasi identitas task terminal, result schema, identitas object/project/model, global scope, runtime object ID, dan transform terhadap revision immutable yang disetujui. Entri `active` yang sudah ada dikembalikan tanpa dispatch ulang; entri `outcome_unknown` juga dikembalikan tanpa retry otomatis. Operator harus memeriksa runtime dan melakukan rekonsiliasi eksplisit. Coordinator ini tidak menjamin exactly-once untuk efek samping game server lintas PostgreSQL; gunakan adapter queue durable bersama untuk deployment multi-worker.

## Pencatatan full game-server restart

Full restart proses game-server membatalkan seluruh native runtime object handle dari proses sebelumnya. Host tepercaya dapat mencatat incarnation proses baru melalui `TrustedMappingServerObjectInventoryService.recordServerRestart`. Host harus membuat UUID baru untuk incarnation proses tersebut dan hanya memanggil metode ini setelah memastikan proses baru benar-benar berjalan secara independen. Jangan menerima restart ID atau klaim restart dari output model maupun hasil task adapter.

Operasi ini dibatasi pada satu scope server/project dan mewajibkan permission `mapping.objects.manage` milik actor dari autentikasi host. PostgreSQL menyimpan satu marker restart idempotent dan event lifecycle per object dalam satu transaksi:

- Object `active` menjadi `missing_after_restart`; runtime ID lama dihapus dari current state dan hanya disimpan pada audit history.
- Operasi pending `create_pending`, `destroy_pending`, dan `restore_pending` menjadi `outcome_unknown`.
- Record yang sudah `outcome_unknown` tetap uncertain dan runtime ID yang mungkin stale ikut dihapus. Jenis operasi pending sebelumnya tetap dipertahankan.
- Object `destroyed`, `not_created`, atau `missing_after_restart` tidak berubah.

Scope inventory dikunci saat rekonsiliasi restart sehingga transisi lifecycle bersamaan tidak dapat berlomba dengan snapshot restart. Replay UUID runtime-instance dan metadata yang sama bersifat idempotent; penggunaan ulang UUID dengan actor/alasan berbeda ditolak. Operasi ini tidak membuat ulang object dan tidak otomatis mengantrekan restore. Object `missing_after_restart` tetap membutuhkan workflow recreation terpisah yang ditinjau dan disetujui host. Jangan otomatis mengulang operasi berstatus `outcome_unknown`.

Migration: `0013_mapping_server_restart_reconciliation.sql`.

## Recreation dengan approval setelah full server restart

Object berstatus `missing_after_restart` hanya dapat dibuat ulang melalui alur persetujuan dua orang yang terpisah dan eksplisit. Status ini tidak dapat menggunakan jalur `requestRestore` biasa; metode tersebut tetap khusus untuk object yang sebelumnya berstatus `destroyed`.

1. Caller tepercaya memanggil `MappingPreviewEditOrchestrator.requestRecreationApproval` untuk satu object inventory. Coordinator memuat ulang revision immutable, memeriksa scope server/project dan identitas snapshot, mewajibkan `mapping.apply` serta `mapping.objects.manage`, lalu membuat approval request dengan tool ID `mapping.recreate_after_restart`, revision ID, content hash, scope, dan identitas requester.
2. Reviewer yang berbeda menyetujui melalui `Ed25519ApprovalAuthority` tepercaya. Signed receipt terikat pada approval request, revision, content hash, server, project, dan tool recreation. Sebelum transisi inventory atau pembuatan task adapter, `PermissionEngine` dan approval authority memverifikasi keputusan approved yang tersimpan, pemisahan reviewer, signature, status trust/revocation key, dan masa berlaku receipt.
3. `enqueueApprovedRecreationAndTrack` menyimpan event inventory `recreation_approved` dan mengubah `missing_after_restart` menjadi `restore_pending` sebelum dispatch. Event menyimpan approval request ID, receipt ID, dan identitas reviewer. Pawn reference adapter hanya membuat ulang global object (interior 0 / virtual world 0).
4. Record menjadi `active` hanya setelah terminal adapter receipt yang sukses dan cocok mengonfirmasi object ID, project, model, transform, global scope, serta runtime object ID yang baru.

Transisi PostgreSQL bersifat idempotent dan hanya menerima status `missing_after_restart`; transisi tidak dapat dipakai untuk membuat ulang object active, destroyed, atau uncertain. Replay dengan approval evidence yang berbeda ditolak. Jika dispatch atau terminal receipt ambigu, record menjadi `outcome_unknown`; coordinator tidak pernah otomatis mengulang native restore yang mungkin sudah berhasil. Operator harus memeriksa server aktif dan melakukan rekonsiliasi eksplisit sebelum tindakan berikutnya.

Migration: `0014_mapping_server_object_recreation_approvals.sql`.

Alur ini menyimpan bukti approval dan mewajibkan reviewer berbeda, tetapi tidak mengklaim exactly-once antara PostgreSQL dan game server. Belum ada reviewer UI produksi atau endpoint administrasi publik.

## Batasan saat ini

- Pawn reference adapter menyediakan `mapping.create_object`, `mapping.adopt_object`, `mapping.destroy_object`, dan `mapping.restore_object`. Create/destroy/restore bersifat non-idempotent dengan manual compensation; adoption adalah operasi registry idempotent setelah pemeriksaan runtime ID/model/transform terhadap snapshot durable. Destroy/restore tetap membutuhkan orkestrasi host untuk transisi lifecycle inventory.
- Tracked approved apply bersifat opsional dan memerlukan inventory store yang dikonfigurasi. Fitur ini tidak menjamin eksekusi native exactly-once; hasil ambigu membutuhkan pemeriksaan runtime dan rekonsiliasi manual.
- Runtime object ID bergantung pada adapter dan dapat tidak valid setelah filterscript reload atau game-server restart. Setelah filterscript reload, Pawn reference adapter mendukung request `mapping.adopt_object` eksplisit dari host tepercaya dengan snapshot durable; adapter memverifikasi runtime ID, model, posisi, dan rotasi sebelum membangun ulang registry lokal. Ini hanya pemeriksaan konsistensi terjaga, bukan bukti kepemilikan jika script lain membuat object identik dengan handle yang digunakan ulang. Full game-server restart menghapus native object dan membutuhkan workflow recreation terpisah yang ditinjau host; numeric ID lama tidak boleh otomatis digunakan ulang.
- Inventaris ini untuk server-created object. Penghapusan native GTA melalui `RemoveBuildingForPlayer` tetap berscope player/session dan tidak dapat dipulihkan secara exact; lihat [Native GTA World Objects](NATIVE_WORLD_OBJECTS.md).
- Belum ada HTTP API publik, dashboard, identity provider produksi, atau executor compensation otomatis.
