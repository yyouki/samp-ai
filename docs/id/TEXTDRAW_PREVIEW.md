# Preview Visual TextDraw

> **Bahasa:** [Indonesia](TEXTDRAW_PREVIEW.md) | [English](../TEXTDRAW_PREVIEW.md) · [Indeks dokumentasi](INDEX.md)

## Tujuan

Dashboard reviewer kini memiliki preview visual berbasis browser yang hanya-baca untuk layout sesuai kontrak netral-provider di [Kontrak Layout TextDraw](TEXTDRAW_LAYOUTS.md). Preview menggambar perkiraan rectangle visual editor dan style dasar pada canvas referensi 640 × 480, menyediakan daftar elemen, serta menampilkan properti elemen yang dipilih.

## Cara menggunakan

1. Masuk ke dashboard reviewer host-admin pada origin yang sama, lalu pilih scope server/project yang diizinkan.
2. Buka tab **TextDraw preview**.
3. Tempel JSON layout atau pilih file JSON lokal. File lebih dari 256 KiB akan ditolak.
4. Pilih **Validate and preview**. Browser memeriksa kontrak layout yang dibatasi, menggambar preview, dan melaporkan warning koordinat pecahan atau overlap sebagian.
5. Pilih elemen pada daftar untuk menyorot perkiraan batas visual dan memeriksa teks/style.
6. Pilih preset viewport target untuk melihat perkiraan selisih aspect ratio dan tingkat risiko.

Frame viewport target memakai letterbox di sekitar canvas desain 4:3 tetap ketika viewport yang dipilih lebih lebar. Koordinat desain dasarnya tetap 640 × 480. Ini alat bantu visual, bukan simulasi seluruh perilaku viewport game.

## Privasi dan keamanan

JSON yang diimpor diproses dan digambar secara lokal oleh modul browser. Panel preview tidak mengunggah JSON, memanggil game adapter, membuat task, menyimpan draft, atau mengubah state server aktif. Dashboard tetap memerlukan session host-admin terautentikasi seperti biasa.

## Batas rendering

Teks canvas digambar dengan font browser dan ukuran perkiraan. Ini bukan renderer SA-MP/open.mp yang persis dan tidak mereproduksi metrik glyph native, rasterisasi font, perilaku proportional text, konversi alignment anchor, semantik TextDrawTextSize, origin box, packing warna native, atau batas capability tiap versi. Rectangle pada kontrak layout merupakan perkiraan batas visual editor, bukan nilai TextDrawTextSize native.

Fitur ini hanya fondasi preview. Belum ada drag editing, pembuatan/penghapusan elemen, persistence layout, riwayat revision, negosiasi capability adapter, pemanggilan native, approval, apply, atau rollback. Validasi dan uji konversi native pada adapter target sebelum menggunakan layout di server aktif.
