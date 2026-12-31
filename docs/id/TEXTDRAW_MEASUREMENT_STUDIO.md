# Studio Pengukuran Visual TextDraw

Visual Measurement Studio adalah alat bantu offline berbasis browser untuk mengisi rectangle piksel dalam measurement set geometri TextDraw. Alat ini membuka screenshot dari folder evidence lokal dan memungkinkan operator menggambar batas glyph yang terlihat serta batas luar box TextDraw untuk masing-masing dari enam kasus runtime.

Alat ini tidak mengunggah evidence, memeriksa piksel secara otomatis, menentukan kebenaran visual, menebak viewport game, menghitung argumen native TextDraw, atau menghubungi server game. CLI yang sudah ada tetap menjadi pemeriksa utama untuk schema, SHA-256, korelasi log runtime, provenance build, identitas/dimensi screenshot, dan validasi viewport.

## Persyaratan

- Node.js versi 22 atau lebih baru.
- Dependency repository sudah dipasang dengan npm install.
- Folder runtime evidence berisi report.json, measurements.json, dan semua screenshot yang dirujuk enam kasus pada report.
- Browser modern yang mendukung pemilihan folder (webkitdirectory).

Template pengukuran harus dibuat terlebih dahulu oleh CLI terverifikasi agar hash report, pemetaan kasus ke screenshot, serta dimensi gambar terisi:

~~~bash
npm run textdraw:geometry:measurements:create -- \
  --evidence-root evidence/samp-037 \
  --report report.json \
  --viewport 100,80,1280,960 \
  --output measurements.json
~~~

Ganti contoh viewport dengan rectangle viewport game sebenarnya yang diukur di dalam screenshot. Jangan memakai contoh tersebut kecuali memang sesuai dengan hasil capture.

## Jalankan studio lokal

Dari root repository:

~~~bash
npm install
npm run textdraw:geometry:studio
~~~

Buka http://127.0.0.1:4173/ di browser. Server hanya bind ke loopback dan menyajikan allowlist file statis yang tetap. Server tidak menyediakan endpoint upload atau API untuk membaca file arbitrer.

Pilih folder evidence yang berisi struktur berikut:

~~~text
evidence/samp-037/
  report.json
  measurements.json
  server.log
  build-info.txt
  samp/
    textdraw_native_probe.generated.pwn
    textdraw_native_probe.amx
  screenshots/
    full-screen.png
    alignment-detail.png
~~~

Browser membaca file yang dipilih secara lokal. File tidak dikirim ke server lokal ataupun layanan eksternal.

## Ukur enam kasus

Untuk setiap kasus pada panel kiri:

1. Pastikan garis putus-putus viewport cocok dengan area game di screenshot. Sesuaikan left, top, width, dan height hanya bila diperlukan; viewport yang sama berlaku untuk keenam kasus.
2. Pilih **Glyph bounds**, lalu drag rectangle rapat di sekitar karakter yang terlihat. Jangan masukkan background box.
3. Pilih **Box bounds**, lalu drag mengelilingi tepi luar box TextDraw yang terlihat.
4. Pastikan kedua rectangle lebih besar dari satu piksel dan sepenuhnya berada di dalam viewport game yang dideklarasikan.
5. Ulangi untuk global-left, global-center, global-right, player-left, player-center, dan player-right.

Screenshot ditampilkan dengan skala agar muat di halaman, tetapi canvas tetap memakai dimensi piksel aslinya. Koordinat pointer dikonversi kembali ke ruang piksel screenshot asli.

Tombol export baru aktif setelah seluruh dua belas rectangle (enam glyph bounds dan enam box bounds) selesai serta lolos pemeriksaan viewport lokal.

## Export dan analisis

Unduh measurements.json dan ganti file tersebut di folder evidence yang sama. Lalu jalankan analyzer yang sudah ada:

~~~bash
npm run textdraw:geometry:analyze -- \
  --evidence-root evidence/samp-037 \
  --report report.json \
  --measurements measurements.json
~~~

Analyzer memeriksa ulang hash report yang persis, log server, manifest build, generated Pawn input, file AMX, SHA-256 screenshot, dimensi PNG, screenshot ID yang dipetakan ke setiap kasus, batas viewport, dan schema pengukuran. Tool browser tidak menggantikan pemeriksaan tersebut.

Hentikan server lokal dengan Ctrl+C setelah selesai.

## Interpretasi dan keamanan

Measurement studio hanya mencatat rectangle yang dipilih operator manusia. Alat ini tidak dapat menentukan apakah screenshot merupakan rendering yang valid, apakah tepi box dipilih secara konsisten, atau apakah runtime berperilaku benar. Lengkapi semua field visual review di report.json secara terpisah.

Hasil kalibrasi yang berhasil sekalipun tetap merupakan kandidat yang terikat pada evidence dan membutuhkan review independen. Hasil tersebut tidak mengaktifkan native geometry resolver atau native TextDraw create/show/update/destroy langsung pada server. Dapatkan evidence runtime SA-MP dan open.mp yang nyata dan terpisah sebelum membandingkan profil atau mengimplementasikan geometri native spesifik runtime.


## Pembesar piksel

Canvas pengukuran memiliki loupe piksel langsung. Gerakkan pointer di atas screenshot untuk memeriksa area 40 × 30 piksel sumber yang diperbesar ke canvas 320 × 240 (8× untuk dimensi screenshot normal). Grid dan piksel yang disorot membantu membedakan tepi glyph antialias serta batas box; coordinate readout tetap memakai ruang piksel screenshot asli. Loupe tidak mengubah gambar sumber dan tidak memilih pengukuran secara otomatis. Gambar serta konfirmasi setiap rectangle secara manual pada canvas utama.


## Undo dan redo

Studio menyimpan maksimal 100 state pengukuran terakhir di memori untuk sesi halaman yang sedang terbuka. Menggambar rectangle valid, menghapus rectangle terpilih, dan menerapkan perubahan viewport yang valid masing-masing membuat satu entri history. Mengganti kasus atau tool pengukuran tidak membuat entri.

Gunakan tombol **Undo** dan **Redo**, atau tekan **Ctrl/Cmd+Z** untuk undo, **Ctrl/Cmd+Y** untuk redo, atau **Ctrl/Cmd+Shift+Z** untuk redo. Shortcut diabaikan saat fokus berada pada input atau field yang dapat diedit. History hanya berlaku pada halaman yang sedang dibuka dan direset ketika folder evidence lain dimuat atau halaman di-refresh. Export hanya berisi state pengukuran saat ini; metadata history tidak ditulis ke measurements.json.
