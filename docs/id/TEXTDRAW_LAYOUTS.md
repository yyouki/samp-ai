# Kontrak Layout TextDraw

> **Bahasa:** [Indonesia](TEXTDRAW_LAYOUTS.md) | [English](../TEXTDRAW_LAYOUTS.md) · [Indeks dokumentasi](INDEX.md)

## Cakupan

Paket ini memperkenalkan kontrak desain TextDraw yang netral terhadap provider dan hanya-baca. Kontrak menggambarkan tujuan layout serta mendeteksi kesalahan geometri/style dasar sebelum adapter server di masa depan menerjemahkannya menjadi pemanggilan native TextDraw.

Canvas referensinya adalah **640 × 480**. Dokumentasi open.mp menyatakan bahwa posisi `TextDrawCreate` memakai canvas ini tanpa bergantung pada resolusi layar pengguna. TextDraw dengan alignment kanan menggunakan titik anchor berbeda. `TextDrawTextSize` juga memakai grid 640 × 480, tetapi arti koordinatnya berubah menurut alignment. Lihat referensi resmi [TextDrawCreate](https://open.mp/docs/scripting/functions/TextDrawCreate) dan [TextDrawTextSize](https://open.mp/docs/scripting/functions/TextDrawTextSize).

## Kontrak

`TextDrawLayout` berisi:

- `layoutId` dan `projectId` yang stabil;
- `scope` berupa `global` atau `player`;
- elemen berurutan dengan `elementId` unik;
- `rect` visual yang dikelola editor, konten teks, dan style dasar.

Rect merupakan perkiraan bounding box visual untuk layout editor, pemeriksaan overlap, dan preview browser. Rect **bukan** encoding langsung dari `TextDrawCreate(x, y)` ditambah `TextDrawTextSize(width, height)`. Native adapter wajib menerjemahkan alignment, origin box, dan aturan ukuran secara benar sebelum membuat pemanggilan ke server.

Kontrak awal mendukung font teks 0–3, alignment kiri/tengah/kanan, letter size, warna preview RGBA, proportional text, outline, shadow, serta box opsional. Font sprite dan model-preview sengaja belum didukung sampai adapter dapat memvalidasi semantik ukurannya yang berbeda.

Warna menggunakan string `#RRGGBBAA` untuk preview browser. Packing warna native Pawn merupakan tanggung jawab adapter; core tidak mengasumsikan urutan warna CSS dapat langsung diberikan ke fungsi native.

## Validasi

`validateTextDrawLayout(value, options)` memeriksa:

- identifier layout/project/element yang aman serta element ID unik;
- jumlah elemen terbatas (default 256);
- dimensi visual finite dan positif serta batas dalam canvas 640 × 480;
- teks non-kosong untuk elemen teks dan payload teks kosong untuk elemen panel;
- nilai font/alignment yang didukung, batas letter size, warna RGBA, flag boolean, serta rentang outline/shadow;
- elemen panel wajib mengaktifkan box.

Overlap sebagian antar-rect menjadi warning secara default. Set `allowPartialOverlap: false` untuk menjadikannya error validasi. Containment penuh diperbolehkan agar teks dapat ditempatkan dengan sengaja di dalam panel. Koordinat visual pecahan menghasilkan warning karena posisi integer dapat lebih mudah dituning secara konsisten antar-client.

Validator mengembalikan salinan immutable yang dinormalisasi. Input asli tidak diubah dan tidak ada adapter task yang dikirim.

## Penilaian viewport

`assessTextDrawViewport({ width, height })` membandingkan aspect ratio viewport target dengan canvas referensi 640 × 480 dan mengembalikan skala X/Y perkiraan, contain scale, offset letterbox, serta tingkat risiko sederhana:

- `low`: perbedaan aspect ratio sampai 1%;
- `moderate`: lebih dari 1% sampai 8%;
- `high`: lebih dari 8%.

Ini hanya peringatan desain perkiraan, bukan emulator rasterizer teks game, safe-area, aturan proportional text, atau batas native tiap versi.

## Contoh

Lihat [hospital-hud-layout.json](../../examples/textdraw/hospital-hud-layout.json). Contoh tersebut berisi satu background panel, judul, dan satu label status.

## Belum termasuk

Perubahan ini belum menambahkan UI editor TextDraw, persistence/revision, negosiasi capability adapter, pemanggilan fungsi native SA-MP/open.mp, maupun alur approval/apply. Semua itu membutuhkan aturan mapping khusus adapter dan pengujian sebelum layout dapat dikirim ke server aktif.
