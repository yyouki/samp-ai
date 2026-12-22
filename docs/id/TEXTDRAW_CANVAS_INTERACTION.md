# Interaksi Canvas TextDraw

> **Bahasa:** [Indonesia](TEXTDRAW_CANVAS_INTERACTION.md) | [English](../TEXTDRAW_CANVAS_INTERACTION.md) · [Indeks dokumentasi](INDEX.md)

## Kontrol

Editor TextDraw lokal mendukung interaksi langsung pada canvas referensi 640 × 480:

- Klik elemen untuk memilihnya. Elemen yang bertumpuk diuji dari urutan paling atas ke bawah, mengikuti urutan gambar visual.
- Drag di dalam elemen terpilih untuk memindahkannya.
- Drag salah satu dari delapan handle sisi/sudut untuk mengubah ukuran elemen.
- Fokuskan canvas lalu gunakan tombol panah untuk memindahkan elemen terpilih satu unit desain. Tahan **Shift** untuk memindahkan sepuluh unit.

Pemindahan dibatasi agar rectangle visual tetap berada di dalam canvas. Resize menjaga lebar dan tinggi minimum satu unit desain. Rectangle dan handle yang dipilih merupakan panduan editor, bukan primitive TextDraw native.

## Perilaku interaksi

Koordinat pointer dipetakan dari kotak CSS canvas yang responsif ke bidang koordinat desain tetap 640 × 480. Setiap drag dihitung dari layout immutable awal agar gerakan pointer kecil tidak mengakumulasi drift floating-point. Saat pointer dilepas, hasilnya disimpan ke state editor in-memory dan textarea JSON. Pembatalan pointer mengembalikan layout sebelum gesture dimulai.

Inspector properti tetap tersedia untuk edit angka secara tepat. Browser terus memvalidasi setiap layout hasil operasi dan melaporkan overlap sebagian; layering yang disengaja tidak dicegah.

## Cakupan

Interaksi canvas hanya bersifat lokal. Fitur ini tidak menulis ke penyimpanan persisten, mengunggah JSON, membuat revision server, memanggil adapter, menjalankan fungsi TextDraw native, meminta approval, atau mengubah server yang sedang berjalan. Ekspor JSON dan validasi konversi native pada adapter target sebelum deployment.

Renderer masih berupa perkiraan dan menggunakan metrik font browser, bukan renderer client SA-MP/open.mp.
