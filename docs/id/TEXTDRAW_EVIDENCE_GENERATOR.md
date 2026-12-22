# Generator laporan bukti runtime TextDraw

Halaman ini menjelaskan alat bantu yang ditambahkan bersama validator bukti runtime. Alat ini mengubah satu run log [SAMP.AI.TDPROBE] yang nyata menjadi draft laporan JSON. Alat ini tidak menjalankan probe, membuat screenshot, atau menentukan apakah hasil rendering TextDraw sudah benar.

Lihat juga: [Pawn Adapter](../PAWN_ADAPTER.md#run-correlated-runtime-evidence-reports) · [TextDraw Layouts](../TEXTDRAW_LAYOUTS.md#runtime-conformance-evidence).

## Siapkan direktori bukti

Gunakan satu direktori untuk satu kombinasi server/runtime dan client yang spesifik. Simpan log server asli dan screenshot yang diambil dari client di dalam direktori tersebut. Contoh:

~~~text
evidence/samp-037/
  server.log
  screenshots/
    full-screen.png
    alignment-detail.png
~~~

Jangan gabungkan run dari runtime atau client berbeda ke satu laporan. Nilai run_id memilih satu pemanggilan probe saat log server berisi beberapa run.

Catat metadata dari build dan lingkungan pengujian yang sebenarnya. Gunakan source commit dari file build-info.txt pada artifact CI yang cocok, hitung SHA-256 source probe yang tepat untuk build tersebut, dan catat versi server/client secara akurat. Jangan menebak atau mengisi versi berdasarkan log probe karena versi tersebut tidak dicetak oleh probe.

## Buat draft

Perintah ini membutuhkan Node.js 22+ dan dependency repository. Perintah tidak menyalin file bukti; semua path log dan screenshot harus sudah tersedia di dalam --evidence-root.

~~~bash
npm install
npm run textdraw:evidence:create -- \\
  --evidence-root evidence/samp-037 \\
  --log server.log \\
  --run-id 12345-1 \\
  --runtime samp \\
  --runtime-version "SA-MP 0.3.7-R5" \\
  --server-build "identitas build server staging" \\
  --client-version "SA-MP 0.3.7" \\
  --client-platform windows \\
  --source-commit 0123456789abcdef0123456789abcdef01234567 \\
  --source-sha256 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef \\
  --pawn-compiler-version 3.10.11 \\
  --screenshot full=screenshots/full-screen.png \\
  --screenshot detail=screenshots/alignment-detail.png \\
  --case-screenshot global-left=detail
~~~

Identifier dan versi di atas hanya contoh; ganti seluruh nilai dengan metadata bukti yang sebenarnya. Argumen --source-commit dan --source-sha256 harus merujuk ke source probe yang tepat untuk build yang sedang diuji.

Generator membaca build target, owner player ID, enam native create call beserta handle, tiga show request, dan event cleanup dari run yang dipilih. Generator menolak kasus yang hilang/duplikat, identitas yang tidak konsisten, run gagal/parsial, handle show yang tidak cocok, target runtime yang tidak sesuai, dan cleanup ambigu. Argumen --screenshot id=relative/path dapat diulang. Secara default semua kasus memakai screenshot pertama; --case-screenshot case-id=id dapat mengaitkan screenshot berbeda untuk setiap kasus.

Perintah yang berhasil membuat report.json di dalam evidence root. Generator menghitung hash log dan screenshot, memvalidasi JSON Schema, lalu mencocokkan laporan dengan run log yang dipilih. File output yang sudah ada tidak akan ditimpa. Log dan screenshot harus berupa file reguler; symbolic link yang mengarah ke luar direktori bukti akan ditolak.

## Lengkapi review manual dan verifikasi

Generator sengaja mengisi seluruh 24 verdict visual (empat pemeriksaan untuk masing-masing dari enam kasus) dengan not-reviewed. Buka screenshot dan perbarui field visualReview setiap kasus secara manual:

- textVisible: apakah teks yang diharapkan terlihat?
- alignment: apakah anchor kiri/tengah/kanan berperilaku sesuai harapan?
- box: apakah titik asal dan tepi background box benar?
- clipping: apakah konten teks/box terpotong secara tidak terduga?

Kemudian validasi laporan:

~~~bash
npm run textdraw:evidence:check -- evidence/samp-037/report.json --evidence-root evidence/samp-037
~~~

Untuk mewajibkan seluruh 24 verdict manual bernilai pass:

~~~bash
npm run textdraw:evidence:check -- evidence/samp-037/report.json --evidence-root evidence/samp-037 --require-visual-pass
~~~

Validator memeriksa ulang hash serta korelasi laporan/log. Laporan yang valid secara struktural tetapi review visualnya masih pending bukan hasil konformansi. Laporan hanya berlaku untuk kombinasi runtime dan client yang tercatat; ulangi proses secara terpisah untuk setiap build server SA-MP/open.mp dan versi/platform client.

Generator dan validator tidak menghitung geometri native, memeriksa piksel screenshot, membuktikan keaslian screenshot, atau mengaktifkan native TextDraw pada adapter produksi. Jangan gunakan draft yang dihasilkan sebagai pengganti review manusia atau pengujian runtime nyata.
