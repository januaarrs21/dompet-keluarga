/* Dompet Keluarga — service worker
 * Menyimpan tampilan aplikasi agar cepat dibuka & tetap terbuka saat sinyal lemah.
 * Data keuangan TIDAK disimpan di sini; data selalu diambil dari Google Sheets. */
const CACHE = "dompet-keluarga-v1";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;                       // simpan/ubah data tidak pernah disentuh
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;         // Google, Apps Script, dll. dilewati

  // Halaman: ambil versi terbaru dulu, pakai simpanan bila offline
  if (req.mode === "navigate") {
    e.respondWith(
      fetch(req)
        .then((res) => { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); return res; })
        .catch(() => caches.match(req).then((m) => m || caches.match("/"))),
    );
    return;
  }
  // File aplikasi (JS, CSS, ikon): pakai simpanan, sambil memperbarui di latar
  e.respondWith(
    caches.match(req).then((cached) => {
      const fresh = fetch(req)
        .then((res) => { if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); } return res; })
        .catch(() => cached);
      return cached || fresh;
    }),
  );
});
