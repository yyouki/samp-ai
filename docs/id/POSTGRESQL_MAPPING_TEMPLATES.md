# Katalog Template Mapping PostgreSQL

> Bahasa: Indonesia | English (../POSTGRESQL_MAPPING_TEMPLATES.md) · Indeks dokumentasi (INDEX.md)

## Cakupan

`PostgresMappingTemplateStore` menyimpan object-group template berversi berdasarkan scope server/project yang tepat. Store mengimplementasikan revision store dan runtime `MappingTemplateCatalog` yang digunakan oleh `MappingTemplateExpansionService`.

Jalankan migration secara berurutan sampai `0011_mapping_object_group_templates.sql`.

## Siklus revision

- Buat revision dengan semantic version, source request ID, creator terautentikasi, alasan perubahan, dan parent revision opsional.
- Konten template dinormalisasi dengan validator yang sama seperti `InMemoryMappingTemplateCatalog`, diserialisasi sebagai canonical JSON, lalu disimpan bersama SHA-256 content hash.
- Template key unik dalam satu server/project. Setiap version dan source request ID juga unik dalam template tersebut.
- Replay source request yang memiliki konten/version/author/parent identik bersifat idempotent. Pemakaian ulang dengan konten atau ancestry berbeda ditolak.
- Revision adalah snapshot immutable. Perubahan berikutnya harus membuat version baru dan dapat menunjuk parent revision.
- Membuat revision **tidak** otomatis membuatnya tersedia bagi runtime expansion.

Publish mengubah pointer current published revision dalam satu transaksi dan menambahkan audit event. Publish ulang terhadap revision yang sudah aktif bersifat idempotent. Deprecation menghapus published pointer dan membuat template tidak tersedia untuk runtime lookup; semua revision dan lifecycle event tetap tersimpan untuk administrator. Revision baru dapat dipublikasikan kembali secara eksplisit.

## Otorisasi host

Gunakan `TrustedMappingTemplateAdministrationService` untuk setiap operasi administrasi. Service mengambil `createdBy` / `changedBy` dari `TrustedRequestPrincipal` yang dibuat oleh autentikasi host dan mewajibkan permission berscope `mapping.template.manage`.

```ts
import {
  MappingDraftValidator,
  MappingTemplateExpansionService,
  PostgresActorPermissionResolver,
  PostgresMappingTemplateStore,
  ScopedMappingTemplatePermissionAuthorizer,
  TrustedMappingTemplateAdministrationService
} from "samp-ai";

const store = new PostgresMappingTemplateStore(pool);
const actorPermissions = new PostgresActorPermissionResolver(pool);
const authorizer = new ScopedMappingTemplatePermissionAuthorizer(actorPermissions);
const templateAdmin = new TrustedMappingTemplateAdministrationService(store, authorizer);

const scope = {
  serverInstanceId: "roleplay-server",
  projectId: "hospital"
};

const revision = await templateAdmin.createRevision(principal, {
  ...scope,
  template: hostReviewedTemplate,
  sourceRequestId: "hospital-entry-template-request-01",
  reason: "Initial reviewed template."
});

await templateAdmin.publishRevision(
  principal,
  scope,
  revision.templateId,
  revision.revisionId,
  "Reviewed and approved for this project."
);

const expander = new MappingTemplateExpansionService(
  store,
  new MappingDraftValidator(hostCuratedModelCatalog)
);
const expanded = await expander.expand("hospital-entry", {
  ...scope,
  draftId: "hospital-entry-draft-02",
  objectIdPrefix: "hospital-entry-east",
  anchor: trustedEditorAnchor
});
```

Runtime catalog mewajibkan scope server/project yang tepat dan hanya mengembalikan versi yang sedang published serta tidak deprecated. Revision draft tidak terlihat oleh expansion. Deprecation menghentikan ekspansi baru tanpa menghapus riwayatnya.

## Audit dan privilege database

Migration 0011 membuat:
- `samp_ai_mapping_templates`: identitas template berscope;
- `samp_ai_mapping_template_revisions`: snapshot JSONB immutable, content hash, version, dan parent lineage;
- `samp_ai_mapping_template_state`: revision published aktif dan status deprecation;
- `samp_ai_mapping_template_events`: event append-only revision-created, published, dan deprecated.

Batasi role aplikasi agar konten revision/event tidak dapat ditulis ulang secara diam-diam:

```sql
REVOKE UPDATE, DELETE, TRUNCATE
ON samp_ai_mapping_template_revisions, samp_ai_mapping_template_events
FROM samp_ai_app;
GRANT SELECT, INSERT
ON samp_ai_mapping_template_revisions, samp_ai_mapping_template_events
TO samp_ai_app;
```

Aplikasi tetap memerlukan privilege minimum INSERT/SELECT untuk template series dan INSERT/SELECT/UPDATE untuk tabel state pointer. Sesuaikan nama role dengan migration owner deployment.

## Batasan

- Tidak ada katalog model GTA atau dataset template bawaan. Model ID template tetap divalidasi melalui `MappingDraftValidator` milik host ketika diekspansi.
- Modul ini tidak menambahkan endpoint HTTP publik, identity provider produksi, UI, atau peninjauan lisensi otomatis.
- Semua host yang berbagi namespace template harus menggunakan database PostgreSQL yang sama.
