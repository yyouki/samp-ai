# Undo dan Redo TextDraw

> **Bahasa:** [Indonesia](TEXTDRAW_UNDO_REDO.md) | [English](../TEXTDRAW_UNDO_REDO.md) · [Indeks dokumentasi](INDEX.md)

## Kontrol

Editor TextDraw menyimpan riwayat lokal terbatas dengan maksimum 100 snapshot secara default.

- Pilih **Undo** atau tekan **Ctrl+Z** (macOS: **Cmd+Z**) untuk memulihkan layout tersimpan sebelumnya.
- Pilih **Redo**, tekan **Ctrl+Y**, atau gunakan **Ctrl+Shift+Z** (macOS: **Cmd+Shift+Z**) untuk memulihkan snapshot berikutnya.
- Shortcut hanya aktif ketika panel editor TextDraw terbuka dan fokus tidak berada pada input teks, angka, atau select.

## Perubahan yang dicatat

Snapshot dibuat setelah edit properti valid disimpan, elemen text/panel ditambah atau dihapus, gesture drag/resize canvas selesai, atau keyboard nudge mengubah elemen. Snapshot mencakup isi layout sekaligus elemen yang dipilih.

Nilai form sementara yang tidak valid, gerakan pointer sebelum dilepas, ekspor, pemilihan elemen saja, dan perubahan preset viewport tidak membuat entri riwayat. Impor layout baru memulai riwayat baru. Snapshot berurutan yang identik dilewati; pencatatan setelah undo menghapus cabang redo. Helper memakai default 100 snapshot dan mendukung batas konfigurasi 2 sampai 500.

## Batasan

Riwayat hanya berada di memori browser. Reload halaman atau impor layout lain menghapus riwayat sebelumnya. Fitur tidak memakai localStorage, mengunggah data, membuat revision, memanggil adapter, atau mengubah server aktif. Ekspor JSON tetap menjadi cara menyimpan salinan layout lokal di luar sesi halaman saat ini.
