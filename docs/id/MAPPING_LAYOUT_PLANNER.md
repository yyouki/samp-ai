# Perencana Layout Mapping Berbasis Anchor

> **Bahasa:** [Indonesia](MAPPING_LAYOUT_PLANNER.md) | [English](../MAPPING_LAYOUT_PLANNER.md) · [Indeks](INDEX.md)

## Tujuan

Perencana layout mengubah offset objek yang diukur dari anchor menjadi posisi dunia. Modul ini juga membuat susunan garis dan kisi dengan jarak yang konsisten. Modul ini hanya menghitung geometri: tidak memilih model ID, memeriksa collision, membuat objek di server, atau menerapkan draft.

## Konvensi heading GTA:SA

Heading pemain SA-MP/open.mp menggunakan konvensi berlawanan arah jarum jam milik GTA:SA:

| Heading | Arah |
|---:|---|
| 0° / 360° | Utara |
| 90° | Barat |
| 180° | Selatan |
| 270° | Timur |

Lihat dokumentasi open.mp untuk [GetPlayerFacingAngle](https://open.mp/docs/scripting/functions/GetPlayerFacingAngle) dan [floatsin](https://open.mp/docs/scripting/functions/floatsin). Jangan memperlakukan heading GTA sebagai bearing kompas searah jarum jam.

Sumbu lokal anchor:

- +x: kanan dari arah hadap anchor;
- +y: maju dari anchor;
- +z: atas.

Untuk heading h, offset kanan lokal r, dan offset maju lokal f:

~~~text
worldX = anchorX + r * cos(h) - f * sin(h)
worldY = anchorY + r * sin(h) + f * cos(h)
worldZ = anchorZ + localUp
~~~

Artinya, offset maju pada heading 90° bergerak ke world X negatif (barat), sedangkan offset kanan bergerak ke world Y positif (utara).

## API

Modul mengekspor:

- createLinearMappingLayout(items, options) — menyusun item dengan jarak tetap pada sumbu lokal right atau forward.
- createGridMappingLayout(items, options) — menyusun item per baris pada bidang lokal kanan/maju.
- resolveAnchorRelativePlacements(anchor, entries, options) — memutar offset lokal sesuai heading anchor dan menghasilkan posisi dunia, rotasi, serta konteks interior/virtual world.

Contoh:

~~~ts
import {
  createLinearMappingLayout,
  resolveAnchorRelativePlacements
} from "samp-ai";

const items = [
  { objectId: "lampu-01", modelId: streetLampModelId },
  { objectId: "lampu-02", modelId: streetLampModelId },
  { objectId: "lampu-03", modelId: streetLampModelId }
];

const entries = createLinearMappingLayout(items, {
  axis: "forward",
  spacing: 4,
  centered: true
});

const placements = resolveAnchorRelativePlacements({
  anchorId: "road-origin",
  position: { x: 100, y: 200, z: 10 },
  headingDegrees: 90,
  interiorId: 0,
  virtualWorldId: 0
}, entries, {
  gridSize: 0.5,
  coordinatePrecision: 3,
  anglePrecision: 2
});
~~~

Ganti streetLampModelId dengan model ID dari katalog object tepercaya atau pilihan eksplisit pengguna. Planner ini belum menyediakan katalog model.

### Layout linear

spacing harus positif. Secara default susunan dipusatkan. Untuk lima item dengan spacing 2, offset pada sumbu yang dipilih adalah -4, -2, 0, 2, 4. Gunakan centered: false agar susunan dimulai dari originOffset.

### Layout kisi

columns, columnSpacing, dan rowSpacing wajib diisi. Item disusun row-major: kolom kiri ke kanan, lalu baris ke arah depan. Secara default kisi dipusatkan. Baris terakhir yang tidak penuh menggunakan kolom paling kiri agar posisi kolom tetap sejajar di seluruh baris.

### Grid snapping dan presisi

gridSize membulatkan offset lokal X/Y/Z ke kelipatan grid terdekat sebelum transformasi anchor. Karena itu snapping mengikuti sumbu lokal anchor, bukan sumbu dunia. Nilainya minimal 0.01.

Koordinat dibulatkan hingga tiga angka desimal secara default (dapat diatur dari 0 sampai 6). Rotasi dinormalisasi ke rentang [0, 360) dan dibulatkan hingga dua angka desimal secara default (dapat diatur dari 0 sampai 3).

## Validasi dan batasan

Planner menolak object ID duplikat/tidak valid, model ID di luar 1–65535, vector tidak valid, nilai non-finite, konteks interior/virtual world yang tidak didukung, serta koordinat hasil di luar ±100000. Satu layout dibatasi maksimal 1000 objek.

ID interior dan virtual world milik anchor disalin ke setiap placement. Planner tidak mengonversi antar-interior atau antar-virtual-world secara diam-diam.

Rotasi direpresentasikan sebagai offset Euler per komponen: X/Y berasal dari rotation offset item, sedangkan Z adalah heading anchor ditambah rotation offset Z item. Ini bukan komposisi quaternion untuk anchor yang memiliki pitch atau roll.

Hasil planner hanya berupa perhitungan placement. Hasil ini tidak membuktikan object muat, menyentuh tanah, bebas collision, atau valid pada runtime server tertentu. Tahap validasi dan preview berikutnya tetap harus memeriksa draft. Planner tidak pernah membuat atau memublikasikan objek game.
