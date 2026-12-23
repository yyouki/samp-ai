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

## Rencana kompilasi native berbasis capability

`compileTextDrawLayout(layout, capabilities, geometryResolver)` membuat `NativeTextDrawCompilationPlan` yang deterministik dan immutable. Fungsi ini memeriksa scope global/player, batas jumlah elemen per scope, batas teks dan letter-size, ketersediaan font, dukungan box/background/proportional, serta batas outline/shadow berdasarkan profil adapter. Persyaratan yang tidak didukung menghasilkan error eksplisit; compiler tidak diam-diam menghapus elemen atau style.

Alignment dipetakan ke nilai native left = 1, center = 2, right = 3. Warna preview RGBA `#RRGGBBAA` dikonversi menjadi angka unsigned Pawn `0xRRGGBBAA`. Lihat referensi resmi [TextDrawAlignment](https://open.mp/docs/scripting/functions/TextDrawAlignment), [TextDrawColor](https://open.mp/docs/scripting/functions/TextDrawColor), dan [format warna](https://open.mp/docs/scripting/resources/colorslist).

**Geometri native sengaja diinjeksi.** `rect` editor hanya rectangle visual perkiraan; nilainya tidak pernah disalin langsung ke `TextDrawCreate` atau `TextDrawTextSize`. Arti koordinat `TextDrawTextSize` berubah mengikuti alignment (termasuk kasus center), sehingga setiap runtime adapter wajib menyediakan `geometryResolver.resolve(layout, element)` sinkron yang mengembalikan `createX`, `createY`, `textSizeX`, dan `textSizeY`. Compiler memvalidasi nilai tersebut terhadap canvas referensi dan mempertahankan urutan elemen. Lihat referensi open.mp [TextDrawTextSize](https://open.mp/docs/scripting/functions/TextDrawTextSize).

Profil merupakan metadata tepercaya dari host/adapter, bukan nilai yang boleh ditentukan browser atau request AI. PR ini hanya menambahkan kontrak dan pembuat plan. Belum ada pemanggilan native Pawn, capability TextDraw dari reference Pawn adapter saat ini, pengiriman adapter task, permintaan approval, atau mutasi server live. Geometry resolver khusus runtime, operasi native create/update/destroy, dan conformance test masih merupakan tahap terpisah.

## Binding geometri native eksplisit

`createTextDrawNativeGeometryResolver(bindings)` membuat resolver dari sidecar yang ditulis oleh adapter tepercaya. Binding set mengidentifikasi adapter, runtime, layout, project, scope, ruang koordinat tetap 640 × 480, serta satu entri untuk setiap `elementId`. Setiap entri berisi argumen persis `createX`, `createY`, `textSizeX`, dan `textSizeY`. Untuk scope global, argumen ditujukan ke `TextDrawCreate` dan `TextDrawTextSize`; untuk scope player, argumen ditujukan ke `PlayerTextDrawCreate` dan `PlayerTextDrawTextSize`. Nilai diteruskan apa adanya; helper tidak memperkirakannya dari rectangle editor.

`fingerprintTextDrawLayout(layout)` menghasilkan fingerprint SHA-256 dari snapshot layout ternormalisasi secara lengkap. Resolver memeriksa fingerprint ini, adapter ID, runtime, ID layout/project, scope, dan kecocokan seluruh element ID sebelum koordinat apa pun diambil. Perubahan teks, style, atau rect editor mengharuskan binding set baru. Fingerprint hanya mencegah penggunaan snapshot usang, bukan kredensial otorisasi; data binding harus berasal dari konfigurasi host/adapter tepercaya.

Helper ini adalah mekanisme binding eksplisit generik, bukan algoritma geometri otomatis SA-MP atau open.mp yang sudah terverifikasi. Secara khusus, helper tidak menghitung semantik TextDrawTextSize yang bergantung pada alignment maupun menebak origin box. Maintainer adapter wajib menyediakan dan menguji empat argumen native untuk setiap elemen. Tidak ada native Pawn yang dipanggil dan tidak ada server live yang diubah.


## Probe native

Filterscript probe terpisah dijelaskan di [Panduan Pawn](PAWN_ADAPTER.md). Ini hanya utilitas pengujian: CI mengompilasinya, tetapi rendering pada server/client live tetap harus divalidasi secara manual.


## Bukti conformance runtime

Gunakan [alur bukti runtime Pawn](PAWN_ADAPTER.md#laporan-bukti-runtime-dengan-korelasi-run) setelah menjalankan probe terpisah. Validator laporan mencocokkan enam kasus alignment global/player dengan run log server yang tepat, memvalidasi hash artifact, dan merekam hasil pemeriksaan visual manual. Validator sengaja tidak membuat runtime geometry resolver dari koordinat contoh probe.


## Kalibrasi geometri terukur

[Panduan bukti runtime](TEXTDRAW_EVIDENCE_GENERATOR.md#ukur-dan-analisis-geometri-runtime) menjelaskan pengukuran enam kasus probe dan fit transformasi koordinat native untuk diagnosis. Hasil terikat pada report/build/client persis dan bukan production resolver.
