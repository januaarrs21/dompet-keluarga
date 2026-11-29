/**
 * Dompet Keluarga — server Google Sheets + Google Drive (Google Apps Script)
 *
 * CARA PASANG (sekali saja):
 *  1. Buat Google Spreadsheet baru di Drive, beri nama "Dompet Keluarga".
 *  2. Menu Ekstensi → Apps Script. Hapus isi Code.gs, tempel seluruh file ini.
 *  3. Isi CLIENT_ID di bawah dengan OAuth Client ID dari Google Cloud (lihat panduan).
 *  4. Pilih fungsi "setup" di toolbar → Run → izinkan akses. Ini membuat sheet
 *     Data, Anggota, Transaksi, folder foto di Drive, dan data awal anggaran.
 *  5. Buka sheet "Anggota", tambahkan Gmail istri/suami (email Anda sudah terisi).
 *  6. Deploy → New deployment → jenis "Web app"
 *       Execute as: Me   |   Who has access: Anyone
 *     ("Anyone" diperlukan agar aplikasi bisa menghubungi script; keamanan tetap
 *      dijaga: setiap permintaan wajib membawa token login Google yang diverifikasi,
 *      dan hanya Gmail di sheet Anggota yang diterima.)
 *  7. Salin URL Web app (…/exec) ke VITE_GAS_URL di aplikasi.
 *  Setiap kali mengubah file ini: Deploy → Manage deployments → Edit → Version: New.
 */

const CLIENT_ID = 'ISI-CLIENT-ID.apps.googleusercontent.com';

const COLLECTIONS = ['txs', 'budgets', 'goals', 'cards', 'cats'];
const DATA_HEAD = ['key', 'collection', 'id', 'data', 'updated_at', 'updated_by', 'deleted'];
const VIEW_HEAD = ['ID', 'Tanggal', 'Jenis', 'Kategori', 'Nominal', 'Oleh', 'Catatan', 'Dibayar pakai kartu', 'Pelunasan kartu', 'Target tabungan', 'Foto'];
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_UPLOAD = 8 * 1024 * 1024;

/* ======================= Pintu masuk web app ======================= */

function doGet() {
  return ContentService.createTextOutput('Dompet Keluarga API aktif.');
}

function doPost(e) {
  try {
    const req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const email = verifyToken_(req.idToken);
    if (!email) return json_({ ok: false, error: 'auth' });
    if (!isFamily_(email)) return json_({ ok: false, error: 'not_family' });
    return json_({ ok: true, data: route_(req, email) });
  } catch (err) {
    return json_({ ok: false, error: String((err && err.message) || err) });
  }
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

function route_(req, email) {
  switch (req.action) {
    case 'me': return { email: email };
    case 'sync': return sync_(Number(req.since) || 0);
    case 'put': return withLock_(function () { return write_(req.collection, req.id, req.data, email, false); });
    case 'remove': return withLock_(function () { return write_(req.collection, req.id, null, email, true); });
    case 'upload': return upload_(req.base64, req.mime, email);
    case 'photo': return photo_(req.id);
  }
  throw new Error('aksi tidak dikenal');
}

/* ======================= Keamanan ======================= */

/** Verifikasi token login Google; kembalikan email (huruf kecil) atau null */
function verifyToken_(token) {
  if (!token || typeof token !== 'string') return null;
  const cache = CacheService.getScriptCache();
  const key = 'tok_' + Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, token));
  const hit = cache.get(key);
  if (hit) return hit;
  const res = UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(token), { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) return null;
  const p = JSON.parse(res.getContentText());
  const exp = Number(p.exp);
  if (p.aud !== CLIENT_ID || String(p.email_verified) !== 'true' || !p.email || exp * 1000 < Date.now()) return null;
  const email = String(p.email).toLowerCase();
  const ttl = Math.min(3600, Math.max(1, exp - Math.floor(Date.now() / 1000)));
  cache.put(key, email, ttl);
  return email;
}

function isFamily_(email) {
  const cache = CacheService.getScriptCache();
  let list = cache.get('anggota');
  if (!list) {
    const sh = sheet_('Anggota');
    const n = sh.getLastRow() - 1;
    const vals = n > 0 ? sh.getRange(2, 1, n, 1).getValues() : [];
    list = JSON.stringify(vals.map(function (r) { return String(r[0]).trim().toLowerCase(); }).filter(String));
    cache.put('anggota', list, 60);
  }
  return JSON.parse(list).indexOf(String(email).toLowerCase()) >= 0;
}

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}

/* ======================= Data ======================= */

/** Spreadsheet tempat script ini dipasang (harus dibuka dari menu Ekstensi → Apps Script di spreadsheet) */
function ss_() {
  const ss = SpreadsheetApp.getActive();
  if (!ss) throw new Error('Script ini belum terhubung ke spreadsheet. Buka spreadsheet "Dompet Keluarga" → menu Ekstensi (Extensions) → Apps Script, lalu tempel kode ini DI SANA dan jalankan setup lagi.');
  return ss;
}

function sheet_(name) {
  const sh = ss_().getSheetByName(name);
  if (!sh) throw new Error('sheet "' + name + '" tidak ada — jalankan setup');
  return sh;
}

/** Semua perubahan (semua koleksi) sejak waktu `since` (ms), termasuk yang dihapus */
function sync_(since) {
  const sh = sheet_('Data');
  const now = Date.now();
  const n = sh.getLastRow() - 1;
  const rows = [];
  if (n > 0) {
    sh.getRange(2, 1, n, DATA_HEAD.length).getValues().forEach(function (v) {
      const t = Number(v[4]);
      if (!(t > since)) return;
      const deleted = v[6] === true || v[6] === 'TRUE';
      if (deleted) rows.push({ c: v[1], id: Number(v[2]), del: true });
      else rows.push({ c: v[1], id: Number(v[2]), data: JSON.parse(v[3]) });
    });
  }
  return { rows: rows, now: now };
}

function write_(col, rawId, data, email, deleted) {
  if (COLLECTIONS.indexOf(col) < 0) throw new Error('koleksi tidak dikenal');
  const id = Number(rawId);
  if (!isFinite(id)) throw new Error('id tidak valid');
  const json = deleted ? '' : JSON.stringify(data);
  if (json.length > 49000) throw new Error('data terlalu besar');
  const sh = sheet_('Data');
  const key = col + ':' + id;
  const row = [key, col, id, json, Date.now(), email, deleted];
  const found = sh.getRange('A:A').createTextFinder(key).matchEntireCell(true).findNext();
  if (found) sh.getRange(found.getRow(), 1, 1, row.length).setValues([row]);
  else sh.appendRow(row);
  if (col === 'txs') updateView_(id, deleted ? null : data);
  return { t: row[4] };
}

/** Sheet "Transaksi" yang mudah dibaca manusia (diperbarui otomatis) */
function updateView_(id, tx) {
  const sh = ss_().getSheetByName('Transaksi');
  if (!sh) return;
  const found = sh.getRange('A:A').createTextFinder(String(id)).matchEntireCell(true).findNext();
  if (!tx) { if (found) sh.deleteRow(found.getRow()); return; }
  const photos = (tx.photos || []).filter(function (p) { return String(p).indexOf('gd:') === 0; })
    .map(function (p) { return 'https://drive.google.com/file/d/' + String(p).slice(3) + '/view'; }).join('\n');
  const row = [
    String(id), new Date(Number(tx.ts) || Date.now()), tx.kind || '', tx.cat || '', Number(tx.amount) || 0, tx.by || '', tx.note || '',
    tx.viaCard != null ? nameOf_('cards', tx.viaCard) : '',
    tx.cardId != null ? nameOf_('cards', tx.cardId) : '',
    tx.goalId != null ? nameOf_('goals', tx.goalId) : '',
    photos,
  ];
  if (found) sh.getRange(found.getRow(), 1, 1, row.length).setValues([row]);
  else sh.appendRow(row);
}

function nameOf_(col, id) {
  const found = sheet_('Data').getRange('A:A').createTextFinder(col + ':' + id).matchEntireCell(true).findNext();
  if (!found) return String(id);
  try { return JSON.parse(sheet_('Data').getRange(found.getRow(), 4).getValue()).name || String(id); } catch (e) { return String(id); }
}

/* ======================= Foto di Google Drive ======================= */

function folder_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('FOLDER_ID');
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) { /* folder dihapus → buat lagi */ } }
  const f = DriveApp.createFolder('Bukti Dompet Keluarga');
  props.setProperty('FOLDER_ID', f.getId());
  return f;
}

function upload_(b64, mime, email) {
  if (IMAGE_TYPES.indexOf(mime) < 0) throw new Error('tipe file tidak didukung');
  const bytes = Utilities.base64Decode(String(b64 || ''));
  if (!bytes.length || bytes.length > MAX_UPLOAD) throw new Error('ukuran foto tidak valid');
  const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
  const stamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyyMMdd-HHmmss');
  const file = folder_().createFile(Utilities.newBlob(bytes, mime, 'bukti-' + stamp + '.' + ext));
  file.setDescription('Diunggah oleh ' + email);
  return { id: file.getId() };
}

/** Kirim foto ke aplikasi — hanya file di dalam folder bukti */
function photo_(id) {
  const file = DriveApp.getFileById(String(id));
  const folderId = folder_().getId();
  const parents = file.getParents();
  let inside = false;
  while (parents.hasNext()) if (parents.next().getId() === folderId) { inside = true; break; }
  if (!inside) throw new Error('akses ditolak');
  const blob = file.getBlob();
  return { mime: blob.getContentType(), base64: Utilities.base64Encode(blob.getBytes()) };
}

/* ======================= Setup awal ======================= */

function setup() {
  const ss = ss_();
  const make = function (name, head) {
    let sh = ss.getSheetByName(name);
    if (!sh) sh = ss.insertSheet(name);
    if (sh.getLastRow() === 0) { sh.appendRow(head); sh.setFrozenRows(1); sh.getRange(1, 1, 1, head.length).setFontWeight('bold'); }
    return sh;
  };
  const data = make('Data', DATA_HEAD);
  data.getRange('A:A').setNumberFormat('@');
  const anggota = make('Anggota', ['Email']);
  const view = make('Transaksi', VIEW_HEAD);
  view.getRange('A:A').setNumberFormat('@');
  view.getRange('B:B').setNumberFormat('dd/mm/yyyy hh:mm');
  view.getRange('E:E').setNumberFormat('#,##0');

  const me = Session.getActiveUser().getEmail();
  if (me && anggota.getLastRow() < 2) anggota.appendRow([me]);

  if (data.getLastRow() < 2) {
    const budgets = [['Mba', 5000], ['Ms Khansa', 1600], ['SPP', 600], ['Daycare', 1200], ['Catering Nadine', 240], ['Listrik', 500],
      ['Internet & Subscription', 420, 'Oxygen, Netflix, YouTube, Spotify'], ['Cicilan Mobil', 5000], ['Ngaji Nadine', 400],
      ['Uang Ortu', 2000], ['Belanja Bulanan', 1300], ['Belanja Mingguan', 2800], ['Gas & Aqua', 300], ['Kartu Kredit', 4800],
      ['Belanja Baju Mama', 3000], ['Les Lia', 1500, 'per 3 bulan'], ['Tabungan', 5000, 'Nabung']];
    const now = Date.now();
    const rows = budgets.map(function (b, i) {
      const d = { id: i + 1, name: b[0], amount: b[1] * 1000 };
      if (b[2]) d.note = b[2];
      return ['budgets:' + (i + 1), 'budgets', i + 1, JSON.stringify(d), now, 'setup', false];
    });
    [[1, 'Dana Darurat', 30000000, 12500000], [2, 'Biaya Sekolah', 15000000, 9000000], [3, 'Liburan Keluarga', 8000000, 2000000]]
      .forEach(function (g) { rows.push(['goals:' + g[0], 'goals', g[0], JSON.stringify({ id: g[0], name: g[1], target: g[2], saved: g[3] }), now, 'setup', false]); });
    data.getRange(2, 1, rows.length, DATA_HEAD.length).setValues(rows);
  }
  folder_();
  const sheet1 = ss.getSheetByName('Sheet1') || ss.getSheetByName('Lembar1');
  if (sheet1 && sheet1.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(sheet1);
  Logger.log('Setup selesai. Folder foto: ' + folder_().getUrl());
}
