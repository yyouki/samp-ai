# Generator laporan bukti runtime TextDraw

Alat ini mengubah satu run log server [SAMP.AI.TDPROBE] yang nyata menjadi draft laporan JSON. Alat ini tidak menjalankan probe, membuat screenshot, memeriksa piksel gambar, atau menentukan apakah rendering sudah benar.

Lihat juga: [Pawn Adapter](../PAWN_ADAPTER.md#run-correlated-runtime-evidence-reports) · [TextDraw Layouts](../TEXTDRAW_LAYOUTS.md#runtime-conformance-evidence).

## Siapkan folder bukti

Gunakan satu folder untuk satu kombinasi server/runtime dan client yang spesifik. Unduh artifact GitHub Actions `samp-ai-pawn-build` yang berhasil, lalu ekstrak isinya ke folder bukti. Pertahankan file `build-info.txt` di root beserta subfolder targetnya. Tambahkan log server asli dan screenshot dari client yang diuji.

Contoh untuk pengujian SA-MP:

~~~text
evidence/samp-037/
  build-info.txt
  server.log
  samp/
    textdraw_native_probe.generated.pwn
    textdraw_native_probe.amx
  openmp/
    textdraw_native_probe.generated.pwn
    textdraw_native_probe.amx
  screenshots/
    full-screen.png
    alignment-detail.png
~~~

Jangan mencampur file dari artifact CI, runtime, atau versi client yang berbeda dalam satu laporan. Nilai `run_id` memilih satu pemanggilan probe ketika log server berisi beberapa run.

Build script menulis nilai provenance ke `build-info.txt`: Git commit, versi Pawn compiler yang dipatok, hash source probe yang tersimpan di repository, hash input Pawn hasil generate untuk setiap target, serta hash file probe `.amx` final. File input compiler `.pwn` hasil generate juga disimpan dalam artifact agar hash-nya dapat diverifikasi langsung. Generator membaca dan memvalidasi manifest tersebut, lalu menghitung hash input compiler dan file AMX untuk target yang dipilih. Generator tidak menerima source hash atau versi compiler yang diketik manual.

Catat versi/build server dan versi/platform client yang benar-benar digunakan. Detail tersebut tidak dicetak oleh log probe sehingga harus diberikan operator.

## Buat draft

Perintah ini membutuhkan Node.js 22+ dan dependency repository. Semua path file relatif terhadap `--evidence-root`; perintah ini tidak menyalin atau membuat file bukti.

~~~bash
npm install
npm run textdraw:evidence:create -- \
  --evidence-root evidence/samp-037 \
  --log server.log \
  --build-info build-info.txt \
  --run-id 12345-1 \
  --runtime samp \
  --runtime-version "SA-MP 0.3.7-R5" \
  --server-build "identitas build server staging" \
  --client-version "SA-MP 0.3.7" \
  --client-platform windows \
  --screenshot full=screenshots/full-screen.png \
  --screenshot detail=screenshots/alignment-detail.png \
  --case-screenshot global-left=detail
~~~

Run ID, detail runtime, dan path screenshot di atas hanya contoh; ganti dengan nilai pengujian sebenarnya. Untuk open.mp, gunakan `--runtime open.mp`; generator akan memilih dan memverifikasi file compiler input serta AMX dari folder `openmp/`. Manifest `--build-info` harus berasal dari artifact CI yang sama dengan kedua file tersebut.

Generator membaca build target, owner player ID, enam create call beserta native handle, tiga show request, dan event cleanup dari run log yang dipilih. Generator menolak kasus yang hilang/duplikat, identitas yang tidak konsisten, run gagal/parsial, handle show yang tidak cocok, target runtime yang tidak sesuai, serta cleanup ambigu. Generator juga menolak build-info yang field-nya hilang, duplikat, formatnya salah, atau tidak cocok dengan file compiler input dan AMX yang dipilih.

Perintah yang berhasil membuat `report.json` di dalam evidence root. Laporan mencatat SHA-256 manifest build, source probe, generated compiler input, file AMX final, log server, dan screenshot. Generator memvalidasi schema serta mencocokkan laporan dengan run log yang dipilih. File output yang sudah ada tidak akan ditimpa. Semua file bukti harus berupa file reguler di dalam evidence root; symlink yang mengarah ke luar folder ditolak.

## Lengkapi review manual dan verifikasi

Generator mengisi seluruh 24 verdict visual (empat pemeriksaan untuk masing-masing dari enam kasus) dengan `not-reviewed`. Buka screenshot dan perbarui field `visualReview` setiap kasus secara manual:

- `textVisible`: apakah teks yang diharapkan terlihat?
- `alignment`: apakah anchor kiri/tengah/kanan berperilaku sesuai harapan?
- `box`: apakah titik asal dan tepi background box benar?
- `clipping`: apakah konten teks/box terpotong secara tidak terduga?

Kemudian validasi laporan:

~~~bash
npm run textdraw:evidence:check -- evidence/samp-037/report.json --evidence-root evidence/samp-037
~~~

Untuk mewajibkan seluruh 24 verdict manual bernilai `pass`:

~~~bash
npm run textdraw:evidence:check -- evidence/samp-037/report.json --evidence-root evidence/samp-037 --require-visual-pass
~~~

Validator memeriksa ulang hash dan memastikan commit, versi compiler, source hash, generated input hash, serta AMX hash di laporan sesuai dengan manifest `build-info.txt` dan file yang dirujuk. Validator juga memeriksa korelasi laporan dengan log. Laporan yang valid secara struktural tetapi review visualnya masih pending bukan hasil konformansi. Buat laporan terpisah untuk setiap build server SA-MP/open.mp dan versi/platform client yang diuji.

Laporan versi satu yang dibuat sebelum provenance CI tersedia tetap didukung. Laporan baru dari CLI ini selalu menyertakan provenance build lengkap.

Hash memeriksa integritas dan konsistensi file, bukan bukti kriptografis bahwa server atau screenshot autentik. Generator dan validator tidak menghitung geometri native, memeriksa piksel screenshot, atau mengaktifkan native TextDraw produksi. Jangan gunakan draft sebagai pengganti review manusia atau pengujian runtime langsung.


## Ukur dan analisis geometri runtime

Analyzer kalibrasi mengubah enam kasus screenshot yang **diukur secara manual** menjadi kandidat transformasi affine. Alat ini tidak memeriksa piksel secara otomatis dan tidak membuat production resolver. Measurement set terikat pada byte persis dari satu evidence report; report tersebut harus lolos pemeriksaan schema, log, screenshot, manifest build, generated source, dan hash AMX.

Salin [geometry-measurements.template.json](../../examples/textdraw/geometry-measurements.template.json) ke folder evidence sebagai \`measurements.json\`. Ganti setiap placeholder dengan hasil pengukuran dari screenshot yang cocok:

- \`screenshotWidth\` dan \`screenshotHeight\`: dimensi penuh screenshot dalam piksel.
- \`gameViewportPx\`: area viewport game yang terlihat di dalam screenshot. Nilai left/top boleh bukan nol saat screenshot memuat border atau letterbox.
- \`evidenceReportSha256\`: SHA-256 dari byte persis \`report.json\`. Hitung setelah evidence report selesai.
- \`screenshotId\` setiap kasus: ID yang sudah ada di \`report.json\`.
- \`textBoundsPx\`: batas piksel rapat di sekitar glyph yang terlihat, tanpa box.
- \`boxBoundsPx\`: batas luar box TextDraw yang terlihat.

Gunakan screenshot dengan dimensi dan game viewport yang sama dalam satu measurement set. Ukur tepi glyph dan box dengan cara yang konsisten. Jangan memakai seluruh desktop atau area letterbox sebagai game viewport.

Jalankan analyzer dari root repository:

~~~bash
npm run textdraw:geometry:analyze -- \\
  --evidence-root evidence/samp-037 \\
  --report report.json \\
  --measurements measurements.json
~~~

Ambang default fit adalah residual absolut maksimum 8 native unit dan R² minimum 0.98. Ambang dapat diubah untuk diagnosis melalui \`--max-residual\` dan \`--min-r2\`; perubahan ambang tidak menggantikan visual review atau approval independen.

Analyzer menormalisasi koordinat screenshot ke reference canvas 640×480 dan menghitung empat model affine least-squares:

- anchor teks kiri/tengah/kanan yang terlihat → native \`TextDrawCreate\` X;
- posisi atas glyph yang terlihat → native \`TextDrawCreate\` Y;
- lebar box hasil pengukuran → native \`TextDrawTextSize\` X;
- tinggi box hasil pengukuran → native \`TextDrawTextSize\` Y.

Analyzer juga melaporkan offset origin box hasil pengukuran untuk alignment kiri, tengah, dan kanan. Setiap model menyertakan slope, intercept, R², RMSE, residual absolut maksimum, dan jumlah sampel.

Hasil diberi status \`candidate\` hanya jika seluruh 24 field visual review pada evidence report bernilai \`pass\` dan keempat fit memenuhi ambang yang ditentukan. Selain itu statusnya \`diagnostic-only\`. Kandidat pun terikat pada server/client/build dan viewport persis yang tercatat dalam report, tetap membutuhkan review independen, dan memiliki \`productionEnabled: false\`. Hasil ini tidak terhubung ke \`compileTextDrawLayout\` dan tidak memanggil native SA-MP/open.mp. Jangan menerapkan profil ke versi runtime atau client lain tanpa pengukuran baru dan conformance test.


## Buat template pengukuran

Setelah evidence report selesai dan diverifikasi, CLI dapat menyiapkan JSON pengukuran enam kasus. CLI membaca dimensi PNG dari screenshot yang dirujuk enam kasus pada report, memasangkan setiap kasus dengan screenshot ID yang sudah ada, dan menghitung SHA-256 dari byte persis report. CLI juga memverifikasi korelasi report/log dan provenance build CI, termasuk generated Pawn input serta artifact AMX.

~~~bash
npm run textdraw:geometry:measurements:create -- \\
  --evidence-root evidence/samp-037 \\
  --report report.json \\
  --viewport 100,80,1280,960 \\
  --output measurements.json
~~~

Ganti contoh viewport dengan rectangle viewport game yang benar-benar diukur dalam piksel screenshot: `left,top,width,height`. CLI tidak menebak viewport dari gambar. Semua screenshot yang dirujuk enam kasus harus berupa PNG dengan dimensi identik, dan viewport harus berada di dalam batas dimensi tersebut.

File hasil berisi hash report, dimensi penuh screenshot, viewport, dan pemetaan enam kasus ke screenshot ID. Rectangle teks dan box sengaja diisi placeholder (0,0,1,1). Ganti setiap rectangle dengan pengukuran piksel manual dari screenshot yang cocok sebelum menjalankan `textdraw:geometry:analyze`. CLI menolak menimpa file output yang sudah ada serta menolak hash screenshot yang tidak cocok, screenshot ID yang tidak dikenal, header PNG tidak valid, dan dimensi screenshot yang berbeda.


### Integritas screenshot untuk kalibrasi

Analyzer kalibrasi membaca dimensi PNG IHDR langsung dari setiap screenshot yang dirujuk enam measurement case. Dimensi tersebut harus cocok dengan `screenshotWidth` dan `screenshotHeight` pada measurement set. Setiap measurement case juga wajib menggunakan screenshot ID yang sama dengan ID yang ditetapkan untuk kasus persis tersebut di evidence report; memilih screenshot ID lain yang valid tetap akan ditolak. Sebelum membaca dimensi, analyzer tetap memverifikasi SHA-256 setiap screenshot yang dirujuk.

Karena itu, jalur kalibrasi memerlukan screenshot PNG untuk enam kasus yang diukur. Analyzer tidak mengubah skala screenshot, tidak menebak dimensi dari JSON pengukuran, dan tidak menerima pemetaan screenshot yang berbeda secara diam-diam.

Setiap rectangle teks dan box yang diukur wajib berada di dalam viewport game yang dideklarasikan, bukan sekadar di dalam screenshot penuh. Analyzer menolak rectangle placeholder 1×1 dari generator (atau rectangle dengan lebar atau tinggi satu piksel atau kurang), sehingga template yang belum diisi tidak dianggap sebagai data pengukuran.


## Bandingkan kandidat kalibrasi SA-MP dan open.mp

Bandingkan dua file kalibrasi hanya setelah kedua runtime memiliki log server nyata, provenance build CI, screenshot, enam pengukuran manual, dan 24 pemeriksaan visual bernilai pass. Simpan file dari evidence root yang terpisah; jangan memakai ulang atau mengganti label report dari runtime lain.

Jalankan dari root repository:

~~~bash
npm run textdraw:runtime:conformance -- --samp evidence/samp-037/geometry-calibration.json --openmp evidence/openmp-14/geometry-calibration.json --output evidence/runtime-conformance.json
~~~

Comparator mewajibkan hash evidence report dan measurement set yang berbeda, SHA-256 source probe yang sama, versi/platform client yang sama, serta dimensi screenshot dan viewport game yang sama. Comparator membandingkan empat transformasi affine dan offset origin box untuk alignment kiri/tengah/kanan. Ambang penyaringan awal adalah selisih slope 5%, selisih intercept 8 native unit, dan selisih setiap sumbu box offset 4 reference unit. Ini adalah ambang diagnostik, bukan toleransi produksi yang sudah disetujui berdasarkan pengujian empiris.

Hasil `comparable` berarti seluruh prasyarat dan perbandingan lolos, `divergent` berarti kandidat yang valid berbeda melewati toleransi, dan `blocked` berarti evidence atau konteks client tidak dapat dibandingkan. Hasil comparable tetap tidak menggabungkan kedua profil, tidak membuktikan dukungan untuk client lain, dan tidak mengaktifkan operasi native TextDraw: `productionEnabled` tetap `false` dan review independen tetap diwajibkan.


## Pengukuran piksel melalui browser

Antarmuka pengukuran screenshot lokal tersedia di [Studio Pengukuran Visual TextDraw](TEXTDRAW_MEASUREMENT_STUDIO.md). Alat ini mengedit JSON pengukuran enam kasus yang sama; CLI yang sudah ada tetap bertanggung jawab atas integritas evidence dan validasi akhir.


## Siapkan workspace runtime live

Gunakan perintah [Workspace Evidence Runtime TextDraw](TEXTDRAW_RUNTIME_EVIDENCE_WORKSPACES.md) untuk memverifikasi dan menyalin artifact probe CI ke folder capture SA-MP dan open.mp yang terpisah sebelum menjalankan pengujian server/client.
