const PROJECT = "agen-aplikasi";
const SITE = "https://agenaplikasi.site";
const FS = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`;
const API = `${FS}/apps`;
const FIELDS = ["terbaru", "name", "cat", "desc", "about", "version", "size", "minOs", "updated", "url", "icon", "slug", "active", "seoTitle", "seoDesc", "legacySlugs"];
// Semua aplikasi aktif dirender pada halaman utama; tanpa infinite scroll atau paginasi.
const HOME_TITLE = "Agen Aplikasi";
/* Daftar aplikasi dibaca dari Firestore paling sering sekali per APPS_TTL detik per lokasi server (menghemat kuota baca). */
/* Perubahan daftar aplikasi dan pengaturan langsung terlihat lewat nomor versi (cachePurgedAt), jadi TTL bisa lebih panjang. */
const APPS_TTL = 3600; /* 1 jam; perubahan Admin tetap terdeteksi lewat cachePurgedAt */
const SITE_TTL = 600; /* perubahan dari admin tampil paling lama sekitar 10 menit; menghemat kuota baca Firestore */

/* Slug yang tidak boleh dipakai aplikasi (bentrok dengan endpoint/berkas sistem).
   Harus sama dengan RES di admin.html dan index.html. */
const RESERVED = new Set(["tentang","panduan-unduh","panduan-instal","faq","kebijakan-privasi","ulasan","semua-aplikasi","admin", "api", "app", "icon", "kategori", "sitemap", "sitemap-pages", "sitemap-apps", "sitemap-categories", "robots", "video-promo", "logo", "favicon", "apple-touch-icon", "manifest", "sw", "worker", "firebase-config", "assets", "index"]);

const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const slugify = s => String(s || "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/, "") || "app";
const json = o => JSON.stringify(o).replace(/</g, "\\u003c");
const safe = u => (/^https?:\/\//i.test(u || "") ? u : "#");
const validDate = d => /^\d{4}-\d{2}-\d{2}$/.test(d || "");
const hv = s => { let h = 5381; for (let i = 0; i < s.length; i++) h = (h * 33 ^ s.charCodeAt(i)) >>> 0; return h.toString(36); };
const EM = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu;
const JSON_H = { "Content-Type": "application/json; charset=utf-8" };

const GP = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 11h4M8 9v4M15 12h.01M18 10h.01"/><path d="M17.32 5H6.68a4 4 0 0 0-3.98 3.59C2.6 9.42 2 14.46 2 16a3 3 0 0 0 3 3c1 0 1.5-.5 2-1l1.41-1.41A2 2 0 0 1 9.83 16h4.34a2 2 0 0 1 1.41.59L17 18c.5.5 1 1 2 1a3 3 0 0 0 3-3c0-1.55-.6-6.58-.69-7.26A4 4 0 0 0 17.32 5z"/></svg>';

/* Urutan baca: cache lokal -> KV -> Firestore (hanya bila KV masih kosong).
   KV diisi ulang saat admin menyimpan (/api/purge). */
let KV = null; /* binding dari wrangler.jsonc */
const LOCAL_TTL = 120; /* cache lokal di depan KV, menghemat kuota baca KV */
const STALE_MS = 24 * 3600 * 1000; /* cadangan: segarkan sekali sehari bila admin tidak menyimpan apa pun */
const localKey = name => "https://cache.local/kv-v1/" + name;

const kvPut = async (name, data) => {
  const body = JSON.stringify({ t: Date.now(), d: data });
  try { await KV.put(name, body); }
  catch (e) { /* KV membatasi 1 tulis per detik untuk kunci yang sama */
    await new Promise(r => setTimeout(r, 1100));
    await KV.put(name, body);
  }
};

async function stored(ctx, name, load, noKvTtl) {
  const cache = caches.default;
  const ck = localKey(name), fail = ck + "-fail", ttl = KV ? LOCAL_TTL : noKvTtl;
  const hit = await readCacheJson(cache, ck);
  if (hit !== null) return hit;

  let box = null;
  if (KV) try { box = await KV.get(name, "json"); }
  catch (e) { console.error("[kv] baca gagal:", name, e && e.message || e); }

  if (box) {
    writeCache(ctx, cache, ck, box.d, ttl);
    if (Date.now() - box.t > STALE_MS && !(await readCacheJson(cache, fail))) {
      writeCache(ctx, cache, fail, 1, 600);
      ctx.waitUntil(load().then(d => kvPut(name, d))
        .catch(e => console.error("[kv] penyegaran gagal, salinan lama tetap dipakai:", name, e && e.message || e)));
    }
    return box.d;
  }

  /* jeda 15 detik setelah gagal, agar Firestore tidak dicoba ulang di setiap request */
  if (await readCacheJson(cache, fail)) throw new Error("Firestore jeda setelah gagal");
  try {
    const data = await load();
    writeCache(ctx, cache, ck, data, ttl);
    if (KV) ctx.waitUntil(kvPut(name, data).catch(e => console.error("[kv] tulis gagal:", name, e && e.message || e)));
    return data;
  } catch (e) {
    writeCache(ctx, cache, fail, 1, 15);
    console.error("[kv] Firestore gagal dimuat:", name, e && e.message || e);
    throw e;
  }
}

async function readCacheJson(cache, key) {
  try {
    const hit = await cache.match(new Request(key));
    if (!hit) return null;
    try { return await hit.json(); }
    catch (e) {
      console.error("[apps] cache JSON tidak valid:", key, e && e.message || e);
      try { await cache.delete(new Request(key)); } catch (_) {}
      return null;
    }
  } catch (e) {
    console.error("[apps] cache.match gagal:", key, e && e.message || e);
    return null;
  }
}
function writeCache(ctx, cache, key, value, maxAge) {
  const task = Promise.resolve().then(() => cache.put(
    new Request(key),
    new Response(JSON.stringify(value), {
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "public, max-age=" + maxAge }
    })
  )).catch(e => console.error("[apps] cache.put gagal:", key, e && e.stack || e));
  try { ctx.waitUntil(task); } catch (e) { /* cache bukan syarat keberhasilan respons */ }
}

const getApps = ctx => stored(ctx, "apps", loadApps, APPS_TTL);

async function loadApps() {
  const listDocs = async fields => {
    let docs = [], token = "";
    do {
      const u = new URL(API);
      u.searchParams.set("pageSize", "300");
      for (const f of fields) u.searchParams.append("mask.fieldPaths", f);
      if (token) u.searchParams.set("pageToken", token);
      let r, lastError;
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          r = await fetch(u.toString(), { headers: { "Accept": "application/json" }, signal: AbortSignal.timeout(8000) });
          if (r.ok) break;
          const detail = (await r.text().catch(() => "")).slice(0, 300);
          lastError = new Error("Firestore HTTP " + r.status + (detail ? ": " + detail : ""));
          if (![429, 500, 502, 503, 504].includes(r.status) || attempt === 3) throw lastError;
        } catch (e) {
          lastError = e;
          if (attempt === 3 || (e && /^Firestore HTTP /.test(e.message || "") && !/HTTP (429|500|502|503|504)/.test(e.message || ""))) throw e;
        }
        await new Promise(resolve => setTimeout(resolve, attempt * 250));
      }
      if (!r || !r.ok) throw lastError || new Error("Firestore request gagal");
      const j = await r.json();
      docs = docs.concat(j.documents || []);
      token = j.nextPageToken || "";
    } while (token);
    return docs;
  };
  /* Ikon tidak diambil di daftar (hemat egress). Dokumen yang belum dimigrasi admin (belum punya hasIcon) mengambil ulang dengan ikon. */
  const META = FIELDS.filter(f => f !== "icon").concat(["hasIcon", "iconVer", "iconText", "createdAt"]);
  let docs = await listDocs(META);
  const old = docs.filter(d => !(d.fields && d.fields.hasIcon));
  if (old.length > 20) docs = await listDocs(FIELDS.concat(["hasIcon", "iconVer", "iconText", "createdAt"]));
  else await Promise.all(old.map(async d => {
    const r = await fetch(`${API}/${d.name.split("/").pop()}?mask.fieldPaths=icon`, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error("Firestore HTTP " + r.status);
    d.fields = { ...d.fields, ...(await r.json()).fields };
  }));

  const apps = docs.map(d => {
    const o = { id: d.name.split("/").pop() };
    for (const k in d.fields) {
      const v = d.fields[k];
      const decoded = fromValue(v);
      o[k] = decoded === null || decoded === undefined ? "" : decoded;
    }
    if (o.hasIcon === undefined) { /* data lama: ikon masih ada di dokumen */
      o.img = /^data:image\/(png|jpeg|webp|gif);base64,/.test(o.icon || "");
      o.iv = o.img ? hv(o.icon) : "";
      o.emoji = o.img ? "" : String(o.icon || "");
    } else {
      o.img = o.hasIcon === true;
      o.iv = o.img ? String(o.iconVer || "") : "";
      o.emoji = o.img ? "" : String(o.iconText || "");
    }
    delete o.icon;
    o.created = Date.parse((d.fields.createdAt || {}).timestampValue || d.createTime || "") || 0;
    delete o.createdAt;
    return o;
  })
    /* aplikasi dengan active === false dianggap nonaktif: tidak tampil, tidak masuk sitemap, URL = 404 */
    .filter(a => a.name && a.active !== false)
    .sort((x, y) => String(x.name).localeCompare(String(y.name)) || x.id.localeCompare(y.id));

  /* Slug admin dibaca langsung dari field Firestore "slug".
     Slug manual diprioritaskan; hanya dinormalisasi untuk URL dan dibuat unik bila bentrok. */
  const seen = new Set(RESERVED);
  const makeUniqueSlug = (base, id) => {
    let candidate = base || "app";
    if (seen.has(candidate)) candidate = candidate + "-" + String(id || "").slice(0, 6).toLowerCase();
    let n = 2;
    while (seen.has(candidate)) candidate = base + "-" + (n++);
    seen.add(candidate);
    return candidate;
  };
  apps.forEach(a => {
    a._adminSlug = typeof a.slug === "string" ? a.slug.trim() : "";
  });
  /* Pertama pertahankan semua slug yang ditentukan admin, baru buat slug otomatis untuk sisanya. */
  for (const a of apps) {
    if (a._adminSlug) a.slug = makeUniqueSlug(slugify(a._adminSlug), a.id);
  }
  for (const a of apps) {
    if (!a._adminSlug) a.slug = makeUniqueSlug(slugify(a.name), a.id);
    delete a._adminSlug;
  }

  /* Normalisasi riwayat slug. Hanya slug lama dari aplikasi yang masih aktif
     yang dapat dialihkan; aplikasi nonaktif tidak ikut membentuk alias. */
  for (const a of apps) {
    a.legacySlugs = Array.isArray(a.legacySlugs)
      ? [...new Set(a.legacySlugs.map(x => slugify(x)).filter(x => x && x !== a.slug && !RESERVED.has(x)))]
      : [];
  }

  /* Slug dibagikan dalam urutan nama (URL lama tetap), baru katalog diurutkan terbaru dulu. */
  apps.sort((x, y) => y.created - x.created || x.id.localeCompare(y.id));

  console.log("[apps] Firestore berhasil dimuat:", apps.length, "aplikasi; slug admin terbaca:", apps.filter(a => a.slug).length);
  return apps;
}

/* Satu renderer ikon untuk mengatur prioritas secara eksplisit.
   Ikon katalog di atas fold tetap eager seperti perilaku sebelumnya;
   ikon di bawah fold memakai lazy loading. */
const iconHtml = (a, opts = {}) => {
  if (!a.img) return esc(a.emoji || "📱");
  const priority = opts.priority === true;
  const loading = opts.loading === "lazy" ? ' loading="lazy"' : ' loading="eager"';
  return `<img src="/icon/${esc(a.id)}${a.iv ? "?v=" + a.iv : ""}" alt="Ikon ${esc(a.name)}" width="72" height="72"${loading}${priority ? ' fetchpriority="high"' : ""} decoding="async">`;
};
const iconNow = a => iconHtml(a, { loading: "eager" });
/* Satu favicon resmi untuk seluruh halaman. Ikon aplikasi tidak dipakai sebagai favicon. */
const SITE_ICONS = '<link rel="icon" href="/favicon.ico?v=5" sizes="any"><link rel="icon" type="image/png" sizes="192x192" href="/favicon-192.png?v=5"><link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png?v=3"><link rel="manifest" href="/manifest.json">';
const iconUrl = a => a.img ? `${SITE}/icon/${a.id}${a.iv ? "?v=" + a.iv : ""}` : `${SITE}/og-image.jpg`;

/* Gunakan ikon aplikasi asli tanpa crop, Canvas, atau pembentukan lingkaran tambahan. */

/* Kartu katalog: tautan asli ke /slug (halaman aplikasi mandiri). */
const HOT_MS = 72 * 3600 * 1000;
const hot = a => a.terbaru === true ? '<span class="hot">TERBARU</span>' : a.created && Date.now() < a.created + HOT_MS ? `<span class="hot" data-h="${a.created + HOT_MS}">TERBARU</span>` : "";
/* lead hanya untuk satu kandidat LCP yang dipilih dari kartu awal. */
const card = (a, i, btn, lead) => `<article class="card">${hot(a)}<div class="icw"><div class="ico" aria-hidden="true">${iconHtml(a, { loading: i < 9 ? "eager" : "lazy", priority: lead === true })}</div></div><h3>${esc(a.name)}</h3><a class="btn" data-a="${esc(a.id)}" href="/${esc(a.slug)}">${esc(btn || "Unduh")}</a></article>`;

/* Mengubah teks "Tentang" aplikasi (paragraf, judul fitur, daftar poin) menjadi HTML */
const fa = t => {
  let h = "", ul = false;
  String(t || "").split("\n").forEach(l => {
    l = l.trim();
    const m = l.match(/^[*\-•]\s+(.*)$/);
    if (m) { if (!ul) { h += "<ul>"; ul = true; } h += `<li>${esc(m[1].replace(EM, "").trim())}</li>`; return; }
    if (ul) { h += "</ul>"; ul = false; }
    if (!l) { h += '<div class="sp"></div>'; return; }
    const hc = l.replace(EM, "").replace(/[:：]\s*$/, "").trim();
    if (/^fitur\s+(dan|&)\s+keunggulan$/i.test(hc)) { h += '<h3 class="ft">Fitur dan Keunggulan</h3>'; return; }
    h += `<div>${esc(l)}</div>`;
  });
  if (ul) h += "</ul>";
  return h;
};

/* Label Android minimum, mis. "Android 8.0". Kalau admin hanya mengisi angka ("8.0"), awalan "Android" ditambahkan. */
const osLabel = a => { const v = String((a && a.minOs) || "").trim(); return !v ? "" : /android/i.test(v) ? v : "Android " + v; };

const fmtDate = d => validDate(d) ? new Date(d + "T00:00:00Z").toLocaleDateString("id-ID", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" }) : "—";

function htmlResp(body, status = 200, cc = "public, max-age=5, must-revalidate") {
  return new Response(body, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": cc } });
}

/* Ambil index.html dari aset statis (tanpa header kondisional agar body selalu ada) */
async function homeAsset(request, env) {
  const h = new Headers(request.headers);
  h.delete("if-none-match"); h.delete("if-modified-since"); h.delete("range");
  return env.ASSETS.fetch(new Request(new URL("/", request.url), { method: "GET", headers: h }));
}

function finish(out) {
  const r = new Response(out.body, out);
  r.headers.delete("ETag");
  r.headers.set("Cache-Control", "public, max-age=5, must-revalidate");
  return r;
}

/* Format teks halaman dari Admin: sama dengan fmt() di index.html. */
const fmt = (tx, faq) => { let h = "", ul = false, p = [], open = false;
  const lk = s => s.replace(/\[([^\]]+)\]\((https:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  const fp = () => { if (p.length) { h += "<p>" + lk(p.join(" ")) + "</p>"; p = []; } }, fu = () => { if (ul) { h += "</ul>"; ul = false; } };
  esc(tx || "").split("\n").forEach(l => { l = l.trim(); if (!l) { fp(); fu(); return; }
    if (l.startsWith("## ")) { fp(); fu(); if (faq) { if (open) h += "</details>"; h += "<details><summary>" + lk(l.slice(3)) + "</summary>"; open = true; } else h += "<h3>" + lk(l.slice(3)) + "</h3>"; return; }
    if (l.startsWith("- ")) { fp(); if (!ul) { h += "<ul>"; ul = true; } h += "<li>" + lk(l.slice(2)) + "</li>"; return; }
    fu(); p.push(l); });
  fp(); fu(); if (open) h += "</details>"; return h; };

/* Teks dan tautan dari Admin dimasukkan ke beranda di server, agar pengunjung dan Google membaca isi yang sama. */
const PAGE_NAMES = { about: "Tentang Kami", download: "Panduan Unduh", install: "Panduan Instal", privacy: "Kebijakan Privasi", faq: "FAQ", reviews: "Ulasan" };

function applyAdmin(rw, sd) {
  const S = { ...sd.site }, L = sd.links || {}, P = { ...sd.pages };
  if (S.secReviews === "Ulasan") S.secReviews = "Ulasan Pengguna";
  if (P.t_reviews === "Ulasan") P.t_reviews = "Ulasan Pengguna";
  if ("rating" in S) rw = rw.on("#nilai", { element(e) { if (S.rating) { e.setInnerContent(S.rating + "/5"); } else { e.setAttribute("hidden", ""); } } });
  const on = (sel, fn) => rw.on(sel, { element: fn });
  /* Penanda: halaman sudah berisi teks Admin terbaru, jadi cache perangkat tidak boleh menimpanya. */
  on("body", e => e.setAttribute("data-sd", "1"));
  /* Deskripsi beranda hanya berasal dari index.html; isian lama S.metaDesc di database sengaja diabaikan. */
  if (S.statNum === "") on("#kepercayaan .stats > div", e => e.setAttribute("hidden", ""));
  if (String(S.logo || "").startsWith("data:image/")) on("#lg", e => e.setAttribute("src", S.logo));
  if (S.allBtn && !/semua aplikasi|^koleksi apk$/i.test(S.allBtn)) {
    let done = false;
    rw.on('.bn [data-s="katalog"]', { text(c) { if (!c.text.trim()) return; if (done) c.remove(); else { c.replace(String(S.allBtn)); done = true; } } });
  }
  const text = (id, v) => { if (v) on("#" + id, e => e.setInnerContent(String(v))); };
  for (const [id, k] of [["sn", "siteName"], ["fh", "siteName"], ["fi", "footerIntro"], ["fd", "disclaimer"], ["fc", "copyright"], ["katalog", "secCatalog"], ["sr", "secReviews"], ["srp", "reviewsText"], ["si", "secInfo"], ["sk", "secCommunity"], ["skp", "communityText"], ["jtgt", "btnTgGroup"], ["jct", "btnTgChannel"], ["jwct", "btnWaChannel"], ["jgt", "btnWaGroup"]]) text(id, k === "disclaimer" ? String(S[k] || "").replace(/^\s*disclaimer\s*:?\s*/i, "") : S[k]);
  if ("statNum" in S) { text("snum", S.statNum); text("slbl", S.statLabel); }
  if (S.tagline && !/^Kumpulan\b/i.test(S.tagline.trim())) on("#st", e => e.setInnerContent(String(S.tagline).split("|").map(l => "<span>" + esc(l.trim()) + "</span>").join(""), { html: true }));
  if (S.searchPh) on("#q", e => { e.setAttribute("placeholder", S.searchPh); e.setAttribute("aria-label", S.searchPh); });
  if (S.stars !== undefined && S.stars !== "") on("#stars", e => e.setInnerContent(starsHtml(Number(S.stars)), { html: true }));
  for (const [id, u] of [["jtg", L.tgGroup], ["jc", L.community], ["jwc", L.waChannel], ["jg", L.group], ["jyt", L.youtube], ["jig", L.instagram], ["jfb", L.facebook], ["jtt", L.tiktok], ["jxx", L.twitter]]) if (safe(u) !== "#") on("#" + id, e => { e.setAttribute("href", u); e.removeAttribute("hidden"); });
  for (const k of ["about", "download", "install", "privacy", "faq", "reviews"]) {
    const title = P["t_" + k];
    if (title) on('.nav [data-i="' + k + '"]', e => e.setInnerContent(String(title)));
    const seg = Object.keys(INFO).find(p => INFO[p][0] === k);
    if (title && seg) on('#hm a[href="/' + seg + '"]', e => e.setInnerContent(String(title)));
  }
}

async function home(request, env, ctx) {
  const res = await homeAsset(request, env);
  let apps = [];
  try { apps = await getApps(ctx); }
  catch (e) { console.error("[home] daftar aplikasi belum tersedia:", e && e.message || e); }

  const ld = apps.length ? {
    "@context": "https://schema.org",
    "@type": "ItemList", "name": "Daftar Aplikasi", "numberOfItems": apps.length,
    "itemListElement": apps.map((a, i) => ({ "@type": "ListItem", "position": i + 1, "url": `${SITE}/${a.slug}`, "name": a.name }))
  } : null;

  let rw = new HTMLRewriter()
    .on("head", { element(e) {
      if (ld) e.append(`<script type="application/ld+json">${json(ld)}</script>`, { html: true });
    }});
  const sd = await getSiteCached(ctx).catch(() => null);
  if (sd) applyAdmin(rw, sd);
  /* PageSpeed sebelumnya mengidentifikasi ikon HX45 sebagai kandidat LCP.
     Pertahankan kartu kedua jika memiliki gambar; jika tidak, pilih gambar pertama
     hanya dari enam kartu awal (bukan gambar jauh di bawah fold). Verifikasi ulang
     identitas LCP melalui trace setelah deployment karena kandidat dapat berubah. */
  const lead = apps[1] && apps[1].img
    ? 1
    : apps.slice(0, 6).findIndex(a => a.img);
  if (apps.length) rw = rw.on("#grid", { element(e) {
    e.setInnerContent(apps.slice(0, 15).map((a, i) => card(a, i, sd && sd.site && sd.site.btnCard, i === lead && !!a.img)).join(""), { html: true });
  }});
  if (apps.length > 15) rw = rw.on("#semua", { element(e) { e.removeAttribute("hidden"); } });
  return finish(rw.transform(res));
}

/* ---------- SEO per aplikasi ----------
   seoTitle / seoDesc dari Admin diutamakan. Fallback hanya untuk field yang kosong. */
const seoName = a => String(a.name || "").trim();
const autoTitle = a => `${seoName(a)} – Platform Digital Modern dengan Akses Cepat & Aman`;
/* Templat lama yang dulu diisi otomatis oleh Admin (field readonly): dianggap kosong, bukan SEO khusus. */
const oldAutoDesc = a => `${seoName(a)} adalah sebuah platform digital yang dirancang untuk memberikan pengalaman penggunaan yang sederhana, cepat, dan nyaman di berbagai perangkat.`;
/* Fallback deskripsi: paragraf pembuka milik aplikasi itu sendiri, maksimal sekitar 160 karakter. */
const autoDesc = a => {
  let t = String(a.about || a.desc || "").split("\n").map(l => l.replace(EM, "").replace(/\s+/g, " ").trim())
    .find(l => l.length >= 40 && !/^([*\-•]|#)/.test(l));
  if (!t) return oldAutoDesc(a);
  if (!t.toLowerCase().includes(seoName(a).toLowerCase())) t = `${seoName(a)}: ${t}`;
  return t.length <= 160 ? t : t.slice(0, 158).replace(/\s+\S*$/, "").replace(/[,;:.]+$/, "") + "…";
};

function appSeo(a) {
  const url = `${SITE}/${a.slug}`;
  const title = String(a.seoTitle || "").trim() || autoTitle(a);
  const saved = String(a.seoDesc || "").trim();
  const d = saved && saved !== oldAutoDesc(a) ? saved : autoDesc(a);
  const image = iconUrl(a);
  const ld = {
    "@context": "https://schema.org",
    "@graph": [
      { "@type": "WebPage", "@id": url + "#webpage", "url": url, "name": title, "description": d, "inLanguage": "id-ID",
        "isPartOf": { "@id": SITE + "/#website" }, "breadcrumb": { "@id": url + "#breadcrumb" }, "primaryImageOfPage": image, "thumbnailUrl": image },
      { "@type": "SoftwareApplication", "name": a.name, "description": d, "url": url, "image": image,
        "applicationCategory": /game/i.test(a.cat || "") ? "GameApplication" : "MobileApplication",
        "operatingSystem": osLabel(a) || "Android",
        ...(a.version ? { "softwareVersion": a.version } : {}), ...(a.size ? { "fileSize": a.size } : {}),
        ...(validDate(a.updated) ? { "dateModified": a.updated } : {}), "inLanguage": "id-ID" },
      { "@type": "BreadcrumbList", "@id": url + "#breadcrumb", "itemListElement": [
        { "@type": "ListItem", "position": 1, "name": "Agen Aplikasi", "item": SITE + "/" },
        { "@type": "ListItem", "position": 2, "name": a.name, "item": url } ] }
    ]
  };
  return { url, title, d, image, ld };
}

/* ---------- Halaman mandiri /slug ----------
   HTML lengkap dibuat langsung oleh Worker: tanpa popup dan tanpa index.html.
   Beranda tidak disentuh sama sekali. */
const PAGE_CSS = `.wrap{overflow-wrap:anywhere;line-height:1.65}.wrap h3{border-left:3px solid #e6b422;padding-left:10px}
#i-download ul{list-style:none;padding:0;margin:12px 0;counter-reset:s;display:grid;gap:8px}#i-download li{counter-increment:s;display:flex;align-items:center;gap:10px;margin:0;padding:8px 12px 8px 8px;border:1px solid #2e2711;border-radius:999px;background:#141005;color:#f4f1e8;font-size:clamp(12px,3.5vw,15px);line-height:1.3}#i-download li::before{content:counter(s);flex:none;width:26px;height:26px;border-radius:50%;display:grid;place-items:center;background:#e6b422;color:#0a0a0a;font-weight:900;font-size:12px}
.icw{display:flex;flex-direction:column;align-items:center;gap:4px;flex:none}
.hot{display:inline-flex;align-items:center;height:16px;padding:0 6px;background:#d11f1f;color:#fff;font-size:9px;font-weight:900;line-height:1;letter-spacing:.06em;border-radius:999px}
*{box-sizing:border-box}body{margin:0;background:#050505;color:#f4f1e8;font:400 16px/1.6 Roboto,system-ui,-apple-system,"Segoe UI",sans-serif}a{color:inherit;text-decoration:none}
.top{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 16px;border-bottom:1px solid #2a2412;position:sticky;top:0;background:#050505;z-index:5}
.brand{display:flex;align-items:center;gap:10px;font-weight:900;letter-spacing:.5px;color:#e6b422}.brand img{width:32px;height:32px;border-radius:8px}
.back{font-size:13px;font-weight:700;border:1px solid #e6b422;color:#e6b422;padding:7px 12px;border-radius:999px;white-space:nowrap}
.wrap{max-width:720px;margin:0 auto;padding:16px}
.kb{display:inline-flex;align-items:center;gap:8px;margin:4px 0 14px;padding:9px 20px 9px 14px;border-radius:999px;background:transparent;border:1px solid #e6b422;color:#e6b422;font-weight:900;font-size:.8rem;letter-spacing:.06em;text-transform:uppercase}.kb svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:2.4;stroke-linecap:round;stroke-linejoin:round}
.hero{display:flex;gap:16px;align-items:center}.hero>div{min-width:0}.nm{display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;margin-bottom:6px}.nm h1{margin:0;min-width:0;overflow-wrap:anywhere}.nm .hot{margin:0}
.ico{width:96px;height:96px;flex:none;border-radius:20%;background:#111;display:flex;align-items:center;justify-content:center;font-size:44px;overflow:hidden}.ico img{width:100%;height:100%;object-fit:cover}
h1{font-size:1.5rem;line-height:1.25;margin:0 0 6px;font-weight:900;letter-spacing:.02em;text-transform:uppercase;color:#fff;overflow-wrap:anywhere}
.cat{display:inline-flex;align-items:center;gap:6px;color:#e6b422;font-size:13px;font-weight:700}.cat svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.dl{display:block;text-align:center;margin:20px 0;padding:14px;border-radius:12px;background:#e6b422;color:#050505;font-weight:900;letter-spacing:1px;text-transform:uppercase}
.specs{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.sb{background:#111;border:1px solid #2a2412;border-radius:12px;padding:12px}.sb span{display:block;font-size:12px;color:#9b9686}.sb b{font-size:15px}
h2{font-size:.95rem;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:#f4f1e8;margin:26px 0 10px}
.about{background:#0c0c0c;border:1px solid #2a2412;border-radius:14px;padding:16px;overflow-wrap:anywhere}.about h3.ft{color:#f4f1e8;font-size:.95rem;font-weight:800;letter-spacing:.08em;text-transform:uppercase;margin:16px 0 8px}.about ul{margin:6px 0;padding-left:20px}.sp{height:10px}
.about.ap{padding:18px 16px;font-size:14px;line-height:1.75;color:#c9c5b8}.about.ap .sp{height:12px}.about.ap h3.ft{font-size:.82rem;margin:20px 0 10px}.about.ap ul{margin:8px 0;padding-left:18px}.about.ap li{margin-bottom:6px}
.more{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}
.rc{background:#111;border:1px solid #2a2412;border-radius:12px;padding:10px 6px;text-align:center}.ri{display:flex;width:56px;height:56px;margin:0 auto 6px;border-radius:20%;overflow:hidden;align-items:center;justify-content:center;font-size:28px;background:#181818}.ri img{width:100%;height:100%;object-fit:cover}
.rn{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;font-size:12px;font-weight:700;line-height:1.3;overflow-wrap:anywhere}
.foot{margin:20px 0 8px;text-align:center;font-size:13px;color:#9b9686}.foot a{display:block;padding:7px 0;color:#e6b422}
.join{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.jb{flex:1;text-align:center;padding:12px;border-radius:12px;background:#e6b422;color:#050505;font-weight:900;font-size:.88rem;letter-spacing:.05em;text-transform:uppercase;display:inline-flex;align-items:center;justify-content:center;gap:8px}.jb svg{width:20px;height:20px;flex:none}.jb.alt{background:transparent;border:1px solid #e6b422;color:#e6b422}
.box{background:#111;border:1px solid #2a2412;border-radius:16px;padding:18px;margin:20px 0}.box h2{margin:0 0 8px;font-size:.95rem;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:#f4f1e8}.box p{margin:0 0 12px;color:#a7a79f;font-size:.9rem}.stars{display:flex;gap:4px;margin-bottom:10px}.stars svg{width:26px;height:26px;fill:#e6b422;stroke:#e6b422;stroke-width:1.5;stroke-linejoin:round}.stats{margin:16px 0 0}.stats div{background:#1a1607;border-radius:12px;padding:10px;text-align:center}.stats b{display:block;font-size:1.3rem;color:#e6b422}.stats small{color:#a7a79f;font-size:.75rem}`;

/* Kotak ulasan komunitas: sama dengan bagian "Ulasan" di beranda, isinya dari pengaturan admin (settings/site). */
const STAR_PATH = "M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01z";
const starsHtml = n => {
  n = Math.max(0, Math.min(5, Math.round((n || 0) * 2) / 2));
  let h = "";
  for (let i = 1; i <= 5; i++) {
    const f = n >= i ? "#e6b422" : n >= i - 0.5 ? "url(#hs)" : "none";
    h += '<svg viewBox="0 0 24 24">' + (n === i - 0.5 ? '<defs><linearGradient id="hs"><stop offset="50%" stop-color="#e6b422"/><stop offset="50%" stop-color="#e6b422" stop-opacity="0"/></linearGradient></defs>' : "") + '<path fill="' + f + '" d="' + STAR_PATH + '"/></svg>';
  }
  return h;
};
const DEFAULT_REVIEW = "Melalui Agen Aplikasi, pengunjung dapat mengenal beragam APK terbaru dan game Android sebelum mengunduhnya. Setiap ulasan menyajikan informasi mengenai fitur utama, versi, ukuran berkas, dan kompatibilitas perangkat secara ringkas berdasarkan riset, peninjauan berkala, serta masukan dan pengalaman pengguna komunitas resmi.";
function reviewBox(S) {
  const n = S.stars !== undefined && S.stars !== null && S.stars !== "" ? Number(S.stars) : 4.5;
  const hasStat = "statNum" in S;
  const num = hasStat ? S.statNum : "37.252";
  const stat = num ? `<div class="stats"><div><b>${esc(num)}</b><small>${esc(S.statLabel || "Member Komunitas")}</small></div></div>` : "";
  return `<section class="box"><h2>${esc(S.secReviews || "Ulasan")}</h2><div class="stars" role="img" aria-label="Peringkat ${esc(n)} dari 5">${starsHtml(n)}</div><p>${esc(S.reviewsText || DEFAULT_REVIEW)}</p>${stat}</section>`;
}

function standalonePage(apps, a, sd) {
  const { url, title, d, image, ld } = appSeo(a);
  const specs = [["Diperbarui", fmtDate(a.updated)], ["Versi", a.version || "\u2014"], ["Minimum", osLabel(a) || "\u2014"], ["Ukuran", a.size || "\u2014"]]
    .map(([k, v]) => `<div class="sb"><span>${k}</span><b>${esc(v)}</b></div>`).join("");

  /* Aplikasi lain: mulai dari aplikasi setelah yang ini (supaya tautan internal tersebar ke semua aplikasi), kategori sama didahulukan */
  const i = apps.indexOf(a);
  const rot = apps.slice(i + 1).concat(apps.slice(0, i));
  const rel = rot.filter(x => a.cat && x.cat === a.cat).concat(rot.filter(x => !a.cat || x.cat !== a.cat)).slice(0, 12)
    .map(x => `<a class="rc" href="/${esc(x.slug)}"><span class="ri">${iconHtml(x)}</span><span class="rn">${esc(x.name)}</span></a>`).join("");

  const L = (sd && sd.links) || {}, S = (sd && sd.site) || {};
  const IC_WA = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="#25D366"/><path transform="translate(4.8 4.8) scale(.6)" d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/><path transform="translate(7.8 7.8) scale(.35)" fill="#fff" d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/></svg>';
  const IC_TG = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="#229ED9"/><g transform="translate(4.8 4.9) scale(.6)"><path d="M22 2 2 9l9 4 4 9z" fill="#fff"/><path d="M22 2 11 13" fill="none" stroke="#229ED9" stroke-width="1.6" stroke-linecap="round"/></g></svg>';
  const jb = (u, t, alt, ico) => safe(u) !== "#" ? `<a class="jb${alt ? " alt" : ""}" href="${esc(safe(u))}" target="_blank" rel="noopener noreferrer">${ico}<span>${esc(t)}</span></a>` : "";
  const comm = jb(L.tgGroup, S.btnTgGroup || "Grup Telegram", false, IC_TG) + jb(L.community, S.btnTgChannel || "Saluran Telegram", false, IC_TG) + jb(L.waChannel, S.btnWaChannel || "Saluran WhatsApp", true, IC_WA) + jb(L.group, S.btnWaGroup || "Grup WhatsApp", true, IC_WA);
  const html = `<!DOCTYPE html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(d)}">
<link rel="canonical" href="${esc(url)}">
<meta name="robots" content="index,follow,max-image-preview:large">
<meta name="theme-color" content="#050505">
${SITE_ICONS}
<meta property="og:type" content="website"><meta property="og:site_name" content="${esc(HOME_TITLE)}"><meta property="og:locale" content="id_ID">
<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(d)}"><meta property="og:url" content="${esc(url)}">
<meta property="og:image" content="${esc(image)}"><meta property="og:image:alt" content="${esc("Ikon " + a.name)}">${a.img ? "" : '<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">'}
<meta name="twitter:card" content="${a.img ? "summary" : "summary_large_image"}"><meta name="twitter:title" content="${esc(title)}"><meta name="twitter:description" content="${esc(d)}"><meta name="twitter:image" content="${esc(image)}">


<style>${PAGE_CSS}</style>
<script type="application/ld+json">${json(ld)}</script>
</head><body>
<header class="top"><a class="brand" href="/"><img src="/logo.webp" alt="Logo ${esc(HOME_TITLE)}" width="32" height="32">${esc(S.siteName || HOME_TITLE)}</a><a class="back" href="/semua-aplikasi">Semua Aplikasi</a></header>
<main class="wrap">
<a class="kb" href="/"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12H5M12 19l-7-7 7-7"/></svg>Kembali</a>
<section class="hero"><div class="icw">${hot(a)}<div class="ico">${iconNow(a).replace('width="72" height="72"', 'width="96" height="96"')}</div></div><div><div class="nm"><h1>${esc(a.name)}</h1></div>${a.cat ? `<span class="cat">${GP}${esc(a.cat)}</span>` : ""}</div></section>
<a class="dl" href="${esc(safe(a.url))}" data-id="${esc(a.id)}" target="_blank" rel="noopener nofollow">Unduh Sekarang</a>
<section class="specs" aria-label="Informasi aplikasi">${specs}</section>
${a.about ? `<section><h2>Tentang ${esc(a.name)}</h2><div class="about ap">${fa(a.about)}</div></section>` : ""}
${rel ? `<section><h2>Aplikasi Lainnya</h2><div class="more">${rel}</div></section>` : ""}
${comm ? `<section><h2>Bergabung dengan Komunitas</h2><div class="join">${comm}</div></section>` : ""}
${reviewBox(S)}
<p class="foot">${esc(S.copyright || "\u00a9 2026 Agen Aplikasi. Hak cipta dilindungi.")}</p>
</main>
<script>
document.querySelector(".kb").addEventListener("click",function(e){try{var r=new URL(document.referrer);if(history.length>1&&r.origin===location.origin&&r.pathname==="/"){e.preventDefault();history.back()}}catch(x){}});
</script>
</body></html>`;
  return htmlResp(html);
}

/* Halaman informasi yang bisa dirayapi. Isi diambil dari index.html, atau dari teks Admin bila diisi. */
const INFO = {"semua-aplikasi": ["", "Semua Aplikasi"], "tentang": ["about", "Tentang Agen Aplikasi"], "panduan-unduh": ["download", "Panduan Unduh"], "panduan-instal": ["install", "Panduan Instal"], "kebijakan-privasi": ["privacy", "Kebijakan Privasi"], "faq": ["faq", "Pertanyaan Umum (FAQ)"], "ulasan": ["reviews", "Ulasan Pengguna"]};

/* Deskripsi unik tiap halaman informasi. */
const INFO_DESC = {
  about: "Tentang Agen Aplikasi: koleksi APK aplikasi dan game Android, informasi APK, serta ulasan pengguna dari komunitas.",
  download: "Panduan unduh di Agen Aplikasi: langkah memilih aplikasi, memeriksa versi dan fitur, hingga menyelesaikan unduhan.",
  install: "Panduan instal APK di Android: cara memasang berkas, mengatur izin pemasangan, dan memeriksa persyaratan perangkat.",
  privacy: "Kebijakan privasi Agen Aplikasi: bagaimana kami menjaga privasi pengunjung, serta pengaturan cache dan browser.",
  faq: "Jawaban atas pertanyaan umum tentang Agen Aplikasi, unduhan, pemasangan, pembaruan, dan kendala website.",
  reviews: "Ulasan dan pengalaman pengguna dari komunitas Agen Aplikasi, dilengkapi informasi APK sebagai bahan pertimbangan."
};

/* Isi bawaan (dipakai bila Admin belum mengisi teks halaman). Dipindahkan dari index.html. */
const DEFAULT_BODY = {
  "about": "<p>Agen Aplikasi adalah platform koleksi APK aplikasi dan game Android terbaru. Kami menyajikan informasi APK serta ulasan pengguna dari komunitas sebagai referensi sebelum mengunduh.</p><h3>Yang tersedia</h3><ul><li>Koleksi aplikasi dan game terbaru</li><li>Informasi fitur dan keunggulan aplikasi</li><li>Ulasan dan pengalaman pengguna dari komunitas</li><li>Informasi versi dan ukuran berkas</li><li>Informasi kompatibilitas perangkat</li><li>Pembaruan informasi aplikasi</li><li>Akses unduhan yang praktis</li></ul><h3>Perlu diketahui</h3><p>Informasi yang tersedia di Agen Aplikasi disusun sebagai referensi dan dapat berubah mengikuti pembaruan dari masing-masing pengembang. Kami merupakan platform informasi independen yang tidak memiliki afiliasi resmi dengan pengembang atau penerbit aplikasi. Sebelum mengunduh, periksa informasi dan persyaratan pada halaman masing-masing aplikasi.</p>",
  "download": "<p>Pilih aplikasi atau game, baca informasi dan ulasannya, lalu tekan Unduh. Ikuti petunjuk di layar dan tunggu hingga unduhan selesai. Periksa nama dan sumber berkas sebelum memasangnya.</p>",
  "install": "<p>Ikuti panduan berikut untuk memasang aplikasi Android yang telah selesai diunduh. Pastikan berkas berasal dari sumber tepercaya dan perangkat memenuhi persyaratan aplikasi sebelum memulai pemasangan.</p><h3>Cara menginstal aplikasi</h3><ul><li>Buka folder Unduhan pada perangkat atau pilih berkas melalui notifikasi unduhan yang telah selesai.</li><li>Ketuk berkas aplikasi untuk memulai proses pemasangan.</li><li>Jika Android meminta izin pemasangan dari sumber ini, buka Pengaturan yang ditampilkan, lalu aktifkan opsi Izinkan dari sumber ini untuk aplikasi yang digunakan membuka berkas, seperti peramban atau pengelola file.</li><li>Kembali ke proses pemasangan, kemudian tekan Pasang dan tunggu hingga proses selesai.</li><li>Setelah pemasangan berhasil, tekan Buka untuk menjalankan aplikasi atau temukan ikon aplikasi melalui layar utama maupun daftar aplikasi.</li></ul><h3>Persiapan sebelum pemasangan</h3><ul><li>Pastikan proses unduhan telah selesai dan berkas aplikasi tersimpan dengan lengkap.</li><li>Periksa ruang penyimpanan agar perangkat memiliki kapasitas yang cukup.</li><li>Pastikan versi Android perangkat memenuhi persyaratan minimum aplikasi.</li><li>Periksa nama dan sumber berkas untuk memastikan aplikasi sesuai dengan yang ingin dipasang.</li><li>Jika aplikasi sudah memiliki versi sebelumnya, periksa kompatibilitas sebelum memperbarui atau memasang ulang. Cadangkan data penting terlebih dahulu jika diperlukan.</li></ul><h3>Pemeriksaan keamanan</h3><ul><li>Baca setiap peringatan keamanan yang muncul sebelum melanjutkan pemasangan.</li><li>Jangan memasang aplikasi apabila perangkat mendeteksi ancaman atau menyatakan berkas tidak aman.</li><li>Periksa izin akses yang diminta aplikasi dan pastikan sesuai dengan fungsi yang ditawarkan.</li><li>Hindari berkas aplikasi yang telah dimodifikasi atau berasal dari sumber yang tidak dapat diverifikasi.</li><li>Unduh dan pasang aplikasi hanya dari sumber yang dapat dipercaya.</li></ul><h3>Setelah pemasangan</h3><p>Jika sebelumnya Anda mengaktifkan izin pemasangan dari sumber tidak dikenal, buka kembali pengaturan keamanan perangkat dan nonaktifkan opsi Izinkan dari sumber ini untuk peramban atau pengelola file yang digunakan.</p><h3>Catatan</h3><p>Nama menu, tampilan pengaturan, dan langkah pemasangan dapat berbeda tergantung merek perangkat serta versi Android. Ikuti petunjuk yang muncul pada perangkat Anda. Jangan mengabaikan peringatan keamanan atau memberikan izin yang tidak diperlukan.</p>",
  "privacy": "<p>Terakhir diperbarui: Desember 2026</p><p>Agen Aplikasi menghormati privasi setiap pengunjung. Kami berkomitmen menjaga keamanan situs dan memberikan pengalaman penggunaan yang aman serta nyaman.</p><h3>Privasi Pengunjung</h3><p>Agen Aplikasi tidak menjual atau memperjualbelikan informasi pribadi pengunjung kepada pihak lain. Pengunjung juga tidak diwajibkan membuat akun atau memberikan informasi pribadi untuk mengakses layanan utama situs.</p><h3>Cache dan Pengaturan Browser</h3><p>Pengunjung dapat mengelola atau menghapus cache dan data situs melalui pengaturan browser maupun perangkat masing-masing. Tindakan tersebut dapat membantu memperbarui tampilan situs dan mengatasi kendala pemuatan halaman.</p><h3>Keamanan Situs</h3><p>Agen Aplikasi menerapkan upaya pengamanan untuk menjaga stabilitas dan keamanan layanan. Kami tidak pernah meminta kata sandi, kode verifikasi, informasi perbankan, atau data pribadi sensitif melalui pesan pribadi. Pengunjung diimbau untuk berhati-hati terhadap tautan mencurigakan dan pihak yang mengatasnamakan Agen Aplikasi.</p><h3>Layanan Pihak Ketiga</h3><p>Situs dapat menyediakan tautan menuju aplikasi atau layanan pihak ketiga. Setiap layanan memiliki kebijakan privasi dan ketentuan penggunaan masing-masing. Pengunjung disarankan memahami ketentuan tersebut sebelum mengakses atau menggunakan layanan terkait.</p><h3>Perlindungan Anak</h3><p>Penggunaan aplikasi dan game harus disesuaikan dengan batas usia serta ketentuan masing-masing pengembang. Orang tua atau wali disarankan mendampingi anak saat mengakses layanan digital.</p><h3>Perubahan Kebijakan</h3><p>Agen Aplikasi dapat memperbarui kebijakan ini apabila diperlukan. Setiap perubahan akan ditampilkan pada halaman ini. Disarankan pengunjung untuk mengecek secara berkala.</p>",
  "faq": "<p>Temukan jawaban mengenai Agen Aplikasi, koleksi aplikasi, game terbaru, informasi aplikasi, cara download, pemasangan, pembaruan, dan kendala penggunaan website.</p><details><summary>Apa itu Agen Aplikasi?</summary><p>Platform koleksi APK aplikasi dan game Android, dilengkapi informasi APK dan ulasan pengguna dari komunitas.</p></details><details><summary>Apa saja aplikasi dan game yang tersedia?</summary><p>Agen Aplikasi menyediakan berbagai koleksi aplikasi dan game Android dari beragam kategori, termasuk permainan kartu, game fantasi, simulasi, petualangan, strategi, permainan klasik, dan hiburan interaktif. Setiap aplikasi dilengkapi informasi pendukung untuk membantu pengunjung menemukan pilihan yang sesuai dengan kebutuhan perangkat.</p></details><details><summary>Bagaimana cara mencari aplikasi di Agen Aplikasi?</summary><p>Gunakan kolom pencarian pada halaman utama untuk menemukan aplikasi atau game berdasarkan nama. Pengunjung juga dapat menjelajahi katalog aplikasi, melihat koleksi terbaru, dan membuka halaman informasi untuk mengetahui deskripsi, fitur, versi, ukuran berkas, serta tautan download.</p></details><details><summary>Informasi apa saja yang tersedia pada halaman aplikasi?</summary><p>Setiap halaman aplikasi menyajikan informasi yang dapat mencakup:</p><ul><li>Nama dan deskripsi aplikasi.</li><li>Fitur dan keunggulan aplikasi.</li><li>Versi aplikasi terbaru yang tercantum.</li><li>Ukuran berkas unduhan.</li><li>Persyaratan minimum Android.</li><li>Informasi kompatibilitas perangkat.</li><li>Tautan download aplikasi apabila tersedia.</li></ul></details><details><summary>Bagaimana cara mengunduh aplikasi Android?</summary><p>Pilih aplikasi atau game yang diinginkan melalui katalog Agen Aplikasi. Buka halaman informasinya, periksa deskripsi, fitur, versi, dan ukuran berkas, kemudian tekan tombol Unduh jika tautan tersedia. Tunggu hingga proses download selesai sebelum melanjutkan ke pemasangan aplikasi.</p></details><details><summary>Bagaimana cara memasang aplikasi yang sudah diunduh?</summary><p>Buka berkas aplikasi melalui folder Unduhan atau notifikasi download pada perangkat Android. Ketuk berkas tersebut, lalu ikuti petunjuk pemasangan yang ditampilkan. Jika perangkat meminta izin pemasangan dari sumber ini, periksa sumber berkas terlebih dahulu sebelum memberikan izin. Setelah instalasi selesai, aplikasi dapat dibuka melalui tombol Buka atau ikon aplikasi pada perangkat.</p></details><details><summary>Mengapa Android meminta izin pemasangan dari sumber tidak dikenal?</summary><p>Android menerapkan pembatasan keamanan terhadap pemasangan aplikasi dari luar toko aplikasi resmi. Jika berkas APK diunduh melalui browser atau pengelola file, perangkat mungkin meminta izin pemasangan dari sumber tersebut. Aktifkan izin hanya apabila sumber berkas dapat dipercaya dan nonaktifkan kembali setelah proses pemasangan selesai.</p></details><details><summary>Mengapa aplikasi gagal diunduh atau dipasang?</summary><p>Kendala download dan instalasi aplikasi Android dapat disebabkan oleh koneksi internet yang tidak stabil, berkas unduhan tidak lengkap, ruang penyimpanan yang terbatas, versi Android yang tidak kompatibel, atau kerusakan berkas APK. Periksa kembali ukuran berkas, persyaratan perangkat, dan koneksi internet sebelum mencoba mengunduh atau memasang ulang aplikasi.</p></details><details><summary>Bagaimana mengetahui aplikasi kompatibel dengan perangkat?</summary><p>Periksa informasi minimum Android, versi aplikasi, dan persyaratan perangkat pada halaman detail aplikasi. Pastikan sistem operasi Android yang digunakan memenuhi persyaratan tersebut dan perangkat memiliki ruang penyimpanan yang cukup sebelum melakukan download dan instalasi.</p></details><details><summary>Apakah aplikasi dan game selalu menggunakan versi terbaru?</summary><p>Informasi versi dan pembaruan aplikasi disajikan berdasarkan data yang tersedia pada saat peninjauan. Ketersediaan versi terbaru dapat berubah mengikuti pembaruan dari pengembang. Periksa kembali informasi versi pada halaman aplikasi sebelum mengunduh berkas.</p></details><details><summary>Bagaimana jika tautan download tidak dapat dibuka?</summary><p>Periksa koneksi internet dan pastikan browser dapat mengakses halaman tujuan. Coba muat ulang halaman atau gunakan browser lain. Jika kendala masih terjadi, sampaikan informasi masalah melalui komunitas Agen Aplikasi.</p></details><details><summary>Mengapa daftar aplikasi tidak muncul di halaman utama?</summary><p>Katalog aplikasi yang tidak muncul dapat disebabkan oleh koneksi internet, gangguan pemuatan halaman, cache browser, atau kendala sementara pada layanan yang digunakan. Coba muat ulang halaman, bersihkan cache browser, kemudian akses kembali Agen Aplikasi menggunakan jaringan internet yang stabil.</p></details><details><summary>Bagaimana cara memperbarui informasi aplikasi?</summary><p>Informasi aplikasi dapat berubah mengikuti pembaruan dari pengembang. Pengunjung disarankan memeriksa halaman detail aplikasi secara berkala untuk mengetahui perubahan versi, ukuran berkas, fitur, dan persyaratan perangkat sebelum mengunduh kembali.</p></details><details><summary>Apakah aplikasi dapat digunakan pada semua perangkat Android?</summary><p>Tidak semua aplikasi memiliki persyaratan perangkat yang sama. Kompatibilitas bergantung pada versi Android, spesifikasi perangkat, kapasitas penyimpanan, dan ketentuan dari pengembang. Periksa persyaratan minimum sebelum mengunduh dan memasang aplikasi.</p></details><details><summary>Bagaimana cara menghubungi tim Agen Aplikasi?</summary><p>Pengunjung dapat bergabung melalui komunitas Agen Aplikasi untuk menyampaikan pertanyaan, memberikan masukan, melaporkan kendala download atau instalasi, serta berbagi pengalaman penggunaan aplikasi dan game bersama anggota lainnya.</p></details><details><summary>Apakah Agen Aplikasi berafiliasi dengan pengembang aplikasi?</summary><p>Agen Aplikasi merupakan platform informasi independen yang tidak memiliki hubungan kemitraan atau afiliasi resmi dengan pengembang maupun penerbit aplikasi yang dibahas. Informasi dan ulasan disediakan sebagai referensi bagi pengunjung sebelum mengunduh dan menggunakan aplikasi.</p></details>",
  "reviews": "<p>Agen Aplikasi menghimpun ulasan dan pengalaman pengguna dari komunitas sebagai bahan pertimbangan sebelum mengunduh. Informasi APK seperti fitur, versi, ukuran berkas, dan kompatibilitas kami sajikan sebagai pelengkap.</p><h3>Cara membaca ulasan</h3><ul><li>Kenali fungsi, deskripsi, dan fitur utama aplikasi.</li><li>Periksa versi serta ukuran berkas sebelum mengunduh.</li><li>Pastikan perangkat memenuhi persyaratan minimum Android.</li><li>Perhatikan informasi pembaruan dan sumber unduhan.</li><li>Gunakan ulasan sebagai bahan pertimbangan sebelum memasang aplikasi.</li></ul><p>Pengalaman tiap pengguna bisa berbeda, tergantung perangkat dan versi aplikasi.</p>"
};

/* Bagian panjang dibuat buka-tutup di server (tanpa JavaScript). */
const accordion = h => h.split("<h3>").map((s, i) => { if (!i) return s; const j = s.indexOf("</h3>"); return `<details class="sec"${i === 1 ? " open" : ""}><summary>${s.slice(0, j)}</summary><div>${s.slice(j + 5)}</div></details>`; }).join("");
const INFO_CSS = `.about details{background:#111;border:1px solid #2a2412;border-radius:10px;margin-bottom:8px;padding:10px}.about summary{cursor:pointer;font-weight:700}.about a{color:#e6b422}`;
async function infoPage(path, request, env, ctx) {
  const [key, name] = INFO[path];
  const url = `${SITE}/${path}`;
  let title = name, body = "", heading = "";
  const sd = await getSiteCached(ctx).catch(() => null), P = (sd && sd.pages) || {}, S = (sd && sd.site) || {};
  if (key) {
    title = P["t_" + key] || name;
    if (key === "reviews" && title === "Ulasan") title = name;
    const hm = String(P["b_" + key] || "").trim().match(/^#[ \t]+([^\n]+)/);
    heading = hm ? hm[1].trim() : P["t_" + key] || (key === "reviews" ? name : PAGE_NAMES[key]);
    if ((P["b_" + key] || "").trim()) body = fmt(P["b_" + key].trim().replace(/^#[ \t]+[^\n]+\n?/, ""), key === "faq");
    else body = DEFAULT_BODY[key] || "";
    if (key === "install" || key === "privacy") body = accordion(body);
    if (!body.trim()) return notFound();
  } else {
    body = "<ul>" + (await getApps(ctx)).map(a => `<li><a href="/${esc(a.slug)}">${esc(a.name)}</a></li>`).join("") + "</ul>";
  }
  if (key === "download") body = `<div id="i-download">${body}</div>`;
  const t = title + (/agen aplikasi/i.test(title) ? "" : " | " + HOME_TITLE);
  const d = key ? INFO_DESC[key] : "Daftar lengkap aplikasi dan game di Agen Aplikasi, diurutkan dari yang terbaru.";
  const ld = { "@context": "https://schema.org", "@type": "BreadcrumbList", "itemListElement": [
    { "@type": "ListItem", "position": 1, "name": HOME_TITLE, "item": SITE + "/" }, { "@type": "ListItem", "position": 2, "name": title, "item": url }] };
  const nav = Object.entries(INFO).map(([p, v]) => `<a href="/${p}">${esc(P["t_" + v[0]] || (v[0] === "reviews" ? v[1] : PAGE_NAMES[v[0]]) || v[1])}</a>`).join("");
  return htmlResp(`<!DOCTYPE html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(t)}</title><meta name="description" content="${esc(d)}"><link rel="canonical" href="${url}"><meta name="robots" content="index,follow">${SITE_ICONS}<meta property="og:type" content="website"><meta property="og:site_name" content="${HOME_TITLE}"><meta property="og:locale" content="id_ID"><meta property="og:title" content="${esc(t)}"><meta property="og:description" content="${esc(d)}"><meta property="og:url" content="${url}"><meta property="og:image" content="${SITE}/og-image.jpg"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${esc(t)}"><meta name="twitter:description" content="${esc(d)}"><meta name="twitter:image" content="${SITE}/og-image.jpg"><style>${PAGE_CSS}${INFO_CSS}</style><script type="application/ld+json">${json(ld)}</script></head><body><header class="top"><a class="brand" href="/"><img src="/logo.webp" alt="Logo ${HOME_TITLE}" width="32" height="32">${esc(S.siteName || HOME_TITLE)}</a></header><main class="wrap"><a class="kb" href="/" onclick="if(history.length>1&&document.referrer.indexOf(location.origin+'/')===0){event.preventDefault();history.back()}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12H5M12 19l-7-7 7-7"/></svg>Kembali</a><h1>${esc(heading || title)}</h1><div class="about">${body}</div><p class="foot">${nav}</p></main></body></html>`);
}

function notFound(status = 404) {
  return htmlResp(`<!DOCTYPE html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Halaman tidak ditemukan – Agen Aplikasi</title>${SITE_ICONS}</head><body style="background:#050505;color:#f4f1e8;font-family:system-ui;padding:40px 16px;text-align:center"><h1>Halaman tidak ditemukan</h1><p><a href="/" style="color:#e6b422">Kembali ke Agen Aplikasi</a></p></body></html>`, status);
}

const redirect = to => new Response(null, { status: 301, headers: { "Location": to, "Cache-Control": "public, max-age=300" } });
const xml = (body, cc = "public, max-age=5, must-revalidate") => new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<?xml-stylesheet type="text/css" href="/sitemap"?>\n${body}\n`, { headers: { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": cc } });

/* Konversi nilai Firestore REST ke objek JavaScript. */
function fromValue(v) {
  if (!v) return null;
  if (v.timestampValue !== undefined) return v.timestampValue;
  if (v.stringValue !== undefined) return v.stringValue;
  if (v.integerValue !== undefined) return Number(v.integerValue);
  if (v.doubleValue !== undefined) return Number(v.doubleValue);
  if (v.booleanValue !== undefined) return v.booleanValue;
  if (v.nullValue !== undefined) return null;
  if (v.arrayValue) return (v.arrayValue.values || []).map(fromValue);
  if (v.mapValue) return fromFields(v.mapValue.fields || {});
  return null;
}
function fromFields(fields) {
  const out = {};
  for (const [k, v] of Object.entries(fields || {})) out[k] = fromValue(v);
  return out;
}
async function getDocument(path) {
  const r = await fetch(`${FS}/${path}`, { signal: AbortSignal.timeout(8000) });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error("firestore read " + r.status);
  return fromFields((await r.json()).fields || {});
}
async function loadGone() {
  const data = await getDocument("settings/slugHistory");
  return Array.isArray(data && data.goneSlugs) ? data.goneSlugs.map(x => slugify(x)) : [];
}
const getRetiredSlugs = async ctx => new Set(await stored(ctx, "gone", loadGone, 60));
async function retiredSlugResponse(ctx, requested) {
  const gone = await getRetiredSlugs(ctx);
  return gone.has(requested) ? notFound(410) : notFound(404);
}

async function getSiteData() {
  const [site, links, pages] = await Promise.all([
    getDocument("settings/site"), getDocument("settings/links"), getDocument("settings/pages")
  ]);
  return { site: site || {}, links: links || {}, pages: pages || {} };
}
/* Pengaturan situs di-cache sebentar agar setiap pengunjung tidak memicu 3 pembacaan Firestore. */
const siteMemo = new WeakMap(); /* satu pembacaan cache per request */
function getSiteCached(ctx) {
  if (!siteMemo.has(ctx)) siteMemo.set(ctx, readSite(ctx));
  return siteMemo.get(ctx);
}
const readSite = ctx => stored(ctx, "site", getSiteData, SITE_TTL);

/* Salin data terbaru Firestore ke KV. Bila gagal, salinan lama tetap utuh. */
async function syncKv() {
  if (!KV) return;
  const [site, apps, gone] = await Promise.all([getSiteData(), loadApps(), loadGone()]);
  await Promise.all([kvPut("site", site), kvPut("apps", apps), kvPut("gone", gone)]);
}

/* Invalidasi cache: hanya untuk admin. Token login Firebase diteruskan ke Firestore REST; aturan Firestore
   hanya mengizinkan admin menulis settings/site, jadi pemanggil non-admin ditolak di sini sebelum cache disentuh.
   Catatan: Cache API bersifat per lokasi data center, jadi yang dihapus hanya cache lokasi yang melayani permintaan ini.
   Lokasi lain ikut menyegarkan dalam SITE_TTL detik karena nomor versi cache ikut berubah. */
async function purge(request) {
  const h = { "Content-Type": "application/json", "Cache-Control": "no-store" };
  const m = (request.headers.get("Authorization") || "").match(/^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/);
  const origin = request.headers.get("Origin");
  if (!m || (origin && origin !== SITE)) return new Response(JSON.stringify({ ok: false, error: "unauthorized" }), { status: 401, headers: h });
  const r = await fetch(`${FS}/settings/site?updateMask.fieldPaths=cachePurgedAt`, {
    method: "PATCH",
    signal: AbortSignal.timeout(8000),
    headers: { "Authorization": "Bearer " + m[1], "Content-Type": "application/json" },
    body: JSON.stringify({ fields: { cachePurgedAt: { integerValue: String(Date.now()) } } })
  });
  if (!r.ok) return new Response(JSON.stringify({ ok: false, error: "forbidden" }), { status: 403, headers: h });
  try { await syncKv(); }
  catch (e) {
    console.error("[kv] sinkron gagal:", e && e.message || e);
    return new Response(JSON.stringify({ ok: false, error: "sync" }), { status: 503, headers: h });
  }
  await Promise.all(["site", "apps", "gone"].map(n => caches.default.delete(new Request(localKey(n)))));
  return new Response(JSON.stringify({ ok: true }), { headers: h });
}

async function iconResp(id, ctx, v) {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return new Response("Not found", { status: 404 });
  const cache = caches.default;
  const keyOf = x => new Request("https://cache.local/icon-v2/" + id + "/" + x);
  let key = keyOf(v);
  /* Status aplikasi harus diverifikasi sebelum cache ikon dibaca. Cache lama
     tidak boleh membuat ikon aplikasi nonaktif tetap tersedia. */
  let list;
  try { list = await getApps(ctx); }
  catch (e) { return new Response("Sementara tidak tersedia", { status: 503, headers: { "Retry-After": "60", "Cache-Control": "no-store" } }); }
  const a = list.find(x => x.id === id);
  if (!a) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  if (v !== a.iv) { v = ""; key = keyOf(v); }
  const hit = await cache.match(key);
  if (hit) return hit;
  const kvKey = KV && a.iv ? "icon:" + id + ":" + a.iv : "";
  let data = kvKey ? await KV.get(kvKey).catch(() => null) : null;
  const fromKv = !!data;
  if (!data) {
    const r = await fetch(`${API}/${id}?mask.fieldPaths=icon`, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) return new Response("Sementara tidak tersedia", { status: r.status === 404 ? 404 : 503, headers: { "Cache-Control": "no-store" } });
    data = String((await r.json()).fields?.icon?.stringValue || "");
  }
  const m = data.match(/^data:(image\/(?:png|jpeg|jpg|webp|gif|avif));base64,([A-Za-z0-9+/=]+)$/i);
  if (!m) return new Response("Not found", { status: 404 });
  /* Hanya kirim data yang benar-benar gambar (periksa tanda awal berkas). */
  let bin = "";
  try { bin = atob(m[2]); } catch (e) {}
  const sig = { png: /^\x89PNG/, jpeg: /^\xFF\xD8\xFF/, jpg: /^\xFF\xD8\xFF/, webp: /^RIFF[\s\S]{4}WEBP/, gif: /^GIF8/, avif: /^[\s\S]{4}ftypavi[fs]/ }[m[1].slice(6).toLowerCase()];
  if (!sig.test(bin)) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const res = new Response(bytes, { headers: { "Content-Type": m[1], "Cache-Control": v ? "public, max-age=31536000, immutable" : "public, max-age=300" } });
  ctx.waitUntil(cache.put(key, res.clone()));
  if (kvKey && !fromKv) ctx.waitUntil(KV.put(kvKey, data).catch(e => console.error("[kv] ikon gagal disimpan:", e && e.message || e)));
  return res;
}

const handler = {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const p = url.pathname;
    if (p === "/api/purge") {
      if (request.method !== "POST") return new Response("Method Not Allowed", { status: 405, headers: { "Allow": "POST" } });
      try { return await purge(request); } catch (e) { return new Response(JSON.stringify({ ok: false, error: "failed" }), { status: 502, headers: { "Content-Type": "application/json" } }); }
    }
    if (p === "/api/site") {
      if (request.method !== "GET") return new Response("Method Not Allowed", { status: 405, headers: { "Allow": "GET" } });
      try { return new Response(JSON.stringify(await getSiteCached(ctx)), { headers: { ...JSON_H, "Cache-Control": "no-store, no-cache, must-revalidate" } }); }
      catch (e) { return new Response(JSON.stringify({ site: {}, links: {}, pages: {} }), { status: 502, headers: { ...JSON_H, "Cache-Control": "no-store" } }); }
    }
    if (request.method !== "GET" && request.method !== "HEAD") return env.ASSETS.fetch(request);

    let seg = "";
    try { seg = decodeURIComponent(p).replace(/^\/+|\/+$/g, ""); } catch (e) { return notFound(); }
    const single = seg && !seg.includes("/") && !seg.includes(".");

    try {
      if (p === "/") return await home(request, env, ctx);
      if (p.startsWith("/icon/")) return await iconResp(p.slice(6), ctx, /^[a-z0-9]{1,12}$/.test(url.searchParams.get("v") || "") ? url.searchParams.get("v") : "");

      if (p === "/api/apps") {
        const apps = await getApps(ctx);
        return new Response(JSON.stringify(apps.map(a => ({ id: a.id, slug: a.slug, name: a.name, cat: a.cat, desc: a.desc, version: a.version, size: a.size, minOs: a.minOs, updated: a.updated, url: a.url, icon: a.img ? "img" : a.emoji, iv: a.iv, created: a.created, terbaru: a.terbaru === true }))), { headers: { "X-Now": String(Date.now()), ...JSON_H, "Cache-Control": "no-store, no-cache, must-revalidate" } });
      }

      /* Tampilan rapi sitemap di browser (satu URL per baris). Crawler mengabaikannya. */
      if (p === "/sitemap") {
        return new Response("urlset,sitemapindex{display:block;padding:12px;font:14px/1.5 monospace;background:#fff;color:#111}url,sitemap{display:block;margin:0 0 12px}loc{display:block;font-weight:700;word-break:break-all}lastmod{display:block;color:#666}image{display:block;margin-left:16px;color:#666}title{display:block}", { headers: { "Content-Type": "text/css; charset=utf-8", "Cache-Control": "public, max-age=3600" } });
      }

      /* Sitemap dinamis: indeks + halaman + aplikasi */
      if (p === "/sitemap.xml") {
        return xml(`<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n<sitemap><loc>${SITE}/sitemap-pages.xml</loc></sitemap>\n<sitemap><loc>${SITE}/sitemap-apps.xml</loc></sitemap>\n</sitemapindex>`);
      }
      if (p === "/sitemap-pages.xml") {
        return xml(`<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n<url><loc>${SITE}/</loc></url>\n${Object.keys(INFO).map(p => `<url><loc>${SITE}/${p}</loc></url>`).join("\n")}\n</urlset>`);
      }
      if (p === "/sitemap-apps.xml") {
        const apps = await getApps(ctx);
        const urls = apps.map(a => `<url><loc>${SITE}/${esc(a.slug)}</loc>${validDate(a.updated) ? `<lastmod>${a.updated}</lastmod>` : ""}${a.img ? `<image:image><image:loc>${esc(iconUrl(a))}</image:loc><image:title>${esc(a.name)}</image:title></image:image>` : ""}</url>`);
        return xml(`<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">\n${urls.join("\n")}\n</urlset>`);
      }

      /* URL lama /app/slug diarahkan permanen ke /slug */
      if (p.startsWith("/app/")) {
        const apps = await getApps(ctx);
        const requested = seg.slice(4).toLowerCase();
        const a = apps.find(x => x.slug === requested || (x.legacySlugs || []).includes(requested));
        return a ? redirect("/" + a.slug) : await retiredSlugResponse(ctx, requested);
      }

      if (Object.hasOwn(INFO, seg)) return p === "/" + seg ? await infoPage(seg, request, env, ctx) : redirect("/" + seg);

      /* URL aplikasi: /slug */
      if (single && !RESERVED.has(seg.toLowerCase())) {
        const apps = await getApps(ctx);
        const requested = seg.toLowerCase();
        const a = apps.find(x => x.slug === requested);
        if (a) {
          if (p !== "/" + a.slug) return redirect("/" + a.slug + url.search);
          const sd = await getSiteCached(ctx).catch(() => null);
          return standalonePage(apps, a, sd);
        }
        const previous = apps.find(x => (x.legacySlugs || []).includes(requested));
        if (previous) return redirect("/" + previous.slug + url.search);
        return await retiredSlugResponse(ctx, requested);
      }
    } catch (e) {
      console.error("[worker] request gagal:", request.method, p, e && e.stack || e);
      if (p === "/") return env.ASSETS.fetch(request);
      return new Response("Layanan sementara tidak tersedia", { status: 503, headers: { "Retry-After": "60", "Cache-Control": "no-store" } });
    }

    const r = await env.ASSETS.fetch(request);
    return r;
  }
};

/* Header keamanan untuk semua respons yang lewat Worker. */
const SECURITY = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "Cross-Origin-Opener-Policy": "same-origin-allow-popups",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Content-Security-Policy": "frame-ancestors 'none'; object-src 'none'; base-uri 'self'"
};
export default {
  async fetch(request, env, ctx) {
    KV = env.KV || null;
    /* Alamat *.workers.dev dialihkan ke domain utama agar link lama tetap jalan. */
    const u = new URL(request.url);
    if (u.hostname.endsWith(".workers.dev")) return Response.redirect(SITE + u.pathname + u.search, 301);
    const r = await handler.fetch(request, env, ctx);
    const res = new Response(r.body, r);
    for (const [k, v] of Object.entries(SECURITY)) res.headers.set(k, v);
    if (/^\/admin(\.html)?\/?$/.test(new URL(request.url).pathname)) {
      res.headers.set("Cache-Control", "no-store");
      res.headers.set("X-Robots-Tag", "noindex, nofollow");
    }
    return res;
  }
};
