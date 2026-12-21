# Layanan Control Plane Host Mapping Tepercaya

> **Bahasa:** [Indonesia](MAPPING_HOST_ADMIN_SERVICE.md) | [English](../MAPPING_HOST_ADMIN_SERVICE.md) · [Indeks dokumentasi](INDEX.md)

## Tujuan

`TrustedMappingHostAdminService` adalah façade application-service yang netral terhadap framework untuk antarmuka administrasi host atau reviewer di masa depan. Layanan ini menyatukan service approval dan inventory server object yang sudah ada melalui satu API stabil:

- overview project yang menggabungkan snapshot approval terbatas dan inventory object;
- penerbitan approval dan penolakan request;
- pembacaan inventory object serta riwayat lifecycle event;
- rekonsiliasi eksplisit untuk object berstatus `outcome_unknown` setelah operator memeriksa game server yang sebenarnya.

Facade juga menyediakan pembacaan antrean approval dan riwayat keputusan secara terpisah, sehingga reviewer dengan permission `mapping.approve` tidak memerlukan akses inventory. Overview gabungan menjalankan dua pembacaan yang diotorisasi secara terpisah dan karena itu memerlukan kedua domain permission. Ini bukan transaksi database lintas-store atau snapshot pada satu titik waktu.

## Integrasi

~~~ts
import {
  TrustedMappingHostAdminService
} from "samp-ai";

const hostAdmin = new TrustedMappingHostAdminService({
  approvalReview,
  approvalAuthority,
  approvalDecisions,
  inventory
});

// principal harus berasal dari middleware host yang sudah mengautentikasi pengguna.
const overview = await hostAdmin.getProjectOverview(
  principal,
  { serverInstanceId, projectId },
  {
    approvals: { status: "pending", limit: 100 },
    objectLimit: 100
  }
);
~~~

Service yang diinjeksi harus berupa implementasi tepercaya yang telah dikonfigurasi. Approval review dan Ed25519 authority menggunakan `ApprovalReviewerResolver` milik host. Inventory service memeriksa permission `mapping.objects.manage` untuk scope server/project yang tepat. Decision service menerapkan permission reviewer dan pemisahan requester/reviewer yang sama.

## Operasi approval

`approveRequest` menerbitkan receipt melalui Ed25519 authority yang dikonfigurasi, tetapi hanya mengembalikan metadata receipt. Signed receipt tetap berada dalam jalur host tepercaya dan tidak boleh dikirim sebagai JSON ke browser atau game client yang tidak tepercaya. `rejectRequest` menyimpan penolakan melalui service keputusan approval yang transaksional.

Keputusan approval tidak langsung menerapkan mapping. Jalur eksekusi yang sudah ada tetap memverifikasi receipt terhadap tool, revision immutable, hash, server, dan project yang tepat sebelum dispatch.

## Operasi inventory

Facade menyediakan pembacaan inventory dan event history dengan batas jumlah. `reconcileUnknownObject` meneruskan operasi ke inventory service, yang mengambil actor audit dari principal tepercaya dan menyimpan lifecycle event rekonsiliasi. Rekonsiliasi adalah pernyataan operator setelah inspeksi langsung, bukan bukti yang ditemukan otomatis oleh core. Gunakan resolved status hanya setelah runtime diperiksa.

Service tidak otomatis mengulangi operasi native yang hasilnya tidak diketahui, membuat ulang object, atau menjanjikan eksekusi exactly-once pada game server.

## Batas keamanan

Ini adalah application service, **bukan** HTTP endpoint, sistem login, atau reviewer UI. Setiap method menerima `TrustedRequestPrincipal` yang wajib berasal dari middleware host terautentikasi. Jangan membangun principal dari JSON request, output model, payload Pawn adapter, atau actor ID dari pemanggil.

Service tingkat bawah tetap memeriksa permission reviewer atau inventory secara independen untuk scope server/project yang diminta. Deployment host tetap harus menyediakan identity provider/session middleware, perlindungan CSRF untuk session berbasis cookie, rate limiting, transport security, secret management, dan tampilan audit untuk reviewer sebelum membuka route.

Jangan menyamakan bearer token mesin pada adapter gateway dengan identitas reviewer manusia. Autentikasi adapter saja bukan izin untuk menyetujui atau merekonsiliasi object mapping.

## Batasan

- Perubahan ini tidak menambahkan route admin publik, provider autentikasi, dashboard, atau reviewer UI.
- Pembacaan approval dan inventory pada overview bukan satu snapshot atomik.
- Metadata receipt dikembalikan tanpa byte signature; signed receipt tetap berada di host tepercaya.
- Jaminan audit PostgreSQL tetap terbatas pada transaksi masing-masing dan tidak menjamin efek runtime native exactly-once.
