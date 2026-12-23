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
