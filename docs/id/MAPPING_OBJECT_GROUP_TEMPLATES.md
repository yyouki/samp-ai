# Object Group dan Template Mapping yang Dapat Digunakan Ulang

> Bahasa: Indonesia | English (../MAPPING_OBJECT_GROUP_TEMPLATES.md) · Indeks dokumentasi (INDEX.md)

## Tujuan

Template object group mapping adalah kumpulan deklaratif dan berversi yang berisi model ID serta transform relatif terhadap anchor. Server owner dapat memakai kembali susunan scene pada anchor lain tanpa menyalin koordinat mentah secara manual.

Template hanya berisi data. Template tidak boleh memuat script, ekspresi yang dieksekusi, callback, atau adapter action arbitrer.

## Bentuk template

Setiap template memiliki:
- template ID stabil, nama, dan semantic version;
- nama sumber dan label lisensi, dengan URI referensi HTTPS opsional;
- 1 sampai 1.000 entry objek;
- key unik untuk setiap entry, model ID, offset posisi lokal, dan offset rotasi opsional.

Host bertanggung jawab atas penyimpanan dan peninjauan template. `InMemoryMappingTemplateCatalog` disediakan untuk tes dan katalog kecil milik host. Host produksi dapat mengimplementasikan `MappingTemplateCatalog` dengan penyimpanan persisten pilihannya.

## Ekspansi template

`MappingTemplateExpansionService` menerima template ID, scope server/project, draft ID baru, object ID prefix, dan anchor tepercaya. Service mengubah offset lokal menjadi posisi dunia melalui anchor-relative layout planner yang sudah ada, membuat object ID deterministik dari prefix dan entry key, lalu memvalidasi seluruh batch melalui `MappingDraftValidator`.

Validator memeriksa setiap model terhadap katalog objek milik host dan menerapkan aturan koordinat, world scope, jumlah objek, serta penempatan duplikat yang sama dengan alur preview-editor. Hasil ekspansi menyertakan metadata template ID/version/source dan objek draft yang sudah divalidasi.

```ts
import {
  InMemoryMappingObjectCatalog,
  InMemoryMappingTemplateCatalog,
  MappingDraftValidator,
  MappingTemplateExpansionService
} from "samp-ai";

const templates = new InMemoryMappingTemplateCatalog(hostReviewedTemplates);
const models = new InMemoryMappingObjectCatalog(hostCuratedModels);
const expander = new MappingTemplateExpansionService(
  templates,
  new MappingDraftValidator(models)
);

const result = await expander.expand("hospital-entry", {
  serverInstanceId: "roleplay-server",
  projectId: "hospital",
  draftId: "hospital-entry-draft-02",
  objectIdPrefix: "hospital-entry-east",
  anchor: trustedEditorAnchor
});
```

Layanan ekspansi tidak menerapkan atau memublikasikan objek. Output-nya berupa batch draft tervalidasi untuk alur revision, preview, approval, dan apply yang sudah ada.

## Batasan

- Metadata sumber template mencatat provenance, tetapi tidak membuktikan bahwa lisensi memberi hak untuk penggunaan tertentu. Host wajib memeriksa hak sebelum mengaktifkan template.
- Katalog in-memory hanya untuk tes/kumpulan data kecil milik host. Gunakan [Katalog Template Mapping PostgreSQL](POSTGRESQL_MAPPING_TEMPLATES.md) untuk revision dan publikasi persisten bersama.
- Model ID tetap harus ada di katalog objek host; template tidak dapat mengotorisasi model yang tidak dikenal.
- Ekspansi template tidak menyediakan collision detection selain pemeriksaan penempatan duplikat dari draft validator.
