# Workspace Evidence Runtime TextDraw

Perintah ini menyiapkan folder evidence terpisah dari artifact GitHub Actions yang berhasil dengan nama \`samp-ai-pawn-build\`. Perintah memverifikasi manifest build Pawn, generated compiler input, dan hash AMX probe sebelum menyalin file runtime yang dipilih.

Perintah ini mengurangi setup folder manual, tetapi tidak menjalankan server/client, memasang filterscript, mengumpulkan server log, atau membuat screenshot.

## 1. Unduh artifact CI

Unduh artifact \`samp-ai-pawn-build\` dari run CI yang sukses dan ekstrak ke direktori lokal. Direktori hasil ekstrak harus berisi:

~~~text
samp-ai-pawn-build/
  build-info.txt
  samp/
    textdraw_native_probe.generated.pwn
    textdraw_native_probe.amx
  openmp/
    textdraw_native_probe.generated.pwn
    textdraw_native_probe.amx
~~~

Gunakan artifact dari revisi repository yang memang akan diuji. Jangan mencampur artifact dari run CI yang berbeda.

## 2. Siapkan workspace terpisah

Dari root repository, jalankan:

~~~bash
npm install
npm run textdraw:evidence:prepare -- \
  --artifacts-root path/to/samp-ai-pawn-build \
  --output-root evidence/live-run
~~~

Secara default perintah membuat:

~~~text
evidence/live-run/
  README.md
  samp/
    build-info.txt
    OPERATOR_CHECKLIST.md
    samp/
      textdraw_native_probe.generated.pwn
      textdraw_native_probe.amx
    screenshots/
      README.md
  openmp/
    build-info.txt
    OPERATOR_CHECKLIST.md
    openmp/
      textdraw_native_probe.generated.pwn
      textdraw_native_probe.amx
    screenshots/
      README.md
~~~

Setiap folder runtime bersifat mandiri untuk report generator. Manifest build tetap mencatat kedua target, tetapi setiap evidence folder hanya berisi generated input dan AMX probe dari target yang dipilih.

Untuk menyiapkan satu runtime saja:

~~~bash
npm run textdraw:evidence:prepare -- \
  --artifacts-root path/to/samp-ai-pawn-build \
  --output-root evidence/samp-run \
  --runtime samp
~~~

Gunakan \`--runtime open.mp\` untuk workspace khusus open.mp. Direktori output tidak boleh sudah ada; perintah tidak pernah menimpa workspace yang ada. Symlink yang keluar dari root artifact dan file yang SHA-256-nya berbeda dari \`build-info.txt\` akan ditolak.

## 3. Jalankan probe live secara terpisah

Baca file \`OPERATOR_CHECKLIST.md\` yang dibuat di dalam setiap folder runtime. File tersebut menjelaskan AMX khusus target yang harus dipasang, urutan pengujian, lokasi screenshot, kebutuhan server log, dan perintah untuk membuat report.

Jalankan SA-MP dan open.mp sebagai pengujian terpisah. Untuk setiap runtime:

- Gunakan server test/disposable dan client yang cocok.
- Pasang \`textdraw_native_probe.amx\` yang sesuai sebagai filterscript.
- Login sebagai RCON administrator lalu jalankan \`/tdprobe\`.
- Ambil PNG asli ketika seluruh enam kasus alignment global/player terlihat.
- Jalankan \`/tdprobe_stop\` dan pastikan cleanup tercatat di log.
- Simpan server log lengkap tanpa filter sebagai \`server.log\`.
- Catat versi server/runtime dan client secara tepat; jangan menebak metadata yang tidak diketahui.

Probe hanya meminta tampilan kepada administrator yang menjalankannya dan otomatis melakukan cleanup setelah 90 detik. Ambil screenshot sebelum menghentikan probe. Workspace generator tidak membuat log, screenshot, atau hasil runtime sukses palsu.

## 4. Buat report, review, dan ukur

Setelah checklist selesai, ikuti [Generator Evidence TextDraw](TEXTDRAW_EVIDENCE_GENERATOR.md) untuk folder runtime yang dipilih.

Evidence generator membaca run log nyata, memverifikasi provenance dan file build yang disalin, menghitung hash screenshot, lalu membuat \`report.json\`. Lengkapi seluruh 24 verdict visual secara manual, lalu wajibkan review lulus menggunakan:

~~~bash
npm run textdraw:evidence:check -- evidence/live-run/samp/report.json \
  --evidence-root evidence/live-run/samp --require-visual-pass
~~~

Ulangi secara independen untuk \`evidence/live-run/openmp\`. Setelah kedua report runtime lengkap, buat measurement set enam kasus, ukur screenshot, analisis masing-masing profil, lalu jalankan comparator lintas runtime.

Pertahankan evidence dan screenshot setiap runtime secara terpisah. Profil hanya berlaku untuk kombinasi server/client/build/viewport yang tercatat secara persis. Profil yang comparable sekalipun tetap kandidat diagnostik yang memerlukan review independen; workflow ini tidak mengaktifkan native TextDraw produksi.
