# HTTP Adapter Gateway

> **Bahasa:** [Indonesia](ADAPTER_GATEWAY.md) | [English](../ADAPTER_GATEWAY.md) · [Indeks](INDEX.md)

Gateway adalah transport machine-to-machine untuk registrasi adapter, heartbeat, dan task bertipe yang telah didaftarkan. Ini bukan public player API dan tidak menerima kode arbitrer.

## Endpoint

| Method | Path | Auth | Fungsi |
|---|---|---|---|
| GET | /health | Tidak | Health check. |
| POST | /v1/adapters/hello | Bearer | Registrasi adapter. |
| POST | /v1/adapters/heartbeat | Bearer | Heartbeat. |
| GET | /v1/adapters/me | Bearer | Membaca adapter aktif. |
| DELETE | /v1/adapters/me | Bearer | Disconnect. |
| GET | /v1/adapters/tasks/next | Bearer | Claim task dan lease. |
| POST | /v1/adapters/tasks/{taskId}/renew | Bearer + lease | Renew lease. |
| POST | /v1/adapters/tasks/{taskId}/result | Bearer + lease | Kirim hasil tervalidasi. |

Credential dipetakan server-side ke satu adapterId dan serverInstanceId. Gateway tidak mempercayai identity dari body request.

## Siklus task

Core mendaftarkan action dan schema. Orchestrator memeriksa permission, autonomy, dan approval; queue memeriksa capability dan payload; adapter mengeksekusi implementasi native yang di-allowlist; hasil dikirim dan divalidasi. Lease non-idempotent yang kedaluwarsa menjadi TASK_OUTCOME_UNKNOWN dan tidak diulang otomatis.

Heartbeat default sekitar 15 detik; adapter dianggap stale setelah 60 detik. Adapter stale dikecualikan dari capability lookup dan harus melakukan hello ulang.

## Persistence registry dan credential

Registry dan authenticator menggunakan memori secara default. Untuk satu proses core, keduanya dapat memakai file backend terpisah:

~~~ts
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

Metadata registry disimpan secara atomik. Setelah restart, seluruh adapter yang dipulihkan ditandai stale dan wajib mengirim handshake adapter.hello baru sebelum capability dianggap aktif. Heartbeat hanya memperbarui memori dan tidak menulis ulang seluruh file.

Credential file hanya menyimpan digest token SHA-256 dalam bentuk hex dan identitas adapter/server; token asli tidak pernah disimpan. SHA-256 bukan password hashing: token harus dihasilkan dari sumber acak kriptografis dan memiliki entropi tinggi. Lindungi file dan backup-nya. Backend file sinkron ini tidak menyediakan enkripsi saat disimpan atau koordinasi antarproses. Lihat [Penyimpanan Registry Adapter dan Credential](ADAPTER_STATE_STORAGE.md).

## Batas dan keamanan

- Queue file, registry file, dan credential file hanya untuk satu proses core; jangan gunakan file yang sama dari beberapa proses.
- Gunakan HTTPS atau TLS tepercaya ketika adapter berkomunikasi lintas mesin. Jangan kirim bearer token melalui HTTP publik tanpa enkripsi.
- Gunakan token unik dan high-entropy per pasangan adapter/server.
- Simpan file data di luar public web root dan batasi akses filesystem.
- Autentikasi adapter tidak menggantikan autentikasi admin atau permission pengguna.
- Belum ada transactional database multi-instance, credential administration API, built-in TLS, rate limiting, atau approval service produksi.
- Task non-idempotent yang outcome-nya tidak diketahui tidak boleh dikirim ulang otomatis.

Lihat [Penyimpanan Task Queue](TASK_QUEUE_STORAGE.md) untuk detail queue persistence. Adapter Pawn yang ada tetap merupakan reference adapter dan belum live-tested pada server target.
