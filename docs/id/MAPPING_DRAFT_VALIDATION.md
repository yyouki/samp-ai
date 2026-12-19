# Validasi Draft Mapping Berbasis Katalog

> Bahasa: Indonesia | English (../MAPPING_DRAFT_VALIDATION.md) · Indeks dokumentasi (INDEX.md)

## Tujuan

`MappingDraftValidator` memeriksa konten mapping terhadap katalog objek yang dipasok host dan aturan geometri yang dibatasi. Core tidak menyertakan atau menebak daftar model GTA: San Andreas. Host bertanggung jawab atas sumber katalog, provenance, tinjauan lisensi, pembaruan, dan keputusan model yang boleh digunakan pada setiap server.

## Kontrak katalog

Implementasikan `MappingObjectCatalog.getModel(modelId)` atau gunakan `InMemoryMappingObjectCatalog` untuk tes dan kumpulan data kecil yang dikelola host. Setiap entri mencakup:
- model ID integer dalam rentang 1–65535;
- display name dan kategori stabil;
- nama sumber dan label lisensi;
- URI sumber HTTPS opsional serta timestamp verifikasi opsional.

Katalog in-memory menolak model ID ganda dan provenance yang tidak valid. URI sumber hanya metadata; SAMP.AI tidak mengambil atau mempercayai data katalog remote secara otomatis. Host produksi harus membuat katalog dari sumber yang memang boleh digunakan serta mempertahankan metadata sumber/lisensi.

## Aturan validasi

Batas default:
- maksimal 1.000 objek dalam satu batch draft;
- koordinat dunia finite dalam rentang ±100.000;
- rotasi finite dengan magnitudo maksimal 1.000.000 derajat, lalu dinormalisasi ke 0–360;
- interior ID dari 0 sampai 255;
- virtual-world ID integer non-negatif 32-bit;
- penempatan duplikat ditolak untuk model dan scope dunia sama jika setiap koordinat berada dalam toleransi 0,001 unit.

Validator juga memeriksa identifier project/draft/object yang aman, kesamaan project scope, satu draft ID per batch, object ID unik, dan keanggotaan katalog untuk setiap model. Jumlah objek, batas koordinat, dan toleransi duplikasi dapat dikonfigurasi dalam hard limit.

## Integrasi preview-editor

Berikan validator melalui opsi `MappingPreviewEditOrchestrator`:

```ts
import {
  InMemoryMappingObjectCatalog,
  MappingDraftValidator,
  MappingPreviewEditOrchestrator
} from "samp-ai";

const catalog = new InMemoryMappingObjectCatalog(hostCuratedEntries);
const draftValidator = new MappingDraftValidator(catalog, {
  maxObjectsPerDraft: 500,
  maxCoordinateMagnitude: 20_000
});

const editor = new MappingPreviewEditOrchestrator(
  queue,
  actions,
  schemas,
  permissions,
  revisions,
  approvals,
  { draftValidator }
);
```

Jika dipasang, orchestrator memvalidasi draft awal **sebelum** memasukkan action edit preview player ke antrean. Transform hasil editor divalidasi sekali lagi **sebelum** immutable revision atau approval request dibuat. Jalur approved-apply juga memvalidasi ulang revision immutable terhadap katalog terbaru tepat sebelum authorization dan task dimasukkan ke antrean. Ini menangani model yang dicabut dari katalog host setelah reviewer menyetujui draft. Draft yang gagal divalidasi ditolak tanpa membuat revision/approval request atau memasukkan global apply ke antrean.

Validator juga menerima batch nilai `MappingDraftContent` agar host dapat memvalidasi seluruh scene sebelum menjalankan apply pipeline.

## Batasan

- Katalog host diperlukan ketika model allowlisting berbasis katalog diaktifkan. Jika orchestrator tidak diberi validator, pemeriksaan JSON Schema dan permission tetap berjalan, tetapi keanggotaan katalog tidak diperiksa.
- Katalog in-memory hanya untuk tes dan kumpulan data statis kecil milik host; bukan layanan katalog persisten.
- Modul ini tidak menyediakan dataset katalog objek, indeks native GTA world object, atau otorisasi administrasi katalog.
- Deteksi penempatan duplikat sengaja dibatasi: model sama, interior/virtual world sama, dan posisi dalam toleransi yang ditentukan. Ini bukan collision engine atau analisis geometri map lengkap.
