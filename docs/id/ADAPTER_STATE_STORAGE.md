# Penyimpanan Registry Adapter dan Credential

> **Bahasa:** [Indonesia](ADAPTER_STATE_STORAGE.md) | [English](../ADAPTER_STATE_STORAGE.md) · [Indeks dokumentasi](INDEX.md)

## Mode yang tersedia

Adapter registry dan bearer authenticator menggunakan memori secara default. Keduanya menerima implementasi persistence sinkron secara opsional:

- FileAdapterRegistryPersistence menyimpan metadata adapter yang terdaftar.
- FileBearerAdapterCredentialPersistence menyimpan digest token SHA-256 beserta identitas adapter yang terautentikasi.

Backend ini ditujukan untuk satu proses core pada filesystem lokal. Backend file bukan pengganti database transaksional atau secret manager produksi.

## Konfigurasi

~~~ts
import {
  AdapterRegistry,
  createDefaultSchemaValidator,
  FileAdapterRegistryPersistence,
  FileBearerAdapterCredentialPersistence,
  InMemoryBearerAdapterAuthenticator,
  ProtocolValidator
} from "samp-ai";

const registry = new AdapterRegistry(
  new ProtocolValidator(createDefaultSchemaValidator()),
  ["sampai/0.1"],
  60_000,
  new FileAdapterRegistryPersistence("./data/adapters.json")
);

const authenticator = new InMemoryBearerAdapterAuthenticator(
  new FileBearerAdapterCredentialPersistence("./data/adapter-credentials.json")
);
~~~

Simpan kedua file di luar public web root. Gunakan path terpisah untuk metadata registry dan digest credential. Masukkan direktori data ke kebijakan backup server yang terlindungi.

## Perilaku penulisan atomik

Setiap backend menulis snapshot JSON berversi. Backend membuat file sementara unik di direktori yang sama, membukanya dengan izin khusus pemilik, menulis dan melakukan fsync, lalu melakukan rename atomik ke file tujuan. Direktori data baru meminta izin khusus pemilik.

Snapshot registry dibatasi 16 MiB. Snapshot credential dibatasi 8 MiB. Path yang merupakan symlink atau bukan file reguler akan ditolak. Versi snapshot yang tidak didukung dan record yang rusak menyebabkan startup gagal secara aman, bukan menghapus state secara diam-diam.

Implementasi berjalan sinkron dan tidak mengoordinasikan beberapa proses. Jangan arahkan dua proses core ke file state yang sama.

## Perilaku adapter setelah restart

Metadata adapter tetap tersimpan, tetapi heartbeat lama tidak membuktikan bahwa game server masih terhubung. Saat file dimuat, semua adapter yang dipulihkan ditandai stale. Adapter tidak masuk capability lookup aktif sampai mengirim handshake adapter.hello baru yang valid.

registerHello, unregister, dan pruneStale menyimpan perubahan registry. touch hanya memperbarui liveness di memori; traffic heartbeat tidak menulis ulang seluruh file. Setelah core crash, adapter wajib reconnect sebelum dianggap aktif.

## Penanganan credential

Authenticator menghitung hash SHA-256 untuk setiap bearer token dan hanya menyimpan digest heksadesimal 64 karakter beserta identitas adapter/server. Token asli tidak pernah ditulis ke snapshot credential. Perbandingan token menggunakan timingSafeEqual.

SHA-256 bukan skema hashing password. Desain ini bergantung pada token adapter yang dibuat oleh sumber acak kriptografis dan memiliki entropi tinggi. Lindungi file credential beserta backup-nya seperti data autentikasi sensitif. Izin file tidak mengenkripsi isi file.

Credential dapat ditambah dan dicabut melalui host code tepercaya menggunakan addCredential dan revokeCredential. Kegagalan storage dilaporkan sebelum mutasi memori terkait diterapkan.

## Batas operasional dan rencana produksi

- **Satu proses saja:** tidak ada inter-process lock, compare-and-swap, atau koordinasi transaksional.
- **I/O sinkron:** mutasi dapat memblokir event loop Node.js saat snapshot penuh ditulis.
- **Tidak ada konsistensi terdistribusi:** beberapa core instance tidak berbagi registrasi adapter atau perubahan credential secara live.
- **Tidak ada enkripsi saat disimpan:** gunakan akses filesystem terlindungi dan backup terenkripsi.
- **Belum ada API administrasi credential:** provisioning dan rotasi harus dilakukan melalui host code tepercaya.

Untuk deployment multi-instance, ganti backend file dengan registry berbasis database transaksional dan secret manager atau credential store terlindungi. Interface saat ini sinkron; implementasi database remote kemungkinan membutuhkan kontrak storage asinkron pada tahap berikutnya.
