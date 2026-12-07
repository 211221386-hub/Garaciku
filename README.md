# Garaciku

Aplikasi Expo untuk pencatatan mobil, servis, kerusakan, checklist kendaraan, dan alur rental.

## Arsitektur

- Aplikasi menggunakan Expo Router dan React Native, dengan target web dan native.
- Cloudflare Worker (`worker.js`) adalah backend resmi. Aplikasi mengirim autentikasi dan operasi data ke endpoint `/api/*` pada Worker.
- Supabase menyediakan PostgreSQL dan REST API. Worker menggunakan `service_role` di sisi server; key tersebut tidak boleh dimasukkan ke environment aplikasi.
- `server/` berisi Express API lama. API tersebut bukan backend untuk adapter aplikasi saat ini. Jangan gunakan `npm run server` atau `npm run dev:all` untuk menjalankan aplikasi utama.

## Prasyarat

- Node.js dan npm yang kompatibel dengan versi Expo pada `package.json`.
- Proyek Supabase untuk database.
- Akun Cloudflare dan Wrangler untuk menjalankan atau deploy Worker.

## Setup Lokal

1. Pasang dependency:

	```sh
	npm install
	```

2. Buat `.env.local` dari `.env.example`. Isi `EXPO_PUBLIC_API_BASE_URL` dengan origin Worker yang dapat dijangkau saat memakai Expo development server (termasuk web) atau aplikasi native. Untuk web yang langsung disajikan Worker pada origin yang sama, variabel ini boleh dikosongkan.

3. Untuk menjalankan Worker lokal, buat `.dev.vars` dari `.dev.vars.example`, lalu isi `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, dan `APP_JWT_SECRET`. Secret JWT harus memiliki sedikitnya 32 byte. `APP_ORIGIN` lokal pada contoh harus cocok dengan origin Wrangler, biasanya `http://localhost:8787`. URL webhook notifikasi hanya diperlukan jika integrasinya digunakan.

4. Jalankan web melalui Worker lokal:

	```sh
	npm run build:web
	npx wrangler dev
	```

	Buka URL lokal yang ditampilkan Wrangler. Perintah build membuat direktori `dist` yang disajikan oleh konfigurasi assets Worker.

5. Untuk menjalankan Expo di perangkat atau emulator:

	```sh
	npm run dev
	```

	Pastikan `EXPO_PUBLIC_API_BASE_URL` menunjuk ke Worker yang dapat dijangkau perangkat, baik Worker lokal di jaringan yang sama maupun deployment development.

Jangan masukkan `SUPABASE_SERVICE_ROLE_KEY`, `APP_JWT_SECRET`, atau URL webhook ke variabel `EXPO_PUBLIC_*`. Nilai `EXPO_PUBLIC_*` ikut dibundel ke aplikasi.

## Database Supabase

Gunakan proyek staging terlebih dahulu dan buat backup sebelum mengubah database. Terapkan file di `supabase/migrations/` menurut urutan timestamp, satu kali per file. Ikuti [panduan keamanan Worker-only](supabase/WORKER_ONLY_SECURITY_SETUP.md) untuk urutan deployment: migrasi penguncian akses `20261015100000_lock_app_tables_to_worker.sql` dijalankan setelah Worker siap, karena migrasi tersebut mencabut akses tabel langsung dari role `anon` dan `authenticated`.

Persetujuan penggunaan aplikasi memerlukan migration `20261130160000_user_agreement_acceptance.sql` sebelum Worker dan aplikasi baru di-deploy. Pengguna yang belum menyetujui versi 1.0, termasuk akun lama, akan diarahkan ke perjanjian setelah login; persetujuan dan waktunya dicatat per akun.

Alur itinerary pengembalian Investigation memerlukan migration `20261123120000_daily_note_return_itinerary.sql` sebelum Worker dan aplikasi yang memuat fitur tersebut di-deploy. Migration ini membuat penyimpanan itinerary, daftar part, foto privat, serta RPC yang mewajibkan itinerary sebelum konfirmasi penerimaan unit. Untuk Investigation aktif lama dengan `created_by` kosong, identifikasi dan perbaiki pemiliknya secara manual sebelum pengembalian; itinerary hanya dapat diisi oleh pembuat yang teridentifikasi.

Reminder pajak kendaraan memerlukan migration `20261123160000_vehicle_tax_reminders.sql` sebelum Worker dan aplikasi yang memuat fitur ini di-deploy. Admin mengisi tanggal jatuh tempo pajak tahunan dan pajak 5 tahunan di data mobil. Pengingat muncul mulai H-7 di tab Service; konfirmasi hanya dapat dilakukan oleh Role 1 atau 2 dan memajukan jatuh tempo satu atau lima tahun. Mulai hari jatuh tempo, mobil berstatus Under Maintenance dan tidak tersedia untuk peminjaman sampai pajak dikonfirmasi.

Role 1 dan 2 dapat menyetujui atau menolak pengajuan Transportation dan Investigation. Terapkan migration `20261125120000_allow_role_2_approvals.sql` sebelum men-deploy versi Worker dan aplikasi yang memuat perubahan izin tersebut; Role 3 dan 4 tetap tidak memiliki izin approval.

Alasan penolakan Transportation dan Investigation memerlukan migration `20261201120000_add_request_rejection_comments.sql` sebelum men-deploy Worker dan aplikasi terbaru. Admin wajib memasukkan alasan (maksimal 500 karakter); alasan tersimpan pada request dan ditampilkan di card riwayat peminjam.

Fitur lupa password memerlukan migration `20261202090000_self_service_password_reset.sql` sebelum Worker dan aplikasi terbaru di-deploy. Pengguna meminta kode OTP yang dikirim ke email profil melalui Power Automate; kode berlaku 10 menit dan maksimal lima percobaan. Respons permintaan dibuat sama untuk username terdaftar maupun tidak agar tidak membocorkan keberadaan akun.

Filter ketersediaan mobil memerlukan migration `20261202170000_check_unit_availability_by_time.sql` sebelum Worker dan aplikasi terbaru di-deploy. Tanggal default adalah hari ini dan statusnya mencerminkan kondisi saat ini; jadwal berikutnya ditampilkan terpisah. Untuk tanggal lain, pilih jam mulai dan selesai untuk mengecek bentrok; jika jam belum dipilih, status mencakup seluruh hari dan jam booking ditampilkan. Unit baru bebas setelah pengembalian dikonfirmasi Admin. Pengecekan saat pengajuan memakai rentang tanggal dan jam yang sama di aplikasi dan database.

Saat mengajukan Transportation, pemohon dapat memilih filter Ganjil-Genap. Jika Ya, unit yang tersedia hanya ditampilkan bila digit terakhir angka plat cocok dengan ganjil/genap tanggal mulai rental. Pilih Tidak untuk menampilkan semua unit yang tersedia tanpa filter tersebut.

Jika submit Transportation gagal dengan error `operator does not exist: text = uuid`, jalankan migration `20261203140000_fix_rental_cycle_user_id_type.sql`. Migration ini memperbaiki pengecekan siklus aktif yang membandingkan `rental_records.user_id` (text) dengan ID user (uuid).

Reminder keterlambatan Transportation memerlukan migration `20261203160000_rental_delay_reminders.sql` dan secret `RENTAL_DELAY_AUTOMATION_URL`. Worker memeriksa rental yang telah melewati waktu pengembalian, belum dikonfirmasi kembali, dan itinerary akhirnya belum dikirim. Reminder pertama dikirim segera setelah status Delay terdeteksi; pengingat berikutnya dikirim pukul 10.00 WIB pada hari kerja, maksimal satu per rental per hari. Pengiriman berhenti setelah itinerary akhir di-submit, tidak menunggu persetujuan Admin. Cron Worker berjalan tiap menit untuk mendeteksi status Delay berdasarkan tanggal/jam pengembalian; pada akhir pekan Worker tidak mengirim reminder.

Flow Power Automate menggunakan trigger **When an HTTP request is received**. Kirim email ke alamat email akun peminjam (`users.email`), gunakan `recipient_name` sebagai nama penerima, dan sertakan `action_url` sebagai tautan ke tab Approval di aplikasi. Worker tidak menggunakan `renter_email` yang diisi pada pengajuan. Alamat profil akun belum memiliki status verifikasi email di aplikasi; pastikan alamat tersebut sudah diperiksa sebelum mengaktifkan flow.

Schema request untuk trigger Power Automate:

```json
{
  "type": "object",
  "properties": {
    "event": { "type": "string" },
    "idempotency_key": { "type": "string" },
    "rental_id": { "type": "string" },
    "email": { "type": "string" },
    "recipient_name": { "type": "string" },
    "car_name": { "type": "string" },
    "plate_number": { "type": ["string", "null"] },
    "end_date": { "type": "string" },
    "end_time": { "type": "string" },
    "reminder_date": { "type": "string" },
    "action_url": { "type": "string" }
  },
  "required": [
    "event",
    "idempotency_key",
    "rental_id",
    "email",
    "recipient_name",
    "car_name",
    "plate_number",
    "end_date",
    "end_time",
    "reminder_date",
    "action_url"
  ]
}
```

Serah-terima kunci dan pembatalan request Transportation/Investigation memerlukan migration `20261207130000_request_key_handover_and_cancellation.sql` sebelum Worker dan aplikasi terbaru di-deploy. Setelah request disetujui, unit tetap ditahan sampai Admin mengonfirmasi kunci benar-benar diserahkan. Pemohon dapat membatalkan request pending atau yang sudah disetujui tetapi belum diserahterimakan; alasan wajib diisi, pembatalan langsung membebaskan jadwal, dan pembatalan setelah kunci diserahkan ditolak. Pengiriman itinerary akhir dan konfirmasi penerimaan unit juga menunggu konfirmasi serah-terima untuk request baru. Nilai `key_handover_required` mempertahankan perilaku data lama; flow baru berlaku pada approval yang terjadi setelah migration.

Untuk email pemberitahuan pembatalan kepada Admin, siapkan flow Power Automate lain dengan trigger **When an HTTP request is received**, lalu atur secret `REQUEST_CANCELLATION_AUTOMATION_URL`. Worker akan mengirim payload berikut; tentukan penerima Admin di flow tersebut. Jika URL belum dikonfigurasi, pembatalan tetap tersimpan dan aplikasi menampilkan peringatan bahwa email Admin belum dikirim.

```json
{
  "type": "object",
  "properties": {
    "event": { "type": "string" },
    "request_type": { "type": "string" },
    "request_id": { "type": "string" },
    "requester_name": { "type": "string" },
    "requester_email": { "type": "string" },
    "reason": { "type": "string" },
    "action_url": { "type": "string" }
  },
  "required": [
    "event",
    "request_type",
    "request_id",
    "requester_name",
    "requester_email",
    "reason",
    "action_url"
  ]
}
```

Migrasi awal menyertakan akun demo. Jangan memakai akun atau password demo untuk deployment produksi; siapkan kredensial produksi yang unik dan verifikasi login sebelum membuka aplikasi ke pengguna.

### Bulk Onboarding User

Setelah migration `20261023100000_add_user_contact_profile.sql` dan `20261023110000_first_login_password_reset.sql` diterapkan, import akun melalui Supabase SQL Editor dengan fungsi `public.bulk_import_users`. Fungsi menerima array JSON dengan `username`, `role` (1-4), dan password sementara:

```sql
SELECT * FROM public.bulk_import_users(
	'[
		{"username":"staff001","role":3,"password":"TEMP-password-123"},
		{"username":"viewer001","role":4,"password":"TEMP-password-456"}
	]'::jsonb
);
```

Gunakan password sementara yang unik dan hanya untuk onboarding. Fungsi langsung menyimpan hash password, menandai akun agar wajib onboarding, serta tidak mengisi profil kontak. Jangan memasukkan password produksi yang dipakai ulang ke SQL Editor.

Saat login pertama, pengguna harus mengisi nama lengkap, email, nomor telepon, dan password baru. Aplikasi mengganti password sementara dengan hash password baru dan baru membuka fitur setelah proses selesai. Registrasi dari aplikasi tetap membuat akun normal yang tidak memerlukan reset pertama kali.

## Environment

### Aplikasi Expo

| Variabel | Kegunaan |
| --- | --- |
| `EXPO_PUBLIC_API_BASE_URL` | Origin Worker untuk aplikasi native. Untuk web pada origin Worker yang sama, aplikasi memakai origin browser bila variabel ini tidak diisi. |

### Cloudflare Worker

`SUPABASE_URL` dan `APP_ORIGIN` tersedia sebagai `vars` di `wrangler.jsonc`; pastikan nilainya cocok dengan proyek dan domain deployment Anda.

Konfigurasi Wrangler juga membatasi login menjadi 20 request per menit per IP dan 5 request per menit per username. Rate-limit binding Worker bersifat per lokasi Cloudflare dan eventually consistent; pertahankan aturan rate limiting WAF yang lebih luas untuk perlindungan lintas lokasi.

| Binding/secret | Wajib | Kegunaan |
| --- | --- | --- |
| `SUPABASE_SERVICE_ROLE_KEY` | Ya | Akses database server-side. Atur sebagai Worker secret, bukan `vars` atau variabel Expo. |
| `APP_JWT_SECRET` | Ya | Menandatangani token sesi; minimal 32 byte. Atur sebagai Worker secret. |
| `RENTAL_AUTOMATION_URL` | Tidak | URL webhook notifikasi rental. Atur sebagai Worker secret jika integrasi digunakan. |
| `INVESTIGATION_AUTOMATION_URL` | Tidak | URL webhook notifikasi Investigation setelah disetujui. Atur sebagai Worker secret jika integrasi digunakan. |
| `ADMIN_APPROVAL_AUTOMATION_URL` | Tidak | URL webhook Power Automate untuk notifikasi pengajuan Transportation dan Investigation yang menunggu approval. Atur sebagai Worker secret. |
| `PASSWORD_RESET_AUTOMATION_URL` | Untuk lupa password | URL webhook Power Automate khusus untuk mengirim kode reset password. Jangan gunakan flow notifikasi approval admin. |
| `RENTAL_DELAY_AUTOMATION_URL` | Untuk reminder Delay | URL webhook Power Automate untuk reminder itinerary akhir Transportation. Atur sebagai Worker secret. |
| `REQUEST_CANCELLATION_AUTOMATION_URL` | Untuk notifikasi pembatalan | URL webhook Power Automate untuk mengirim alasan pembatalan request ke Admin. Atur sebagai Worker secret. |

Atur secret deployment dengan Wrangler:

```sh
npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY
npx wrangler secret put APP_JWT_SECRET
npx wrangler secret put RENTAL_AUTOMATION_URL
npx wrangler secret put INVESTIGATION_AUTOMATION_URL
npx wrangler secret put ADMIN_APPROVAL_AUTOMATION_URL
npx wrangler secret put PASSWORD_RESET_AUTOMATION_URL
npx wrangler secret put RENTAL_DELAY_AUTOMATION_URL
npx wrangler secret put REQUEST_CANCELLATION_AUTOMATION_URL
```

Jalankan perintah webhook hanya jika integrasi notifikasi digunakan. Wrangler akan meminta nilai secret secara interaktif.

Flow Power Automate password reset menerima body JSON berikut, lalu mengirim `code` ke alamat `email`. Jangan masukkan URL webhook ke aplikasi atau variabel `EXPO_PUBLIC_*`.

```json
{
  "type": "object",
  "properties": {
    "email": { "type": "string" },
    "recipient_name": { "type": "string" },
    "code": { "type": "string" },
    "expires_in_minutes": { "type": "integer" }
  },
  "required": ["email", "recipient_name", "code", "expires_in_minutes"]
}
```

## Perintah

| Perintah | Kegunaan |
| --- | --- |
| `npm run dev` | Menjalankan Expo development server. |
| `npm run build:web` | Membuat export web Expo ke `dist`. |
| `npx wrangler dev` | Menjalankan Worker lokal dan menyajikan `dist`. |
| `npm test` | Menjalankan tes Worker. |
| `npm run typecheck` | Memeriksa tipe TypeScript. |
| `npm run lint` | Menjalankan ESLint. |
| `npm run deploy` | Build web lalu deploy Worker dan assets ke Cloudflare. |

Untuk deploy, login ke Cloudflare dengan Wrangler, periksa `APP_ORIGIN` dan `SUPABASE_URL` di `wrangler.jsonc`, atur secrets yang diperlukan, lalu jalankan `npm run deploy`.