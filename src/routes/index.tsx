import { createFileRoute } from "@tanstack/react-router";
import type { Session, SupabaseClient } from "@supabase/supabase-js";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "Family Wallet — Household Finance" },
      { name: "description", content: "Track family income, expenses, budgets, debts and savings goals." },
      // agar bisa dipasang sebagai aplikasi di HP (Chrome → Install app)
      { name: "theme-color", content: "#4f46e5" },
      { name: "mobile-web-app-capable", content: "yes" },
      { name: "apple-mobile-web-app-capable", content: "yes" },
      { name: "apple-mobile-web-app-title", content: "Wallet" },
    ],
    links: [
      { rel: "manifest", href: "/manifest.webmanifest" },
      { rel: "icon", type: "image/png", sizes: "192x192", href: "/icons/icon-192.png" },
      { rel: "apple-touch-icon", href: "/icons/apple-touch-icon.png" },
    ],
  }),
  component: App,
});

type Member = "Suami" | "Istri" | "Keluarga";
const MEMBERS = ["Keluarga", "Suami", "Istri"] as const;
/** Warna lencana tiap pencatat */
const MEMBER_BG: Record<Member, string> = { Suami: "bg-suami", Istri: "bg-istri", Keluarga: "bg-keluarga" };
const memberBg = (m: string) => MEMBER_BG[m as Member] ?? "bg-muted-foreground";
/** English display labels. Stored values stay Indonesian so existing data keeps working. */
const MEMBER_LABEL: Record<Member, string> = { Keluarga: "Family", Suami: "Papa", Istri: "Mama" };
const MEMBER_INITIAL: Record<Member, string> = { Keluarga: "F", Suami: "P", Istri: "M" };
const ml = (m: string) => MEMBER_LABEL[m as Member] ?? m;
type Kind = "Pemasukan" | "Pengeluaran";
const KIND_LABEL: Record<Kind, string> = { Pemasukan: "Income", Pengeluaran: "Expense" };
/** Display names for built-in categories */
const CAT_LABEL: Record<string, string> = { Gaji: "Salary", "Tarik Tabungan": "Savings withdrawal" };
const cl = (c: string) => CAT_LABEL[c] ?? c;
type Cat = string;
type Budget = { id: number; name: string; amount: number; note?: string | undefined; /** simbol pilihan pengguna */ icon?: string | undefined; /** penanggung pos ini; kosong = Keluarga */ owner?: Member | undefined;
  /** tanggal mulai periode khusus pos ini (1–31); kosong = ikut tanggal gajian penanggung */ startDay?: number | undefined };
/** Kategori tambahan (tanpa anggaran). iconOnly = hanya menyimpan simbol untuk kategori bawaan (mis. Gaji) */
type CatRow = { id: number; name: string; icon?: string | undefined; iconOnly?: boolean | undefined;
  /** baris pengaturan anggota (bukan kategori): estimasi pemasukan per bulan & tanggal gajian */ incomeFor?: Member | undefined; amount?: number | undefined; startDay?: number | undefined };
const isCatRow = (r: CatRow) => !r.iconOnly && !r.incomeFor;
const k = (n: number) => n * 1000;
const initialBudgets: Budget[] = [
  ["Mba", 5000], ["Ms Khansa", 1600], ["SPP", 600], ["Daycare", 1200], ["Catering Nadine", 240], ["Listrik", 500],
  ["Internet & Subscription", 420, "Oxygen, Netflix, YouTube, Spotify"], ["Cicilan Mobil", 5000], ["Ngaji Nadine", 400],
  ["Uang Ortu", 2000], ["Belanja Bulanan", 1300], ["Belanja Mingguan", 2800], ["Gas & Aqua", 300], ["Kartu Kredit", 4800],
  ["Belanja Baju Mama", 3000], ["Les Lia", 1500, "per 3 bulan"], ["Tabungan", 5000, "Nabung"],
].map(([name, amt, note], i) => ({ id: i + 1, name: name as string, amount: k(amt as number), note: note as string | undefined }));
type Tx = { id: number; amount: number; kind: Kind; cat: Cat; by: Member; note: string; date: string; ts: number;
  /** pelunasan tagihan kartu kredit ini */ cardId?: number | undefined;
  /** belanja yang dibayar pakai kartu kredit ini */ viaCard?: number | undefined;
  /** setor (Pengeluaran) / tarik (Pemasukan) target tabungan ini */ goalId?: number | undefined;
  /** foto bukti: "asset:<id>" (tersimpan di cloud) atau data URL (tersimpan di HP) */ photos?: string[] | undefined };
type Goal = { id: number; name: string; target: number; /** saldo awal; saldo sebenarnya = saldo awal + setoran − penarikan */ saved: number };
const WITHDRAW = "Tarik Tabungan";

const rp = (n: number) => (n < 0 ? "−Rp " : "Rp ") + Math.abs(Math.round(n)).toLocaleString("id-ID");
const today = () => new Date().toLocaleDateString("en-GB", { day: "numeric", month: "short" });
const ICONS: Record<string, string> = { Mba: "🧹", "Ms Khansa": "👩‍🏫", SPP: "🏫", Daycare: "🧸", "Catering Nadine": "🍱", Listrik: "💡", "Internet & Subscription": "📶", "Cicilan Mobil": "🚗", "Ngaji Nadine": "📖", "Uang Ortu": "👵", "Belanja Bulanan": "🛒", "Belanja Mingguan": "🥬", "Gas & Aqua": "💧", "Kartu Kredit": "💳", "Belanja Baju Mama": "👗", "Les Lia": "🎹", Tabungan: "🏦", Gaji: "💼", "Tarik Tabungan": "🏧" };
/** Simbol pilihan pengguna (dari pos anggaran & kategori), diperbarui setiap render aplikasi */
let customIcons: Record<string, string> = {};
const ICON = new Proxy(ICONS, { get: (o, key: string) => customIcons[key] ?? o[key] ?? "🏷️" });
/** Periode anggaran bulanan yang dimulai tanggal `day` (mis. tanggal gajian) dan memuat waktu `ts` */
function periodAt(day: number, ts = Date.now()) {
  const d = new Date(ts);
  const mk = (y: number, m: number) => new Date(y, m, Math.min(day, new Date(y, m + 1, 0).getDate()));
  let start = mk(d.getFullYear(), d.getMonth());
  if (start.getTime() > ts) start = mk(d.getFullYear(), d.getMonth() - 1);
  const next = mk(start.getFullYear(), start.getMonth() + 1);
  const days = Math.round((next.getTime() - start.getTime()) / 86400000);
  const dayNo = Math.min(days, Math.floor((ts - start.getTime()) / 86400000) + 1);
  return { start: start.getTime(), end: next.getTime() - 1, days, dayNo, label: `${fmtDate(start.getTime())} – ${fmtDate(next.getTime() - 86400000)}` };
}
const clampDayNum = (v: unknown) => { const n = Math.round(Number(v)); return n >= 1 && n <= 31 ? n : undefined; };

/** Kategori bawaan yang tidak bisa dihapus */
const FIXED_CATS = new Set(["Gaji", "Tarik Tabungan"]);
/** Pilihan simbol untuk kategori, anggaran & utang */
const ICON_CHOICES = [
  "🏠", "🛒", "🥬", "🍱", "🍽️", "☕", "🍼", "🧹", "👩‍🏫", "🏫", "🧸", "📖", "🎹", "⚽", "🎨", "🎮",
  "📶", "📱", "💡", "💧", "🔥", "🧺", "🚗", "🏍️", "⛽", "🚌", "🛠️", "🔧", "💊", "🏥", "👶", "👵",
  "👗", "👟", "💇", "💄", "🎁", "🕌", "🤲", "❤️", "✈️", "🏖️", "🎬", "🐱", "🌱", "📚", "🧾", "📦",
  "💳", "🏦", "💰", "💼", "📈", "🪙", "🏧", "🛡️", "🏷️", "⭐",
];

const DAY = 86400000;
const startToday = () => { const d = new Date(); d.setHours(12, 0, 0, 0); return d.getTime(); };
const fmtDate = (ts: number) => new Date(ts).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
function makeHistory(): Tx[] {
  const now = startToday(); let seed = 7; const rnd = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
  const out: Tx[] = []; let id = 1;
  const push = (daysAgo: number, amount: number, kind: Kind, cat: string, by: Member, note: string, extra: Partial<Tx> = {}) => {
    const ts = now - daysAgo * DAY; out.push({ id: id++, amount, kind, cat, by, note, ts, date: fmtDate(ts), ...extra });
  };
  for (let m = 0; m < 12; m++) {
    const base = m * 30;
    push(base + 2, 8500000, "Pemasukan", "Gaji", "Suami", "Gaji bulanan");
    push(base + 2, 6000000, "Pemasukan", "Gaji", "Istri", "Gaji bulanan");
    push(base + 1, 500000, "Pengeluaran", "Tabungan", "Suami", "Setor Dana Darurat", { goalId: 1 });
    push(base + 5, 750000 + Math.round(rnd() * 3) * 50000, "Pengeluaran", "Listrik", "Suami", "Token listrik");
    push(base + 8, 600000, "Pengeluaran", "SPP", "Istri", "SPP sekolah");
    push(base + 10, 1300000, "Pengeluaran", "Belanja Bulanan", "Istri", "Belanja bulanan");
    push(base + 12, 5000000, "Pengeluaran", "Cicilan Mobil", "Suami", "Cicilan mobil");
    for (let w = 0; w < 4; w++) push(base + w * 7 + 1, 500000 + Math.round(rnd() * 10) * 30000, "Pengeluaran", "Belanja Mingguan", w % 2 ? "Suami" : "Istri", "Pasar mingguan");
  }
  return out.sort((x, y) => y.ts - x.ts);
}
const initialTx: Tx[] = ([
  ...makeHistory(),
  { id: 900001, amount: 1500000, kind: "Pengeluaran", cat: "Kartu Kredit", by: "Istri", note: "Bayar Kartu Kredit BCA", ts: startToday() - 3 * DAY, date: fmtDate(startToday() - 3 * DAY), cardId: 1 },
  { id: 900002, amount: 450000, kind: "Pengeluaran", cat: "Belanja Baju Mama", by: "Istri", note: "Baju anak", ts: startToday() - 2 * DAY, date: fmtDate(startToday() - 2 * DAY), viaCard: 1 },
  { id: 900003, amount: 186000, kind: "Pengeluaran", cat: "Internet & Subscription", by: "Suami", note: "Netflix + Spotify", ts: startToday() - 6 * DAY, date: fmtDate(startToday() - 6 * DAY), viaCard: 1 },
] satisfies Tx[]).sort((x, y) => y.ts - x.ts);
const initialGoals: Goal[] = [
  { id: 1, name: "Dana Darurat", target: 30000000, saved: 6500000 },
  { id: 2, name: "Biaya Sekolah", target: 15000000, saved: 9000000 },
  { id: 3, name: "Liburan Keluarga", target: 8000000, saved: 2000000 },
];

/* ---------- Utang: kartu kredit & pinjaman/cicilan ---------- */
type Remind = { on: boolean; days: number[]; time: string };
type DebtKind = "kartu" | "pinjaman";
/** Satu utang. Nama tipe tetap "Card" agar data lama (kartu kredit) tetap terbaca. */
type Card = {
  id: number; name: string; limit: number; bill: number; unbilled: number; dueDay: number; billSetAt: number; remind: Remind;
  /** jenis utang; data lama tanpa kolom ini = kartu kredit */ kind?: DebtKind | undefined;
  /** pinjaman: cicilan per bulan · kartu: rencana bayar per bulan (kosong = bayar penuh) */ installment?: number | undefined;
  /** bunga per bulan dalam persen, mis. 1.75 */ rate?: number | undefined;
  /** simbol pilihan pengguna */ icon?: string | undefined;
};
const debtKind = (c: Card): DebtKind => c.kind ?? "kartu";
/** Kategori anggaran yang dipakai saat membayar utang ini */
const payCatOf = (c: Card) => (debtKind(c) === "kartu" ? "Kartu Kredit" : c.name);
const initialCards: Card[] = [
  { id: 1, name: "Kartu Kredit BCA", limit: 25000000, bill: 4800000, unbilled: 614000, dueDay: 5, billSetAt: startToday() - 8 * DAY, remind: { on: true, days: [3, 1, 0], time: "08:00" }, rate: 1.75 },
  { id: 2, kind: "pinjaman", name: "Cicilan Mobil", limit: 0, bill: 90000000, unbilled: 0, dueDay: 15, billSetAt: startToday() - 40 * DAY, installment: 5000000, rate: 0, remind: { on: true, days: [3, 0], time: "08:00" } },
];
const clampDay = (y: number, m: number, d: number) => new Date(y, m, Math.min(d, new Date(y, m + 1, 0).getDate()));
const addMonths = (d: Date, n: number, day: number) => clampDay(d.getFullYear(), d.getMonth() + n, day);
/** Tanggal jatuh tempo pertama pada/sesudah ts */
function dueAfter(ts: number, dueDay: number) {
  const s = new Date(ts); s.setHours(0, 0, 0, 0);
  const d = clampDay(s.getFullYear(), s.getMonth(), dueDay);
  return d < s ? clampDay(s.getFullYear(), s.getMonth() + 1, dueDay) : d;
}
/** Simulasi pelunasan: berapa kali bayar & total bunga bila rutin bayar `pay` per bulan */
function simulatePayoff(balance: number, pay: number, ratePct: number) {
  const r = Math.max(0, ratePct) / 100;
  if (balance <= 0) return { months: 0, interest: 0, never: false };
  if (pay <= 0 || pay <= balance * r) return { months: Infinity, interest: Infinity, never: true };
  let b = balance, m = 0, interest = 0;
  while (b > 0.5 && m < 600) { const i = b * r; interest += i; b = b + i - pay; m++; }
  return m >= 600 ? { months: Infinity, interest: Infinity, never: true } : { months: m, interest, never: false };
}
function debtStatus(c: Card, txs: Tx[], now = Date.now()) {
  const kind = debtKind(c);
  const t0 = new Date(now); t0.setHours(0, 0, 0, 0);
  const mine = txs.filter((t) => t.cardId === c.id && t.kind === "Pengeluaran");
  const payments = mine.filter((t) => t.ts >= c.billSetAt).sort((a, b) => b.ts - a.ts);
  const paid = payments.reduce((s, t) => s + t.amount, 0);
  // kartu: belanja pakai kartu sejak tagihan terakhir = pemakaian baru (belum ditagih)
  const purchases = kind === "kartu" ? txs.filter((t) => t.viaCard === c.id && t.ts >= c.billSetAt).sort((a, b) => b.ts - a.ts) : [];
  const unbilledTotal = kind === "kartu" ? c.unbilled + purchases.reduce((s, t) => s + t.amount, 0) : 0;
  let sisa: number, due: Date, total: number;
  if (kind === "kartu") {
    sisa = Math.max(0, c.bill - paid);           // tagihan yang harus dibayar sekarang
    due = dueAfter(c.billSetAt, c.dueDay);
    total = sisa + unbilledTotal;                 // seluruh utang di kartu
  } else {
    total = Math.max(0, c.bill - paid);           // sisa utang pinjaman
    due = dueAfter(now, c.dueDay);
    const prev = clampDay(due.getFullYear(), due.getMonth() - 1, c.dueDay);
    const paidPeriod = payments.filter((t) => t.ts >= prev.getTime() + DAY).reduce((s, t) => s + t.amount, 0);
    sisa = total <= 0 ? 0 : Math.max(0, Math.min(c.installment || total, total) - paidPeriod);
  }
  const daysLeft = Math.round((due.getTime() - t0.getTime()) / DAY);
  const sisaLimit = kind === "kartu" ? Math.max(0, c.limit - total) : 0;
  // rencana bayar per bulan: cicilan / rencana kartu / rata-rata bayar 3 bulan terakhir / bayar penuh
  const recent = mine.filter((t) => t.ts >= now - 91 * DAY);
  const recentMonths = new Set(recent.map((t) => { const d = new Date(t.ts); return d.getFullYear() * 12 + d.getMonth(); })).size;
  const recentAvg = recentMonths ? recent.reduce((s, t) => s + t.amount, 0) / recentMonths : 0;
  const plan = c.installment || (kind === "kartu" ? recentAvg || total : 0);
  const planSource: "cicilan" | "rencana" | "rata-rata" | "penuh" | "kosong" =
    c.installment ? (kind === "kartu" ? "rencana" : "cicilan") : kind === "kartu" ? (recentAvg ? "rata-rata" : "penuh") : "kosong";
  const sim = simulatePayoff(total, plan, c.rate ?? 0);
  const firstDue = sisa > 0 ? due : addMonths(due, 1, c.dueDay);
  const payoff = sim.never || sim.months === 0 ? null : addMonths(firstDue, sim.months - 1, c.dueDay);
  return { kind, payments, paid, sisa, due, daysLeft, sisaLimit, purchases, unbilledTotal, total, plan, planSource, sim, payoff, firstDue };
}
type DebtSt = ReturnType<typeof debtStatus>;
const statusText = (st: DebtSt) =>
  st.total <= 0 ? "Paid off 🎉"
  : st.sisa <= 0 ? (st.kind === "kartu" ? "Bill paid" : "Paid this month")
  : st.daysLeft < 0 ? `${-st.daysLeft} days overdue` : st.daysLeft === 0 ? "Due today" : st.daysLeft === 1 ? "Due tomorrow" : `Due in ${st.daysLeft} days`;
const monthYear = (d: Date) => d.toLocaleDateString("en-GB", { month: "long", year: "numeric" });
const monthsText = (n: number) => (n < 12 ? `${n} month${n === 1 ? "" : "s"}` : `${Math.floor(n / 12)} yr${n % 12 ? ` ${n % 12} mo` : ""}`);

/* ---------- Aturan integrasi transaksi ---------- */
/** Pemasukan sungguhan (bukan penarikan tabungan) */
const isRealIncome = (t: Tx) => t.kind === "Pemasukan" && t.goalId == null;
/** Gaji = pemasukan yang direncanakan; pemasukan lain (bonus, sampingan, hadiah, refund) = di luar rencana */
const SALARY_RE = /gaji|salary|payroll/i; // mis. "Gaji", "Gaji Mama", "Salary"
const isSalary = (t: Tx) => isRealIncome(t) && SALARY_RE.test(t.cat);
const isExtraIncome = (t: Tx) => isRealIncome(t) && !SALARY_RE.test(t.cat);
/** Pengeluaran kas untuk konsumsi: tanpa setoran tabungan & tanpa belanja kartu (yang baru jadi kas keluar saat tagihan dibayar) */
const isSpend = (t: Tx) => t.kind === "Pengeluaran" && t.viaCard == null && t.goalId == null;
/** Pengaruh ke saldo kas: belanja pakai kartu tidak mengurangi kas */
const cashDelta = (t: Tx) => (t.viaCard != null ? 0 : t.kind === "Pemasukan" ? t.amount : -t.amount);
const goalSaved = (g: Goal, txs: Tx[]) => g.saved + txs.filter((t) => t.goalId === g.id).reduce((s, t) => s + (t.kind === "Pengeluaran" ? t.amount : -t.amount), 0);
const parseTime = (s: string) => { const [h, m] = s.split(":").map(Number); return [h ?? 8, m ?? 0] as const; };

/* ---------- Penyimpanan lokal (data tidak hilang saat refresh) ---------- */
const store = {
  get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* abaikan */ } },
};
/* ---------- Sinkronisasi ----------
 * Urutan penyimpanan:
 *  0. Google Sheets + Google Drive — bila VITE_GAS_URL & VITE_GOOGLE_CLIENT_ID diisi.
 *     Login pakai Gmail; hanya Gmail di sheet "Anggota" yang diterima (semua akses penuh).
 *  1. Supabase — bila VITE_SUPABASE_URL & VITE_SUPABASE_PUBLISHABLE_KEY (atau _ANON_KEY) diisi.
 *     Wajib login; hanya email di tabel family_members yang bisa baca & ubah (semua akses penuh).
 *  2. Database bersama Claude — bila dibuka sebagai aplikasi yang dipublish di Claude.
 *  3. Browser HP (localStorage) — selain itu. */
const ENV: Record<string, string | undefined> = (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {};
const SB_URL = ENV.VITE_SUPABASE_URL;
const SB_KEY = ENV.VITE_SUPABASE_PUBLISHABLE_KEY ?? ENV.VITE_SUPABASE_ANON_KEY;
/**
 * ===== PENGATURAN GOOGLE SHEETS =====
 * Tempel di sini bila tidak memakai file .env. Kedua nilai ini aman untuk publik:
 * data tetap terlindungi oleh login Gmail + daftar di sheet "Anggota".
 */
const CONFIG = {
  /** URL Web app dari Apps Script (berakhiran /exec) */
  GAS_URL: "https://script.google.com/macros/s/AKfycbyEh8UXBiide6F_t4QIZPcAQ8WyNTI4ZtPgVbAeOUuRfm1FmEj9CH4SUOYZ9Y4Q_k9o/exec",
  /** OAuth Client ID dari Google Cloud (…apps.googleusercontent.com) */
  GOOGLE_CLIENT_ID: "1059694064184-6hjb8u4qvu6p4lod6t5mhbsmnelpl43i.apps.googleusercontent.com",
};
const GAS_URL = ENV.VITE_GAS_URL || CONFIG.GAS_URL;
const G_CLIENT = ENV.VITE_GOOGLE_CLIENT_ID || CONFIG.GOOGLE_CLIENT_ID;
const GD_ON = Boolean(GAS_URL && G_CLIENT);
const SB_ON = !GD_ON && Boolean(SB_URL && SB_KEY);
const BUCKET = "bukti";
let sbP: Promise<SupabaseClient> | null = null;
const getSb = () => (sbP ??= import("@supabase/supabase-js").then((m) => m.createClient(SB_URL ?? "", SB_KEY ?? "")));

type DbDoc = { id: string; data(): Record<string, unknown> | undefined };
type DbRef = { set(d: Record<string, unknown>): Promise<void>; delete(): Promise<void> };
type DbCol = { doc(id: string): DbRef; onSnapshot(next: (s: { docs: DbDoc[]; metadata: { fromCache: boolean } }) => void, err?: (e: { code: string; message: string }) => void): () => void };
type ClaudeDb = { collection(path: string): DbCol };
type ClaudeAssets = { upload(b: Blob, o?: { type?: string }): Promise<{ id: string; url: string }> };
type ClaudeHost = { use(name: string): Promise<unknown> };
const host = (): ClaudeHost | null => {
  if (typeof window === "undefined") return null;
  const c = (window as unknown as { claude?: Partial<ClaudeHost> }).claude;
  return c && typeof c.use === "function" ? (c as ClaudeHost) : null;
};

/** Error yang dibawa ke status sinkron */
type SyncErr = { msg: string; code?: string };

/* ---- Google: login Gmail + Apps Script ---- */
type GTok = { token: string; exp: number; email: string };
type Gis = { accounts: { id: {
  initialize(o: Record<string, unknown>): void;
  renderButton(el: HTMLElement, o: Record<string, unknown>): void;
  prompt(): void;
  disableAutoSelect(): void;
} } };
const gauth = {
  tok: null as GTok | null,
  subs: new Set<() => void>(),
};
if (GD_ON) {
  try { const t = JSON.parse(store.get("dk-gtok") || "null") as GTok | null; if (t && t.exp > Date.now() + 60000) gauth.tok = t; } catch { /* abaikan */ }
}
function setTok(t: GTok | null) {
  gauth.tok = t;
  store.set("dk-gtok", t ? JSON.stringify(t) : "null");
  gauth.subs.forEach((f) => f());
}
function onCredential(jwt: string) {
  try {
    const part = (jwt.split(".")[1] ?? "").replace(/-/g, "+").replace(/_/g, "/");
    const p = JSON.parse(atob(part)) as { email?: string; exp?: number };
    setTok({ token: jwt, exp: (p.exp ?? 0) * 1000, email: (p.email ?? "").toLowerCase() });
  } catch { setTok(null); }
}
let gisP: Promise<Gis> | null = null;
function loadGis(): Promise<Gis> {
  return (gisP ??= new Promise<Gis>((res, rej) => {
    const ready = () => {
      const g = (window as unknown as { google?: Gis }).google;
      if (!g?.accounts?.id) { rej(new Error("gis")); return; }
      g.accounts.id.initialize({ client_id: G_CLIENT, callback: (r: { credential: string }) => onCredential(r.credential), auto_select: true, use_fedcm_for_prompt: true, cancel_on_tap_outside: false });
      res(g);
    };
    if ((window as unknown as { google?: Gis }).google?.accounts?.id) { ready(); return; }
    const sc = document.createElement("script");
    sc.src = "https://accounts.google.com/gsi/client"; sc.async = true;
    sc.onload = ready; sc.onerror = () => { gisP = null; rej(new Error("gis")); };
    document.head.appendChild(sc);
  }));
}
function gdSignOut() {
  void loadGis().then((g) => g.accounts.id.disableAutoSelect(), () => undefined);
  setTok(null);
}
/** Panggil server Apps Script. Content-Type text/plain = tanpa preflight CORS */
async function gas<T>(action: string, payload: Record<string, unknown> = {}): Promise<T> {
  const t = gauth.tok;
  if (!t || t.exp < Date.now()) { if (t) setTok(null); throw { msg: "Session expired, please sign in again", code: "auth" } satisfies SyncErr; }
  let j: { ok: boolean; error?: string; data?: T };
  try {
    const res = await fetch(GAS_URL ?? "", { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify({ ...payload, action, idToken: t.token }) });
    j = (await res.json()) as typeof j;
  } catch { throw { msg: "Can't reach Google, check your connection", code: "net" } satisfies SyncErr; }
  if (!j.ok) {
    if (j.error === "auth") setTok(null);
    throw { code: j.error ?? "x", msg: j.error === "not_family" ? "Your Gmail is not on the Anggota (members) sheet yet" : j.error === "auth" ? "Session expired, please sign in again" : "Failed: " + (j.error ?? "unknown error") } satisfies SyncErr;
  }
  return j.data as T;
}

/** Google Sheets: satu penarikan data untuk semua koleksi, tiap 15 detik & saat aplikasi dibuka lagi */
function gdriveBackend(): Backend {
  const rows = new Map<string, Map<number, unknown>>();
  const subs = new Map<string, { next: (r: unknown[], fresh: boolean) => void; fail: (m: string) => void }>();
  const pending = new Map<string, number>();
  let since = 0;
  let loaded = false;
  let busy = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  const bucket = (c: string) => { let m = rows.get(c); if (!m) { m = new Map(); rows.set(c, m); } return m; };
  const emit = (c: string) => subs.get(c)?.next([...bucket(c).values()], true);
  const pull = async () => {
    if (busy || !subs.size || (loaded && document.visibilityState === "hidden")) return;
    busy = true;
    try {
      const d = await gas<{ rows: { c: string; id: number; data?: unknown; del?: boolean }[]; now: number }>("sync", { since });
      const touched = new Set<string>(loaded ? [] : [...subs.keys()]);
      for (const r of d.rows) {
        if (pending.get(`${r.c}:${r.id}`)) continue; // perubahan kita sendiri belum terkirim → jangan ditimpa
        if (r.del) bucket(r.c).delete(r.id); else bucket(r.c).set(r.id, r.data);
        touched.add(r.c);
      }
      since = d.now - 5000; // tumpang tindih 5 dtk agar tidak ada perubahan terlewat
      loaded = true;
      touched.forEach(emit);
    } catch (e) {
      subs.forEach((s) => s.fail((e as Partial<SyncErr>).msg ?? "Couldn't load data"));
    } finally { busy = false; }
  };
  const onShow = () => { if (document.visibilityState === "visible") void pull(); };
  const track = async (key: string, job: () => Promise<unknown>) => {
    pending.set(key, (pending.get(key) ?? 0) + 1);
    try { await job(); } finally { pending.set(key, (pending.get(key) ?? 1) - 1); }
  };
  return {
    watch(name, next, fail) {
      subs.set(name, { next, fail });
      if (loaded) emit(name); else void pull();
      if (!timer) { timer = setInterval(() => void pull(), 15000); document.addEventListener("visibilitychange", onShow); }
      return () => {
        subs.delete(name);
        if (!subs.size && timer) { clearInterval(timer); timer = null; document.removeEventListener("visibilitychange", onShow); }
      };
    },
    put: (name, id, v) => track(`${name}:${id}`, async () => { bucket(name).set(id, v); await gas("put", { collection: name, id, data: v }); }),
    remove: (name, id) => track(`${name}:${id}`, async () => { bucket(name).delete(id); await gas("remove", { collection: name, id }); }),
    async upload(b) {
      const b64 = (await blobToDataUrl(b)).split(",")[1] ?? "";
      return "gd:" + (await gas<{ id: string }>("upload", { mime: "image/jpeg", base64: b64 })).id;
    },
  };
}
type Backend = {
  /** `fresh`: data sudah dikonfirmasi server (bukan salinan lama) */
  watch(name: string, next: (rows: unknown[], fresh: boolean) => void, fail: (msg: string) => void): () => void;
  put(name: string, id: number, v: Record<string, unknown>): Promise<void>;
  remove(name: string, id: number): Promise<void>;
  /** Unggah foto, kembalikan referensinya ("sb:<path>" / "asset:<id>"); null = simpan di dalam data */
  upload: ((b: Blob) => Promise<string>) | null;
};

async function supabaseBackend(): Promise<Backend> {
  const sb = await getSb();
  const fail = (code: string | undefined): SyncErr => ({ msg: code === "42501" ? "Your email is not registered as a family member" : "Couldn't save, please try again" });
  return {
    watch(name, next, onFail) {
      const rows = new Map<number, unknown>();
      let alive = true;
      const emit = () => { if (alive) next([...rows.values()], true); };
      const load = async () => {
        const fresh = new Map<number, unknown>();
        for (let from = 0; ; from += 1000) {
          const { data, error } = await sb.from("records").select("id,data").eq("collection", name).range(from, from + 999);
          if (error) { onFail("Couldn't load data: " + error.message); return; }
          data.forEach((r: { id: number; data: unknown }) => fresh.set(Number(r.id), r.data));
          if (data.length < 1000) break;
        }
        rows.clear(); fresh.forEach((v, k) => rows.set(k, v)); emit();
      };
      const ch = sb.channel(`records-${name}-${Math.random().toString(36).slice(2)}`)
        .on("postgres_changes", { event: "INSERT", schema: "public", table: "records", filter: `collection=eq.${name}` }, (p) => { const r = p.new as { id: number; data: unknown }; rows.set(Number(r.id), r.data); emit(); })
        .on("postgres_changes", { event: "UPDATE", schema: "public", table: "records", filter: `collection=eq.${name}` }, (p) => { const r = p.new as { id: number; data: unknown }; rows.set(Number(r.id), r.data); emit(); })
        // event hapus tidak bisa difilter di Supabase → cek koleksinya sendiri
        .on("postgres_changes", { event: "DELETE", schema: "public", table: "records" }, (p) => { const o = p.old as { collection?: string; id?: number }; if (o.collection === name && o.id != null && rows.delete(Number(o.id))) emit(); })
        .subscribe((status) => { if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") onFail("Live sync disconnected — please reload"); });
      void load();
      // HP sering menidurkan koneksi: muat ulang saat aplikasi dibuka lagi
      const onShow = () => { if (document.visibilityState === "visible") void load(); };
      document.addEventListener("visibilitychange", onShow);
      return () => { alive = false; document.removeEventListener("visibilitychange", onShow); void sb.removeChannel(ch); };
    },
    async put(name, id, v) {
      const { error } = await sb.from("records").upsert({ collection: name, id, data: v, updated_at: new Date().toISOString() });
      if (error) throw fail(error.code);
    },
    async remove(name, id) {
      const { error } = await sb.from("records").delete().eq("collection", name).eq("id", id);
      if (error) throw fail(error.code);
    },
    async upload(b) {
      const path = `${new Date().getFullYear()}/${crypto.randomUUID()}.jpg`;
      const { error } = await sb.storage.from(BUCKET).upload(path, b, { contentType: "image/jpeg" });
      if (error) throw error;
      return "sb:" + path;
    },
  };
}

async function claudeBackend(): Promise<Backend | null> {
  const c = host();
  if (!c) return null;
  const db = (await c.use("db").catch(() => null)) as ClaudeDb | null;
  if (!db) return null;
  const assets = (await c.use("assets").catch(() => null)) as ClaudeAssets | null;
  const fail = (e: { code?: string }): SyncErr => ({ msg: e?.code === "invalid_argument" ? "You have view-only access, changes weren't saved" : e?.code === "quota_exceeded" ? "Storage is full" : "Couldn't save, please try again" });
  return {
    watch(name, next, onFail) {
      return db.collection(name).onSnapshot(
        (snap) => next(snap.docs.map((d) => d.data()).filter(Boolean), !snap.metadata.fromCache),
        (e) => onFail(e.code === "revoked" ? "Sync access was revoked" : "Sync disconnected, please reload"),
      );
    },
    put: (name, id, v) => db.collection(name).doc(String(id)).set(v).catch((e: { code?: string }) => { throw fail(e); }),
    remove: (name, id) => db.collection(name).doc(String(id)).delete().catch((e: { code?: string }) => { throw fail(e); }),
    upload: assets ? async (b) => "asset:" + (await assets.upload(b, { type: "image/jpeg" })).id : null,
  };
}

let backendP: Promise<Backend | null> | null = null;
const getBackend = () => (backendP ??= (GD_ON ? Promise.resolve(gdriveBackend()) : SB_ON ? supabaseBackend() : claudeBackend()).catch(() => null));
/** Mulai kosong (bukan data contoh) bila data akan diambil dari server */
const remoteExpected = () => GD_ON || SB_ON || host() !== null;

type SyncState = { mode: "memuat" | "lokal" | "cloud"; pending: number; error: string | null; stale: boolean };
let sync: SyncState = { mode: "memuat", pending: 0, error: null, stale: false };
const syncSubs = new Set<() => void>();
const setSync = (p: Partial<SyncState>) => { sync = { ...sync, ...p }; syncSubs.forEach((f) => f()); };
const useSync = () => useSyncExternalStore((f) => { syncSubs.add(f); return () => { syncSubs.delete(f); }; }, () => sync, () => sync);

const queues = new Map<string, Promise<unknown>>();
/** Satu penulisan per data pada satu waktu */
function enqueue(key: string, job: () => Promise<void>) {
  setSync({ pending: sync.pending + 1 });
  const p = (queues.get(key) ?? Promise.resolve()).then(job).then(
    () => setSync({ pending: sync.pending - 1, error: null }),
    (e: Partial<SyncErr>) => setSync({ pending: sync.pending - 1, error: e?.msg ?? "Couldn't save, please try again" }),
  );
  queues.set(key, p);
}
const clean = (v: unknown) => JSON.parse(JSON.stringify(v)) as Record<string, unknown>;

/** Daftar data yang otomatis tersimpan & tersinkron; dipakai persis seperti useState */
function useSyncedList<T extends { id: number }>(name: string, initial: T[]) {
  const [list, setList] = useState<T[]>(() => (remoteExpected() ? [] : initial));
  const ref = useRef(list);
  const mode = useRef<"pending" | "local" | "cloud">("pending");
  const backend = useRef<Backend | null>(null);
  useEffect(() => {
    let alive = true;
    let unsub = () => {};
    void getBackend().then((b) => {
      if (!alive) return;
      if (!b) {
        mode.current = "local"; setSync({ mode: "lokal" });
        let v = initial;
        const saved = store.get("dk-" + name);
        if (saved) { try { v = JSON.parse(saved) as T[]; } catch { /* abaikan */ } }
        ref.current = v; setList(v);
        return;
      }
      mode.current = "cloud"; backend.current = b;
      const timer = setTimeout(() => setSync({ stale: true }), 10000);
      unsub = b.watch(name,
        (rows, fresh) => {
          if (fresh) { clearTimeout(timer); setSync(sync.pending ? { mode: "cloud", stale: false } : { mode: "cloud", stale: false, error: null }); }
          const v = (rows as T[]).filter(Boolean).sort((x, y) => x.id - y.id);
          ref.current = v; setList(v);
        },
        (msg) => { clearTimeout(timer); setSync({ error: msg }); });
    });
    return () => { alive = false; unsub(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name]);
  const update = useCallback((u: React.SetStateAction<T[]>) => {
    const prev = ref.current;
    const next = typeof u === "function" ? (u as (p: T[]) => T[])(prev) : u;
    if (next === prev) return;
    ref.current = next; setList(next);
    if (mode.current === "local") { store.set("dk-" + name, JSON.stringify(next)); return; }
    const b = backend.current;
    if (!b) return;
    const pm = new Map(prev.map((x) => [x.id, x]));
    const nm = new Map(next.map((x) => [x.id, x]));
    nm.forEach((v, id) => { if (pm.get(id) !== v) enqueue(`${name}/${id}`, () => b.put(name, id, clean(v))); });
    pm.forEach((_, id) => { if (!nm.has(id)) enqueue(`${name}/${id}`, () => b.remove(name, id)); });
  }, [name]);
  return [list, update] as const;
}

function SyncBadge() {
  const s = useSync();
  const [txt, cls] = s.error ? [`⚠️ ${s.error}`, "text-destructive"]
    : s.mode === "memuat" ? ["Loading", "text-muted-foreground"]
    : s.mode === "lokal" ? ["On device", "text-muted-foreground"]
    : s.stale ? ["Offline", "text-destructive"]
    : s.pending > 0 ? ["Saving…", "text-muted-foreground"]
    : ["Synced", "text-income"];
  const dot = cls === "text-income" ? "bg-income" : cls === "text-destructive" ? "bg-destructive" : "bg-amber-400 animate-pulse";
  return (
    <span title={txt} role="status" className={`inline-flex items-center gap-1.5 rounded-full bg-card ring-1 ring-border px-2 py-1 text-[10px] font-medium ${cls === "text-destructive" ? "text-destructive" : "text-muted-foreground"}`}>
      <span className={`size-1.5 shrink-0 rounded-full ${dot}`} />
      <span className="max-w-[88px] truncate">{txt}</span>
    </span>
  );
}

/* ---------- Pasang sebagai aplikasi (PWA) ---------- */
type InstallEvt = Event & { prompt(): Promise<void>; userChoice: Promise<{ outcome: string }> };
let installEvt: InstallEvt | null = null;
const installSubs = new Set<() => void>();
if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installEvt = e as InstallEvt; installSubs.forEach((f) => f()); });
  window.addEventListener("appinstalled", () => { installEvt = null; installSubs.forEach((f) => f()); });
  // Service worker hanya di situs sendiri (bukan di dalam halaman Claude / file lokal)
  if ("serviceWorker" in navigator && window.isSecureContext && /^https?:$/.test(window.location.protocol) && !host()) {
    window.addEventListener("load", () => { navigator.serviceWorker.register("/sw.js").catch(() => undefined); });
  }
}
const useInstall = () => useSyncExternalStore((f) => { installSubs.add(f); return () => { installSubs.delete(f); }; }, () => installEvt, () => null);
function InstallBanner() {
  const evt = useInstall();
  const [hide, setHide] = useState(() => store.get("dk-install-hide") === "1");
  if (!evt || hide) return null;
  return (
    <div className="rounded-2xl border p-3 flex items-center gap-3">
      <img src="/icons/icon-192.png" alt="" className="size-10 rounded-xl" />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold">Install the app</p>
        <p className="text-[11px] text-muted-foreground">Open Family Wallet straight from your home screen.</p>
      </div>
      <div className="flex flex-col gap-1">
        <button onClick={() => { void evt.prompt(); void evt.userChoice.finally(() => { installEvt = null; installSubs.forEach((f) => f()); }); }} className="rounded-lg bg-primary text-primary-foreground px-3 py-1.5 text-xs font-semibold">Install</button>
        <button onClick={() => { store.set("dk-install-hide", "1"); setHide(true); }} className="text-[10px] text-muted-foreground">Later</button>
      </div>
    </div>
  );
}

/* ---------- Foto bukti ---------- */
const MAX_PHOTOS = 4;
const signedUrls = new Map<string, { url: string; exp: number }>();
/** Ubah referensi foto jadi URL yang bisa ditampilkan (foto Supabase pakai tautan bertanda tangan 1 jam) */
async function resolvePhoto(ref: string): Promise<string> {
  if (ref.startsWith("asset:")) return "/_blob/" + ref.slice(6);
  if (ref.startsWith("gd:")) {
    const hitG = signedUrls.get(ref);
    if (hitG) return hitG.url;
    const f = await gas<{ mime: string; base64: string }>("photo", { id: ref.slice(3) });
    const url = `data:${f.mime};base64,${f.base64}`;
    signedUrls.set(ref, { url, exp: Infinity });
    return url;
  }
  if (!ref.startsWith("sb:")) return ref;
  const hit = signedUrls.get(ref);
  if (hit && hit.exp > Date.now()) return hit.url;
  const sb = await getSb();
  const { data, error } = await sb.storage.from(BUCKET).createSignedUrl(ref.slice(3), 3600);
  if (error || !data) throw error ?? new Error("signed url");
  signedUrls.set(ref, { url: data.signedUrl, exp: Date.now() + 55 * 60 * 1000 });
  return data.signedUrl;
}
function PhotoImg({ src, alt, className }: { src: string; alt: string; className?: string | undefined }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => { let ok = true; resolvePhoto(src).then((u) => ok && setUrl(u), () => ok && setUrl("")); return () => { ok = false; }; }, [src]);
  if (url === null) return <span className={`${className ?? ""} grid place-items-center text-[10px] text-muted-foreground animate-pulse`}>loading…</span>;
  if (url === "") return <span className={`${className ?? ""} grid place-items-center text-[10px] text-muted-foreground`}>photo unavailable</span>;
  return <img src={url} alt={alt} className={className} />;
}
async function compressImage(file: File, max: number, quality: number): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); img.src = url; await img.decode();
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const cv = document.createElement("canvas");
    cv.width = Math.round(img.naturalWidth * k); cv.height = Math.round(img.naturalHeight * k);
    const ctx = cv.getContext("2d");
    if (!ctx) throw new Error("canvas");
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, cv.width, cv.height); ctx.drawImage(img, 0, 0, cv.width, cv.height);
    return await new Promise<Blob>((res, rej) => cv.toBlob((b) => (b ? res(b) : rej(new Error("toBlob"))), "image/jpeg", quality));
  } finally { URL.revokeObjectURL(url); }
}
const blobToDataUrl = (b: Blob) => new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(r.error); r.readAsDataURL(b); });

function beep() {
  try {
    const A = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new A();
    [0, 0.3, 0.6].forEach((t) => {
      const o = ctx.createOscillator(); const g = ctx.createGain(); o.frequency.value = 880; o.connect(g); g.connect(ctx.destination);
      g.gain.setValueAtTime(0.25, ctx.currentTime + t); g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + t + 0.25);
      o.start(ctx.currentTime + t); o.stop(ctx.currentTime + t + 0.25);
    });
  } catch { /* abaikan */ }
}
function notify(title: string, body: string) {
  try { if (typeof Notification !== "undefined" && Notification.permission === "granted") new Notification(title, { body, tag: title }); } catch { /* sebagian HP butuh service worker */ }
}

/* ---------- Login (hanya saat memakai Supabase) ---------- */
const signOut = () => { if (GD_ON) gdSignOut(); else void getSb().then((sb) => sb.auth.signOut()); };

function App() {
  const [st, setSt] = useState<{ s: "cek" | "masuk" | "ditolak" | "siap" | "galat"; email?: string }>(() => ({ s: SB_ON || GD_ON ? "cek" : "siap" }));
  // Google Sheets: cek sesi Gmail & keanggotaan; perpanjang sesi diam-diam sebelum habis (token Google berlaku 1 jam)
  useEffect(() => {
    if (!GD_ON) return;
    let alive = true;
    const check = async () => {
      const t = gauth.tok;
      if (!t || t.exp < Date.now()) { setSt({ s: "masuk" }); return; }
      try { await gas("me"); if (alive) setSt({ s: "siap", email: t.email }); }
      catch (e) {
        if (!alive) return;
        const code = (e as Partial<SyncErr>).code;
        setSt(code === "not_family" ? { s: "ditolak", email: t.email } : code === "auth" ? { s: "masuk" } : { s: "galat" });
      }
    };
    let last = gauth.tok?.token;
    const onTok = () => { if (gauth.tok?.token !== last) { last = gauth.tok?.token; void check(); } };
    gauth.subs.add(onTok);
    void check();
    const renew = setInterval(() => {
      const t = gauth.tok;
      if (t && t.exp - Date.now() < 10 * 60 * 1000) void loadGis().then((g) => g.accounts.id.prompt(), () => undefined);
    }, 60000);
    return () => { alive = false; gauth.subs.delete(onTok); clearInterval(renew); };
  }, []);
  useEffect(() => {
    if (!SB_ON) return;
    let unsub = () => {};
    let alive = true;
    void getSb().then(async (sb) => {
      const check = async (session: Session | null) => {
        if (!alive) return;
        if (!session) { setSt({ s: "masuk" }); return; }
        const { data, error } = await sb.rpc("is_family");
        if (!alive) return;
        setSt(error ? { s: "galat" } : { s: data === true ? "siap" : "ditolak", email: session.user.email ?? "" });
      };
      const { data } = await sb.auth.getSession();
      await check(data.session);
      // jangan memanggil Supabase langsung di dalam callback auth (bisa macet) → tunda sebentar
      const { data: sub } = sb.auth.onAuthStateChange((ev, session) => { if (ev === "SIGNED_IN" || ev === "SIGNED_OUT") setTimeout(() => void check(session), 0); });
      unsub = () => sub.subscription.unsubscribe();
    }, () => setSt({ s: "galat" }));
    return () => { alive = false; unsub(); };
  }, []);
  if (st.s === "siap") return <Index />;
  return (
    <div className="min-h-screen bg-muted/40">
      <div className="mx-auto max-w-md min-h-screen bg-background px-5 pt-16 pb-10">
        <p className="text-xs text-muted-foreground">Welcome 👋</p>
        <h1 className="text-2xl font-bold">Family Wallet</h1>
        {st.s === "cek" && <p className="mt-8 text-sm text-muted-foreground animate-pulse">Checking your session…</p>}
        {st.s === "galat" && (
          <div className="mt-8 space-y-3">
            <p className="text-sm text-destructive">Can't reach the server. Check your connection or the {GD_ON ? "Apps Script" : "Supabase"} settings, then try again.</p>
            <button onClick={() => window.location.reload()} className="rounded-xl border px-4 py-2 text-sm">Try again</button>
          </div>
        )}
        {st.s === "ditolak" && (
          <div className="mt-8 rounded-2xl border p-4 space-y-3">
            <p className="text-sm"><b>{st.email}</b> isn't registered as a family member yet.</p>
            <p className="text-xs text-muted-foreground">{GD_ON ? <>Ask the admin to add this Gmail to the <b>Anggota</b> sheet in the Family Wallet spreadsheet, then sign in again (takes about a minute).</> : <>Ask the admin to add this email to the <code>family_members</code> table in Supabase, then sign in again.</>}</p>
            <button onClick={signOut} className="w-full rounded-xl border py-2 text-sm font-medium">Sign out / switch account</button>
          </div>
        )}
        {st.s === "masuk" && (GD_ON ? <GdLogin /> : <Login />)}
      </div>
    </div>
  );
}

function GdLogin() {
  const box = useRef<HTMLDivElement>(null);
  const [err, setErr] = useState(false);
  useEffect(() => {
    loadGis().then((g) => {
      if (box.current) g.accounts.id.renderButton(box.current, { theme: "outline", size: "large", shape: "pill", text: "signin_with", locale: "en", width: 280 });
      g.accounts.id.prompt();
    }, () => setErr(true));
  }, []);
  return (
    <div className="mt-8 rounded-2xl border p-4 space-y-3">
      <div ref={box} className="flex justify-center min-h-[44px]" />
      {err && <p className="text-xs text-destructive">Couldn't load Google sign-in. Check your connection and reload.</p>}
      <p className="text-[11px] text-muted-foreground">Sign in with a Gmail listed on the <b>Anggota</b> sheet. Every member has full access (add, edit, delete). Data lives in Google Sheets and photos in Google Drive.</p>
    </div>
  );
}

function Login() {
  const [mode, setMode] = useState<"masuk" | "daftar">("masuk");
  const [email, setEmail] = useState("");
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [showEmail, setShowEmail] = useState(false);
  const google = async () => {
    setBusy(true); setMsg(null);
    try {
      const sb = await getSb();
      // Setelah memilih akun Google, pengguna diarahkan kembali ke aplikasi ini dan otomatis masuk
      const { error } = await sb.auth.signInWithOAuth({ provider: "google", options: { redirectTo: window.location.origin + window.location.pathname, queryParams: { prompt: "select_account" } } });
      if (error) { setMsg({ ok: false, text: /not enabled|unsupported provider/i.test(error.message) ? "Google sign-in isn't enabled in Supabase yet." : error.message }); setBusy(false); }
    } catch { setMsg({ ok: false, text: "Can't reach the server." }); setBusy(false); }
  };
  const submit = async () => {
    setBusy(true); setMsg(null);
    try {
      const sb = await getSb();
      if (mode === "masuk") {
        const { error } = await sb.auth.signInWithPassword({ email: email.trim(), password: pw });
        if (error) setMsg({ ok: false, text: /invalid login/i.test(error.message) ? "Wrong email or password." : /not confirmed/i.test(error.message) ? "Email not confirmed yet. Open the link in your inbox first." : error.message });
      } else {
        const { data, error } = await sb.auth.signUp({ email: email.trim(), password: pw, options: { emailRedirectTo: window.location.origin } });
        if (error) setMsg({ ok: false, text: /at least/i.test(error.message) ? "Password must be at least 6 characters." : error.message });
        else if (!data.session) setMsg({ ok: true, text: "Account created. Check your email to confirm, then sign in." });
      }
    } catch { setMsg({ ok: false, text: "Can't reach the server." }); }
    setBusy(false);
  };
  return (
    <div className="mt-8 rounded-2xl border p-4 space-y-3">
      <button type="button" onClick={() => void google()} disabled={busy} className="w-full rounded-xl border py-2.5 font-semibold flex items-center justify-center gap-2 hover:bg-muted disabled:opacity-50">
        <svg aria-hidden="true" viewBox="0 0 48 48" className="size-5"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>
        {busy && !showEmail ? "Opening Google…" : "Continue with Google"}
      </button>
      {msg && !showEmail && <p className={`text-xs ${msg.ok ? "text-income" : "text-destructive"}`}>{msg.text}</p>}
      <p className="text-[11px] text-muted-foreground">Use a Gmail account registered as a family member. Every member has full access (add, edit, delete).</p>
      <button type="button" onClick={() => { setShowEmail((v) => !v); setMsg(null); }} className="text-[11px] text-muted-foreground underline underline-offset-2">{showEmail ? "Hide" : "Or sign in with email & password"}</button>
    {showEmail && (
    <form onSubmit={(e) => { e.preventDefault(); void submit(); }} className="space-y-3 border-t pt-3">
      <div className="grid grid-cols-2 rounded-xl bg-muted p-1 text-sm font-medium">
        {(["masuk", "daftar"] as const).map((m) => <button type="button" key={m} onClick={() => { setMode(m); setMsg(null); }} className={`rounded-lg py-1.5 ${mode === m ? "bg-background shadow-sm" : "text-muted-foreground"}`}>{m === "masuk" ? "Sign in" : "Sign up"}</button>)}
      </div>
      <label className="block"><span className="text-xs text-muted-foreground">Email</span>
        <input id="login-email" type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} className="mt-1 w-full rounded-xl border px-3 py-2 text-base" /></label>
      <label className="block"><span className="text-xs text-muted-foreground">Password</span>
        <input id="login-password" type="password" required minLength={6} autoComplete={mode === "masuk" ? "current-password" : "new-password"} value={pw} onChange={(e) => setPw(e.target.value)} className="mt-1 w-full rounded-xl border px-3 py-2 text-base" /></label>
      {msg && <p className={`text-xs ${msg.ok ? "text-income" : "text-destructive"}`}>{msg.text}</p>}
      <button disabled={busy} className="w-full rounded-xl bg-hero text-primary-foreground py-2.5 font-semibold disabled:opacity-50">{busy ? "Working…" : mode === "masuk" ? "Sign in" : "Create account"}</button>
    </form>
    )}
    </div>
  );
}

function Index() {
  const [tab, setTab] = useState<"beranda" | "anggaran" | "kartu" | "tabungan" | "analisis">("beranda");
  const [filter, setFilter] = useState<"Semua" | Member>("Semua");
  const [txs, setTxs] = useSyncedList("txs", initialTx);
  const [goals, setGoals] = useSyncedList("goals", initialGoals);
  const [form, setForm] = useState<Partial<Tx> | null>(null);
  const [editing, setEditing] = useState<Tx | null>(null);
  const [budgets, setBudgets] = useSyncedList("budgets", initialBudgets);
  const [extraCatRows, setExtraCats] = useSyncedList<CatRow>("cats", []);
  const extraCats = extraCatRows.filter(isCatRow).map((c) => c.name);
  const incomeRows = extraCatRows.filter((r) => r.incomeFor);
  /** Simpan pengaturan anggota: estimasi pemasukan (null = pakai rata-rata riwayat) dan/atau tanggal gajian (null = tanggal 1) */
  const setMember = (m: Member, patch: { amount?: number | null; startDay?: number | null }) =>
    setExtraCats((p) => {
      const cur = p.find((r) => r.incomeFor === m);
      const amount = "amount" in patch ? patch.amount ?? undefined : cur?.amount;
      const startDay = "startDay" in patch ? patch.startDay ?? undefined : cur?.startDay;
      const rest = p.filter((r) => r.incomeFor !== m);
      return amount == null && startDay == null ? rest : [...rest, { id: cur?.id ?? Date.now(), name: `__pemasukan_${m}`, incomeFor: m, amount, startDay }];
    });
  const addCat = (name: string, icon?: string) => setExtraCats((p) => [...p.filter((r) => r.name !== name), { id: Date.now(), name, icon }]);
  const [cards, setCards] = useSyncedList("cards", initialCards);
  const [alarm, setAlarm] = useState<string | null>(null);
  const cats = [...budgets.map((b) => b.name), ...extraCats.filter((c) => !budgets.some((b) => b.name === c))];
  // kategori yang pernah dipakai untuk pemasukan (selain gaji & tarik tabungan)
  const incomeCats = useMemo(() => [...new Set(txs.filter((t) => t.kind === "Pemasukan" && t.goalId == null).map((t) => t.cat))], [txs]);
  // simbol pilihan pengguna berlaku di seluruh aplikasi
  customIcons = useMemo(() => {
    const m: Record<string, string> = {};
    extraCatRows.forEach((r) => { if (r.icon) m[r.name] = r.icon; });
    budgets.forEach((b) => { if (b.icon) m[b.name] = b.icon; });
    return m;
  }, [extraCatRows, budgets]);
  const setCatIcon = (name: string, icon: string) => {
    if (budgets.some((b) => b.name === name)) setBudgets((p) => p.map((b) => (b.name === name ? { ...b, icon } : b)));
    else if (extraCatRows.some((r) => r.name === name)) setExtraCats((p) => p.map((r) => (r.name === name ? { ...r, icon } : r)));
    else setExtraCats((p) => [...p, { id: Date.now(), name, icon, iconOnly: true }]);
  };
  /** Hapus kategori (dan pos anggarannya bila ada). Transaksi lama tetap tersimpan. */
  const deleteCat = (name: string) => {
    if (FIXED_CATS.has(name)) return false;
    const b = budgets.find((x) => x.name === name);
    const msg = b ? `"${cl(name)}" is also a budget item. Delete the category and its budget item?\nExisting transactions are kept.` : `Delete category "${cl(name)}"?\nExisting transactions are kept.`;
    if (!confirm(msg)) return false;
    if (b) setBudgets((p) => p.filter((x) => x.id !== b.id));
    setExtraCats((p) => p.filter((r) => r.name !== name));
    return true;
  };
  // Saldo target tabungan = saldo awal + setoran − penarikan dari transaksi
  const goalsView = useMemo(() => goals.map((g) => ({ ...g, saved: goalSaved(g, txs) })), [goals, txs]);

  // Pengecek pengingat: jalan tiap 30 detik selama aplikasi terbuka
  useEffect(() => {
    const check = () => {
      const now = new Date();
      for (const c of cards) {
        if (!c.remind.on) continue;
        const st = debtStatus(c, txs);
        if (st.sisa <= 0) continue;
        const [h, m] = parseTime(c.remind.time);
        const at = new Date(); at.setHours(h, m, 0, 0);
        if (now < at) continue;
        if (!(c.remind.days.includes(st.daysLeft) || st.daysLeft < 0)) continue;
        const key = `dk-notif-${c.id}-${st.due.getTime()}-${now.toDateString()}`;
        if (store.get(key)) continue;
        store.set(key, "1");
        const msg = `${c.name}: ${st.kind === "kartu" ? "bill" : "installment"} ${rp(st.sisa)} · ${statusText(st)} (${fmtFull(st.due.getTime())})`;
        setAlarm(msg); beep(); notify("⏰ Payment reminder", msg);
      }
    };
    check();
    const id = setInterval(check, 30000);
    return () => clearInterval(id);
  }, [cards, txs]);
  const dueSoon = cards.map((c) => ({ c, st: debtStatus(c, txs) })).filter(({ st }) => st.sisa > 0 && st.daysLeft <= 7);

  const shown = useMemo(() => txs.filter((t) => filter === "Semua" || t.by === filter), [txs, filter]);
  const total = (l: Tx[]) => l.reduce((s, t) => s + t.amount, 0);
  const nowD = new Date();
  const month = shown.filter((t) => { const d = new Date(t.ts); return d.getMonth() === nowD.getMonth() && d.getFullYear() === nowD.getFullYear(); });
  const income = total(month.filter(isRealIncome));
  const expense = total(month.filter(isSpend));
  const viaCardMonth = total(month.filter((t) => t.viaCard != null));
  const savedMonth = month.filter((t) => t.goalId != null).reduce((s, t) => s + (t.kind === "Pengeluaran" ? t.amount : -t.amount), 0);
  const balance = shown.reduce((s, t) => s + cashDelta(t), 0);
  const totalGoals = goalsView.reduce((s, g) => s + g.saved, 0);
  const saveNew = (t: TxInput) => { setTxs((p) => [{ ...t, id: Date.now(), date: fmtDate(t.ts) }, ...p]); setForm(null); };

  // ---- Konfirmasi keluar: tombol kembali HP & menutup tab ----
  const [exitAsk, setExitAsk] = useState(false);
  const [addReq, setAddReq] = useState(0); // sinyal "buka lembar tambah" untuk menu Budget, Debts, Savings
  const [signOutAsk, setSignOutAsk] = useState(false);
  const navRef = useRef({ form, editing, tab });
  navRef.current = { form, editing, tab };
  useEffect(() => {
    if (typeof window === "undefined" || host()) return;
    let leaving = false;
    history.pushState({ dkGuard: true }, "");
    const onPop = () => {
      if (leaving) return;
      const cur = navRef.current;
      history.pushState({ dkGuard: true }, "");
      // tombol kembali: tutup lembar dulu, lalu kembali ke Transaksi, baru tanya keluar
      if (sheetStack.length) sheetStack[sheetStack.length - 1]?.();
      else if (cur.form) setForm(null);
      else if (cur.editing) setEditing(null);
      else if (cur.tab !== "beranda") setTab("beranda");
      else setExitAsk(true);
    };
    const onBefore = (e: BeforeUnloadEvent) => { if (leaving) return; e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("popstate", onPop);
    window.addEventListener("beforeunload", onBefore);
    exitNow = () => { leaving = true; window.removeEventListener("beforeunload", onBefore); history.go(-2); setTimeout(() => window.close(), 300); };
    return () => { window.removeEventListener("popstate", onPop); window.removeEventListener("beforeunload", onBefore); };
  }, []);

  const TAB_TITLE = { beranda: "Transactions", anggaran: "Budget", kartu: "Debts", tabungan: "Savings", analisis: "Insights" } as const;
  /** Aksi tombol + per menu (Insights hanya untuk dibaca, jadi tanpa tombol) */
  const FAB_LABEL: Partial<Record<keyof typeof TAB_TITLE, string>> = { beranda: "Transaction", anggaran: "Budget item", kartu: "Debt", tabungan: "Savings goal" };
  const hour = nowD.getHours();
  const greeting = hour < 11 ? "Good morning" : hour < 15 ? "Good afternoon" : hour < 19 ? "Good evening" : "Good night";

  return (
    <div className="min-h-dvh bg-page">
      <div className="mx-auto max-w-md min-h-dvh relative pb-36">
        <header className="sticky top-0 z-30 bg-page/85 backdrop-blur-md px-5 pt-[calc(env(safe-area-inset-top,0px)+14px)] pb-3 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[11px] text-muted-foreground truncate">{greeting} · {nowD.toLocaleDateString("en-GB", { day: "numeric", month: "short" })}</p>
            <h1 className="text-[22px] font-bold tracking-tight leading-tight">{TAB_TITLE[tab]}</h1>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <SyncBadge />
            <div className="flex -space-x-1.5" aria-label="Family members">
              {MEMBERS.map((m) => <span key={m} title={ml(m)} className={`size-7 rounded-full ${memberBg(m)} text-primary-foreground grid place-items-center text-[11px] font-semibold ring-2 ring-page`}>{MEMBER_INITIAL[m]}</span>)}
            </div>
            {(SB_ON || GD_ON) && (
              <button onClick={() => setSignOutAsk(true)} aria-label="Sign out" title="Sign out" className="size-8 rounded-full grid place-items-center text-muted-foreground hover:bg-muted">
                <UiIcon name="logout" className="size-[18px]" />
              </button>
            )}
          </div>
        </header>

        {alarm && (
          <div role="alert" className="fixed top-3 left-1/2 -translate-x-1/2 z-[60] w-[calc(100%-2rem)] max-w-sm rounded-2xl bg-card p-4 shadow-2xl ring-1 ring-border">
            <p className="text-sm font-semibold">⏰ Payment reminder</p>
            <p className="text-xs text-muted-foreground mt-1">{alarm}</p>
            <div className="mt-3 flex gap-2">
              <button onClick={() => { setTab("kartu"); setAlarm(null); }} className="flex-1 rounded-xl bg-primary text-primary-foreground py-2 text-xs font-semibold">View & pay</button>
              <button onClick={() => setAlarm(null)} className="flex-1 rounded-xl bg-muted py-2 text-xs font-medium">Close</button>
            </div>
          </div>
        )}

        {tab === "beranda" ? (
          <main className="px-5 space-y-5">
            <section className="relative overflow-hidden rounded-3xl bg-hero text-primary-foreground p-5 shadow-[0_12px_30px_-12px_rgb(79_70_229/0.55)]">
              <div className="pointer-events-none absolute -right-10 -top-12 size-44 rounded-full bg-white/10" />
              <div className="pointer-events-none absolute -right-2 top-16 size-24 rounded-full bg-white/10" />
              <p className="text-[13px] opacity-80">Cash balance · {filter === "Semua" ? "Everyone" : ml(filter)}</p>
              <p className="text-[32px] font-bold mt-0.5 tracking-tight leading-tight">{rp(balance)}</p>
              <button onClick={() => setTab("tabungan")} className="mt-1 text-xs opacity-90 hover:underline underline-offset-2">In savings goals: {rp(totalGoals)} ›</button>
              <div className="relative mt-4 flex flex-wrap gap-1.5">
                {(["Semua", ...MEMBERS] as const).map((f) => (
                  <button key={f} onClick={() => setFilter(f)} className={`rounded-full px-3 py-1.5 text-xs font-medium transition ${filter === f ? "bg-white text-slate-900 shadow-sm" : "bg-white/15 hover:bg-white/25"}`}>
                    {f === "Semua" ? "Everyone" : ml(f)}
                  </button>
                ))}
              </div>
            </section>

            <InstallBanner />
            {dueSoon.map(({ c, st }) => (
              <button key={c.id} onClick={() => setTab("kartu")} className={`w-full text-left rounded-2xl p-3.5 flex items-center gap-3 ring-1 ${st.daysLeft < 0 ? "ring-destructive/30 bg-destructive/5" : "ring-amber-300/60 bg-amber-50 dark:bg-amber-950/20"}`}>
                <span className="size-10 rounded-xl bg-white/70 dark:bg-white/10 grid place-items-center text-xl">{c.icon ?? (st.kind === "kartu" ? "💳" : "🏦")}</span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold truncate">{c.name} · {statusText(st)}</span>
                  <span className="block text-xs text-muted-foreground">{st.kind === "kartu" ? "Bill" : "Installment"} {rp(st.sisa)} · due {fmtFull(st.due.getTime())}</span>
                </span>
                <span className="text-xs font-semibold text-primary">Pay ›</span>
              </button>
            ))}

            <section className="grid grid-cols-2 gap-3">
              <div className="rounded-2xl border p-4">
                <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><span className="size-5 rounded-full bg-income/15 text-income grid place-items-center text-[11px]">↓</span>Income this month</p>
                <p className="mt-1.5 font-bold text-income tracking-tight">{rp(income)}</p>
              </div>
              <button onClick={() => setTab("anggaran")} className="text-left rounded-2xl border p-4">
                <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><span className="size-5 rounded-full bg-destructive/15 text-destructive grid place-items-center text-[11px]">↑</span>Spent this month</p>
                <p className="mt-1.5 font-bold text-destructive tracking-tight">{rp(expense)}</p>
                {viaCardMonth > 0 && <p className="text-[10px] text-muted-foreground mt-0.5">+ {rp(viaCardMonth)} on credit card</p>}
              </button>
            </section>
            {savedMonth !== 0 && (
              <button onClick={() => setTab("tabungan")} className="w-full rounded-2xl border p-3.5 flex justify-between items-center text-sm">
                <span>🏦 Saved to goals this month</span><b className="text-income">{rp(savedMonth)}</b>
              </button>
            )}

            <TxHistory list={shown} cats={cats} cards={cards} goals={goals} onEdit={setEditing} who={filter} />
          </main>
        ) : tab === "analisis" ? (
          <Analysis txs={txs} budgets={budgets} goals={goalsView} cards={cards} />
        ) : tab === "anggaran" ? (
          <Budgets budgets={budgets} setBudgets={setBudgets} extraCats={extraCatRows.filter(isCatRow)} incomeRows={incomeRows} onSetMember={setMember} onDeleteCat={deleteCat} onSetIcon={setCatIcon} txs={txs} cards={cards} goals={goals} onAdd={(cat) => setForm({ kind: "Pengeluaran", cat })} onEdit={setEditing} addSignal={addReq} />
        ) : tab === "kartu" ? (
          <Debts cards={cards} setCards={setCards} txs={txs} setTxs={setTxs} onAdd={(id) => setForm({ kind: "Pengeluaran", viaCard: id })} onEdit={setEditing} addSignal={addReq} />
        ) : (
          <Goals goals={goals} setGoals={setGoals} txs={txs} setTxs={setTxs} onEdit={setEditing} addSignal={addReq} />
        )}

        {/* Tombol + yang mengikuti menu yang sedang dibuka */}
        {FAB_LABEL[tab] && (
          <div className="fixed inset-x-0 z-40 pointer-events-none bottom-[calc(env(safe-area-inset-bottom,0px)+84px)]">
            <div className="mx-auto max-w-md px-4 flex justify-end">
              <button key={tab} aria-label={`Add ${FAB_LABEL[tab]?.toLowerCase()}`} onClick={() => (tab === "beranda" ? setForm({}) : setAddReq((n) => n + 1))}
                className="pointer-events-auto inline-flex items-center gap-1.5 rounded-full bg-hero text-primary-foreground pl-3.5 pr-4.5 py-3 text-sm font-semibold shadow-[0_12px_28px_-10px_rgb(79_70_229/0.75)] ring-1 ring-white/20 animate-[pop_.18s_ease-out]">
                <UiIcon name="plus" className="size-5" />
                {FAB_LABEL[tab]}
              </button>
            </div>
          </div>
        )}

        {/* Menu bawah */}
        <nav className="fixed bottom-0 inset-x-0 z-40 pointer-events-none">
          <div className="mx-auto max-w-md px-2.5 pb-[calc(env(safe-area-inset-bottom,0px)+10px)] pointer-events-auto">
            <div className="flex items-stretch gap-0.5 rounded-2xl bg-card/95 backdrop-blur-md ring-1 ring-border shadow-[0_8px_30px_-10px_rgb(15_23_42/0.25)] p-1">
              {([["beranda", "Transactions", "list"], ["anggaran", "Budget", "pie"], ["kartu", "Debts", "card"], ["tabungan", "Savings", "piggy"], ["analisis", "Insights", "chart"]] as const).map(([t, label, icon]) => (
                <button key={t} onClick={() => setTab(t)} aria-current={tab === t ? "page" : undefined}
                  className={`${t === "beranda" ? "flex-[1.3]" : "flex-1"} min-w-0 flex flex-col items-center gap-0.5 rounded-xl px-0.5 py-1.5 text-[9px] min-[400px]:text-[10px] font-medium tracking-tight transition ${tab === t ? "bg-primary/10 text-primary" : "text-muted-foreground hover:text-foreground"}`}>
                  <UiIcon name={icon} className="size-[22px]" />
                  <span className="max-w-full truncate">{label}</span>
                </button>
              ))}
            </div>
          </div>
        </nav>

        {form && <TxForm preset={form} cats={cats} incomeCats={incomeCats} cards={cards} goals={goalsView} onAddCat={addCat} onDeleteCat={deleteCat} onSetIcon={setCatIcon} onClose={() => setForm(null)} onSave={saveNew} />}
        {editing && <TxForm initial={editing} cats={cats} incomeCats={incomeCats} cards={cards} goals={goalsView} onAddCat={addCat} onDeleteCat={deleteCat} onSetIcon={setCatIcon} onClose={() => setEditing(null)}
          onDelete={() => { if (confirm("Delete this transaction?")) { setTxs((p) => p.filter((x) => x.id !== editing.id)); setEditing(null); } }}
          onSave={(t) => { setTxs((p) => p.map((x) => (x.id === editing.id ? { ...x, ...t, date: fmtDate(t.ts) } : x))); setEditing(null); }} />}

        {exitAsk && (
          <ConfirmDialog icon="👋" title="Leave Family Wallet?" message="Are you sure you want to exit the app? Everything you've saved is kept."
            confirmLabel="Exit" cancelLabel="Stay" onCancel={() => setExitAsk(false)} onConfirm={() => { setExitAsk(false); exitNow(); }} />
        )}
        {signOutAsk && (
          <ConfirmDialog icon="🔒" title="Sign out?" message="You'll need to sign in with Google again to see your family's data."
            confirmLabel="Sign out" cancelLabel="Cancel" onCancel={() => setSignOutAsk(false)} onConfirm={() => { setSignOutAsk(false); signOut(); }} />
        )}
      </div>
    </div>
  );
}

/** Lembar yang sedang terbuka (paling atas di akhir) — tombol kembali HP menutupnya */
const sheetStack: (() => void)[] = [];
/** Lembar dari bawah untuk form tambah */
function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    sheetStack.push(onClose);
    return () => { const i = sheetStack.lastIndexOf(onClose); if (i >= 0) sheetStack.splice(i, 1); };
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[2px] flex items-end justify-center animate-[fade_.15s_ease-out]" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()} className="w-full max-w-md max-h-[92dvh] overflow-y-auto rounded-t-[28px] bg-card px-5 pt-3 pb-[calc(env(safe-area-inset-bottom,0px)+20px)] space-y-4 shadow-2xl animate-[sheet_.2s_ease-out]">
        <div className="mx-auto h-1.5 w-10 rounded-full bg-muted" />
        <div className="flex justify-between items-center">
          <h3 className="font-bold text-lg tracking-tight">{title}</h3>
          <button type="button" onClick={onClose} className="rounded-full bg-muted px-3 py-1 text-xs font-semibold text-muted-foreground">Cancel</button>
        </div>
        {children}
      </div>
    </div>
  );
}
/** Buka lembar tambah setiap kali tombol + menu ini ditekan (abaikan nilai awal) */
function useAddSignal(signal: number | undefined, open: () => void) {
  const first = useRef(signal);
  useEffect(() => { if (signal !== undefined && signal !== first.current) open(); }, [signal]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** Diisi oleh Index: keluar dari aplikasi setelah pengguna mengonfirmasi */
let exitNow = () => { history.back(); };

/** Dialog konfirmasi yang lembut (pengganti confirm() bawaan browser) */
function ConfirmDialog({ icon, title, message, confirmLabel, cancelLabel, onConfirm, onCancel, danger = true }: { icon: string; title: string; message: string; confirmLabel: string; cancelLabel: string; onConfirm: () => void; onCancel: () => void; danger?: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onCancel(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);
  return (
    <div className="fixed inset-0 z-[80] grid place-items-center bg-slate-900/40 backdrop-blur-[2px] p-6 animate-[fade_.15s_ease-out]" onClick={onCancel}>
      <div role="alertdialog" aria-modal="true" aria-labelledby="dlg-title" onClick={(e) => e.stopPropagation()} className="w-full max-w-xs rounded-3xl bg-card p-6 text-center shadow-2xl ring-1 ring-border animate-[pop_.18s_ease-out]">
        <div className="mx-auto mb-3 size-14 rounded-2xl bg-muted grid place-items-center text-3xl">{icon}</div>
        <h2 id="dlg-title" className="text-lg font-bold tracking-tight">{title}</h2>
        <p className="mt-1.5 text-sm text-muted-foreground leading-relaxed">{message}</p>
        <div className="mt-5 grid grid-cols-2 gap-2">
          <button autoFocus onClick={onCancel} className="rounded-xl bg-muted py-2.5 text-sm font-semibold">{cancelLabel}</button>
          <button onClick={onConfirm} className={`rounded-xl py-2.5 text-sm font-semibold text-primary-foreground ${danger ? "bg-destructive" : "bg-primary"}`}>{confirmLabel}</button>
        </div>
      </div>
    </div>
  );
}

/** Ikon garis sederhana untuk menu & tombol */
function UiIcon({ name, className }: { name: "list" | "pie" | "card" | "piggy" | "chart" | "plus" | "logout"; className?: string }) {
  const paths: Record<typeof name, React.ReactNode> = {
    list: <><path d="M8 6h12M8 12h12M8 18h12" /><circle cx="4" cy="6" r="1" /><circle cx="4" cy="12" r="1" /><circle cx="4" cy="18" r="1" /></>,
    pie: <><path d="M21 12A9 9 0 1 1 12 3v9z" /><path d="M15 3.5A9 9 0 0 1 20.5 9H15z" /></>,
    card: <><rect x="2.5" y="5" width="19" height="14" rx="2.5" /><path d="M2.5 10h19M6.5 15h4" /></>,
    piggy: <><path d="M19 9.5V8a2 2 0 0 0-2-2h-1.5A6.5 6.5 0 0 0 4 10.5c0 2 .9 3.7 2.3 4.9V19h3v-2h4v2h3v-3.2A6 6 0 0 0 18.6 13H21v-3.5z" /><circle cx="15" cy="10" r=".8" /></>,
    chart: <><path d="M4 20V10M10 20V4M16 20v-7M21 20H3" /></>,
    plus: <path d="M12 5v14M5 12h14" />,
    logout: <><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3" /><path d="M10 17l-5-5 5-5M5 12h11" /></>,
  };
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">{paths[name]}</svg>;
}

/* ---------- Riwayat transaksi + filter ---------- */
type HistPeriod = "semua" | "bulan" | "lalu" | "3bln" | "rentang";
const HIST_PERIODS: [HistPeriod, string][] = [["semua", "All"], ["bulan", "This month"], ["lalu", "Last month"], ["3bln", "3 months"], ["rentang", "Custom"]];
function TxHistory({ list, cats, cards, goals, onEdit, who }: { list: Tx[]; cats: string[]; cards: Card[]; goals: Goal[]; onEdit: (t: Tx) => void; who: string }) {
  const [q, setQ] = useState("");
  const [kind, setKind] = useState<"Semua" | Kind>("Semua");
  const [cat, setCat] = useState("Semua");
  const [period, setPeriod] = useState<HistPeriod>("semua");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState(30);
  const now = new Date();
  const [a, z] = ((): [number, number] => {
    switch (period) {
      case "bulan": return [new Date(now.getFullYear(), now.getMonth(), 1).getTime(), Infinity];
      case "lalu": return [new Date(now.getFullYear(), now.getMonth() - 1, 1).getTime(), new Date(now.getFullYear(), now.getMonth(), 1).getTime() - 1];
      case "3bln": return [new Date(now.getFullYear(), now.getMonth() - 2, 1).getTime(), Infinity];
      case "rentang": return [from ? parseInput(from) : -Infinity, to ? parseInput(to, true) : Infinity];
      default: return [-Infinity, Infinity];
    }
  })();
  const ql = q.trim().toLowerCase();
  const digits = ql.replace(/\D/g, "");
  const res = list.filter((t) =>
    t.ts >= a && t.ts <= z && (kind === "Semua" || t.kind === kind) && (cat === "Semua" || t.cat === cat) &&
    (!ql || `${t.note} ${t.cat} ${cl(t.cat)} ${t.by} ${ml(t.by)} ${fmtDate(t.ts)}`.toLowerCase().includes(ql) || (digits.length >= 3 && String(t.amount).includes(digits))),
  ).sort((x, y) => y.ts - x.ts);
  const active = (kind !== "Semua" ? 1 : 0) + (cat !== "Semua" ? 1 : 0) + (period !== "semua" ? 1 : 0);
  const filtering = active > 0 || ql !== "";
  const masuk = res.filter((t) => t.kind === "Pemasukan").reduce((s, t) => s + t.amount, 0);
  const keluar = res.filter((t) => t.kind === "Pengeluaran").reduce((s, t) => s + t.amount, 0);
  const catOptions = [...new Set([...cats, ...list.map((t) => t.cat)])].filter(Boolean).sort((x, y) => x.localeCompare(y, "id"));
  const chip = (on: boolean) => `shrink-0 rounded-full border px-3 py-1 text-xs ${on ? "bg-primary text-primary-foreground border-primary" : ""}`;
  const reset = () => { setQ(""); setKind("Semua"); setCat("Semua"); setPeriod("semua"); setFrom(""); setTo(""); setLimit(30); };
  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between">
        <h2 className="font-semibold">Recent activity</h2>
        <button onClick={() => setOpen((v) => !v)} className={`rounded-full px-3 py-1.5 text-xs font-semibold ${active ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground"}`}>Filters{active ? ` · ${active}` : ""}</button>
      </div>
      <input type="search" value={q} onChange={(e) => { setQ(e.target.value); setLimit(30); }} placeholder="Search notes, categories, amounts…" className="w-full rounded-xl border px-3.5 py-2.5 text-sm" aria-label="Search transactions" />
      {open && (
        <div className="rounded-2xl border p-3 space-y-2.5">
          <div>
            <p className="text-[11px] text-muted-foreground mb-1">Type</p>
            <div className="flex gap-1.5">{(["Semua", "Pemasukan", "Pengeluaran"] as const).map((k) => <button key={k} onClick={() => { setKind(k); setLimit(30); }} className={chip(kind === k)}>{k === "Semua" ? "All" : KIND_LABEL[k]}</button>)}</div>
          </div>
          <div>
            <p className="text-[11px] text-muted-foreground mb-1">Period</p>
            <div className="flex gap-1.5 overflow-x-auto pb-0.5">{HIST_PERIODS.map(([k, l]) => <button key={k} onClick={() => { setPeriod(k); setLimit(30); }} className={chip(period === k)}>{l}</button>)}</div>
            {period === "rentang" && (
              <div className="mt-2 grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2">
                <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} className="w-full min-w-0 rounded-xl border px-2 py-1.5 text-xs" aria-label="From date" />
                <span className="text-xs text-muted-foreground">to</span>
                <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} className="w-full min-w-0 rounded-xl border px-2 py-1.5 text-xs" aria-label="To date" />
              </div>
            )}
          </div>
          <label className="block">
            <span className="text-[11px] text-muted-foreground">Category</span>
            <select value={cat} onChange={(e) => { setCat(e.target.value); setLimit(30); }} className="mt-1 w-full rounded-xl border px-3 py-2 text-sm bg-background">
              <option value="Semua">All categories</option>
              {catOptions.map((c) => <option key={c} value={c}>{ICON[c]} {cl(c)}</option>)}
            </select>
          </label>
          <div className="flex items-center justify-between text-[11px] text-muted-foreground">
            <span>Member: <b className="text-foreground">{who === "Semua" ? "Everyone" : ml(who)}</b> (change it on the balance card)</span>
            {active > 0 && <button onClick={reset} className="font-semibold text-primary">Reset</button>}
          </div>
        </div>
      )}
      {filtering && (
        <p className="text-[11px] text-muted-foreground">{res.length} transaction{res.length === 1 ? "" : "s"} · in <b className="text-income">+{rp(masuk)}</b> · out <b className="text-destructive">−{rp(keluar)}</b></p>
      )}
      <ul className="rounded-2xl border px-3 py-1 divide-y">
        {res.length === 0 && (
          <li className="py-6 text-center text-sm text-muted-foreground">
            {list.length === 0 ? <>No transactions yet.<br /><span className="text-xs">Tap <b>+</b> to add your first one.</span></> : <>Nothing matches. <button onClick={reset} className="text-primary font-semibold">Clear filters</button></>}
          </li>
        )}
        {res.slice(0, limit).map((t) => (
          <li key={t.id} onClick={() => onEdit(t)} title="Tap to edit" className="cursor-pointer hover:bg-muted/60 rounded-xl -mx-2 px-2 py-2.5 grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3">
            <span className="size-11 rounded-2xl bg-muted grid place-items-center text-xl">{ICON[t.cat]}</span>
            <div className="min-w-0">
              <p className="text-sm font-semibold truncate">{t.note || cl(t.cat)}</p>
              <p className="text-xs text-muted-foreground flex flex-wrap items-center gap-1.5 mt-0.5">
                {cl(t.cat)} · {fmtDate(t.ts)}
                <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold text-primary-foreground ${memberBg(t.by)}`}>{ml(t.by)}</span>
                <TxTags t={t} cards={cards} goals={goals} />
              </p>
            </div>
            <span className={`text-sm font-semibold ${t.goalId != null ? "text-primary" : t.kind === "Pemasukan" ? "text-income" : "text-destructive"}`}>
              {t.kind === "Pemasukan" ? "+" : "−"}{rp(t.amount)}
            </span>
          </li>
        ))}
      </ul>
      {res.length > limit && <button onClick={() => setLimit((l) => l + 30)} className="w-full rounded-xl bg-muted py-2.5 text-xs font-semibold">Show more ({res.length - limit} more)</button>}
    </section>
  );
}

/** Pemilih simbol: pilih dari daftar atau ketik emoji sendiri */
function IconPicker({ title, value, onPick, onClose }: { title: string; value: string; onPick: (icon: string) => void; onClose: () => void }) {
  const [custom, setCustom] = useState("");
  return (
    <div className="rounded-2xl border p-3 space-y-2 shadow-lg">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-semibold min-w-0 truncate">{title}</p>
        <button type="button" onClick={onClose} className="text-xs text-muted-foreground">Close</button>
      </div>
      <div className="grid grid-cols-8 gap-1">
        {ICON_CHOICES.map((ic) => (
          <button type="button" key={ic} onClick={() => onPick(ic)} aria-label={`Choose icon ${ic}`}
            className={`aspect-square rounded-lg text-xl grid place-items-center hover:bg-muted ${value === ic ? "bg-primary/15 ring-2 ring-primary" : ""}`}>{ic}</button>
        ))}
      </div>
      <div className="flex gap-2">
        <input value={custom} onChange={(e) => setCustom(e.target.value)} maxLength={8} placeholder="or type any emoji…" className="flex-1 min-w-0 rounded-xl border px-3 py-1.5 text-sm" />
        <button type="button" disabled={!custom.trim()} onClick={() => onPick(custom.trim())} className="rounded-xl border px-3 text-xs font-medium disabled:opacity-40">Use</button>
      </div>
    </div>
  );
}

/** Label kecil yang menunjukkan transaksi terhubung ke kartu / target tabungan */
function TxTags({ t, cards, goals }: { t: Tx; cards: Card[]; goals: Goal[] }) {
  const cn = (id?: number) => cards.find((c) => c.id === id)?.name ?? "card";
  const gn = (id?: number) => goals.find((g) => g.id === id)?.name ?? "Savings";
  const tag = "rounded-full bg-muted px-1.5 py-0.5 text-[10px] text-foreground";
  return (
    <>
      {t.viaCard != null && <span className={tag}>💳 via {cn(t.viaCard)}</span>}
      {t.cardId != null && <span className={tag}>🏦 paid {cn(t.cardId)}</span>}
      {t.goalId != null && <span className={tag}>🏦 {gn(t.goalId)}</span>}
      {t.photos?.length ? <span className={tag}>📎 {t.photos.length} photo{t.photos.length === 1 ? "" : "s"}</span> : null}
    </>
  );
}

function Picker({ label, options, value, onChange }: { label: string; options: [number | null, string][]; value: number | null; onChange: (v: number | null) => void }) {
  return (
    <div><p className="text-xs text-muted-foreground mb-1">{label}</p>
      <div className="flex flex-wrap gap-2">
        {options.map(([v, l]) => (
          <button type="button" key={String(v)} onClick={() => onChange(v)} className={`rounded-xl border px-3 py-1.5 text-xs font-medium transition ${value === v ? "bg-primary text-primary-foreground border-primary" : ""}`}>{l}</button>
        ))}
      </div>
    </div>
  );
}

type TxInput = Omit<Tx, "id" | "date">;
function TxForm({ initial, preset, onDelete, cats, incomeCats = [], cards, goals, onAddCat, onDeleteCat, onSetIcon, onClose, onSave }: { initial?: Tx; preset?: Partial<Tx>; onDelete?: () => void; cats: string[]; incomeCats?: string[]; cards: Card[]; goals: Goal[]; onAddCat: (c: string, icon?: string) => void; onDeleteCat: (c: string) => boolean; onSetIcon: (c: string, icon: string) => void; onClose: () => void; onSave: (t: TxInput) => void }) {
  const base: Partial<Tx> = initial ?? preset ?? {};
  const debtCats = new Set(cards.map(payCatOf));
  // Pemasukan hanya menampilkan kategori pemasukan (bukan pos pengeluaran seperti Mba/SPP)
  const [extraIncomeCats, setExtraIncomeCats] = useState<string[]>([]);
  const listFor = (k: Kind) => (k === "Pemasukan"
    ? [...new Set(["Gaji", WITHDRAW, ...incomeCats, ...extraIncomeCats, ...(base.kind === "Pemasukan" && base.cat ? [base.cat] : [])])].filter((c) => c !== "Tabungan" && !debtCats.has(c))
    : cats);
  // Tanggal transaksi: hari ini untuk catatan baru; bisa diubah ke tanggal lain
  const [dateStr, setDateStr] = useState(() => toInput(new Date(base.ts ?? Date.now())));
  const [amount, setAmount] = useState(base.amount ? String(base.amount) : "");
  const [kind, setKind] = useState<Kind>(base.kind ?? "Pengeluaran");
  const [cat, setCat] = useState<Cat>(base.cat ?? listFor(base.kind ?? "Pengeluaran")[0] ?? "");
  const [newCat, setNewCat] = useState("");
  const [newIcon, setNewIcon] = useState("🏷️");
  const [manage, setManage] = useState(false);
  const [iconFor, setIconFor] = useState<string | null>(null); // nama kategori, atau "__new" untuk kategori baru
  const [by, setBy] = useState<Member>(base.by ?? "Suami");
  const [note, setNote] = useState(base.note ?? "");
  const [payWith, setPayWith] = useState<number | null>(base.viaCard ?? null);
  const [cardId, setCardId] = useState<number | null>(base.cardId ?? cards[0]?.id ?? null);
  const [goalId, setGoalId] = useState<number | null>(base.goalId ?? goals[0]?.id ?? null);
  const [photos, setPhotos] = useState<string[]>(base.photos ?? []);
  const [busy, setBusy] = useState(0);
  const [view, setView] = useState<string | null>(null);
  const [photoErr, setPhotoErr] = useState<string | null>(null);
  const addFiles = async (files: File[]) => {
    setPhotoErr(null);
    const imgs = files.filter((f) => f.type.startsWith("image/")).slice(0, Math.max(0, MAX_PHOTOS - photos.length - busy));
    if (files.length && !imgs.length) { setPhotoErr("Please choose an image file (JPG/PNG)."); return; }
    const be = await getBackend();
    for (const f of imgs) {
      setBusy((b) => b + 1);
      try {
        if (be?.upload) {
          const ref = await be.upload(await compressImage(f, 1600, 0.8));
          setPhotos((p) => [...p, ref]);
        } else {
          const url = await blobToDataUrl(await compressImage(f, 900, 0.6));
          setPhotos((p) => [...p, url]);
        }
      } catch {
        setPhotoErr("Couldn't process or upload the photo. Please try again.");
      } finally { setBusy((b) => b - 1); }
    }
  };
  const list = listFor(kind);
  const n = Number(amount.replace(/\D/g, ""));
  const payTargets = cards.filter((c) => payCatOf(c) === cat);
  const isPayCard = kind === "Pengeluaran" && payTargets.length > 0;
  const debtId = payTargets.some((c) => c.id === cardId) ? cardId : payTargets[0]?.id ?? null;
  const cardsOnly = cards.filter((c) => debtKind(c) === "kartu");
  const isSaving = kind === "Pengeluaran" && cat === "Tabungan" && goals.length > 0;
  const isWithdraw = kind === "Pemasukan" && cat === WITHDRAW && goals.length > 0;
  const usesCard = kind === "Pengeluaran" && !isPayCard && !isSaving && payWith != null;
  const cardName = (id: number | null) => cards.find((c) => c.id === id)?.name ?? "kartu";
  const goalName = (id: number | null) => goals.find((g) => g.id === id)?.name ?? "tabungan";
  const pill = (on: boolean) => `rounded-xl border py-2 text-sm font-medium transition ${on ? "bg-primary text-primary-foreground border-primary" : ""}`;
  const submit = () => {
    if (n <= 0 || busy > 0 || !cat) return;
    // jam dipertahankan bila tanggal tidak diubah; tanggal lain dicatat pukul 12.00
    const keepTs = base.ts != null && toInput(new Date(base.ts)) === dateStr;
    const ts = keepTs ? (base.ts as number) : dateStr === toInput(new Date()) ? Date.now() : parseInput(dateStr) + 12 * 3600 * 1000;
    const auto = isPayCard ? `Payment ${cardName(debtId)}` : isSaving ? `Deposit to ${goalName(goalId)}` : isWithdraw ? `Withdraw from ${goalName(goalId)}` : "";
    onSave({
      amount: n, kind, cat, by, note: note || auto, ts,
      viaCard: usesCard ? payWith ?? undefined : undefined,
      cardId: isPayCard ? debtId ?? undefined : undefined,
      goalId: isSaving || isWithdraw ? goalId ?? undefined : undefined,
      photos: photos.length ? photos : undefined,
    });
  };
  return (
    <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[2px] flex items-end justify-center animate-[fade_.15s_ease-out]" onClick={onClose}>
      <form onClick={(e) => e.stopPropagation()} onSubmit={(e) => { e.preventDefault(); submit(); }} className="w-full max-w-md max-h-[92dvh] overflow-y-auto rounded-t-[28px] bg-card px-5 pt-3 pb-[calc(env(safe-area-inset-bottom,0px)+20px)] space-y-4 shadow-2xl animate-[sheet_.2s_ease-out]">
        <div className="mx-auto h-1.5 w-10 rounded-full bg-muted" />
        <div className="flex justify-between items-center">
          <h3 className="font-bold text-lg tracking-tight">{initial ? "Edit transaction" : "New transaction"}</h3>
          <button type="button" onClick={onClose} className="rounded-full bg-muted px-3 py-1 text-xs font-semibold text-muted-foreground">Cancel</button>
        </div>
        <label className="block">
          <span className="text-xs text-muted-foreground">Amount</span>
          <input autoFocus inputMode="numeric" value={n ? n.toLocaleString("id-ID") : ""} onChange={(e) => setAmount(e.target.value)} placeholder="Rp 0" className="mt-1 w-full bg-transparent text-[32px] font-bold tracking-tight py-1 outline-hidden placeholder:text-muted-foreground/40" />
        </label>
        <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-2">
          <label htmlFor="tx-date" className="text-xs text-muted-foreground">Date</label>
          <div className="flex gap-1.5 min-w-0">
            <input id="tx-date" type="date" value={dateStr} onChange={(e) => setDateStr(e.target.value || toInput(new Date()))} className="flex-1 min-w-0 rounded-xl border px-3 py-2 text-sm" />
            {([["Today", 0], ["Yesterday", 1]] as const).map(([l, d]) => (
              <button type="button" key={l} onClick={() => setDateStr(toInput(new Date(Date.now() - d * DAY)))} className={`shrink-0 rounded-xl border px-2 text-[11px] ${dateStr === toInput(new Date(Date.now() - d * DAY)) ? "bg-primary text-primary-foreground border-primary" : ""}`}>{l}</button>
            ))}
          </div>
        </div>
        <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (optional)" className="w-full rounded-xl border px-3.5 py-2.5 text-sm" />
        <div><p className="text-xs text-muted-foreground mb-1">Type</p>
          <div className="grid grid-cols-2 gap-2">{(["Pengeluaran", "Pemasukan"] as const).map((k) => (
            <button type="button" key={k} onClick={() => { if (k === kind) return; setKind(k); const l = listFor(k); setCat(k === "Pemasukan" ? "Gaji" : (l.includes(cat) && k === base.kind ? cat : l[0] ?? "")); }} className={pill(kind === k)}>{KIND_LABEL[k]}</button>
          ))}</div></div>
        <div>
          <div className="flex items-center justify-between mb-1">
            <p className="text-xs text-muted-foreground">Category</p>
            <button type="button" onClick={() => { setManage((v) => !v); setIconFor(null); }} className="text-[11px] font-semibold text-primary">{manage ? "✓ Done" : "Manage categories"}</button>
          </div>
          {manage && <p className="text-[11px] text-muted-foreground mb-1.5">Tap an icon to change it, tap × to delete a category.</p>}
          <div className="flex flex-wrap gap-2 max-h-48 overflow-y-auto">
            {list.map((c) => manage ? (
              <span key={c} className="inline-flex items-center rounded-xl border text-sm">
                <button type="button" onClick={() => setIconFor(c)} aria-label={`Change icon for ${c}`} className={`pl-2.5 pr-1 py-1.5 text-base rounded-l-xl hover:bg-muted ${iconFor === c ? "bg-primary/15" : ""}`}>{ICON[c]}</button>
                <span className="pr-2">{cl(c)}</span>
                {!FIXED_CATS.has(c) && (
                  <button type="button" aria-label={`Delete category ${c}`} onClick={() => { if (onDeleteCat(c) && cat === c) setCat(list.find((x) => x !== c) ?? ""); }} className="px-2 py-1.5 text-destructive font-semibold border-l rounded-r-xl hover:bg-destructive/10">×</button>
                )}
              </span>
            ) : (
              <button type="button" key={c} onClick={() => setCat(c)} className={pill(cat === c) + " px-3"}>{ICON[c]} {cl(c)}</button>
            ))}
          </div>
          {iconFor && iconFor !== "__new" && (
            <div className="mt-2"><IconPicker title={`Icon for "${cl(iconFor)}"`} value={ICON[iconFor] as string} onClose={() => setIconFor(null)} onPick={(ic) => { onSetIcon(iconFor, ic); setIconFor(null); }} /></div>
          )}
          <div className="mt-2 flex gap-2">
            <button type="button" onClick={() => setIconFor(iconFor === "__new" ? null : "__new")} aria-label="Choose icon for new category" className="shrink-0 w-11 rounded-xl border text-lg">{newIcon}</button>
            <input value={newCat} onChange={(e) => setNewCat(e.target.value)} placeholder="New category…" className="flex-1 min-w-0 rounded-xl border px-3 py-2 text-sm" />
            <button type="button" onClick={() => { const c = newCat.trim(); if (!c) return; if (!cats.includes(c)) onAddCat(c, newIcon === "🏷️" ? undefined : newIcon); else if (newIcon !== "🏷️") onSetIcon(c, newIcon); if (kind === "Pemasukan") setExtraIncomeCats((p) => [...p, c]); setCat(c); setNewCat(""); setNewIcon("🏷️"); setIconFor(null); }} className="rounded-xl border px-3 text-sm font-medium">+ Add</button>
          </div>
          {iconFor === "__new" && (
            <div className="mt-2"><IconPicker title="Icon for the new category" value={newIcon} onClose={() => setIconFor(null)} onPick={(ic) => { setNewIcon(ic); setIconFor(null); }} /></div>
          )}
        </div>

        {isPayCard && <Picker label="Debt being paid" options={payTargets.map((c) => [c.id, `${c.icon ?? (debtKind(c) === "kartu" ? "💳" : "🏦")} ${c.name}`])} value={debtId} onChange={setCardId} />}
        {(isSaving || isWithdraw) && <Picker label={isSaving ? "Into savings goal" : "From savings goal"} options={goals.map((g) => [g.id, `🏦 ${g.name} · ${rp(g.saved)}`])} value={goalId} onChange={setGoalId} />}
        {kind === "Pengeluaran" && !isPayCard && !isSaving && cardsOnly.length > 0 && (
          <Picker label="Paid with" options={[[null, "💵 Cash / Debit"], ...cardsOnly.map((c): [number, string] => [c.id, `${c.icon ?? "💳"} ${c.name}`])]} value={payWith} onChange={setPayWith} />
        )}
        <p className="text-[11px] text-muted-foreground -mt-2">
          {isPayCard ? `→ Reduces what's left on ${cardName(debtId)} and your cash balance. Counted in the ${cl(cat)} budget.`
            : isSaving ? "→ Adds to the savings goal and counts in the savings budget."
            : isWithdraw ? "→ Takes from the savings goal and adds to your cash balance."
            : usesCard ? `→ Counts in the ${cl(cat)} budget and adds to ${cardName(payWith)} usage. Cash goes down when the bill is paid.`
            : kind === "Pengeluaran" ? `→ Counts in the ${cl(cat)} budget and reduces your cash balance.` : "→ Adds to your cash balance."}
        </p>

        <div><p className="text-xs text-muted-foreground mb-1">Receipt photos (optional, up to {MAX_PHOTOS})</p>
          <div className="flex flex-wrap gap-2">
            {photos.map((ph, i) => (
              <div key={ph.slice(-24) + i} className="relative size-16">
                <button type="button" onClick={() => setView(ph)} className="size-16 rounded-xl overflow-hidden border bg-muted">
                  <PhotoImg src={ph} alt={`Receipt ${i + 1}`} className="size-full object-cover" />
                </button>
                <button type="button" aria-label="Remove photo" onClick={() => setPhotos((p) => p.filter((_, j) => j !== i))} className="absolute -top-1.5 -right-1.5 size-5 rounded-full bg-foreground text-background text-xs leading-none grid place-items-center">×</button>
              </div>
            ))}
            {busy > 0 && <div className="size-16 rounded-xl border grid place-items-center text-[10px] text-muted-foreground animate-pulse">Uploading…</div>}
            {photos.length + busy < MAX_PHOTOS && (
              <>
                <label className="size-16 rounded-xl border border-dashed grid place-items-center text-center text-[10px] leading-tight cursor-pointer hover:bg-muted">
                  <span><span className="text-lg">📷</span><br />Camera</span>
                  <input type="file" accept="image/*" capture="environment" className="sr-only" onChange={(e) => { const f = Array.from(e.target.files ?? []); e.target.value = ""; void addFiles(f); }} />
                </label>
                <label className="size-16 rounded-xl border border-dashed grid place-items-center text-center text-[10px] leading-tight cursor-pointer hover:bg-muted">
                  <span><span className="text-lg">🖼️</span><br />Gallery</span>
                  <input type="file" accept="image/*" multiple className="sr-only" onChange={(e) => { const f = Array.from(e.target.files ?? []); e.target.value = ""; void addFiles(f); }} />
                </label>
              </>
            )}
          </div>
          {photoErr && <p className="text-[11px] text-destructive mt-1">{photoErr}</p>}
        </div>
        {view && (
          <div role="dialog" aria-label="View receipt photo" onClick={() => setView(null)} className="fixed inset-0 z-[70] bg-black/90 grid place-items-center p-4">
            <PhotoImg src={view} alt="Transaction receipt" className="max-h-full max-w-full object-contain rounded-lg text-white" />
            <span className="absolute top-4 right-4 text-white text-sm">Close ✕</span>
          </div>
        )}

        <div><p className="text-xs text-muted-foreground mb-1">Recorded by</p>
          <div className="grid grid-cols-3 gap-2">{MEMBERS.map((m) => <button type="button" key={m} onClick={() => setBy(m)} className={pill(by === m)}>{ml(m)}</button>)}</div></div>
        <button type="submit" disabled={!n || busy > 0 || !cat} className="w-full rounded-2xl bg-hero text-primary-foreground py-3.5 font-semibold shadow-[0_10px_24px_-10px_rgb(79_70_229/0.7)] disabled:opacity-50 disabled:shadow-none">Save</button>
        {onDelete && <button type="button" onClick={onDelete} className="w-full rounded-2xl bg-destructive/10 text-destructive py-3 font-semibold">Delete transaction</button>}
      </form>
    </div>
  );
}

function Goals({ goals, setGoals, txs, setTxs, onEdit, addSignal }: { goals: Goal[]; setGoals: React.Dispatch<React.SetStateAction<Goal[]>>; txs: Tx[]; setTxs: React.Dispatch<React.SetStateAction<Tx[]>>; onEdit: (t: Tx) => void; addSignal?: number }) {
  const [addOpen, setAddOpen] = useState(false);
  const closeAdd = useCallback(() => setAddOpen(false), []);
  useAddSignal(addSignal, () => setAddOpen(true));
  const [name, setName] = useState("");
  const [target, setTarget] = useState("");
  const [edit, setEdit] = useState<number | null>(null);
  const [by, setBy] = useState<Member>("Suami");
  const [draw, setDraw] = useState<{ id: number; amt: string } | null>(null);
  const [hist, setHist] = useState<number | null>(null);
  const record = (g: Goal, amount: number, kind: Kind) => {
    const ts = Date.now();
    setTxs((p) => [{ id: ts, amount, kind, cat: kind === "Pengeluaran" ? "Tabungan" : WITHDRAW, by, note: `${kind === "Pengeluaran" ? "Deposit to" : "Withdraw from"} ${g.name}`, ts, date: today(), goalId: g.id }, ...p]);
  };
  const all = goals.reduce((s, g) => s + goalSaved(g, txs), 0);
  return (
    <main className="px-5 space-y-4">
      <section className="rounded-3xl bg-hero text-primary-foreground p-5 shadow-lg">
        <p className="text-sm opacity-80">Total in savings goals</p>
        <p className="text-3xl font-bold mt-1">{rp(all)}</p>
        <p className="text-xs opacity-80 mt-1">Deposits and withdrawals here are recorded as transactions and count in your savings budget.</p>
      </section>
      <div className="flex items-center justify-between text-xs">
        <span className="text-muted-foreground">Recorded by</span>
        <div className="flex gap-1">{MEMBERS.map((m) => <button key={m} onClick={() => setBy(m)} className={`rounded-full px-3 py-1 font-medium ${by === m ? memberBg(m) + " text-primary-foreground" : "bg-muted text-muted-foreground"}`}>{ml(m)}</button>)}</div>
      </div>
      {goals.map((g) => {
        const saved = goalSaved(g, txs);
        const pct = Math.round((saved / g.target) * 100);
        const moves = txs.filter((t) => t.goalId === g.id).sort((a, b) => b.ts - a.ts);
        if (edit === g.id) return (
          <EditBox key={g.id} fields={[["Name", g.name], ["Target (Rp)", g.target], ["Saved so far (Rp)", saved]]}
            onCancel={() => setEdit(null)}
            onSave={([n, t, sv]) => { setGoals((p) => p.map((x) => (x.id === g.id ? { ...x, name: String(n), target: Math.max(1, Number(t)), saved: x.saved + (Number(sv) - saved) } : x))); setEdit(null); }} />
        );
        return (
          <div key={g.id} className="rounded-2xl border p-4">
            <div className="flex justify-between items-baseline gap-2">
              <p className="font-semibold flex-1 min-w-0 truncate">{g.name}</p>
              <button onClick={() => setEdit(g.id)} className="text-xs text-muted-foreground hover:text-foreground">Edit</button>
              <button onClick={() => confirm(`Delete goal "${g.name}"?`) && setGoals((p) => p.filter((x) => x.id !== g.id))} className="text-xs text-muted-foreground hover:text-destructive">Delete</button>
              <span className="text-sm font-bold text-income">{pct}%</span>
            </div>
            <div className="mt-3 h-2.5 rounded-full bg-muted overflow-hidden">
              <div className="h-full bg-hero rounded-full transition-all" style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} />
            </div>
            <p className="mt-2 text-xs text-muted-foreground">{rp(saved)} of {rp(g.target)}{saved < g.target ? ` · ${rp(g.target - saved)} to go` : " · reached 🎉"}</p>
            {draw?.id === g.id ? (
              <form onSubmit={(e) => { e.preventDefault(); const v = Number(draw.amt.replace(/\D/g, "")); if (v > 0) { record(g, Math.min(v, saved), "Pemasukan"); setDraw(null); } }} className="mt-3 flex gap-2">
                <input autoFocus inputMode="numeric" value={draw.amt} onChange={(e) => setDraw({ ...draw, amt: e.target.value })} placeholder="Amount to withdraw (Rp)" className="flex-1 min-w-0 rounded-xl border px-3 py-1.5 text-sm" />
                <button className="rounded-xl bg-primary text-primary-foreground px-3 text-xs font-semibold">Withdraw</button>
                <button type="button" onClick={() => setDraw(null)} className="rounded-xl border px-3 text-xs">Cancel</button>
              </form>
            ) : (
              <div className="mt-3 flex flex-wrap gap-2">
                {[100000, 500000, 1000000].map((v) => (
                  <button key={v} onClick={() => record(g, v, "Pengeluaran")} disabled={pct >= 100} className="rounded-full bg-primary/10 text-primary px-3 py-1.5 text-xs font-semibold hover:bg-primary/15 disabled:opacity-40">+{short(v)}</button>
                ))}
                <button onClick={() => setDraw({ id: g.id, amt: "" })} disabled={saved <= 0} className="rounded-full bg-muted px-3 py-1.5 text-xs font-semibold text-muted-foreground hover:text-foreground disabled:opacity-40">− Withdraw</button>
              </div>
            )}
            {moves.length > 0 && (
              <div className="mt-3">
                <button onClick={() => setHist(hist === g.id ? null : g.id)} className="text-[11px] text-muted-foreground hover:text-foreground">{hist === g.id ? "▾" : "▸"} Deposit history ({moves.length})</button>
                {hist === g.id && (
                  <ul className="mt-1 text-xs divide-y">
                    {moves.slice(0, 12).map((t) => (
                      <li key={t.id} onClick={() => onEdit(t)} className="flex justify-between py-1.5 cursor-pointer hover:bg-muted/50"><span>{fmtDate(t.ts)} · {ml(t.by)}</span><span className={`font-medium ${t.kind === "Pengeluaran" ? "text-income" : "text-destructive"}`}>{t.kind === "Pengeluaran" ? "+" : "−"}{rp(t.amount)}</span></li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        );
      })}
      {goals.length === 0 && <p className="py-8 text-center text-sm text-muted-foreground">No savings goals yet.<br /><span className="text-xs">Tap <b>+ Savings goal</b> to create one.</span></p>}
      {addOpen && (
        <Sheet title="New savings goal" onClose={closeAdd}>
          <form onSubmit={(e) => { e.preventDefault(); const t = Number(target.replace(/\D/g, "")); if (name.trim() && t > 0) { setGoals((g) => [...g, { id: Date.now(), name: name.trim(), target: t, saved: 0 }]); setName(""); setTarget(""); setAddOpen(false); } }} className="space-y-3">
            <label className="block"><span className="text-xs text-muted-foreground">Goal name</span>
              <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. New motorbike" className="mt-1 w-full rounded-xl border px-3.5 py-2.5 text-sm" /></label>
            <label className="block"><span className="text-xs text-muted-foreground">Target amount</span>
              <input inputMode="numeric" value={Number(target.replace(/\D/g, "")) ? Number(target.replace(/\D/g, "")).toLocaleString("id-ID") : ""} onChange={(e) => setTarget(e.target.value)} placeholder="Rp 0" className="mt-1 w-full rounded-xl border px-3.5 py-2.5 text-sm" /></label>
            <button disabled={!name.trim() || !Number(target.replace(/\D/g, ""))} className="w-full rounded-2xl bg-hero text-primary-foreground py-3.5 font-semibold disabled:opacity-50">Add goal</button>
          </form>
        </Sheet>
      )}
    </main>
  );
}

function Budgets({ budgets, setBudgets, extraCats, incomeRows, onSetMember, onDeleteCat, onSetIcon, txs, cards, goals, onAdd, onEdit, addSignal }: { addSignal?: number; budgets: Budget[]; setBudgets: React.Dispatch<React.SetStateAction<Budget[]>>; extraCats: CatRow[]; incomeRows: CatRow[]; onSetMember: (m: Member, patch: { amount?: number | null; startDay?: number | null }) => void; onDeleteCat: (c: string) => boolean; onSetIcon: (c: string, icon: string) => void; txs: Tx[]; cards: Card[]; goals: Goal[]; onAdd: (cat: string) => void; onEdit: (t: Tx) => void }) {
  const [name, setName] = useState("");
  const [amt, setAmt] = useState("");
  const [edit, setEdit] = useState<Budget | null>(null);
  const [openId, setOpenId] = useState<number | null>(null);
  const [iconFor, setIconFor] = useState<string | null>(null); // nama kategori / "__new"
  const [newIcon, setNewIcon] = useState("🏷️");
  const [newOwner, setNewOwner] = useState<Member>("Keluarga");
  const [addOpen, setAddOpen] = useState(false);
  const closeAdd = useCallback(() => { setAddOpen(false); setIconFor(null); }, []);
  useAddSignal(addSignal, () => setAddOpen(true));
  const [who, setWho] = useState<"Semua" | Member>("Semua");
  const [editInc, setEditInc] = useState<{ m: Member; v: string } | null>(null);
  // Anggaran itu bulanan → yang dihitung hanya pengeluaran bulan berjalan (tunai, pakai kartu, setoran tabungan, pelunasan kartu)
  const nowD = new Date();
  const thisMonth = txs.filter((t) => { const d = new Date(t.ts); return t.kind === "Pengeluaran" && d.getMonth() === nowD.getMonth() && d.getFullYear() === nowD.getFullYear(); }).sort((a, b) => b.ts - a.ts);
  const spent = (c: string) => thisMonth.filter((t) => t.cat === c).reduce((s, t) => s + t.amount, 0); // bulan kalender (kategori lain)
  // Periode anggaran: tiap anggota punya tanggal gajian; pos bisa punya tanggal khusus
  const outs = txs.filter((t) => t.kind === "Pengeluaran").sort((a, b) => b.ts - a.ts);
  const startDayOf = (m: string) => incomeRows.find((r) => r.incomeFor === m)?.startDay ?? 1;
  const [back, setBack] = useState(0); // 0 = periode berjalan, 1 = periode lalu, dst.
  /** Periode ke-k ke belakang dari periode berjalan untuk tanggal mulai `day` */
  const periodFor = (day: number, k: number) => { let pr = periodAt(day); for (let i = 0; i < k; i++) pr = periodAt(day, pr.start - 1); return pr; };
  const periodOfMember = (m: string, k = back) => periodFor(startDayOf(m), k);
  const dayOfBudget = (b: Budget) => b.startDay || startDayOf(b.owner ?? "Keluarga");
  const periodOfBudget = (b: Budget, k = back) => periodFor(dayOfBudget(b), k);
  const inP = (t: Tx, p: { start: number; end: number }) => t.ts >= p.start && t.ts <= p.end;
  const itemsOfB = (b: Budget, k = back) => { const pr = periodOfBudget(b, k); return outs.filter((t) => t.cat === b.name && inP(t, pr)); };
  const spentB = (b: Budget, k = back) => itemsOfB(b, k).reduce((s, t) => s + t.amount, 0);
  const hasBudget = (c: string) => budgets.some((b) => b.name === c);
  const [editDay, setEditDay] = useState<{ m: Member; v: string } | null>(null);
  const ownerOf = (b: Budget): Member => b.owner ?? "Keluarga";
  const shownB = budgets.filter((b) => who === "Semua" || ownerOf(b) === who);
  const rutin = shownB.filter((b) => b.name !== "Tabungan");
  const totalRutin = rutin.reduce((s, b) => s + b.amount, 0);
  const total = shownB.reduce((s, b) => s + b.amount, 0);
  const used = shownB.reduce((s, b) => s + spentB(b), 0);
  const cycleOwner = (b: Budget) => { const next = MEMBERS[(MEMBERS.indexOf(ownerOf(b)) + 1) % MEMBERS.length]; setBudgets((p) => p.map((x) => (x.id === b.id ? { ...x, owner: next } : x))); };

  // Estimasi pemasukan per anggota: isian manual, atau rata-rata pemasukan 3 bulan penuh terakhir
  const mStart = new Date(nowD.getFullYear(), nowD.getMonth(), 1).getTime();
  const win = txs.filter((t) => t.ts >= new Date(nowD.getFullYear(), nowD.getMonth() - 3, 1).getTime() && t.ts < mStart);
  const winMonths = new Set(win.map((t) => { const d = new Date(t.ts); return d.getFullYear() * 12 + d.getMonth(); })).size;
  const histIncome = (m: Member) => winMonths
    ? { value: win.filter((t) => isSalary(t) && t.by === m).reduce((s, t) => s + t.amount, 0) / winMonths, label: `avg. salary, last ${winMonths} month${winMonths === 1 ? "" : "s"}` }
    : { value: txs.filter((t) => t.ts >= mStart && isSalary(t) && t.by === m).reduce((s, t) => s + t.amount, 0), label: "salary this month" };
  const est = MEMBERS.map((m) => {
    const row = incomeRows.find((r) => r.incomeFor === m);
    const per = periodOfMember(m);
    const h = histIncome(m);
    const own = budgets.filter((b) => ownerOf(b) === m);
    return {
      m, income: row?.amount ?? h.value, manual: row?.amount != null, label: row?.amount != null ? "set manually" : h.label, count: own.length, per, day: startDayOf(m),
      alloc: own.reduce((s, b) => s + b.amount, 0),                    // anggaran pos milik anggota ini
      used: own.reduce((s, b) => s + spentB(b), 0),                    // transaksi dalam periode masing-masing pos
      actualInc: txs.filter((t) => inP(t, per) && isSalary(t) && t.by === m).reduce((s, t) => s + t.amount, 0), // gaji dalam periode anggota
      extraInc: txs.filter((t) => inP(t, per) && isExtraIncome(t) && t.by === m).reduce((s, t) => s + t.amount, 0), // pemasukan di luar rencana
      // pengeluaran bulan ini di kategori yang tidak punya pos anggaran → milik anggota yang mencatat
      unbudgeted: outs.filter((t) => t.by === m && inP(t, per) && !budgets.some((b) => b.name === t.cat)).reduce((s, t) => s + t.amount, 0),
      // untuk review: realisasi tiap pos & periode sebelumnya sebagai pembanding
      ownRows: own.map((b) => ({ b, sp: spentB(b), prev: spentB(b, back + 1) })),
      unbCats: (() => { const mp = new Map<string, number>(); outs.filter((t) => t.by === m && inP(t, per) && !hasBudget(t.cat)).forEach((t) => mp.set(t.cat, (mp.get(t.cat) ?? 0) + t.amount)); return [...mp.entries()].sort((a, b) => b[1] - a[1]); })(),
      prevOut: own.reduce((s, b) => s + spentB(b, back + 1), 0) + outs.filter((t) => t.by === m && inP(t, periodOfMember(m, back + 1)) && !hasBudget(t.cat)).reduce((s, t) => s + t.amount, 0),
      prevInc: txs.filter((t) => inP(t, periodOfMember(m, back + 1)) && isRealIncome(t) && t.by === m).reduce((s, t) => s + t.amount, 0),
      extraCats: (() => { const mp = new Map<string, number>(); txs.filter((t) => t.by === m && inP(t, per) && isExtraIncome(t)).forEach((t) => mp.set(t.cat, (mp.get(t.cat) ?? 0) + t.amount)); return [...mp.entries()].sort((a, b) => b[1] - a[1]); })(),
    };
  });
  type Est = (typeof est)[number];
  type Lesson = { icon: string; tone: "good" | "bad" | "info"; text: string };
  /** Pelajaran dari periode yang sudah lewat, untuk perbaikan periode berikutnya */
  const lessonsOf = (e: Est): Lesson[] => {
    const L: Lesson[] = [];
    const out = e.used + e.unbudgeted;
    const inAll = e.actualInc + e.extraInc;
    const net = inAll - out;
    if (inAll === 0 && out === 0) return [{ icon: "💡", tone: "info", text: "No transactions recorded in this period." }];
    if (e.m === "Keluarga" && inAll === 0 && e.income === 0) L.push({ icon: "👪", tone: "info", text: `Shared Family items cost ${rp(out)} this period — covered by Papa's and Mama's income.` });
    else L.push(net >= 0
      ? { icon: "✅", tone: "good", text: `Surplus of ${rp(net)} (in ${rp(inAll)}, out ${rp(out)}). Move what's left into savings or debt payments so it doesn't sit in your everyday account.` }
      : { icon: "🚨", tone: "bad", text: `Shortfall of ${rp(-net)} (in ${rp(inAll)}, out ${rp(out)}). Next period, set a weekly spending cap and postpone non-essentials.` });
    if (e.income > 0 && Math.abs(e.actualInc - e.income) > e.income * 0.05) {
      const d = e.actualInc - e.income;
      L.push(d < 0
        ? { icon: "⚠️", tone: "bad", text: `Salary was ${rp(-d)} below the estimate. Check for unrecorded salary, or lower the estimate so the plan stays realistic.` }
        : { icon: "✅", tone: "good", text: `Salary was ${rp(d)} above the estimate — send the extra straight to savings.` });
    }
    if (e.extraInc > 0) L.push({ icon: "💰", tone: "good", text: `Unbudgeted income ${rp(e.extraInc)}: ${e.extraCats.slice(0, 3).map(([c, v]) => `${cl(c)} ${short(v)}`).join(", ")}. Don't let it disappear into daily spending — put at least half into savings or debt payoff.` });
    const over = e.ownRows.filter((r) => r.sp > r.b.amount).sort((a, b) => b.sp - b.b.amount - (a.sp - a.b.amount));
    if (over.length) L.push({ icon: "⚠️", tone: "bad", text: `Over budget: ${over.slice(0, 3).map((r) => `${r.b.name} +${rp(r.sp - r.b.amount)}`).join(", ")}. Next period, raise these budgets to something realistic or cut back.` });
    const saved = e.ownRows.filter((r) => r.b.name !== "Tabungan" && r.b.amount > 0 && r.sp > 0 && r.sp < r.b.amount * 0.7);
    if (saved.length) L.push({ icon: "✅", tone: "good", text: `Under budget: ${saved.slice(0, 3).map((r) => `${r.b.name} ${rp(r.b.amount - r.sp)} left`).join(", ")}. Consider trimming these and moving the difference to savings.` });
    const unused = e.ownRows.filter((r) => r.sp === 0 && r.b.amount > 0);
    if (unused.length) L.push({ icon: "💡", tone: "info", text: `No transactions: ${unused.slice(0, 4).map((r) => r.b.name).join(", ")}${unused.length > 4 ? ", …" : ""}. If these were paid, record them so the review is accurate.` });
    if (e.unbudgeted > 0) L.push({ icon: "🧾", tone: "bad", text: `Unbudgeted spending ${rp(e.unbudgeted)}: ${e.unbCats.slice(0, 3).map(([c, v]) => `${cl(c)} ${short(v)}`).join(", ")}. Create budget items for these next period.` });
    if (e.prevOut > 0) {
      const ch = out / e.prevOut - 1;
      if (Math.abs(ch) >= 0.1) L.push(ch > 0
        ? { icon: "📈", tone: "bad", text: `Spending is up ${pctTxt(ch)} on the previous period (${rp(e.prevOut)}).` }
        : { icon: "📉", tone: "good", text: `Spending is down ${pctTxt(-ch)} on the previous period (${rp(e.prevOut)}).` });
    }
    return L;
  };
  const tot = {
    income: est.reduce((s, e) => s + e.income, 0), alloc: est.reduce((s, e) => s + e.alloc, 0),
    used: est.reduce((s, e) => s + e.used, 0), actualInc: est.reduce((s, e) => s + e.actualInc, 0),
    unbudgeted: est.reduce((s, e) => s + e.unbudgeted, 0),
    extraInc: est.reduce((s, e) => s + e.extraInc, 0),
  };
  const totNet = tot.income - tot.alloc;
  // pengeluaran bulan ini di kategori yang tidak punya pos anggaran
  const unbudgetedTx = outs.filter((t) => !budgets.some((b) => b.name === t.cat) && inP(t, periodOfMember(t.by)));
  // pemasukan di luar rencana (selain gaji) dalam periode masing-masing anggota
  const extraIncTx = txs.filter((t) => isExtraIncome(t) && inP(t, periodOfMember(t.by))).sort((a, b) => b.ts - a.ts);
  const [unbOpen, setUnbOpen] = useState<Member | null>(null);
  const [incOpen, setIncOpen] = useState<Member | null>(null);
  /** Jadikan kategori tanpa anggaran sebagai pos anggaran baru */
  const makeBudget = (cat: string, total: number, owner: Member) => {
    if (budgets.some((b) => b.name === cat)) return;
    setBudgets((p) => [...p, { id: Date.now(), name: cat, amount: Math.max(50000, Math.ceil(total / 50000) * 50000), owner }]);
  };
  return (
    <main className="px-5 space-y-4">
      {/* Pilih periode: berjalan atau periode yang sudah lewat (sesuai tanggal gajian tiap anggota) */}
      <section className="rounded-2xl border p-2.5 space-y-1.5">
        <div className="flex items-center gap-2">
          <button aria-label="Previous period" disabled={back >= 24} onClick={() => setBack((b) => Math.min(24, b + 1))} className="size-9 shrink-0 rounded-full border text-sm disabled:opacity-30">◀</button>
          <div className="flex-1 min-w-0 text-center">
            <p className="text-sm font-semibold">{back === 0 ? "Current period" : back === 1 ? "Last period" : `${back} periods ago`}</p>
            <p className="text-[10px] text-muted-foreground">{MEMBERS.map((m) => `${ml(m)} ${periodOfMember(m).label}`).join(" · ")}</p>
          </div>
          <button aria-label="Next period" disabled={back === 0} onClick={() => setBack((b) => Math.max(0, b - 1))} className="size-9 shrink-0 rounded-full border text-sm disabled:opacity-30">▶</button>
        </div>
        {back > 0 && (
          <p className="text-[10px] text-center text-muted-foreground">
            📝 Reviewing a past period. The plan uses your current budgets and income estimates. <button onClick={() => setBack(0)} className="font-semibold text-primary">Back to current period</button>
          </p>
        )}
      </section>
      <section className="rounded-3xl bg-hero text-primary-foreground p-5 shadow-lg">
        <p className="text-sm opacity-80">Monthly budget{who === "Semua" ? "" : ` · ${ml(who)}`}</p>
        <p className="text-3xl font-bold mt-1">{rp(total)}</p>
        <p className="text-xs opacity-80 mt-1">Running costs {rp(totalRutin)} + savings {rp(total - totalRutin)}</p>
        <div className="mt-3 h-2 rounded-full bg-primary-foreground/20 overflow-hidden"><div className="h-full bg-white" style={{ width: `${Math.min(100, (used / (total || 1)) * 100)}%` }} /></div>
        <p className="text-xs mt-1.5">Spent {back === 0 ? "this period" : "that period"} {rp(used)} · {rp(total - used)} left</p>
      </section>
      {/* Rencana vs realisasi per anggota: sesuai anggaran masing-masing, tanpa pembagian proporsional */}
      <section className="rounded-2xl border p-4 space-y-3">
        <div>
          <h3 className="font-semibold text-sm">{back === 0 ? "Plan vs actual by member" : "Review: plan vs actual by member"}</h3>
          <p className="text-[10px] text-muted-foreground">Plan = estimated salary & monthly budget · Actual = transactions in the budget period. Income other than salary shows as <b className="text-foreground">In · unbudgeted</b>. Each member's period starts on their <b className="text-foreground">payday</b> (set it on each card).</p>
          <p className="text-[10px] text-muted-foreground"><b className="text-foreground">+/−</b> column: <span className="text-income font-semibold">green</span> = better than plan (more income / budget left), <span className="text-destructive font-semibold">red</span> = worse than plan (less income / over budget).</p>
        </div>
        {est.map((e) => {
          const usedPct = e.alloc > 0 ? Math.min(100, (e.used / e.alloc) * 100) : e.used > 0 ? 100 : 0;
          return (
            <div key={e.m} className="rounded-xl bg-muted/40 p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold text-primary-foreground ${memberBg(e.m)}`}>{ml(e.m)}</span>
                {editInc?.m === e.m ? null : <button onClick={() => setEditInc({ m: e.m, v: String(Math.round(e.income) || "") })} className="text-[11px] text-primary font-medium">Edit salary estimate</button>}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[10px]">
                <span className="text-muted-foreground">📅 <b className="text-foreground">{e.per.label}</b> · {back === 0 ? `day ${e.per.dayNo} of ${e.per.days}` : "completed"}</span>
                {editDay?.m !== e.m && <button onClick={() => setEditDay({ m: e.m, v: String(e.day) })} className="font-medium text-primary">Payday: {e.day}{e.day === 1 || e.day === 21 || e.day === 31 ? "st" : e.day === 2 || e.day === 22 ? "nd" : e.day === 3 || e.day === 23 ? "rd" : "th"} · edit</button>}
              </div>
              {editDay?.m === e.m && (
                <form onSubmit={(ev) => { ev.preventDefault(); const d = clampDayNum(editDay.v); if (d) { onSetMember(e.m, { startDay: d === 1 ? null : d }); setEditDay(null); } }} className="flex flex-wrap items-center gap-2 text-[11px]">
                  <span className="text-muted-foreground">Payday / period start (day of month)</span>
                  <input autoFocus type="number" min={1} max={31} value={editDay.v} onChange={(ev) => setEditDay({ ...editDay, v: ev.target.value })} className="w-16 rounded-lg border px-2 py-1 text-sm" aria-label={`Payday ${ml(e.m)}`} />
                  <button className="rounded-lg bg-primary text-primary-foreground px-3 py-1 font-semibold">Save</button>
                  <button type="button" onClick={() => setEditDay(null)} className="rounded-lg border px-2 py-1">Cancel</button>
                  {!clampDayNum(editDay.v) && <span className="w-full text-destructive">Enter a day from 1–31. Days 29–31 become the last day in shorter months.</span>}
                </form>
              )}
              {editInc?.m === e.m && (
                <form onSubmit={(ev) => { ev.preventDefault(); const v = Number(editInc.v.replace(/\D/g, "")); onSetMember(e.m, { amount: v >= 0 ? v : null }); setEditInc(null); }} className="flex flex-wrap gap-2">
                  <input autoFocus inputMode="numeric" value={Number(editInc.v.replace(/\D/g, "")) ? Number(editInc.v.replace(/\D/g, "")).toLocaleString("id-ID") : ""} onChange={(ev) => setEditInc({ ...editInc, v: ev.target.value })} placeholder="Monthly salary (Rp)" className="flex-1 min-w-0 rounded-xl border px-3 py-1.5 text-sm" aria-label={`Income estimate ${ml(e.m)}`} />
                  <button className="rounded-xl bg-primary text-primary-foreground px-3 text-xs font-semibold">Save</button>
                  {e.manual && <button type="button" onClick={() => { onSetMember(e.m, { amount: null }); setEditInc(null); }} className="rounded-xl border px-2 text-[11px]">Use history</button>}
                  <button type="button" onClick={() => setEditInc(null)} className="rounded-xl border px-2 text-[11px]">Cancel</button>
                </form>
              )}
              <p className="text-[10px] text-muted-foreground">Salary estimate: {e.label} · {e.count} budget item{e.count === 1 ? "" : "s"}</p>
              <PlanTable income={e.income} alloc={e.alloc} actualInc={e.actualInc} extraInc={e.extraInc} used={e.used} unbudgeted={e.unbudgeted} />
              {(() => {
                // rincian pemasukan yang dihitung untuk anggota ini (agar mudah dicek)
                const incs = txs.filter((t) => isRealIncome(t) && t.by === e.m && inP(t, e.per)).sort((a, b) => b.ts - a.ts);
                return (
                  <div>
                    <button onClick={() => setIncOpen(incOpen === e.m ? null : e.m)} className="text-[11px] font-medium text-primary">
                      {incOpen === e.m ? "▾ Hide" : "▸ Show"} income counted ({incs.length}) · {rp(e.actualInc + e.extraInc)}
                    </button>
                    {incOpen === e.m && (
                      <div className="mt-1.5 rounded-lg border bg-card p-2.5 space-y-1.5">
                        {incs.length === 0 ? (
                          <p className="text-[11px] text-muted-foreground">No income recorded by {ml(e.m)} in {e.per.label}.</p>
                        ) : (
                          <ul className="text-xs divide-y">
                            {incs.map((t) => (
                              <li key={t.id} onClick={() => onEdit(t)} title="Tap to edit" className="py-1.5 flex justify-between gap-2 cursor-pointer hover:bg-muted/50">
                                <span className="min-w-0 flex flex-wrap items-center gap-1">
                                  <span className="text-muted-foreground">{fmtDate(t.ts)}</span>
                                  <span className="font-medium">{t.note || cl(t.cat)}</span>
                                  <span className="text-muted-foreground">· {cl(t.cat)}</span>
                                  <span className={`rounded-full px-1.5 py-px text-[10px] font-semibold ${isSalary(t) ? "bg-income/15 text-income" : "bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300"}`}>{isSalary(t) ? "salary" : "unbudgeted"}</span>
                                </span>
                                <span className="shrink-0 font-semibold text-income">+{rp(t.amount)}</span>
                              </li>
                            ))}
                          </ul>
                        )}
                        <p className="text-[10px] text-muted-foreground leading-snug">
                          Counted here: income <b className="text-foreground">recorded by {ml(e.m)}</b> dated within <b className="text-foreground">{e.per.label}</b>. Categories containing “gaji” or “salary” count as salary; others as unbudgeted. Income recorded by another member counts for that member — tap a row to fix it.
                        </p>
                      </div>
                    )}
                  </div>
                );
              })()}
              {back > 0 && (
                <div className="rounded-lg border bg-background p-2.5 space-y-2">
                  <p className="text-xs font-semibold">📝 Review & lessons for next period</p>
                  <ul className="space-y-1.5">
                    {lessonsOf(e).map((l, i) => (
                      <li key={i} className={`flex gap-1.5 text-[11px] leading-snug ${l.tone === "bad" ? "text-destructive" : l.tone === "good" ? "text-income" : "text-muted-foreground"}`}>
                        <span className="shrink-0">{l.icon}</span><span className="text-foreground/90">{l.text}</span>
                      </li>
                    ))}
                  </ul>
                  {e.ownRows.length > 0 && (
                    <details>
                      <summary className="text-[11px] font-medium text-primary cursor-pointer">Breakdown by item ({e.ownRows.length})</summary>
                      <table className="mt-1 w-full text-[10px] tabular-nums">
                        <thead><tr className="text-muted-foreground"><th className="text-left font-normal">Item</th><th className="text-right font-normal pl-1">Budget</th><th className="text-right font-normal pl-1">Actual</th><th className="text-right font-normal pl-1">+/−</th></tr></thead>
                        <tbody>
                          {[...e.ownRows].sort((a, b) => b.sp - b.b.amount - (a.sp - a.b.amount)).map((r) => {
                            const d = r.b.amount - r.sp;
                            const n = (v: number) => (v < 0 ? "−" : "") + Math.abs(Math.round(v)).toLocaleString("id-ID");
                            return (
                              <tr key={r.b.id} className="border-t">
                                <td className="py-1 pr-1 max-w-[88px] truncate">{ICON[r.b.name]} {r.b.name}</td>
                                <td className="py-1 pl-1 text-right whitespace-nowrap">{n(r.b.amount)}</td>
                                <td className="py-1 pl-1 text-right whitespace-nowrap">{n(r.sp)}</td>
                                <td className={`py-1 pl-1 text-right whitespace-nowrap ${d > 0 ? "text-income" : d < 0 ? "text-destructive" : "text-muted-foreground"}`}>{d > 0 ? "+" : ""}{n(d)}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </details>
                  )}
                </div>
              )}
              {e.unbudgeted > 0 && (
                <div>
                  <button onClick={() => setUnbOpen(unbOpen === e.m ? null : e.m)} className="text-[11px] font-medium text-primary">
                    {unbOpen === e.m ? "▾ Hide" : "▸ Show"} unbudgeted spending ({rp(e.unbudgeted)})
                  </button>
                  {unbOpen === e.m && <div className="mt-1.5"><UnbudgetedList items={unbudgetedTx.filter((t) => t.by === e.m)} cards={cards} goals={goals} onEdit={onEdit} onMakeBudget={makeBudget} /></div>}
                </div>
              )}
              <div>
                <div className="h-1.5 rounded-full bg-muted overflow-hidden"><div className={`h-full ${e.used > e.alloc ? "bg-destructive" : usedPct >= 85 ? "bg-amber-500" : "bg-income"}`} style={{ width: `${usedPct}%` }} /></div>
                <p className={`mt-1 text-[10px] ${e.used > e.alloc ? "text-destructive" : "text-muted-foreground"}`}>
                  {e.alloc === 0 && e.used === 0 ? "No budget items for this member yet."
                    : e.used > e.alloc ? `Over budget by ${rp(e.used - e.alloc)}`
                    : `${Math.round(usedPct)}% of budget used · ${rp(e.alloc - e.used)} left`}
                </p>
              </div>
            </div>
          );
        })}
        <div className={`rounded-xl border p-3 space-y-2 ${totNet >= 0 ? "border-income/40 bg-income/5" : "border-destructive/50 bg-destructive/5"}`}>
          <p className="text-xs font-semibold">All members</p>
          {back > 0 && (() => {
            const out = tot.used + tot.unbudgeted;
            const net = tot.actualInc + tot.extraInc - out;
            const prevOut = est.reduce((s, e) => s + e.prevOut, 0);
            const allOver = est.flatMap((e) => e.ownRows.filter((r) => r.sp > r.b.amount)).sort((a, b) => b.sp - b.b.amount - (a.sp - a.b.amount));
            return (
              <ul className="space-y-1 text-[11px] leading-snug">
                <li className={net >= 0 ? "text-income" : "text-destructive"}>{net >= 0 ? "✅" : "🚨"} <span className="text-foreground/90">Period result: in {rp(tot.actualInc + tot.extraInc)}, out {rp(out)} → {net >= 0 ? `surplus of ${rp(net)}` : `shortfall of ${rp(-net)}`}.</span></li>
                {prevOut > 0 && <li className="text-muted-foreground">📊 Compared with the previous period, spending is {Math.abs(out / prevOut - 1) < 0.01 ? "about the same" : `${out >= prevOut ? "up" : "down"} ${pctTxt(Math.abs(out / prevOut - 1))}`} ({rp(prevOut)} → {rp(out)}).</li>}
                {allOver.length > 0 && <li className="text-destructive">🎯 <span className="text-foreground/90">Focus next period: {allOver.slice(0, 3).map((r) => `${r.b.name} (+${rp(r.sp - r.b.amount)})`).join(", ")}.</span></li>}
              </ul>
            );
          })()}
          <PlanTable income={tot.income} alloc={tot.alloc} actualInc={tot.actualInc} extraInc={tot.extraInc} used={tot.used} unbudgeted={tot.unbudgeted} />
          <p className="text-[11px] text-muted-foreground">{totNet >= 0
            ? `✅ Plan: income covers the budget, leaving ${rp(totNet)}/month for savings or paying off debt faster.`
            : `⚠️ Plan: the budget is ${rp(-totNet)}/month more than estimated income. Trim the biggest items or postpone the non-urgent ones.`}</p>
          <p className={`text-[11px] ${tot.used > tot.alloc ? "text-destructive" : "text-muted-foreground"}`}>{tot.used > tot.alloc
            ? `⚠️ Actual: spending is already ${rp(tot.used - tot.alloc)} over budget.`
            : back === 0 ? `Actual: ${rp(tot.alloc - tot.used)} of budget left this period.` : `Actual: ${rp(tot.alloc - tot.used)} of budget was left in that period.`}
            {tot.unbudgeted > 0 && ` There's ${rp(tot.unbudgeted)} of unbudgeted spending — add budget items so it's tracked.`}</p>
        </div>
      </section>

      <div className="flex flex-wrap gap-2">
        {(["Semua", ...MEMBERS] as const).map((f) => (
          <button key={f} onClick={() => setWho(f)} className={`rounded-full px-3 py-1 text-xs ${who === f ? "bg-muted font-semibold" : "text-muted-foreground"}`}>{f === "Semua" ? "All items" : ml(f)}</button>
        ))}
      </div>
      <p className="text-[11px] text-muted-foreground">Filled in automatically from your transactions. Card purchases count in their category, card bill payments in the credit card item, and goal deposits in savings.</p>
      {extraIncTx.length > 0 && (
        <section className="rounded-2xl border border-income/30 bg-income/5 p-3 space-y-2">
          <div className="flex items-baseline justify-between gap-2">
            <h3 className="font-semibold text-sm">💰 Unbudgeted income</h3>
            <span className="text-sm font-bold text-income whitespace-nowrap">+{rp(extraIncTx.reduce((s, t) => s + t.amount, 0))}</span>
          </div>
          <p className="text-[11px] text-muted-foreground">{back === 0 ? "This period" : "Selected period"} · {extraIncTx.length} income transaction{extraIncTx.length === 1 ? "" : "s"} outside salary (bonus, side income, gifts, refunds…). Tap a category to see them.</p>
          <UnbudgetedList items={extraIncTx} cards={cards} goals={goals} onEdit={onEdit} income />
        </section>
      )}
      {unbudgetedTx.length > 0 && (
        <section className="rounded-2xl border border-amber-400/60 bg-amber-50/60 dark:bg-amber-950/20 p-3 space-y-2">
          <div className="flex items-baseline justify-between gap-2">
            <h3 className="font-semibold text-sm">🧾 Unbudgeted spending</h3>
            <span className="text-sm font-bold text-destructive whitespace-nowrap">{rp(unbudgetedTx.reduce((s, t) => s + t.amount, 0))}</span>
          </div>
          <p className="text-[11px] text-muted-foreground">{back === 0 ? "This period" : "Selected period"} · {unbudgetedTx.length} transaction{unbudgetedTx.length === 1 ? "" : "s"} in categories without a budget item. Tap a category to see them.</p>
          <UnbudgetedList items={unbudgetedTx} cards={cards} goals={goals} onEdit={onEdit} onMakeBudget={makeBudget} />
        </section>
      )}
      <ul className="space-y-2">
        {shownB.length === 0 && <li className="py-4 text-center text-sm text-muted-foreground">No budget items for {ml(who)} yet.</li>}
        {shownB.map((b) => {
          const sp = spentB(b); const pct = Math.min(100, (sp / b.amount) * 100); const over = sp > b.amount;
          const items = itemsOfB(b);
          const per = periodOfBudget(b);
          const viaCard = items.filter((t) => t.viaCard != null).reduce((s, t) => s + t.amount, 0);
          if (edit?.id === b.id) return (
            <li key={b.id}><EditBox fields={[["Name", edit.name], ["Budget (Rp)", edit.amount], ["Note", edit.note ?? ""], [`Custom period start day (1–31) — 0 = follow ${ml(ownerOf(b))}'s payday (${startDayOf(ownerOf(b))})`, edit.startDay ?? 0]]}
              onCancel={() => setEdit(null)}
              onSave={([n, a, nt, sd]) => { setBudgets((p) => p.map((x) => (x.id === b.id ? { ...x, name: String(n), amount: Math.max(1, Number(a)), note: String(nt) || undefined, startDay: clampDayNum(sd) } : x))); setEdit(null); }} /></li>
          );
          return (
            <li key={b.id} className="rounded-2xl border p-3">
              <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3">
                <button onClick={() => setIconFor(iconFor === b.name ? null : b.name)} aria-label={`Change icon for ${b.name}`} title="Change icon" className="size-9 rounded-xl bg-muted grid place-items-center text-lg hover:ring-2 hover:ring-primary/40">{ICON[b.name]}</button>
                <div className="min-w-0">
                  <p className="text-sm font-medium truncate">{b.name}</p>
                  <p className="text-[11px] text-muted-foreground flex items-center gap-1.5 min-w-0">
                    <button onClick={() => cycleOwner(b)} title="Tap to change who covers this" aria-label={`Covered by ${b.name}: ${ownerOf(b)}. Tap to change`} className={`shrink-0 rounded-full px-1.5 py-px text-[10px] font-semibold text-primary-foreground ${memberBg(ownerOf(b))}`}>{ml(ownerOf(b))} ⇄</button>
                    {b.note && <span className="truncate">{b.note}</span>}
                  </p>
                  <p className="text-[10px] text-muted-foreground truncate">📅 {per.label}{b.startDay ? ` · custom period from day ${b.startDay}` : dayOfBudget(b) !== 1 ? ` · follows ${ml(ownerOf(b))}'s payday` : ""}</p>
                </div>
                <div className="text-right"><p className="text-sm font-semibold">{rp(b.amount)}</p>
                  <button onClick={() => setEdit(b)} className="text-[11px] text-muted-foreground hover:text-foreground mr-2">Edit</button>
                  <button onClick={() => onDeleteCat(b.name)} className="text-[11px] text-muted-foreground hover:text-destructive">Delete</button></div>
              </div>
              {iconFor === b.name && <div className="mt-2"><IconPicker title={`Icon for "${b.name}"`} value={ICON[b.name] as string} onClose={() => setIconFor(null)} onPick={(ic) => { setBudgets((p) => p.map((x) => (x.id === b.id ? { ...x, icon: ic } : x))); setIconFor(null); }} /></div>}
              <div className="mt-2 h-1.5 rounded-full bg-muted overflow-hidden"><div className={`h-full ${over ? "bg-destructive" : "bg-income"}`} style={{ width: `${pct}%` }} /></div>
              <p className={`mt-1 text-[11px] ${over ? "text-destructive" : "text-muted-foreground"}`}>
                Spent {rp(sp)}{over ? " · over budget!" : ` · ${rp(b.amount - sp)} left`}{viaCard > 0 && ` · ${rp(viaCard)} by card`}
              </p>
              <div className="mt-1.5 flex justify-between text-[11px]">
                <button onClick={() => setOpenId(openId === b.id ? null : b.id)} className="text-muted-foreground hover:text-foreground">{openId === b.id ? "▾" : "▸"} {items.length} transaction{items.length === 1 ? "" : "s"}</button>
                <button onClick={() => onAdd(b.name)} className="font-semibold text-primary">+ Add</button>
              </div>
              {openId === b.id && (
                <ul className="mt-1 text-xs divide-y">
                  {items.length === 0 && <li className="py-1.5 text-muted-foreground">No transactions in this period.</li>}
                  {items.map((t) => (
                    <li key={t.id} onClick={() => onEdit(t)} className="py-1.5 flex justify-between gap-2 cursor-pointer hover:bg-muted/50">
                      <span className="min-w-0 flex flex-wrap items-center gap-1">{fmtDate(t.ts)} · {t.note || cl(t.cat)} · {ml(t.by)} <TxTags t={t} cards={cards} goals={goals} /></span>
                      <span className="font-medium shrink-0">{rp(t.amount)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
      {extraCats.some((r) => !budgets.some((b) => b.name === r.name)) && (
        <section className="rounded-2xl border p-3 space-y-2">
          <p className="font-semibold text-sm">Other categories (no budget)</p>
          <ul className="space-y-1.5">
            {extraCats.filter((r) => !budgets.some((b) => b.name === r.name)).map((r) => (
              <li key={r.id}>
                <div className="flex items-center gap-2">
                  <button onClick={() => setIconFor(iconFor === r.name ? null : r.name)} aria-label={`Change icon for ${r.name}`} className="size-8 rounded-lg bg-muted grid place-items-center text-base">{ICON[r.name]}</button>
                  <span className="flex-1 min-w-0 truncate text-sm">{r.name}</span>
                  <span className="text-[11px] text-muted-foreground">{rp(spent(r.name))} this month</span>
                  <button onClick={() => onDeleteCat(r.name)} className="text-[11px] text-muted-foreground hover:text-destructive">Delete</button>
                </div>
                {iconFor === r.name && <div className="mt-2"><IconPicker title={`Icon for "${r.name}"`} value={ICON[r.name] as string} onClose={() => setIconFor(null)} onPick={(ic) => { onSetIcon(r.name, ic); setIconFor(null); }} /></div>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {addOpen && (
        <Sheet title="New budget item" onClose={closeAdd}>
          <form onSubmit={(e) => { e.preventDefault(); const a = Number(amt.replace(/\D/g, "")); if (name.trim() && a > 0) { setBudgets((p) => [...p, { id: Date.now(), name: name.trim(), amount: a, icon: newIcon === "🏷️" ? undefined : newIcon, owner: newOwner }]); setName(""); setAmt(""); setNewIcon("🏷️"); setIconFor(null); setAddOpen(false); } }} className="space-y-3">
            <div>
              <span className="text-xs text-muted-foreground">Name & icon</span>
              <div className="mt-1 flex gap-2">
                <button type="button" onClick={() => setIconFor(iconFor === "__new" ? null : "__new")} aria-label="Choose icon for new budget item" className="shrink-0 w-12 rounded-xl border text-xl">{newIcon}</button>
                <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Car service" aria-label="Budget item name" className="flex-1 min-w-0 rounded-xl border px-3.5 py-2.5 text-sm" />
              </div>
            </div>
            {iconFor === "__new" && <IconPicker title="Icon for the new budget item" value={newIcon} onClose={() => setIconFor(null)} onPick={(ic) => { setNewIcon(ic); setIconFor(null); }} />}
            <label className="block"><span className="text-xs text-muted-foreground">Monthly budget</span>
              <input inputMode="numeric" value={Number(amt.replace(/\D/g, "")) ? Number(amt.replace(/\D/g, "")).toLocaleString("id-ID") : ""} onChange={(e) => setAmt(e.target.value)} placeholder="Rp 0" className="mt-1 w-full rounded-xl border px-3.5 py-2.5 text-sm" /></label>
            <div>
              <p className="text-xs text-muted-foreground mb-1">Covered by</p>
              <div className="grid grid-cols-3 gap-2">{MEMBERS.map((m) => <button type="button" key={m} onClick={() => setNewOwner(m)} className={`rounded-xl border py-2 text-sm font-medium ${newOwner === m ? "bg-primary text-primary-foreground border-primary" : ""}`}>{ml(m)}</button>)}</div>
            </div>
            <button disabled={!name.trim() || !Number(amt.replace(/\D/g, ""))} className="w-full rounded-2xl bg-hero text-primary-foreground py-3.5 font-semibold disabled:opacity-50">Add budget item</button>
          </form>
        </Sheet>
      )}
    </main>
  );
}

/** Rincian pengeluaran tanpa anggaran: dikelompokkan per kategori, bisa dibuka sampai tiap transaksi */
function UnbudgetedList({ items, cards, goals, onEdit, onMakeBudget, income = false }: { items: Tx[]; cards: Card[]; goals: Goal[]; onEdit: (t: Tx) => void; onMakeBudget?: (cat: string, total: number, owner: Member) => void; income?: boolean }) {
  const [open, setOpen] = useState<string | null>(null);
  const map = new Map<string, Tx[]>();
  items.forEach((t) => map.set(t.cat, [...(map.get(t.cat) ?? []), t]));
  const groups = [...map.entries()].map(([cat, txs]) => {
    const byWho = MEMBERS.map((m) => [m, txs.filter((t) => t.by === m).reduce((s, t) => s + t.amount, 0)] as const).filter(([, v]) => v > 0);
    const top = [...byWho].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "Keluarga";
    return { cat, txs: [...txs].sort((a, b) => b.ts - a.ts), total: txs.reduce((s, t) => s + t.amount, 0), byWho, top };
  }).sort((a, b) => b.total - a.total);
  if (!groups.length) return <p className="text-xs text-muted-foreground">No unbudgeted spending this period. 👍</p>;
  return (
    <ul className="space-y-1.5">
      {groups.map((g) => (
        <li key={g.cat} className="rounded-xl border bg-background">
          <button onClick={() => setOpen(open === g.cat ? null : g.cat)} aria-expanded={open === g.cat} className="w-full p-2.5 grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 text-left">
            <span className="size-8 rounded-lg bg-muted grid place-items-center text-base">{ICON[g.cat]}</span>
            <span className="min-w-0">
              <span className="block text-sm font-medium truncate">{cl(g.cat)}</span>
              <span className="block text-[10px] text-muted-foreground truncate">{g.txs.length} transaction{g.txs.length === 1 ? "" : "s"} · {g.byWho.map(([m, v]) => `${ml(m)} ${short(v)}`).join(" · ")}</span>
            </span>
            <span className="text-right">
              <span className={`block text-sm font-semibold whitespace-nowrap ${income ? "text-income" : "text-destructive"}`}>{income ? "+" : ""}{rp(g.total)}</span>
              <span className="block text-[10px] text-primary">{open === g.cat ? "▾ hide" : "▸ details"}</span>
            </span>
          </button>
          {open === g.cat && (
            <div className="border-t px-2.5 pb-2.5">
              <ul className="text-xs divide-y">
                {g.txs.map((t) => (
                  <li key={t.id} onClick={() => onEdit(t)} title="Tap to edit" className="py-2 flex justify-between gap-2 cursor-pointer hover:bg-muted/50">
                    <span className="min-w-0 flex flex-wrap items-center gap-1">
                      <span className="text-muted-foreground">{fmtDate(t.ts)}</span>
                      <span className="font-medium">{t.note || t.cat}</span>
                      <span className={`rounded-full px-1.5 py-px text-[10px] font-semibold text-primary-foreground ${memberBg(t.by)}`}>{ml(t.by)}</span>
                      <TxTags t={t} cards={cards} goals={goals} />
                    </span>
                    <span className="shrink-0 font-semibold">{rp(t.amount)}</span>
                  </li>
                ))}
              </ul>
              {onMakeBudget && (
                <button onClick={() => onMakeBudget(g.cat, g.total, g.top)} className="mt-2 w-full rounded-lg border py-1.5 text-xs font-semibold text-primary">
                  + Make it a budget item for {ml(g.top)} ({rp(Math.max(50000, Math.ceil(g.total / 50000) * 50000))}/month)
                </button>
              )}
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Tabel rencana vs realisasi; kolom +/− hijau = menguntungkan, merah = kurang/lebih dari rencana */
function PlanTable({ income, alloc, actualInc, extraInc, used, unbudgeted }: { income: number; alloc: number; actualInc: number; extraInc: number; used: number; unbudgeted: number }) {
  const real = actualInc + extraInc - used - unbudgeted;
  const rows: { l: React.ReactNode; key: string; plan: number | null; real: number; diff: number; strong?: boolean }[] = [
    { key: "in", l: <>In <span className="block text-[9px] text-muted-foreground leading-tight">salary</span></>, plan: income, real: actualInc, diff: actualInc - income },
    // pemasukan di luar rencana: seluruhnya menambah sisa
    { key: "extra", l: <>In <span className="block text-[9px] text-muted-foreground leading-tight">unbudgeted</span></>, plan: null, real: extraInc, diff: extraInc },
    { key: "out", l: "Out", plan: alloc, real: used, diff: alloc - used },
    // tidak ada rencananya, jadi seluruh realisasinya mengurangi sisa
    { key: "free", l: <>Out <span className="block text-[9px] text-muted-foreground leading-tight">unbudgeted</span></>, plan: null, real: unbudgeted, diff: -unbudgeted },
    { key: "net", l: "Left", plan: income - alloc, real, diff: real - (income - alloc), strong: true },
  ];
  const num = (n: number) => (n < 0 ? "−" : "") + Math.abs(Math.round(n)).toLocaleString("id-ID");
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[10px] min-[380px]:text-[11px] tabular-nums">
        <thead>
          <tr className="text-[10px] text-muted-foreground">
            <th className="text-left font-normal pb-1">in Rp</th>
            <th className="text-right font-normal pb-1 pl-2">Plan</th>
            <th className="text-right font-normal pb-1 pl-2">Actual</th>
            <th className="text-right font-normal pb-1 pl-2">+ / −</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className={`border-t ${r.strong ? "font-semibold" : ""}`}>
              <td className="py-1.5 pr-1 text-left">{r.l}</td>
              <td className={`py-1.5 pl-1.5 text-right whitespace-nowrap ${r.strong && (r.plan ?? 0) < 0 ? "text-destructive" : r.plan == null ? "text-muted-foreground" : ""}`}>{r.plan == null ? "—" : num(r.plan)}</td>
              <td className={`py-1.5 pl-1.5 text-right whitespace-nowrap ${r.strong && r.real < 0 ? "text-destructive" : ""}`}>{num(r.real)}</td>
              <td className={`py-1.5 pl-1.5 text-right whitespace-nowrap ${r.diff > 0 ? "text-income" : r.diff < 0 ? "text-destructive" : "text-muted-foreground"}`}>{r.diff > 0 ? "+" : ""}{num(r.diff)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function EditBox({ fields, onSave, onCancel }: { fields: [string, string | number][]; onSave: (v: (string | number)[]) => void; onCancel: () => void }) {
  const [vals, setVals] = useState(fields.map(([, v]) => String(v)));
  return (
    <form onSubmit={(e) => { e.preventDefault(); onSave(fields.map(([, v], i) => (typeof v === "number" ? Number((vals[i] ?? "").replace(/\D/g, "")) : (vals[i] ?? "").trim()))); }} className="rounded-2xl border border-primary p-4 space-y-2">
      {fields.map(([label, v], i) => (
        <label key={label} className="block">
          <span className="text-[11px] text-muted-foreground">{label}</span>
          <input inputMode={typeof v === "number" ? "numeric" : "text"} value={vals[i]} onChange={(e) => setVals((p) => p.map((x, j) => (j === i ? e.target.value : x)))} className="w-full rounded-xl border px-3 py-2 text-sm" />
        </label>
      ))}
      <div className="flex gap-2">
        <button className="flex-1 rounded-xl bg-primary text-primary-foreground py-2.5 text-sm font-semibold">Save</button>
        <button type="button" onClick={onCancel} className="flex-1 rounded-xl bg-muted py-2.5 text-sm font-medium">Cancel</button>
      </div>
    </form>
  );
}

/* ============================== ANALISIS ============================== */

const PERIODS = ["Harian", "Mingguan", "Bulanan", "Quarter", "Semester", "Tahunan"] as const;
const PERIOD_LABEL: Record<(typeof PERIODS)[number], string> = { Harian: "Daily", Mingguan: "Weekly", Bulanan: "Monthly", Quarter: "Quarterly", Semester: "Half-year", Tahunan: "Yearly" };
type Period = (typeof PERIODS)[number];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const SPAN: Record<Period, number> = { Harian: 14, Mingguan: 12, Bulanan: 12, Quarter: 4, Semester: 2, Tahunan: 3 };

/** Kunci, label, serta tanggal awal & akhir (alami) sebuah periode */
function bucketKey(ts: number, p: Period): { key: string; label: string; start: number; end: number } {
  const d = new Date(ts); const y = d.getFullYear(); const m = d.getMonth();
  const span = (a: Date, b: Date) => ({ start: a.getTime(), end: b.getTime() - 1 });
  switch (p) {
    case "Harian": return { key: d.toDateString(), label: `${d.getDate()} ${MONTHS[m]}`, ...span(new Date(y, m, d.getDate()), new Date(y, m, d.getDate() + 1)) };
    case "Mingguan": {
      const s = new Date(y, m, d.getDate() - ((d.getDay() + 6) % 7));
      return { key: s.toDateString(), label: `${s.getDate()} ${MONTHS[s.getMonth()]}`, ...span(s, new Date(s.getFullYear(), s.getMonth(), s.getDate() + 7)) };
    }
    case "Bulanan": return { key: `${y}-${m}`, label: `${MONTHS[m]} ${String(y).slice(2)}`, ...span(new Date(y, m, 1), new Date(y, m + 1, 1)) };
    case "Quarter": { const q = Math.floor(m / 3); return { key: `${y}-Q${q}`, label: `Q${q + 1} ${y}`, ...span(new Date(y, q * 3, 1), new Date(y, q * 3 + 3, 1)) }; }
    case "Semester": { const h = m < 6 ? 0 : 6; return { key: `${y}-S${h}`, label: `H${h ? 2 : 1} ${y}`, ...span(new Date(y, h, 1), new Date(y, h + 6, 1)) }; }
    case "Tahunan": return { key: `${y}`, label: `${y}`, ...span(new Date(y, 0, 1), new Date(y + 1, 0, 1)) };
  }
}

const pad = (n: number) => String(n).padStart(2, "0");
const toInput = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseInput = (s: string, endOfDay = false) => {
  const p = s.split("-").map(Number);
  return endOfDay ? new Date(p[0] ?? 1970, (p[1] ?? 1) - 1, p[2] ?? 1, 23, 59, 59, 999).getTime() : new Date(p[0] ?? 1970, (p[1] ?? 1) - 1, p[2] ?? 1).getTime();
};
const fmtFull = (ts: number) => new Date(ts).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
const short = (n: number) => {
  const a = Math.abs(n); const s = n < 0 ? "−" : "";
  const f = (v: number) => v.toLocaleString("en-GB", { maximumFractionDigits: 1 });
  if (a >= 1e9) return `${s}${f(a / 1e9)}B`;
  if (a >= 1e6) return `${s}${f(a / 1e6)}M`;
  if (a >= 1e3) return `${s}${Math.round(a / 1e3)}K`;
  return `${s}${a}`;
};
const pctTxt = (v: number) => `${Math.round(v * 100)}%`;

type Bucket = { key: string; label: string; start: number; end: number; inc: number; exp: number; save: number; items: Tx[] };
type Step = { key: string; label: string; title?: string; value: number; total?: boolean };

/** Grafik waterfall: tiap batang "mengambang" dari saldo berjalan sebelumnya ke saldo berikutnya */
function Waterfall({ steps, selected, onPick, height = "h-44" }: { steps: Step[]; selected?: string | undefined; onPick?: (key: string) => void; height?: string }) {
  let run = 0;
  const bars = steps.map((s) => {
    const a = s.total ? 0 : run;
    const b = s.total ? run : run + s.value;
    if (!s.total) run = b;
    return { ...s, shown: s.total ? run : s.value, lo: Math.min(a, b), hi: Math.max(a, b), end: b };
  });
  const lo = Math.min(0, ...bars.map((b) => b.lo));
  const hi = Math.max(0, ...bars.map((b) => b.hi));
  const range = hi - lo || 1;
  const pos = (v: number) => ((v - lo) / range) * 100;
  const wide = steps.length > 10;
  const minWidth = wide ? steps.length * 32 : undefined;
  return (
    <div className="overflow-x-auto pt-4 -mx-1 px-1">
      <div className={`relative ${height}`} style={{ minWidth }}>
        <div className="absolute inset-x-0 border-t border-dashed border-muted-foreground/50" style={{ bottom: `${pos(0)}%` }} />
        <div className="absolute inset-0 flex gap-1">
          {bars.map((b, i) => {
            const color = b.total ? "bg-primary" : b.value >= 0 ? "bg-income" : "bg-destructive";
            const next = bars[i + 1];
            return (
              <button type="button" key={b.key} title={`${b.title ?? b.label}: ${rp(b.shown)}`} onClick={() => onPick?.(b.key)}
                className={`relative flex-1 min-w-0 rounded-md transition ${selected === b.key ? "bg-muted" : ""} ${onPick ? "hover:bg-muted/60" : "cursor-default"}`}>
                <div className={`absolute inset-x-[18%] rounded-sm ${color}`} style={{ bottom: `${pos(b.lo)}%`, height: `max(2px, ${pos(b.hi) - pos(b.lo)}%)` }} />
                {/* garis penghubung ke batang berikutnya */}
                {next && !next.total && <div className="absolute right-[-4px] w-[calc(18%+8px)] border-t border-muted-foreground/40" style={{ bottom: `${pos(b.end)}%` }} />}
                {!wide && <span className="absolute inset-x-0 text-center text-[8px] font-medium text-muted-foreground whitespace-nowrap" style={{ bottom: `calc(${pos(b.hi)}% + 2px)` }}>{short(b.shown)}</span>}
              </button>
            );
          })}
        </div>
      </div>
      <div className="flex gap-1 mt-1" style={{ minWidth }}>
        {bars.map((b) => (
          <span key={b.key} className={`flex-1 min-w-0 truncate text-center text-[9px] ${selected === b.key ? "font-semibold text-foreground" : "text-muted-foreground"}`}>{b.label}</span>
        ))}
      </div>
    </div>
  );
}

function Analysis({ txs, budgets, goals, cards }: { txs: Tx[]; budgets: Budget[]; goals: Goal[]; cards: Card[] }) {
  const [period, setPeriod] = useState<Period>("Bulanan");
  const [who, setWho] = useState<"Semua" | Member>("Semua");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [sel, setSel] = useState<string | null>(null);

  const fromTs = from ? parseInput(from) : -Infinity;
  const toTs = to ? parseInput(to, true) : Infinity;
  const ranged = Boolean(from || to);
  const badRange = fromTs > toTs;

  const list = txs.filter((t) => (who === "Semua" || t.by === who) && t.ts >= fromTs && t.ts <= toTs);
  const map = new Map<string, Bucket>();
  for (const t of list) {
    const { key, label, start, end } = bucketKey(t.ts, period);
    const b = map.get(key) ?? { key, label, start, end, inc: 0, exp: 0, save: 0, items: [] };
    if (isRealIncome(t)) b.inc += t.amount; else if (isSpend(t)) b.exp += t.amount;
    if (t.goalId != null) b.save += t.kind === "Pengeluaran" ? t.amount : -t.amount;
    b.items.push(t);
    map.set(key, b);
  }
  const sorted = [...map.values()].sort((a, b) => a.start - b.start);
  // Dengan rentang tanggal: tampilkan semua periode di rentang itu. Tanpa rentang: N periode terakhir.
  const buckets = ranged ? sorted : sorted.slice(-SPAN[period]);
  const allBucket: Bucket | undefined = buckets.length
    ? { key: "__all", label: "Total", start: buckets[0]!.start, end: buckets[buckets.length - 1]!.end, inc: buckets.reduce((s, b) => s + b.inc, 0), exp: buckets.reduce((s, b) => s + b.exp, 0), save: buckets.reduce((s, b) => s + b.save, 0), items: buckets.flatMap((b) => b.items) }
    : undefined;
  const cur = sel === "__all" ? allBucket : buckets.find((b) => b.key === sel) ?? buckets[buckets.length - 1];
  const curStart = cur ? Math.max(cur.start, fromTs) : 0;
  const curEnd = cur ? Math.min(cur.end, toTs) : 0;
  const curDays = cur ? Math.max(1, Math.round((curEnd - curStart) / DAY)) : 0;

  const byCat = new Map<string, number>();
  cur?.items.filter(isSpend).forEach((t) => byCat.set(t.cat, (byCat.get(t.cat) ?? 0) + t.amount));
  const cats = [...byCat.entries()].sort((a, b) => b[1] - a[1]);
  const byWho = MEMBERS.map((m) => [m, cur?.items.filter((t) => isSpend(t) && t.by === m).reduce((s, t) => s + t.amount, 0) ?? 0] as const);
  const avg = buckets.length ? buckets.reduce((s, b) => s + b.exp, 0) / buckets.length : 0;

  const debts = cards.map((c) => ({ c, st: debtStatus(c, txs) }));
  const history = historyInsights({ list, budgets, goals, debts });
  const flowSteps: Step[] = cur
    ? [
        { key: "__inc", label: "💰 In", title: "Income", value: cur.inc },
        ...cats.map(([c, v]) => ({ key: c, label: ICON[c] as string, title: c, value: -v })),
        { key: "__net", label: "Left", title: "Left over", value: 0, total: true },
      ]
    : [];

  const preset = (p: "bulan" | 3 | 6 | 12 | "reset") => {
    setSel(null);
    if (p === "reset") { setFrom(""); setTo(""); return; }
    const n = new Date();
    setTo(toInput(n));
    setFrom(toInput(p === "bulan" ? new Date(n.getFullYear(), n.getMonth(), 1) : new Date(n.getFullYear(), n.getMonth() - p, n.getDate() + 1)));
  };

  const tips = cur ? familyAdvice({ cur, days: curDays, budgets, goals, txs, byWho }) : null;

  return (
    <main className="px-5 space-y-4">
      <div className="flex gap-2 overflow-x-auto pb-1">
        {PERIODS.map((p) => (
          <button key={p} onClick={() => { setPeriod(p); setSel(null); }} className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-medium border transition ${period === p ? "bg-primary text-primary-foreground border-primary" : ""}`}>{PERIOD_LABEL[p]}</button>
        ))}
      </div>

      {/* Rentang tanggal */}
      <section className="rounded-2xl border p-3 space-y-2">
        <p className="text-xs font-semibold">📅 Date range</p>
        <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2">
          <input type="date" value={from} max={to || undefined} onChange={(e) => { setFrom(e.target.value); setSel(null); }} className="w-full min-w-0 rounded-xl border px-2 py-1.5 text-xs" aria-label="From date" />
          <span className="text-xs text-muted-foreground">to</span>
          <input type="date" value={to} min={from || undefined} onChange={(e) => { setTo(e.target.value); setSel(null); }} className="w-full min-w-0 rounded-xl border px-2 py-1.5 text-xs" aria-label="To date" />
        </div>
        <div className="flex gap-1.5 overflow-x-auto">
          {([["bulan", "This month"], [3, "3 months"], [6, "6 months"], [12, "1 year"], ["reset", "All time"]] as const).map(([p, l]) => (
            <button key={String(p)} onClick={() => preset(p)} className="shrink-0 rounded-full border px-2.5 py-1 text-[11px] hover:bg-muted">{l}</button>
          ))}
        </div>
        <p className={`text-[11px] ${badRange ? "text-destructive" : "text-muted-foreground"}`}>
          {badRange ? "The start date can't be after the end date." : ranged
            ? <>Showing <b className="text-foreground">{from ? fmtFull(fromTs) : "the beginning"}</b> to <b className="text-foreground">{to ? fmtFull(toTs) : "today"}</b> · {buckets.length} {PERIOD_LABEL[period].toLowerCase()} period{buckets.length === 1 ? "" : "s"}</>
            : <>Showing the last {buckets.length} {PERIOD_LABEL[period].toLowerCase()} period{buckets.length === 1 ? "" : "s"}</>}
        </p>
      </section>

      <div className="flex flex-wrap gap-2">
        {(["Semua", ...MEMBERS] as const).map((f) => (
          <button key={f} onClick={() => setWho(f)} className={`rounded-full px-3 py-1 text-xs ${who === f ? "bg-muted font-semibold" : "text-muted-foreground"}`}>{f === "Semua" ? "Everyone" : ml(f)}</button>
        ))}
      </div>

      {/* Saran pengelolaan dari data historis (menggantikan grafik arus kas) */}
      <AdvicePanel {...history} title="📈 Insights from your history" subtitle={history.months ? `Based on the last ${history.months} full month${history.months === 1 ? "" : "s"}${who === "Semua" ? "" : ` · ${ml(who)}`}${ranged ? " in the date range" : ""}` : "Based on your history"} />

      {/* Pilih periode untuk detail */}
      {buckets.length > 0 ? (
        <section className="space-y-1.5">
          <p className="text-xs font-semibold">Period details</p>
          <div className="flex gap-1.5 overflow-x-auto pb-1">
            <button onClick={() => setSel("__all")} className={`shrink-0 rounded-full border px-3 py-1 text-xs ${cur?.key === "__all" ? "bg-primary text-primary-foreground border-primary" : ""}`}>Total</button>
            {[...buckets].reverse().map((b) => (
              <button key={b.key} onClick={() => setSel(b.key)} className={`shrink-0 rounded-full border px-3 py-1 text-xs ${cur?.key === b.key ? "bg-primary text-primary-foreground border-primary" : ""}`}>
                {b.label} <span className={b.inc - b.exp >= 0 ? "opacity-80" : "text-destructive"}>{b.inc - b.exp >= 0 ? "▲" : "▼"}</span>
              </button>
            ))}
          </div>
        </section>
      ) : <p className="text-sm text-center text-muted-foreground py-4">No data in this range yet.</p>}

      {cur && (
        <>
          <section className="grid grid-cols-3 gap-2">
            <div className="rounded-2xl border p-3"><p className="text-[11px] text-muted-foreground">Income</p><p className="text-sm font-bold text-income">{rp(cur.inc)}</p></div>
            <div className="rounded-2xl border p-3"><p className="text-[11px] text-muted-foreground">Spending</p><p className="text-sm font-bold text-destructive">{rp(cur.exp)}</p></div>
            <div className="rounded-2xl border p-3"><p className="text-[11px] text-muted-foreground">Net</p><p className={`text-sm font-bold ${cur.inc - cur.exp >= 0 ? "text-income" : "text-destructive"}`}>{rp(cur.inc - cur.exp)}</p></div>
          </section>
          <p className="text-xs text-muted-foreground">
            Periode: <b className="text-foreground">{cur.key === "__all" ? "Seluruh rentang" : cur.label}</b> ({fmtFull(curStart)} s.d. {fmtFull(curEnd)}) · Rata-rata pengeluaran per periode {rp(avg)}
            {cur.save !== 0 && <> · Saved to goals <b className="text-income">{rp(cur.save)}</b></>}
          </p>

          {/* Waterfall pemasukan → pengeluaran per kategori */}
          <section className="rounded-2xl border p-4">
            <h3 className="font-semibold text-sm">Money flow: income → spending → left</h3>
            <Waterfall steps={flowSteps} height="h-40" />
          </section>

          <section className="rounded-2xl border p-4 space-y-3">
            <h3 className="font-semibold text-sm">Spending by category</h3>
            {cats.length === 0 && <p className="text-xs text-muted-foreground">No spending.</p>}
            {cats.map(([c, v]) => (
              <div key={c}>
                <div className="flex justify-between text-xs"><span>{ICON[c]} {cl(c)}</span><span className="font-medium">{rp(v)} · {Math.round((v / cur.exp) * 100)}%</span></div>
                <div className="mt-1 h-1.5 rounded-full bg-muted overflow-hidden"><div className="h-full bg-hero" style={{ width: `${(v / cur.exp) * 100}%` }} /></div>
              </div>
            ))}
          </section>
          <section className="rounded-2xl border p-4 space-y-2">
            <h3 className="font-semibold text-sm">Spending by member</h3>
            {byWho.map(([m, v]) => (
              <div key={m} className="flex justify-between text-sm"><span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold text-primary-foreground ${memberBg(m)}`}>{ml(m)}</span><span className="font-medium">{rp(v)}</span></div>
            ))}
          </section>

          {tips && <AdvicePanel {...tips} />}
        </>
      )}
    </main>
  );
}

/* ====================== SARAN FINANCIAL PLANNER ====================== */

type Tip = { level: "bad" | "warn" | "info" | "good"; title: string; text: string };
type Metric = { label: string; value: string; hint: string; ok: boolean };
const LEVEL_ORDER: Record<Tip["level"], number> = { bad: 0, warn: 1, info: 2, good: 3 };
const LEVEL_UI: Record<Tip["level"], { icon: string; cls: string }> = {
  bad: { icon: "🚨", cls: "border-destructive/50 bg-destructive/5" },
  warn: { icon: "⚠️", cls: "border-amber-400/60 bg-amber-50 dark:bg-amber-950/20" },
  info: { icon: "💡", cls: "border-border bg-muted/40" },
  good: { icon: "✅", cls: "border-income/40 bg-income/5" },
};

const RE_DEBT = /cicilan|kredit|kpr|pinjaman|utang|hutang|paylater|angsuran/i;
const RE_NEEDS = /belanja bulanan|belanja mingguan|listrik|gas|aqua|air|pdam|spp|sekolah|daycare|catering|mba|art|internet|ngaji|les|bensin|transport|kesehatan|obat/i;
const RE_WANTS = /baju|subscription|netflix|spotify|liburan|jajan|hiburan|makan di luar|nongkrong|hobi|gadget/i;
const RE_EDU = /spp|sekolah|daycare|les|ngaji|kursus|pendidikan/i;

function familyAdvice({ cur, days, budgets, goals, txs, byWho }: { cur: Bucket; days: number; budgets: Budget[]; goals: Goal[]; txs: Tx[]; byWho: readonly (readonly [Member, number])[] }): { tips: Tip[]; metrics: Metric[] } {
  const tips: Tip[] = [];
  const metrics: Metric[] = [];
  const { inc, exp } = cur;
  const months = days / 30.44;
  const expItems = cur.items.filter(isSpend);
  const sumBy = (re: RegExp) => expItems.filter((t) => re.test(t.cat)).reduce((s, t) => s + t.amount, 0);
  const debt = sumBy(RE_DEBT);
  const needs = expItems.filter((t) => RE_NEEDS.test(t.cat) && !RE_DEBT.test(t.cat)).reduce((s, t) => s + t.amount, 0);
  const wants = sumBy(RE_WANTS);

  // 1. Rasio tabungan (surplus)
  if (inc <= 0) {
    tips.push({ level: "info", title: "No income recorded", text: "No income was recorded in this period, so the ratios can't be calculated accurately. Record salaries, bonuses and side income for better insights." });
  } else {
    const sr = (inc - exp) / inc;
    metrics.push({ label: "Savings rate", value: pctTxt(sr), hint: "ideal ≥ 20%", ok: sr >= 0.2 });
    if (sr < 0) tips.push({ level: "bad", title: `Shortfall of ${rp(exp - inc)}`, text: "Spending is higher than income. Freeze non-essentials (clothes, subscriptions, snacks), check your credit card bills, and don't cover the gap with consumer debt or pay-later. Prioritise: essentials → required installments → everything else." });
    else if (sr < 0.1) tips.push({ level: "warn", title: `Savings rate is only ${pctTxt(sr)}`, text: "Aim to save or invest at least 20% of income (the 50/30/20 rule). Pay yourself first: set up an automatic transfer to a separate savings account on payday instead of saving whatever is left." });
    else if (sr < 0.2) tips.push({ level: "info", title: `Savings rate ${pctTxt(sr)} — decent, room to grow`, text: `You're positive — now push it to 20% (≈ ${rp(inc * 0.2)} this period). Whenever you get a raise or bonus, put at least half straight into savings and investments.` });
    else tips.push({ level: "good", title: `Healthy savings rate ${pctTxt(sr)}`, text: "Great job! Make sure this surplus actually moves to its goals (emergency fund, education, retirement) instead of sitting in your everyday account where it gets spent." });

    // 2. Rasio cicilan (Debt Service Ratio)
    if (debt > 0) {
      const dsr = debt / inc;
      metrics.push({ label: "Debt ratio", value: pctTxt(dsr), hint: "safe ≤ 30%", ok: dsr <= 0.3 });
      if (dsr > 0.35) tips.push({ level: "bad", title: `Installments are ${pctTxt(dsr)} of income`, text: "That's above the 30–35% safe limit. Avoid new installments. Pay off the highest-interest debt first (usually credit cards — pay in full, not the minimum), then consider early payoff or refinancing the car loan." });
      else if (dsr > 0.3) tips.push({ level: "warn", title: `Installments ${pctTxt(dsr)} — close to the limit`, text: "A healthy limit is 30% of income. Hold off on new credit until the ratio comes down, and always pay credit card bills in full to avoid interest." });
      else tips.push({ level: "good", title: `Safe debt ratio ${pctTxt(dsr)}`, text: "Still under 30%. Keep it there, and only use credit cards for purchases you can pay off in full that month." });
    }

    // 3. Komposisi 50/30/20
    const needsR = (needs + debt) / inc;
    if (needsR > 0.6) tips.push({ level: "warn", title: `Essentials + installments are ${pctTxt(needsR)} of income`, text: "Ideally ≤ 50%. Look for savings in big recurring items: weekly groceries (plan meals and a shopping list), electricity and household costs. Small savings on routine items add up over a year." });
    if (wants / inc > 0.3) tips.push({ level: "warn", title: `Lifestyle is ${pctTxt(wants / inc)} of income`, text: "Wants (clothes, subscriptions, entertainment) should be ≤ 30%. Try a 72-hour wait before non-essential purchases, and review streaming subscriptions you rarely use." });
  }

  // 4. Kategori dominan
  const perCat = new Map<string, number>();
  expItems.forEach((t) => perCat.set(t.cat, (perCat.get(t.cat) ?? 0) + t.amount));
  const top = [...perCat.entries()].sort((a, b) => b[1] - a[1])[0];
  if (top && exp > 0 && top[1] / exp > 0.35) tips.push({ level: "info", title: `${cl(top[0])} takes ${pctTxt(top[1] / exp)} of spending`, text: "One dominant item is the first place to look. If it's an installment, make a payoff plan; if it's routine shopping, compare prices and how often you buy." });

  // 5. Pos anggaran yang terlampaui (hanya relevan untuk periode ≥ ~1 bulan)
  if (months >= 0.9) {
    const over = budgets.filter((b) => b.name !== "Tabungan").map((b) => ({ b, sp: expItems.filter((t) => t.cat === b.name).reduce((s, t) => s + t.amount, 0), lim: b.amount * months })).filter((x) => x.sp > x.lim * 1.05);
    if (over.length) tips.push({ level: "warn", title: `${over.length} item${over.length === 1 ? "" : "s"} over budget`, text: `${over.slice(0, 4).map((x) => `${x.b.name} (+${rp(x.sp - x.lim)})`).join(", ")}${over.length > 4 ? ", …" : ""}. Adjust these budgets to be realistic, or set a weekly cap for them.` });
  }

  // 6. Dana darurat (pakai rata-rata pengeluaran 6 bulan terakhir seluruh keluarga)
  const sixMoAgo = Date.now() - 182 * DAY;
  const recentExp = txs.filter((t) => isSpend(t) && t.ts >= sixMoAgo);
  const firstTs = Math.min(...recentExp.map((t) => t.ts), Date.now());
  const monthsData = Math.max(1, (Date.now() - firstTs) / (30.44 * DAY));
  const monthlyExp = recentExp.reduce((s, t) => s + t.amount, 0) / monthsData;
  const ef = goals.find((g) => /darurat|emergency/i.test(g.name));
  if (monthlyExp > 0) {
    const ideal = monthlyExp * 6;
    if (!ef) tips.push({ level: "bad", title: "No emergency fund yet", text: `For a family with kids, keep 6–12× your monthly spending (≈ ${rp(ideal)}–${rp(monthlyExp * 12)}). Create an emergency fund goal in Savings (name it with “darurat” or “emergency”) and keep it in a separate account or a money market fund you can access quickly.` });
    else {
      const cover = ef.saved / monthlyExp;
      metrics.push({ label: "Emergency fund", value: `${cover.toLocaleString("en-GB", { maximumFractionDigits: 1 })} mo`, hint: "ideal 6–12 mo", ok: cover >= 6 });
      if (cover < 3) tips.push({ level: "bad", title: `Emergency fund covers only ${cover.toLocaleString("en-GB", { maximumFractionDigits: 1 })} months`, text: `Prioritise building it to at least 6× monthly spending (≈ ${rp(ideal)}) before riskier investments or holidays. Currently short by ≈ ${rp(ideal - ef.saved)}.` });
      else if (cover < 6) tips.push({ level: "warn", title: `Emergency fund ${cover.toLocaleString("en-GB", { maximumFractionDigits: 1 })} months — not there yet`, text: `Keep going to 6 months of spending (≈ ${rp(ideal)}). With installments and school-age kids, 9–12 months is safer.` });
      else tips.push({ level: "good", title: `Emergency fund is solid (${cover.toLocaleString("en-GB", { maximumFractionDigits: 1 })} months)`, text: "Anything above 12 months is better moved to long-term goals (education, retirement) so inflation doesn't eat it." });
    }
  }

  // 7. Pembagian pengeluaran suami–istri
  const totWho = byWho.reduce((s, [, v]) => s + v, 0);
  const domin = byWho.find(([, v]) => totWho > 0 && v / totWho > 0.75);
  if (domin) tips.push({ level: "info", title: `${ml(domin[0])} accounts for most spending (${pctTxt(domin[1] / totWho)})`, text: "That's fine if you've agreed on it. For transparency, use a joint account for household costs and hold a regular \u201cmoney date\u201d at the start of each month to review the budget together." });

  // 8. Pendidikan anak
  if (expItems.some((t) => RE_EDU.test(t.cat)) || goals.some((g) => /sekolah|pendidikan|kuliah/i.test(g.name)))
    tips.push({ level: "info", title: "Kids' education fund", text: "Education costs rise about 10–15% a year, faster than general inflation. Keep a separate fund per child and invest regularly by time horizon: < 3 years in deposits or money market funds, 3–5 years in bonds (retail government bonds / fixed-income funds), > 5 years partly in equity funds." });

  // 9. Orang tua (generasi sandwich)
  if (expItems.some((t) => /ortu|orang tua|mertua/i.test(t.cat)) || budgets.some((b) => /ortu|orang tua|mertua/i.test(b.name)))
    tips.push({ level: "info", title: "Sandwich generation", text: "Supporting parents with a fixed amount is good. Keep it around ≤ 10% of income, and make sure they have health insurance (BPJS) so sudden medical costs don't disrupt your own family's finances." });

  // 10. Proteksi (selalu)
  tips.push({ level: "info", title: "Protect first, then invest", text: "Make sure health insurance (BPJS) is active for everyone, and that each earner has term life insurance of about 10× annual income — especially while there are installments and young kids." });

  tips.sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level]);
  return { tips, metrics };
}

/** Saran pengelolaan dari riwayat bulanan (bulan berjalan tidak dihitung agar rata-rata tidak bias) */
function historyInsights({ list, budgets, goals, debts }: { list: Tx[]; budgets: Budget[]; goals: Goal[]; debts: { c: Card; st: DebtSt }[] }): { tips: Tip[]; metrics: Metric[]; months: number } {
  type M = { key: string; label: string; start: number; inc: number; exp: number; save: number; cats: Map<string, number>; goalDep: Map<number, number> };
  const now = new Date();
  const curStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const map = new Map<string, M>();
  for (const t of list) {
    if (t.ts >= curStart) continue; // bulan berjalan & tanggal mendatang
    const d = new Date(t.ts);
    const key = `${d.getFullYear()}-${d.getMonth()}`;
    const m = map.get(key) ?? { key, label: `${MONTHS[d.getMonth()]} ${d.getFullYear()}`, start: new Date(d.getFullYear(), d.getMonth(), 1).getTime(), inc: 0, exp: 0, save: 0, cats: new Map(), goalDep: new Map() };
    if (isRealIncome(t)) m.inc += t.amount;
    else if (isSpend(t)) { m.exp += t.amount; m.cats.set(t.cat, (m.cats.get(t.cat) ?? 0) + t.amount); }
    if (t.goalId != null) { const v = t.kind === "Pengeluaran" ? t.amount : -t.amount; m.save += v; m.goalDep.set(t.goalId, (m.goalDep.get(t.goalId) ?? 0) + v); }
    map.set(key, m);
  }
  const hist = [...map.values()].sort((a, b) => a.start - b.start);
  const n = hist.length;
  const tips: Tip[] = [];
  if (!n) {
    return { months: 0, metrics: [], tips: [{ level: "info", title: "No full month of history yet", text: "History-based insights appear once there's at least one full month of data (the current month isn't counted). Record every transaction, even small ones, so patterns show up." }] };
  }
  const avgOf = (arr: M[], f: (m: M) => number) => arr.reduce((s, m) => s + f(m), 0) / (arr.length || 1);
  const avgInc = avgOf(hist, (m) => m.inc);
  const avgExp = avgOf(hist, (m) => m.exp);
  const avgNet = avgInc - avgExp;
  const avgSave = avgOf(hist, (m) => m.save);
  const surplusMonths = hist.filter((m) => m.inc - m.exp > 0).length;
  const catAvg = (arr: M[], c: string) => avgOf(arr, (m) => m.cats.get(c) ?? 0);
  const allCats = [...new Set(hist.flatMap((m) => [...m.cats.keys()]))];
  const fmtMonth = (d: Date) => `${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
  const inMonths = (k: number) => { const d = new Date(now.getFullYear(), now.getMonth() + k, 1); return fmtMonth(d); };

  const metrics: Metric[] = [
    { label: "Avg. income", value: short(avgInc), hint: "per month", ok: avgInc > 0 },
    { label: "Avg. spending", value: short(avgExp), hint: avgInc ? `${pctTxt(avgExp / avgInc)} of income` : "per month", ok: avgInc > 0 && avgExp <= avgInc * 0.8 },
    { label: "Avg. left over", value: short(avgNet), hint: "ideal ≥ 20% of income", ok: avgInc > 0 && avgNet >= avgInc * 0.2 },
    { label: "Surplus months", value: `${surplusMonths}/${n}`, hint: "months with income > spending", ok: surplusMonths / n >= 0.8 },
  ];

  // 1. Konsistensi
  const ratio = surplusMonths / n;
  if (ratio >= 0.8) tips.push({ level: "good", title: `Consistent surplus in ${surplusMonths} of ${n} months`, text: `On average ${rp(avgNet)} is left each month. Move it automatically at the start of the month to savings goals or debt so it doesn't get spent.` });
  else if (ratio < 0.5) tips.push({ level: "bad", title: `Shortfall in ${n - surplusMonths} of ${n} months`, text: `Spending often exceeds income (avg. spending ${rp(avgExp)} vs income ${rp(avgInc)}). Set a weekly spending cap and postpone non-essentials until you have 3 surplus months in a row.` });
  else tips.push({ level: "warn", title: `Surplus in only ${surplusMonths} of ${n} months`, text: "Cash flow isn't stable yet. Check the shortfall months below — they're usually caused by irregular expenses, so set aside a reserve for those." });

  // 2. Tren pengeluaran
  if (n >= 2) {
    const recent = hist.slice(-Math.min(3, n - 1));
    const prior = hist.slice(0, n - recent.length);
    const rExp = avgOf(recent, (m) => m.exp), pExp = avgOf(prior, (m) => m.exp);
    const change = pExp ? rExp / pExp - 1 : 0;
    const drivers = allCats.map((c) => [c, catAvg(recent, c) - catAvg(prior, c)] as const).filter(([, d]) => d > 0).sort((a, b) => b[1] - a[1]).slice(0, 2);
    if (change > 0.1) tips.push({ level: "warn", title: `Spending up ${pctTxt(change)} (last ${recent.length} month${recent.length === 1 ? "" : "s"})`, text: `Avg. ${rp(rExp)}/month, previously ${rp(pExp)}.${drivers.length ? ` Biggest drivers: ${drivers.map(([c, d]) => `${cl(c)} (+${rp(d)}/mo)`).join(", ")}.` : ""} Set new limits for those items.` });
    else if (change < -0.1) tips.push({ level: "good", title: `Spending down ${pctTxt(-change)}`, text: `Last ${recent.length} month${recent.length === 1 ? "" : "s"} averaged ${rp(rExp)}/month vs ${rp(pExp)} before. Redirect the ±${rp(pExp - rExp)}/month you saved to savings or debt payoff.` });
  }

  // 3. Anggaran yang tidak realistis / terlalu longgar
  if (n >= 2) {
    const usable = budgets.filter((b) => b.name !== "Tabungan" && !/per\s*\d+\s*bulan|tahun/i.test(b.note ?? "") && !debts.some(({ c }) => payCatOf(c) === b.name));
    const over = usable.map((b) => ({ b, a: catAvg(hist, b.name) })).filter((x) => x.a > x.b.amount * 1.1);
    const slack = usable.map((b) => ({ b, a: catAvg(hist, b.name) })).filter((x) => x.b.amount > 0 && x.a > 0 && x.a < x.b.amount * 0.5);
    const unused = usable.filter((b) => b.amount > 0 && catAvg(hist, b.name) === 0);
    if (unused.length) tips.push({ level: "info", title: `${unused.length} budget item${unused.length === 1 ? " has" : "s have"} never been recorded`, text: `${unused.slice(0, 5).map((b) => b.name).join(", ")}${unused.length > 5 ? ", …" : ""}. If you actually pay these, record the transactions for better insights; if not, delete them and move the budget to savings.` });
    if (over.length) tips.push({ level: "warn", title: `${over.length} recurring item${over.length === 1 ? " is" : "s are"} regularly over budget`, text: `${over.slice(0, 4).map((x) => `${x.b.name}: avg. ${rp(x.a)} vs budget ${rp(x.b.amount)}`).join("; ")}. Raise these budgets to something realistic, or cut back.` });
    const slackSum = slack.reduce((s, x) => s + (x.b.amount - x.a), 0);
    if (slack.length && slackSum > 0) tips.push({ level: "info", title: `About ${rp(slackSum)}/month of unused budget`, text: `${slack.slice(0, 4).map((x) => x.b.name).join(", ")} use less than half their budget on average. Trim them and move the difference to savings goals.` });
  }

  // 4. Pengeluaran tidak rutin → dana cadangan
  if (n >= 3) {
    const irregular = allCats.filter((c) => hist.filter((m) => (m.cats.get(c) ?? 0) > 0).length / n < 0.5).map((c) => [c, hist.reduce((s, m) => s + (m.cats.get(c) ?? 0), 0)] as const).filter(([, v]) => v >= avgExp * 0.1).sort((a, b) => b[1] - a[1]);
    if (irregular.length) {
      const reserve = irregular.reduce((s, [, v]) => s + v, 0) / n;
      tips.push({ level: "info", title: `Set aside about ${rp(reserve)}/month as a reserve`, text: `Large but irregular expenses: ${irregular.slice(0, 3).map(([c]) => cl(c)).join(", ")}. Put away their monthly average (a sinking fund) so they don't disrupt cash flow when they come up.` });
    }
    const peak = hist.reduce((a, b) => (b.exp > a.exp ? b : a));
    const peakCat = [...peak.cats.entries()].sort((a, b) => b[1] - a[1])[0];
    if (peak.exp > avgExp * 1.2) tips.push({ level: "info", title: `Most expensive month: ${peak.label} (${rp(peak.exp)})`, text: `${pctTxt(peak.exp / avgExp - 1)} above average${peakCat ? `, mainly ${cl(peakCat[0])} (${rp(peakCat[1])})` : ""}. Mark similar months (new school year, Eid, holidays) and start saving well in advance.` });
  }

  // 5. Kebiasaan menabung & proyeksi target
  if (avgInc > 0) {
    const sr = avgSave / avgInc;
    if (sr < 0.1) tips.push({ level: "warn", title: `Only ${pctTxt(Math.max(0, sr))} of income goes to savings`, text: `On average just ${rp(Math.max(0, avgSave))}/month reaches your savings goals. Aim for at least ${rp(avgInc * 0.1)}–${rp(avgInc * 0.2)}/month with an automatic transfer on payday.` });
  }
  const projections = goals.filter((g) => g.saved < g.target).map((g) => {
    const dep = avgOf(hist, (m) => m.goalDep.get(g.id) ?? 0);
    const left = g.target - g.saved;
    if (dep > 0) { const k = Math.ceil(left / dep); return `${g.name}: ${rp(left)} to go — at ${rp(dep)}/mo you'll get there in ~${monthsText(k)} (${inMonths(k)})`; }
    if (avgNet > 0) { const k = Math.ceil(left / avgNet); return `${g.name}: ${rp(left)} to go, no regular deposits yet — putting your avg. ${rp(avgNet)}/mo surplus in gets there in ~${monthsText(k)}`; }
    return `${g.name}: ${rp(left)} to go, no regular deposits yet`;
  });
  if (projections.length) tips.push({ level: "info", title: "Savings goal forecast", text: projections.join(" · ") });

  // 6. Utang: perkiraan bebas utang & cara mempercepat
  const active = debts.filter(({ st }) => st.total > 0);
  if (active.length) {
    const stuck = active.filter(({ st }) => st.sim.never || st.planSource === "kosong");
    const last = active.map(({ st }) => st.payoff).filter((d): d is Date => d != null).sort((a, b) => b.getTime() - a.getTime())[0];
    const totalDebt = active.reduce((s, { st }) => s + st.total, 0);
    if (stuck.length) tips.push({ level: "bad", title: `${stuck.length} debt${stuck.length === 1 ? " has" : "s have"} no payoff plan`, text: `${stuck.map(({ c }) => c.name).join(", ")}: add a monthly installment or payment plan in Debts, or pay more than the interest.` });
    else if (last) {
      const target = [...active].sort((a, b) => (b.c.rate ?? 0) - (a.c.rate ?? 0) || a.st.total - b.st.total)[0]!;
      const extra = avgNet > 0 ? Math.round((avgNet * 0.3) / 50000) * 50000 : 0;
      let speed = "";
      if (extra > 0) {
        const faster = simulatePayoff(target.st.total, target.st.plan + extra, target.c.rate ?? 0);
        const saved = target.st.sim.months - faster.months;
        if (!faster.never && saved > 0) speed = ` Add ${rp(extra)}/month (~30% of your avg. surplus) to ${target.c.name}${(target.c.rate ?? 0) > 0 ? " (highest interest)" : ""} → paid off ${saved} month${saved === 1 ? "" : "s"} sooner.`;
      }
      tips.push({ level: totalDebt > avgInc * 6 ? "warn" : "info", title: `Debt-free by about ${monthYear(last)}`, text: `Total remaining debt ${rp(totalDebt)} (${active.length} debt${active.length === 1 ? "" : "s"}).${speed}` });
    }
  }

  // 7. Rencana bulan depan dari riwayat
  if (avgInc > 0) {
    const debtPay = active.reduce((s, { st }) => s + (st.sisa || st.plan), 0);
    const saveTarget = Math.max(avgInc * 0.2, avgSave);
    const spendCap = Math.max(0, avgInc - saveTarget - debtPay);
    tips.push({ level: "info", title: "Plan for next month (from history)", text: `Expected income ${rp(avgInc)} → save ${rp(saveTarget)} at the start of the month${debtPay ? `, pay ${rp(debtPay)} toward debt` : ""}, and keep spending to at most ${rp(spendCap)}${spendCap < avgExp ? ` (${rp(avgExp - spendCap)} less than usual — start with the items that grew most)` : ""}.` });
  }
  tips.sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level]);
  return { tips, metrics, months: n };
}

function AdvicePanel({ tips, metrics, title = "🧑‍💼 Financial planner tips", subtitle = "Based on the selected period" }: { tips: Tip[]; metrics: Metric[]; title?: string; subtitle?: string }) {
  return (
    <section className="rounded-2xl border p-4 space-y-3">
      <div>
        <h3 className="font-semibold text-sm">{title}</h3>
        <p className="text-[11px] text-muted-foreground">{subtitle}</p>
      </div>
      {metrics.length > 0 && (
        <div className={`grid gap-2 ${metrics.length === 4 ? "grid-cols-2" : "grid-cols-3"}`}>
          {metrics.map((m) => (
            <div key={m.label} className="rounded-xl bg-muted/50 p-2.5">
              <p className="text-[10px] text-muted-foreground">{m.label}</p>
              <p className={`text-sm font-bold ${m.ok ? "text-income" : "text-destructive"}`}>{m.value}</p>
              <p className="text-[9px] text-muted-foreground">{m.hint}</p>
            </div>
          ))}
        </div>
      )}
      <ul className="space-y-2">
        {tips.map((t) => (
          <li key={t.title} className={`rounded-xl border p-3 ${LEVEL_UI[t.level].cls}`}>
            <p className="text-sm font-semibold flex gap-1.5"><span>{LEVEL_UI[t.level].icon}</span><span>{t.title}</span></p>
            <p className="mt-1 text-xs text-muted-foreground leading-relaxed">{t.text}</p>
          </li>
        ))}
      </ul>
      <p className="text-[10px] text-muted-foreground">Tips are generated automatically from your records and are for education only — not a substitute for advice from a certified financial planner (CFP®).</p>
    </section>
  );
}

/* ============================== UTANG ============================== */

const REMIND_OPTS = [[7, "7 days before"], [3, "3 days before"], [1, "1 day before"], [0, "On the day"]] as const;
const fmtDateTime = (d: Date) => d.toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

function nextReminder(c: Card, due: Date, sisa: number): Date | null {
  if (!c.remind.on || sisa <= 0) return null;
  const [h, m] = parseTime(c.remind.time);
  const now = Date.now();
  return c.remind.days
    .map((n) => { const d = new Date(due); d.setDate(d.getDate() - n); d.setHours(h, m, 0, 0); return d; })
    .filter((d) => d.getTime() > now)
    .sort((a, b) => a.getTime() - b.getTime())[0] ?? null;
}

/** File kalender (.ics) berulang tiap bulan + alarm H-x → alarm tetap bunyi walau aplikasi tertutup */
function downloadIcs(c: Card) {
  const [h, m] = parseTime(c.remind.time);
  const d = dueAfter(Date.now(), c.dueDay);
  const dt = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}T${pad(h)}${pad(m)}00`;
  const stamp = new Date().toISOString().replace(/[-:]/g, "").split(".")[0] + "Z";
  const days = c.remind.days.length ? c.remind.days : [0];
  const lines = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Family Wallet//EN", "CALSCALE:GREGORIAN", "BEGIN:VEVENT",
    `UID:dk-card-${c.id}-${Date.now()}@dompet-keluarga`, `DTSTAMP:${stamp}`, `DTSTART:${dt}`, "DURATION:PT30M",
    `RRULE:FREQ=MONTHLY;BYMONTHDAY=${c.dueDay >= 31 ? -1 : c.dueDay}`,
    `SUMMARY:${c.name} payment due`, `DESCRIPTION:Pay ${c.name} in full to avoid interest.`,
    ...days.flatMap((n) => ["BEGIN:VALARM", "ACTION:DISPLAY", `DESCRIPTION:Pay ${c.name}`, `TRIGGER:${n ? `-P${n}D` : "PT0M"}`, "END:VALARM"]),
    "END:VEVENT", "END:VCALENDAR",
  ];
  const url = URL.createObjectURL(new Blob([lines.join("\r\n")], { type: "text/calendar" }));
  const a = document.createElement("a");
  a.href = url; a.download = `reminder-${c.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.ics`; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const KIND_UI: Record<DebtKind, { icon: string; label: string }> = { kartu: { icon: "💳", label: "Credit card" }, pinjaman: { icon: "🏦", label: "Loan / installment" } };
const rateStr = (r?: number) => (r ? String(r) : "0");
const parseRate = (v: string | number) => Math.max(0, Number(String(v).replace(",", ".").replace(/[^\d.]/g, "")) || 0);
const roundUp50k = (v: number) => Math.ceil(v / 50000) * 50000;

function Debts({ cards, setCards, txs, setTxs, onAdd, onEdit, addSignal }: { addSignal?: number; cards: Card[]; setCards: React.Dispatch<React.SetStateAction<Card[]>>; txs: Tx[]; setTxs: React.Dispatch<React.SetStateAction<Tx[]>>; onAdd: (cardId: number) => void; onEdit: (t: Tx) => void }) {
  const [perm, setPerm] = useState<NotificationPermission | "unsupported">("default");
  useEffect(() => { setPerm(typeof Notification === "undefined" ? "unsupported" : Notification.permission); }, []);
  const [pay, setPay] = useState<{ id: number; amt: string; by: Member; date: string } | null>(null);
  const [edit, setEdit] = useState<number | null>(null);
  const [newBill, setNewBill] = useState<number | null>(null);
  const [adding, setAdding] = useState<DebtKind | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const closeAdd = useCallback(() => { setAddOpen(false); setAdding(null); }, []);
  useAddSignal(addSignal, () => { setAdding(null); setAddOpen(true); });
  const [iconFor, setIconFor] = useState<number | null>(null);
  const upd = (id: number, f: (c: Card) => Card) => setCards((p) => p.map((c) => (c.id === id ? f(c) : c)));
  const all = cards.map((c) => ({ c, st: debtStatus(c, txs) }));
  const active = all.filter(({ st }) => st.total > 0);
  const totalDebt = active.reduce((s, x) => s + x.st.total, 0);
  const dueMonth = active.reduce((s, x) => s + x.st.sisa, 0);
  const unknown = active.some(({ st }) => st.sim.never || st.planSource === "kosong");
  const lastPayoff = active.map(({ st }) => st.payoff).filter((d): d is Date => d != null).sort((a, b) => b.getTime() - a.getTime())[0];

  const askPerm = async () => {
    if (typeof Notification === "undefined") return;
    try { setPerm(await Notification.requestPermission()); } catch { /* abaikan */ }
  };
  const remind = { on: true, days: [3, 1, 0], time: "08:00" };

  return (
    <main className="px-5 space-y-4">
      <section className="rounded-3xl bg-hero text-primary-foreground p-5 shadow-lg">
        <p className="text-sm opacity-80">Total debt remaining</p>
        <p className="text-3xl font-bold mt-1">{rp(totalDebt)}</p>
        <p className="text-xs opacity-80 mt-1">Due this month {rp(dueMonth)} · {active.length} active debt{active.length === 1 ? "" : "s"}</p>
        <p className="text-xs mt-2 font-medium">
          {totalDebt <= 0 ? "🎉 Debt-free" : unknown ? "🎯 Add an installment or payment plan to each debt to see your debt-free date" : lastPayoff ? `🎯 Debt-free by about ${monthYear(lastPayoff)}` : ""}
        </p>
      </section>

      <section className="rounded-2xl border p-3 text-xs space-y-2">
        <p className="font-semibold text-sm">🔔 Reminder notifications</p>
        {perm === "granted" && <div className="flex items-center justify-between gap-2"><span className="text-income font-medium">✅ Notifications allowed</span><button onClick={() => { beep(); notify("⏰ Test reminder", "Family Wallet notifications are working."); }} className="rounded-full border px-3 py-1">Test sound</button></div>}
        {perm === "default" && <button onClick={askPerm} className="w-full rounded-xl bg-primary text-primary-foreground py-2 font-semibold">Allow notifications</button>}
        {perm === "denied" && <p className="text-destructive">Notifications are blocked. Enable them in your browser's site settings, or use “Add to phone calendar”.</p>}
        {perm === "unsupported" && <p className="text-muted-foreground">This browser doesn't support notifications. Use “Add to phone calendar”.</p>}
        <p className="text-muted-foreground leading-relaxed">Notifications and sounds appear while the app is open. To <b className="text-foreground">get alarms even when the app is closed</b>, tap <b className="text-foreground">📅 Add to phone calendar</b> on each debt.</p>
      </section>

      {all.map(({ c, st }) => {
        const kind = st.kind;
        const ui = KIND_UI[kind];
        const nr = nextReminder(c, st.due, st.sisa);
        const late = st.sisa > 0 && st.daysLeft < 0;
        const pill = st.total <= 0 || st.sisa <= 0 ? "bg-income/15 text-income" : late || st.daysLeft <= 1 ? "bg-destructive/15 text-destructive" : st.daysLeft <= 7 ? "bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300" : "bg-muted text-muted-foreground";
        const usedPct = kind === "kartu" ? Math.min(100, ((c.limit - st.sisaLimit) / (c.limit || 1)) * 100) : 0;
        const paidPct = kind === "kartu" ? (c.bill ? Math.min(100, (st.paid / c.bill) * 100) : 100) : Math.min(100, (st.paid / ((st.paid + st.total) || 1)) * 100);
        const faster = st.plan > 0 && !st.sim.never && st.sim.months > 2 ? (() => { const p2 = roundUp50k(st.plan * 1.5); const s2 = simulatePayoff(st.total, p2, c.rate ?? 0); return { p2, s2 }; })() : null;

        if (edit === c.id) return kind === "kartu" ? (
          <EditBox key={c.id} fields={[["Card name", c.name], ["Limit (Rp)", c.limit], ["Current statement (Rp)", c.bill], ["Other unbilled usage not recorded here (Rp)", c.unbilled], ["Due day (1–31)", c.dueDay], ["Planned payment per month (Rp) — 0 = pay in full", c.installment ?? 0], ["Interest per month (%) — usually 1.75", rateStr(c.rate)]]}
            onCancel={() => setEdit(null)}
            onSave={([n, l, b, u, d, ins, r]) => { upd(c.id, (x) => ({ ...x, name: String(n) || x.name, limit: Number(l), bill: Number(b), unbilled: Number(u), dueDay: Math.min(31, Math.max(1, Number(d) || 1)), installment: Number(ins) || undefined, rate: parseRate(r ?? 0) })); setEdit(null); }} />
        ) : (
          <EditBox key={c.id} fields={[["Name (match the budget item, e.g. Cicilan Mobil)", c.name], ["Remaining balance (Rp)", st.total], ["Installment per month (Rp)", c.installment ?? 0], ["Due day (1–31)", c.dueDay], ["Interest per month (%) — 0 for fixed installments", rateStr(c.rate)]]}
            onCancel={() => setEdit(null)}
            onSave={([n, b, ins, d, r]) => {
              upd(c.id, (x) => ({ ...x, name: String(n) || x.name, installment: Number(ins) || undefined, dueDay: Math.min(31, Math.max(1, Number(d) || 1)), rate: parseRate(r ?? 0),
                // sisa utang diubah → jadikan titik awal baru
                ...(Number(b) !== st.total ? { bill: Number(b), billSetAt: Date.now() } : {}) }));
              setEdit(null);
            }} />
        );
        if (newBill === c.id) return (
          <EditBox key={c.id} fields={[["New statement amount (Rp)", st.unbilledTotal || c.bill], ["Other unbilled usage not recorded here (Rp)", 0]]}
            onCancel={() => setNewBill(null)}
            onSave={([b, u]) => { upd(c.id, (x) => ({ ...x, bill: Number(b), unbilled: Number(u), billSetAt: Date.now() })); setNewBill(null); }} />
        );

        return (
          <section key={c.id} className="rounded-2xl border p-4 space-y-3">
            <div className="flex items-center gap-2">
              <button onClick={() => setIconFor(iconFor === c.id ? null : c.id)} aria-label={`Change icon for ${c.name}`} title="Change icon" className="size-10 shrink-0 rounded-xl bg-muted grid place-items-center text-xl hover:ring-2 hover:ring-primary/40">{c.icon ?? ui.icon}</button>
              <div className="flex-1 min-w-0"><p className="font-semibold truncate">{c.name}</p><p className="text-[10px] text-muted-foreground">{ui.label}{c.rate ? ` · ${rateStr(c.rate)}% interest/mo` : ""}</p></div>
              <button onClick={() => setEdit(c.id)} className="text-xs text-muted-foreground hover:text-foreground">Edit</button>
              <button onClick={() => confirm(`Delete debt "${c.name}"?`) && setCards((p) => p.filter((x) => x.id !== c.id))} className="text-xs text-muted-foreground hover:text-destructive">Delete</button>
            </div>
            {iconFor === c.id && <IconPicker title={`Icon for "${c.name}"`} value={c.icon ?? ui.icon} onClose={() => setIconFor(null)} onPick={(ic) => { upd(c.id, (x) => ({ ...x, icon: ic })); setIconFor(null); }} />}

            <div>
              <div className="flex items-baseline justify-between gap-2">
                <p className="text-xs text-muted-foreground">Remaining</p>
                <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${pill}`}>{statusText(st)}</span>
              </div>
              <p className={`text-2xl font-bold ${st.total > 0 ? "text-destructive" : "text-income"}`}>{rp(st.total)}</p>
              <div className="mt-1.5 h-2 rounded-full bg-muted overflow-hidden"><div className="h-full bg-income" style={{ width: `${paidPct}%` }} /></div>
              <p className="mt-1 text-[11px] text-muted-foreground">
                {kind === "kartu" ? <>Statement {rp(c.bill)}, paid {rp(st.paid)}{st.unbilledTotal > 0 && <> · + unbilled {rp(st.unbilledTotal)}</>}</> : <>Paid {rp(st.paid)} since recorded</>}
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="rounded-xl bg-muted/50 p-2.5">
                <p className="text-[10px] text-muted-foreground">{kind === "kartu" ? "Bill to pay" : "This month's installment"}</p>
                <p className="text-sm font-semibold">{rp(st.sisa)}</p>
                <p className="text-[10px] text-muted-foreground">due {fmtFull(st.due.getTime())}</p>
              </div>
              {kind === "kartu" ? (
                <div className="rounded-xl bg-muted/50 p-2.5">
                  <p className="text-[10px] text-muted-foreground">Available credit</p>
                  <p className="text-sm font-semibold">{rp(st.sisaLimit)}</p>
                  <div className="mt-1 h-1 rounded-full bg-muted overflow-hidden"><div className={`h-full ${usedPct > 70 ? "bg-destructive" : "bg-primary"}`} style={{ width: `${usedPct}%` }} /></div>
                  <p className="text-[10px] text-muted-foreground mt-0.5">of {rp(c.limit)} · {Math.round(usedPct)}% used</p>
                </div>
              ) : (
                <div className="rounded-xl bg-muted/50 p-2.5">
                  <p className="text-[10px] text-muted-foreground">Monthly installment</p>
                  <p className="text-sm font-semibold">{c.installment ? rp(c.installment) : "—"}</p>
                  <p className="text-[10px] text-muted-foreground">due on day {c.dueDay}</p>
                </div>
              )}
            </div>

            {/* Estimasi lunas */}
            <div className="rounded-xl border p-3 space-y-1">
              {st.total <= 0 ? <p className="text-sm font-semibold text-income">✅ This debt is paid off</p>
                : st.planSource === "kosong" ? <p className="text-xs text-muted-foreground">Add a <b className="text-foreground">monthly installment</b> with Edit to see the payoff date.</p>
                : st.sim.never ? <p className="text-xs text-destructive">⚠️ Paying {rp(st.plan)}/month doesn't cover the interest (~{rp(st.total * (c.rate ?? 0) / 100)}/month). Pay more so the debt can be cleared.</p>
                : <>
                    <p className="text-xs text-muted-foreground">📅 Estimated payoff</p>
                    <p className="text-base font-bold">{st.payoff ? monthYear(st.payoff) : "—"} <span className="text-xs font-normal text-muted-foreground">(in {monthsText(st.sim.months)})</span></p>
                    <p className="text-[11px] text-muted-foreground">
                      if you pay <b className="text-foreground">{rp(st.plan)}/month</b>
                      {st.planSource === "rata-rata" ? " (avg. of the last 3 months)" : st.planSource === "penuh" ? " (paid in full)" : st.planSource === "rencana" ? " (planned payment)" : ""}
                      {st.sim.interest > 1 && <> · est. interest {rp(st.sim.interest)}</>}
                    </p>
                    {faster && !faster.s2.never && faster.s2.months < st.sim.months && (
                      <p className="text-[11px] text-income">💡 Pay {rp(faster.p2)}/month instead → done {monthsText(st.sim.months - faster.s2.months)} sooner{st.sim.interest - faster.s2.interest > 1 ? `, saving ${rp(st.sim.interest - faster.s2.interest)} in interest` : ""}.</p>
                    )}
                  </>}
            </div>

            {kind === "kartu" && (
              <div className="rounded-xl border p-2.5 space-y-1.5">
                <div className="flex justify-between items-baseline text-[11px]">
                  <span className="text-muted-foreground">New usage (not billed yet)</span>
                  <b>{rp(st.unbilledTotal)}</b>
                </div>
                {st.purchases.length > 0 && (
                  <ul className="text-xs divide-y">
                    {st.purchases.slice(0, 6).map((t) => (
                      <li key={t.id} onClick={() => onEdit(t)} className="flex justify-between gap-2 py-1 cursor-pointer hover:bg-muted/50">
                        <span className="min-w-0 truncate">{ICON[t.cat]} {t.note || cl(t.cat)} · {fmtDate(t.ts)}</span><span className="shrink-0">{rp(t.amount)}</span>
                      </li>
                    ))}
                  </ul>
                )}
                {c.unbilled > 0 && <p className="text-[10px] text-muted-foreground">Includes {rp(c.unbilled)} of usage not recorded as transactions.</p>}
                <button onClick={() => onAdd(c.id)} className="w-full rounded-lg border py-1.5 text-xs font-semibold text-primary">+ Add a purchase on this card</button>
              </div>
            )}
            {kind === "kartu" && usedPct > 70 && <p className="text-[11px] text-destructive">⚠️ Over 70% of the limit is used. Try to stay under 30% to keep your credit score (SLIK OJK) healthy.</p>}

            {pay?.id === c.id ? (
              <form onSubmit={(e) => {
                e.preventDefault();
                const n = Number(pay.amt.replace(/\D/g, ""));
                if (n <= 0) return;
                const ts = pay.date === toInput(new Date()) ? Date.now() : parseInput(pay.date) + 12 * 3600 * 1000;
                setTxs((p) => [{ id: Date.now(), amount: n, kind: "Pengeluaran", cat: payCatOf(c), by: pay.by, note: `Payment ${c.name}`, ts, date: fmtDate(ts), cardId: c.id }, ...p]);
                setPay(null);
              }} className="rounded-xl border border-primary p-3 space-y-2">
                <input autoFocus inputMode="numeric" value={Number(pay.amt.replace(/\D/g, "")) ? Number(pay.amt.replace(/\D/g, "")).toLocaleString("id-ID") : ""} onChange={(e) => setPay({ ...pay, amt: e.target.value })} placeholder="Payment amount (Rp)" className="w-full rounded-xl border px-3 py-2 text-lg font-bold" />
                <div className="flex flex-wrap gap-2">
                  {st.sisa > 0 && <button type="button" onClick={() => setPay({ ...pay, amt: String(st.sisa) })} className="rounded-full border px-3 py-1 text-xs">{kind === "kartu" ? "Bill" : "Installment"} {rp(st.sisa)}</button>}
                  <button type="button" onClick={() => setPay({ ...pay, amt: String(st.total) })} className="rounded-full border px-3 py-1 text-xs">Pay off all {rp(st.total)}</button>
                </div>
                <input type="date" value={pay.date} onChange={(e) => setPay({ ...pay, date: e.target.value || toInput(new Date()) })} className="w-full rounded-xl border px-3 py-1.5 text-sm" aria-label="Payment date" />
                <div className="grid grid-cols-3 gap-2">
                  {MEMBERS.map((m) => <button type="button" key={m} onClick={() => setPay({ ...pay, by: m })} className={`rounded-xl border py-1.5 text-xs font-medium ${pay.by === m ? "bg-primary text-primary-foreground border-primary" : ""}`}>{ml(m)}</button>)}
                </div>
                <div className="flex gap-2">
                  <button className="flex-1 rounded-xl bg-primary text-primary-foreground py-2.5 text-sm font-semibold">Save payment</button>
                  <button type="button" onClick={() => setPay(null)} className="flex-1 rounded-xl bg-muted py-2.5 text-sm font-medium">Cancel</button>
                </div>
                <p className="text-[10px] text-muted-foreground">Recorded as an expense in {cl(payCatOf(c))} and reduces the remaining balance.</p>
              </form>
            ) : (
              <div className={`grid gap-2 ${kind === "kartu" ? "grid-cols-2" : "grid-cols-1"}`}>
                <button disabled={st.total <= 0} onClick={() => setPay({ id: c.id, amt: String(st.sisa || Math.min(st.plan, st.total) || st.total), by: "Suami", date: toInput(new Date()) })} className="rounded-xl bg-primary text-primary-foreground py-2.5 text-sm font-semibold disabled:opacity-40">Pay</button>
                {kind === "kartu" && <button onClick={() => setNewBill(c.id)} className="rounded-xl bg-muted py-2.5 text-sm font-semibold">New statement</button>}
              </div>
            )}

            {st.payments.length > 0 && (
              <div>
                <p className="text-[11px] font-semibold text-muted-foreground mb-1">Payment history</p>
                <ul className="text-xs divide-y">
                  {st.payments.slice(0, 8).map((t) => <li key={t.id} onClick={() => onEdit(t)} className="flex justify-between py-1.5 cursor-pointer hover:bg-muted/50"><span>{fmtDate(t.ts)} · {ml(t.by)}</span><span className="font-medium">{rp(t.amount)}</span></li>)}
                </ul>
              </div>
            )}

            {/* Pengaturan pengingat */}
            <div className="rounded-xl border p-3 space-y-2.5">
              <label className="flex items-center justify-between gap-2 cursor-pointer">
                <span className="text-sm font-semibold">⏰ Payment reminder</span>
                <input type="checkbox" checked={c.remind.on} onChange={(e) => upd(c.id, (x) => ({ ...x, remind: { ...x.remind, on: e.target.checked } }))} className="peer sr-only" />
                <span className={`relative h-6 w-11 rounded-full transition ${c.remind.on ? "bg-income" : "bg-muted-foreground/30"}`}>
                  <span className={`absolute top-0.5 size-5 rounded-full bg-background shadow transition-all ${c.remind.on ? "left-[22px]" : "left-0.5"}`} />
                </span>
              </label>
              <div className={c.remind.on ? "space-y-2.5" : "space-y-2.5 opacity-40 pointer-events-none"}>
                <div>
                  <p className="text-[11px] text-muted-foreground mb-1">Remind me</p>
                  <div className="flex flex-wrap gap-1.5">
                    {REMIND_OPTS.map(([n, l]) => {
                      const on = c.remind.days.includes(n);
                      return <button key={n} type="button" onClick={() => upd(c.id, (x) => ({ ...x, remind: { ...x.remind, days: on ? x.remind.days.filter((d) => d !== n) : [...x.remind.days, n].sort((a, b) => b - a) } }))}
                        className={`rounded-full border px-3 py-1 text-xs font-medium ${on ? "bg-primary text-primary-foreground border-primary" : ""}`}>{l}</button>;
                    })}
                  </div>
                </div>
                <label className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-muted-foreground">Reminder time</span>
                  <input type="time" value={c.remind.time} onChange={(e) => upd(c.id, (x) => ({ ...x, remind: { ...x.remind, time: e.target.value || "08:00" } }))} className="rounded-lg border px-2 py-1 text-sm" />
                </label>
                <p className="text-[11px] text-muted-foreground">
                  {st.total <= 0 ? "This debt is paid off."
                    : st.sisa <= 0 ? "This period is paid — reminders resume for the next due date."
                    : late ? "Past the due date — you'll be reminded every day until it's paid."
                    : nr ? <>Next reminder: <b className="text-foreground">{fmtDateTime(nr)}</b></>
                    : "No reminders left before the due date."}
                </p>
                <button type="button" onClick={() => downloadIcs(c)} className="w-full rounded-xl border py-2 text-xs font-semibold hover:bg-muted">📅 Add to phone calendar (monthly alarm)</button>
              </div>
            </div>
          </section>
        );
      })}

      {cards.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">No debts recorded. 🎉<br /><span className="text-xs">Tap <b>+ Debt</b> to add a credit card or loan.</span></p>}
      {addOpen && (
        <Sheet title={adding === "kartu" ? "New credit card" : adding === "pinjaman" ? "New loan / installment" : "New debt"} onClose={closeAdd}>
          {adding === "kartu" ? (
            <EditBox fields={[["Card name", ""], ["Limit (Rp)", 0], ["Current statement (Rp)", 0], ["Due day (1–31)", 1], ["Planned payment per month (Rp) — 0 = pay in full", 0], ["Interest per month (%) — usually 1.75", "1.75"]]}
              onCancel={() => setAdding(null)}
              onSave={([n, l, b, d, ins, r]) => {
                if (!String(n)) return;
                setCards((p) => [...p, { id: Date.now(), kind: "kartu", name: String(n), limit: Number(l), bill: Number(b), unbilled: 0, dueDay: Math.min(31, Math.max(1, Number(d) || 1)), billSetAt: Date.now(), installment: Number(ins) || undefined, rate: parseRate(r ?? 0), remind }]);
                closeAdd();
              }} />
          ) : adding === "pinjaman" ? (
            <>
              <EditBox fields={[["Name (match the budget item, e.g. Cicilan Mobil)", ""], ["Remaining balance (Rp)", 0], ["Installment per month (Rp)", 0], ["Due day (1–31)", 1], ["Interest per month (%) — 0 for fixed installments", "0"]]}
                onCancel={() => setAdding(null)}
                onSave={([n, b, ins, d, r]) => {
                  if (!String(n)) return;
                  setCards((p) => [...p, { id: Date.now(), kind: "pinjaman", name: String(n), limit: 0, bill: Number(b), unbilled: 0, dueDay: Math.min(31, Math.max(1, Number(d) || 1)), billSetAt: Date.now(), installment: Number(ins) || undefined, rate: parseRate(r ?? 0), remind: { ...remind, days: [3, 0] } }]);
                  closeAdd();
                }} />
              <p className="text-[11px] text-muted-foreground">For fixed installments (car, motorbike, flat-rate mortgage): remaining balance = installment × months left, interest 0.</p>
            </>
          ) : (
            <div className="grid gap-2">
              <p className="text-xs text-muted-foreground">What kind of debt?</p>
              {([["kartu", "💳", "Credit card", "Limit, monthly statement, unbilled purchases"], ["pinjaman", "🏦", "Loan / installment", "Car, motorbike, mortgage, personal loan"]] as const).map(([k, ic, t, d]) => (
                <button key={k} onClick={() => setAdding(k)} className="flex items-center gap-3 rounded-2xl border p-3.5 text-left hover:bg-muted/60">
                  <span className="size-11 shrink-0 rounded-xl bg-muted grid place-items-center text-2xl">{ic}</span>
                  <span className="min-w-0"><span className="block text-sm font-semibold">{t}</span><span className="block text-xs text-muted-foreground">{d}</span></span>
                  <span className="ml-auto text-muted-foreground">›</span>
                </button>
              ))}
            </div>
          )}
        </Sheet>
      )}

      <p className="text-[11px] text-muted-foreground leading-relaxed">💡 Pay off the <b className="text-foreground">highest-interest</b> debt first (usually credit cards) while making minimum payments on the others. Pay credit cards in full each month to avoid interest.</p>
    </main>
  );
}
