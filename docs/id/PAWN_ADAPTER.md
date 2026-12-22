# Pawn Adapter — Integrasi Referensi

> **Bahasa:** [Indonesia](PAWN_ADAPTER.md) | [English](../PAWN_ADAPTER.md) · [Indeks](INDEX.md)

Statusnya reference filterscript. Source Pawn dan probe TextDraw terpisah dikompilasi di CI menggunakan toolchain Pawn yang dipin. Keduanya tetap memerlukan pengujian live pada kombinasi server/plugin/client yang dituju. Adapter bukan implementasi production-ready, dan probe hanya utilitas pengujian opsional.

## Sembilan action

| Action | Fungsi |
|---|---|
| context.get_player_state | Membaca posisi, facing, interior, virtual world, session ID. |
| mapping.create_object | Membuat CreateObject global; permintaan dibatasi context 0/0. |
| mapping.adopt_object | Mengadopsi ulang object global yang masih ada ke registry filterscript aktif melalui permintaan host eksplisit dan pemeriksaan model/transform terhadap snapshot inventory durable. Tidak membuat atau mengubah native object. |
| mapping.destroy_object | Menghancurkan server-created object hanya jika logical ID, project, runtime ID, model, serta transform cocok dengan registry filterscript aktif. |
| mapping.restore_object | Membuat ulang object dari snapshot model/transform tersimpan dan meregistrasikan runtime ID baru. |
| mapping.preview_player_object | Membuat/mengganti private CreatePlayerObject preview. |
| mapping.clear_player_preview | Menghapus preview jika player/session/preview ID cocok. |
| mapping.begin_player_preview_edit | Membuka native editor pada preview yang cocok. |
| mapping.get_player_preview_edit_result | Membaca status editor dan transform terakhir. |

Adapter tidak mengiklankan marker, TextDraw, mapping inspection/update, native-world removal, atau arbitrary code execution. Core kini menyediakan kontrak native compilation plan TextDraw berbasis capability, tetapi script reference Pawn ini belum menghubungkan native TextDraw apa pun dan tidak boleh mengiklankan capability tersebut sebelum implementasi terpisah diuji.

## Dependency

- https_samp v1.0.0: HTTPS transport dan Bearer header.
- pawn-json-parser: JSON parser murni Pawn.
- Compiler dan standard include sesuai target.

Untuk open.mp, https_samp dapat dimuat sebagai native component atau legacy plugin. Untuk SA-MP, muat sebagai plugin. Tinjau lisensi dependency sebelum distribusi.

## Build otomatis

CI menjalankan scripts/build-pawn.sh dengan compiler dan commit include yang dipatok. Output:
- samp/samp_ai_adapter.amx
- openmp/samp_ai_adapter.amx
- build-info.txt

Build sukses bukan bukti filterscript sudah live-tested.

## Siklus preview

1. Panggil context.get_player_state dan ambil session_id terbaru.
2. Buat preview dengan mapping.preview_player_object.
3. Mulai editor dengan mapping.begin_player_preview_edit.
4. Baca hasil dengan mapping.get_player_preview_edit_result.
5. Hanya status completed menjadi kandidat revisi draft.
6. cancelled atau not_found menghentikan alur tanpa apply.
7. Setelah draft divalidasi dan approval diberikan, core dapat mengantrekan apply.
8. Bersihkan preview dengan mapping.clear_player_preview.

Jangan langsung mengantrekan mapping.create_object setelah status completed. Hasil tersebut adalah draft, bukan approval.

Semua task player harus cocok dengan player_session_id dan preview_id aktif. Satu preview aktif dilacak per pemain; state bersifat sementara. Jika hasil HTTP mutation tidak pasti, adapter berhenti memproses task baru. Jangan commit token.

## Destroy dan restore server object

- `mapping.create_object`, `mapping.destroy_object`, dan `mapping.restore_object` semuanya non-idempotent dengan manual compensation.
- Destroy membutuhkan kecocokan logical object ID, project ID, runtime object ID, model native, dan posisi/rotasi terhadap registry in-memory filterscript saat ini.
- Adapter memeriksa `IsValidObject` dan `GetObjectModel` lalu membaca posisi/rotasi. Jika identitas tidak cocok, tidak valid, atau sudah berubah, adapter menolak memanggil `DestroyObject` dan meminta rekonsiliasi.
- `DestroyObject` tidak memiliki return value keberhasilan yang spesifik. Adapter hanya melaporkan sukses setelah `IsValidObject` menyatakan runtime ID sudah tidak ada.
- Restore terbatas pada global object dengan interior/virtual world 0/0, memakai `CreateObject` dari snapshot, lalu mengembalikan runtime ID baru.
- `mapping.adopt_object` adalah jalur adopsi ulang eksplisit dari host setelah filterscript reload. Host mengambil identitas dan snapshot immutable dari inventory tepercaya; adapter memverifikasi runtime ID, model native, posisi, dan rotasi sebelum menambahkan entri registry lokal. Replay untuk object yang sama diverifikasi ulang; konflik identity ditolak.
- Registry hanya berlaku selama filterscript aktif dan menyimpan maksimum 400 objek. Saat reload, registry hilang sementara global object mungkin masih ada. Host dapat meminta adopsi ulang setelah verifikasi snapshot. Setelah full game-server restart, native object tidak lagi ada; action ini tidak membuat ulang object dan runtime ID tersimpan tidak boleh dianggap tahan restart.
- Pencocokan model/transform menggunakan toleransi 0,5 untuk setiap komponen koordinat/rotasi floating-point. Ini bukan bukti kepemilikan kriptografis jika script lain menghapus lalu membuat objek identik dengan handle yang sama. Adopsi adalah pemeriksaan konsistensi terjaga, bukan bukti siapa yang membuat atau memiliki object secara eksklusif. Hindari script lain mengubah/mengelola objek tersebut dan tetap sediakan manual reconciliation.
- Core dapat menggunakan `enqueueApprovedApplyAndTrack` secara opsional untuk mencatat pembuatan object ke PostgreSQL inventory. Adoption, destroy, dan restore tetap merupakan action adapter yang membutuhkan orkestrasi host eksplisit untuk transisi inventory dan rekonsiliasi.

## Probe native TextDraw terpisah

Filterscript opsional `adapters/pawn/textdraw_native_probe.pwn` merupakan probe khusus pengujian. File ini terpisah dari `samp_ai_adapter.pwn` dan tidak diiklankan sebagai capability adapter SAMP.AI.

Muat hanya pada server staging atau server uji sementara. RCON admin menjalankannya dengan `/tdprobe`. Probe membuat tiga TextDraw global dan tiga player TextDraw untuk menguji alignment 1/2/3, dengan argumen eksplisit ke `TextDrawCreate` / `CreatePlayerTextDraw` dan `TextDrawTextSize` / `PlayerTextDrawTextSize`. TextDraw global hanya ditampilkan kepada admin yang menjalankan probe; `TextDrawShowForAll` tidak pernah dipanggil. Saat aktif, probe memakai tiga slot global dan tiga slot player untuk admin tersebut.

Gunakan `/tdprobe_status` untuk melihat pemilik aktif dan `/tdprobe_stop` untuk cleanup. Probe juga membersihkan resource otomatis setelah 90 detik, ketika pemilik disconnect, atau ketika filterscript di-unload. Kegagalan pembuatan sebagian akan membersihkan semua handle yang berhasil dibuat.

Log server memakai prefix `[SAMP.AI.TDPROBE]` dan mencatat target kompilasi, `run_id` per eksekusi, scope, kasus alignment, argumen persis `create_x`, `create_y`, `text_size_x`, dan `text_size_y`, native handle, kegagalan create, serta permintaan show. Handle create yang valid dan pemanggilan show yang selesai **tidak** membuktikan client merender layout dengan benar. Ambil screenshot pada setiap client/runtime yang diuji lalu bandingkan anchor kiri/tengah/kanan dan tepi box secara manual. Probe sengaja tidak memakai native pemeriksaan visibility open.mp versi baru yang tidak tersedia pada runtime lama yang kompatibel dengan SA-MP.

Build Pawn yang dipin mengompilasi artifact probe terpisah untuk target `samp` dan `openmp`, lalu memasukkannya ke artifact Actions `samp-ai-pawn-build` dan bundle release berversi. Kompilasi bukan hasil conformance test runtime live.


## Laporan bukti runtime dengan korelasi run

Setiap eksekusi probe sekarang memiliki `run_id` pada event log server terstruktur. Dengan begitu, laporan dapat memilih satu eksekusi secara persis meskipun log server berisi percobaan probe sebelumnya. Format laporan ditentukan di [textdraw-runtime-evidence.schema.json](../../schemas/textdraw-runtime-evidence.schema.json), dengan file awal di [runtime-evidence.template.json](../../examples/textdraw/runtime-evidence.template.json).

Untuk satu eksekusi SA-MP-compatible atau open.mp:

1. Salin template ke folder evidence khusus. Catat runtime/build server, versi/platform client, target build probe, source commit, versi compiler Pawn, dan SHA-256 source probe secara persis.
2. Salin log server dan screenshot layar penuh ke folder tersebut. Pastikan screenshot cukup besar untuk memeriksa keenam elemen probe. Catat hash SHA-256 kedua file.
3. Baca enam record `event=created` untuk `run_id` yang dipilih. Salin pasangan scope/alignment, native handle, `create_x`, `create_y`, `text_size_x`, dan `text_size_y` ke case yang sesuai. Sertakan tiga record `event=show_requested` dan event cleanup terakhir dengan metode cleanup yang benar-benar terjadi.
4. Periksa screenshot secara manual lalu tandai visibilitas teks, alignment, box, dan clipping sebagai `pass`, `fail`, atau `not-reviewed`. Jangan menandai hasil visual lulus hanya karena native mengembalikan handle.

Jalankan verifier dari root repository:

```sh
npm run textdraw:evidence:check -- evidence/samp-report.json --evidence-root evidence
```

Tambahkan `--require-visual-pass` agar laporan wajib memiliki status pass di setiap field pemeriksaan visual:

```sh
npm run textdraw:evidence:check -- evidence/samp-report.json --evidence-root evidence --require-visual-pass
```

Perintah ini memvalidasi JSON Schema, memeriksa hash SHA-256 screenshot dan log server, mencocokkan enam kasus scope/alignment dengan koordinat create dan handle pada run log yang dipilih, memeriksa ketiga show request, serta mewajibkan event cleanup yang cocok. Laporan yang valid secara struktur masih dapat memiliki `visualStatus: pending`; hanya review operator yang tercatat dapat menghasilkan `visualStatus: passed`. Laporan dan hash adalah pengemasan bukti, bukan atestasi kriptografis bahwa server atau screenshot autentik.

Simpan satu laporan untuk setiap kombinasi runtime/client. Laporan SA-MP tidak memvalidasi open.mp, dan satu platform/versi client tidak membuktikan kompatibilitas platform lain.


## Membuat draft laporan bukti runtime

Gunakan generator laporan dari log untuk mengisi draft berdasarkan satu run probe nyata, menghitung hash file bukti, dan membiarkan verdict visual tetap pending sampai direview secara manual. Ikuti panduan [TextDraw Evidence Report Generator](TEXTDRAW_EVIDENCE_GENERATOR.md). Alat ini tidak memeriksa screenshot atau menyimpulkan geometri native.## Provenance build CI untuk probe native TextDraw

Build yang dipatok kini menghasilkan manifest `build-info.txt` berisi source commit, versi Pawn compiler, SHA-256 source probe di repository, SHA-256 generated compiler input untuk setiap target, dan SHA-256 file AMX final. Generated Pawn compiler input yang tepat juga disimpan di samping `textdraw_native_probe.amx` setiap target dalam artifact `samp-ai-pawn-build`. Pertahankan manifest dan folder target dari artifact CI yang sama saat membuat laporan bukti runtime.

Lihat [TextDraw Evidence Report Generator](TEXTDRAW_EVIDENCE_GENERATOR.md) untuk pembuatan dan verifikasi laporan. Manifest mengikat laporan ke file build CI; manifest bukan bukti kriptografis keaslian server atau client.

