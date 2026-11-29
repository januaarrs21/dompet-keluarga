# Dompet Keluarga

Aplikasi pengatur keuangan keluarga: transaksi (dengan foto bukti), anggaran, kartu kredit + pengingat bayar,
target tabungan, analisis waterfall, dan saran keuangan. Data tersimpan di **Google Sheets**, foto di
**Google Drive**, login dengan **Gmail**. Bisa dipasang di HP Android lewat Chrome → **Install app**.

## Susunan
| Bagian | Lokasi |
|---|---|
| Aplikasi (semua layar) | `src/routes/index.tsx` |
| Pengaturan Google (URL Apps Script & Client ID) | `src/routes/index.tsx`, cari `PENGATURAN GOOGLE SHEETS` |
| Server Google Sheets + Drive | `google-apps-script/Code.gs` (ditempel di Apps Script spreadsheet) |
| Ikon, manifest, service worker | `public/` |

## Online gratis lewat Vercel
1. Masuk ke https://vercel.com dengan akun GitHub → **Add New… → Project**.
2. Pilih repository **dompet-keluarga** → **Import** → **Deploy** (pengaturan bawaan sudah benar).
3. Catat alamatnya, mis. `https://dompet-keluarga.vercel.app`.
4. Google Cloud → Google Auth Platform → **Clients** → Dompet Keluarga → **Authorized JavaScript origins**
   → tambahkan alamat itu (tanpa `/` di akhir) → Save.
5. Buka alamat itu di Chrome HP → Masuk dengan Google → **Pasang**.

Setiap perubahan yang masuk ke GitHub otomatis dipublish ulang oleh Vercel.

## Menjalankan di komputer
```bash
npm install
npm run dev
```
Untuk login Google di komputer, tambahkan `http://localhost:5173` ke Authorized JavaScript origins.

## Menambah anggota keluarga
Tambahkan Gmail-nya di sheet **Anggota** pada spreadsheet "Dompet Keluarga". Semua anggota punya akses penuh.
