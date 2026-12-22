const PROJECT = "agen-aplikasi";
const SITE = "https://agenaplikasi.site";
const FS = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`;
const API = `${FS}/apps`;
const FIELDS = ["terbaru", "name", "cat", "desc", "about", "version", "size", "minOs", "updated", "url", "icon", "slug", "active", "seoTitle", "seoDesc"];
// Semua aplikasi aktif dirender pada halaman utama; tanpa infinite scroll atau paginasi.
const HOME_TITLE = "Agen Aplikasi";
const APPS_KEY = "https://cache.local/apps-v5";
const BACKUP_KEY = "https://cache.local/apps-backup-v5";
const SITE_KEY = "https://cache.local/site-v2";
/* Daftar aplikasi dibaca dari Firestore paling sering sekali per APPS_TTL detik per lokasi server (menghemat kuota baca). */
/* Perubahan daftar aplikasi dan pengaturan langsung terlihat lewat nomor versi (cachePurgedAt), jadi TTL bisa lebih panjang. */
const APPS_TTL = 300;
const SITE_TTL = 60; /* perubahan dari admin tampil paling lama sekitar 1 menit; 5 detik terlalu boros (3 pembacaan Firestore setiap kali kedaluwarsa) */

/* Slug yang tidak boleh dipakai aplikasi (bentrok dengan endpoint/berkas sistem).
   Harus sama dengan RES di admin.html dan index.html. */
const RESERVED = new Set(["tentang","panduan-unduh","panduan-instal","faq","kebijakan-privasi","semua-aplikasi","admin", "api", "app", "icon", "kategori", "sitemap", "sitemap-pages", "sitemap-apps", "sitemap-categories", "robots", "video-promo", "logo", "favicon", "apple-touch-icon", "manifest", "sw", "worker", "firebase-config", "assets", "index"]);

const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const slugify = s => String(s || "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/, "") || "app";
const json = o => JSON.stringify(o).replace(/</g, "\\u003c");
const safe = u => (/^https?:\/\//i.test(u || "") ? u : "#");
const validDate = d => /^\d{4}-\d{2}-\d{2}$/.test(d || "");
const hv = s => { let h = 5381; for (let i = 0; i < s.length; i++) h = (h * 33 ^ s.charCodeAt(i)) >>> 0; return h.toString(36); };
const EM = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu;
const JSON_H = { "Content-Type": "application/json; charset=utf-8" };

const TURNSTILE_CLIENT = "(function(){\n  const meta=document.querySelector('meta[name=\"turnstile-site-key\"]');\n  const sitekey=meta&&meta.content;\n  if(!sitekey){window.aaTurnstileToken=async()=>null;return;}\n  let widget=null, loading=null, pending=null, timer=null;\n  function load(){\n    if(loading)return loading;\n    loading=new Promise((resolve,reject)=>{\n      if(window.turnstile){resolve();return;}\n      const s=document.createElement('script');\n      s.src='https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';\n      s.async=true;s.defer=true;s.onload=resolve;s.onerror=reject;\n      document.head.appendChild(s);\n    });\n    return loading;\n  }\n  window.aaTurnstileToken=async function(){\n    try{\n      await load();\n      if(widget===null){\n        let host=document.getElementById('aa-turnstile');\n        if(!host){\n          host=document.createElement('div');\n          host.id='aa-turnstile';\n          host.setAttribute('aria-hidden','true');\n          host.style.cssText='position:fixed;left:-10000px;top:0;width:1px;height:1px;overflow:hidden';\n          document.body.appendChild(host);\n        }\n        widget=window.turnstile.render('#aa-turnstile',{\n          sitekey:sitekey,\n          size:'invisible',\n          execution:'execute',\n          action:'track',\n          callback:function(token){\n            if(timer)clearTimeout(timer);\n            const done=pending;pending=null;\n            if(done)done(token);\n          },\n          'error-callback':function(){\n            if(timer)clearTimeout(timer);\n            const done=pending;pending=null;\n            if(done)done(null);\n          },\n          'expired-callback':function(){\n            if(timer)clearTimeout(timer);\n            const done=pending;pending=null;\n            if(done)done(null);\n          }\n        });\n      }\n      return await new Promise(resolve=>{\n        if(pending){pending(null);pending=null;}\n        pending=resolve;\n        timer=setTimeout(()=>{if(pending){const done=pending;pending=null;done(null);}},12000);\n        window.turnstile.reset(widget);\n        window.turnstile.execute(widget);\n      });\n    }catch(e){return null;}\n  };\n})();";

const GP = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 11h4M8 9v4M15 12h.01M18 10h.01"/><path d="M17.32 5H6.68a4 4 0 0 0-3.98 3.59C2.6 9.42 2 14.46 2 16a3 3 0 0 0 3 3c1 0 1.5-.5 2-1l1.41-1.41A2 2 0 0 1 9.83 16h4.34a2 2 0 0 1 1.41.59L17 18c.5.5 1 1 2 1a3 3 0 0 0 3-3c0-1.55-.6-6.58-.69-7.26A4 4 0 0 0 17.32 5z"/></svg>';

/* Firestore adalah sumber utama. Cache hanya akselerator dan tidak boleh memblokir pembacaan data. */
const inflight = new Map();
const cacheVersion = async ctx => {
  try {
    const sd = await getSiteCached(ctx);
    return String((sd && sd.site && sd.site.cachePurgedAt) || 0);
  } catch (e) {
    console.error("[apps] cacheVersion gagal:", e && e.stack || e);
    return "0";
  }
};
const refreshApps = (ctx, ver) => {
  if (!inflight.has(ver)) {
    const task = loadApps(ctx, ver).finally(() => inflight.delete(ver));
    inflight.set(ver, task);
  }
  return inflight.get(ver);
};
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

async function getApps(ctx) {
  const cache = caches.default;
  const ver = await cacheVersion(ctx);
  const key = APPS_KEY + "/" + ver;

  const hit = await readCacheJson(cache, key);
  if (Array.isArray(hit)) return hit;

  const backup = await readCacheJson(cache, BACKUP_KEY);
  try {
    const apps = await refreshApps(ctx, ver);
    return apps;
  } catch (e) {
    console.error("[apps] Firestore gagal dimuat:", e && e.stack || e);
    if (backup && Array.isArray(backup.apps) && backup.apps.length) {
      console.warn("[apps] memakai backup cache terakhir:", backup.apps.length, "aplikasi");
      return backup.apps;
    }
    throw e;
  }
}

async function loadApps(ctx, ver) {
  const cache = caches.default;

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
          r = await fetch(u.toString(), { headers: { "Accept": "application/json" } });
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
  if (docs.some(d => !(d.fields && d.fields.hasIcon))) docs = await listDocs(FIELDS.concat(["hasIcon", "iconVer", "iconText", "createdAt"]));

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

  /* Slug dibagikan dalam urutan nama (URL lama tetap), baru katalog diurutkan terbaru dulu. */
  apps.sort((x, y) => y.created - x.created || x.id.localeCompare(y.id));

  writeCache(ctx, cache, APPS_KEY + "/" + ver, apps, APPS_TTL);
  writeCache(ctx, cache, BACKUP_KEY, { ver, apps }, 604800);
  console.log("[apps] Firestore berhasil dimuat:", apps.length, "aplikasi; slug admin terbaca:", apps.filter(a => a.slug).length);
  return apps;
}

const iconHtml = a => a.img ? `<img src="/icon/${esc(a.id)}${a.iv ? "?v=" + a.iv : ""}" alt="Ikon ${esc(a.name)}" width="72" height="72" loading="lazy" decoding="async">` : esc(a.emoji || "📱");
const iconNow = a => iconHtml(a).replace('loading="lazy" ', "");
/* Favicon halaman aplikasi = ikon aplikasi itu sendiri; tanpa ikon gambar memakai ikon situs. */
const favLink = a => a.img
  ? `<link rel="icon" href="/icon/${esc(a.id)}${a.iv ? "?v=" + esc(a.iv) : ""}">`
  : '<link rel="icon" type="image/png" sizes="192x192" href="/favicon-192.png?v=4">';
const iconUrl = a => a.img ? `${SITE}/icon/${a.id}${a.iv ? "?v=" + a.iv : ""}` : `${SITE}/og-image.jpg`;

/* Favicon halaman aplikasi dibuat bulat di browser: ikon digambar ke kanvas berbentuk lingkaran, lalu dipasang sebagai favicon.
   Kalau browser tidak mendukung atau gambar gagal dimuat, favicon tetap ikon asli dari <link> di atas (tidak ada yang rusak). */
const FAV_ROUND = `<script>(function(){var l=document.querySelector('link[rel="icon"][href^="/icon/"]');if(!l)return;var i=new Image();i.onload=function(){try{var s=96,c=document.createElement("canvas");c.width=c.height=s;var x=c.getContext("2d");x.imageSmoothingQuality="high";x.beginPath();x.arc(s/2,s/2,s/2,0,Math.PI*2);x.clip();var w=i.naturalWidth,h=i.naturalHeight,m=Math.min(w,h);x.drawImage(i,(w-m)/2,(h-m)/2,m,m,0,0,s,s);var n=document.createElement("link");n.rel="icon";n.type="image/png";n.href=c.toDataURL("image/png");l.replaceWith(n)}catch(e){}};i.src=l.href})()</script>`;

/* Kartu katalog: tautan asli ke /slug (halaman aplikasi mandiri). */
const HOT_MS = 72 * 3600 * 1000;
const rb = a => a.terbaru === true ? '<span class="rb"><b>TERBARU</b></span>' : "";
const hot = a => a.terbaru !== true && a.created && Date.now() < a.created + HOT_MS ? `<span class="hot" data-h="${a.created + HOT_MS}">NEW</span>` : "";
const card = (a, i, btn) => `<article class="card">${hot(a)}<div class="icw"><div class="ico">${i < 6 ? iconNow(a) : iconHtml(a)}</div>${rb(a)}</div><h3>${esc(a.name)}</h3><a class="btn" data-a="${esc(a.id)}" href="/${esc(a.slug)}">${esc(btn || "Unduh")}</a></article>`;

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
function applyAdmin(rw, sd) {
  const S = sd.site || {}, L = sd.links || {}, P = sd.pages || {};
  const on = (sel, fn) => rw.on(sel, { element: fn });
  const text = (id, v) => { if (v) on("#" + id, e => e.setInnerContent(String(v))); };
  for (const [id, k] of [["sn", "siteName"], ["fh", "siteName"], ["fi", "footerIntro"], ["fd", "disclaimer"], ["fc", "copyright"], ["katalog", "secCatalog"], ["sr", "secReviews"], ["srp", "reviewsText"], ["si", "secInfo"], ["sk", "secCommunity"], ["skp", "communityText"], ["jgt", "btnGroup"], ["jct", "btnChannel"]]) text(id, S[k]);
  if ("statNum" in S) { text("snum", S.statNum); text("slbl", S.statLabel); }
  if (S.tagline && !/^Kumpulan\b/i.test(S.tagline.trim())) on("#st", e => e.setInnerContent(String(S.tagline).split("|").map(l => "<span>" + esc(l.trim()) + "</span>").join(""), { html: true }));
  if (S.searchPh) on("#q", e => { e.setAttribute("placeholder", S.searchPh); e.setAttribute("aria-label", S.searchPh); });
  if (S.stars !== undefined && S.stars !== "") on("#stars", e => e.setInnerContent(starsHtml(Number(S.stars)), { html: true }));
  for (const [id, u] of [["jc", L.community], ["jg", L.group]]) if (safe(u) !== "#") on("#" + id, e => { e.setAttribute("href", u); e.removeAttribute("hidden"); });
  for (const k of ["about", "download", "install", "privacy", "faq", "reviews"]) {
    let title = P["t_" + k], body = String(P["b_" + k] || "").trim();
    if (title) on('.nav [data-i="' + k + '"]', e => e.setInnerContent(String(title)));
    const m = body.match(/^#[ \t]+([^\n]+)\n?/);
    if (m) { title = m[1].trim(); body = body.slice(m[0].length).trim(); }
    if (body && title) on("#i-" + k, e => e.setInnerContent("<h2>" + esc(title) + "</h2>" + fmt(body, k === "faq"), { html: true }));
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
      if (env.TURNSTILE_SITE_KEY) e.append(`<meta name="turnstile-site-key" content="${esc(env.TURNSTILE_SITE_KEY)}">`, { html: true });
      if (ld) e.append(`<script type="application/ld+json">${json(ld)}</script>`, { html: true });
    }})
    .on("body", { element(e) {
      if (env.TURNSTILE_SITE_KEY) e.append(`<script>${TURNSTILE_CLIENT}</script>`, { html: true });
    }});
  const sd = await getSiteCached(ctx).catch(() => null);
  if (sd) applyAdmin(rw, sd);
  if (apps.length) rw = rw.on("#grid", { element(e) {
    e.setInnerContent(apps.map((a, i) => card(a, i, sd && sd.site && sd.site.btnCard)).join(""), { html: true });
  }});
  return finish(rw.transform(res));
}

/* ---------- SEO otomatis per aplikasi ----------
   Judul dan deskripsi dibuat dari data tiap aplikasi (nama, versi, ukuran, Android, kalimat pembuka deskripsi),
   jadi setiap halaman berbeda. Kalau admin mengisi seoTitle / seoDesc, isian admin yang dipakai. */
const leadLine = a => {
  /* Ambil paragraf pengantar dari kolom Tentang Aplikasi saja.
     Judul bagian dan daftar fitur tidak dijadikan deskripsi SEO. */
  const blocks = String(a.about || "").replace(/\r/g, "").split(/\n\s*\n/);
  for (const block of blocks) {
    const lines = block.split("\n").map(l => l.replace(EM, "").replace(/\s+/g, " ").trim());
    const prose = lines.filter(l => l && !/^#{1,6}\s/.test(l) && !/^[*\-\u2022]/.test(l)
      && !/^fitur\s+(dan|&)\s+keunggulan:?$/i.test(l));
    const text = prose.join(" ").trim();
    if (text.length >= 1) return text;
  }
  return "";
};

function autoTitle(a) {
  return `${String(a.name || "").trim()} - Download APK`;
}

function autoDesc(a) {
  /* Deskripsi diambil dari paragraf pengantar Tentang Aplikasi, lalu ditutup
     dengan satu kalimat promosi yang diminta. Tidak menambahkan fitur,
     keunggulan, versi, ukuran, Android, atau kategori. */
  const promo = "Akses cepat login dan download sekarang!";
  const lead = leadLine(a).replace(/\s+/g, " ").trim();
  if (!lead) return `${a.name}: ${promo}`;
  const maxLead = 300 - promo.length - 1;
  const cleanLead = lead.length > maxLead ? lead.slice(0, maxLead).replace(/\s+\S*$/, "").trim() : lead;
  return cleanLead ? cleanLead + " " + promo : promo;
}

function appSeo(a) {
  const url = `${SITE}/${a.slug}`;
  let title = (a.seoTitle || autoTitle(a)).slice(0, 100);
  if (!/agen aplikasi/i.test(title)) title += " | " + HOME_TITLE;
  const savedDesc = String(a.seoDesc || "").replace(/\s+/g, " ").trim();
  const legacyAutoDesc = leadLine(a).replace(/\s+/g, " ").trim();
  /* Upgrade deskripsi otomatis versi lama, tetapi pertahankan SEO Description
     manual yang berbeda dari paragraf pengantar aplikasi. */
  const d = (!savedDesc || savedDesc === legacyAutoDesc ? autoDesc(a) : savedDesc).trim();
  const image = iconUrl(a);
  const ld = {
    "@context": "https://schema.org",
    "@graph": [
      { "@type": "WebPage", "@id": url + "#webpage", "url": url, "name": title, "description": d, "inLanguage": "id-ID",
        "isPartOf": { "@id": SITE + "/#website" }, "breadcrumb": { "@id": url + "#breadcrumb" }, "primaryImageOfPage": image, "thumbnailUrl": image },
      { "@type": "SoftwareApplication", "name": a.name, "description": String(a.about || d).replace(/\s+/g, " ").trim().slice(0, 300), "url": url, "image": image,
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
   HTML lengkap dibuat langsung oleh Worker: tanpa popup dan tanpa index.html. Satu skrip kecil hanya mencatat klik unduh ke /api/track (sama seperti index.html).
   Beranda tidak disentuh sama sekali. */
const PAGE_CSS = `.icw{position:relative;flex:none}.rb{position:absolute;top:-5px;right:-5px;width:80%;height:80%;overflow:hidden;pointer-events:none;z-index:2;filter:drop-shadow(0 2px 2px rgba(0,0,0,.55))}.rb b{position:absolute;left:60%;top:40%;width:150%;height:13px;transform:translate(-50%,-50%) rotate(45deg);display:flex;align-items:center;justify-content:center;background:linear-gradient(180deg,#ff6a5c 0,#ee1b1b 30%,#d40d0d 65%,#930505 100%);color:#fff;font:900 clamp(7px,2vw,8.5px)/1 Roboto,system-ui,sans-serif;text-shadow:0 1px 1px rgba(0,0,0,.4);white-space:nowrap;z-index:1}.rb::before,.rb::after{content:'';position:absolute;width:5px;height:5px;background:#5c0202;clip-path:polygon(0 0,100% 100%,0 100%)}.rb::before{top:0;left:calc(20% - 9px)}.rb::after{right:0;bottom:calc(20% - 9px)}
.hot{display:inline-flex;align-items:center;height:16px;padding:0 6px;background:#d11f1f;color:#fff;font-size:9px;font-weight:900;line-height:1;letter-spacing:.06em;border-radius:999px;margin-bottom:4px}
*{box-sizing:border-box}body{margin:0;background:#050505;color:#f4f1e8;font:400 16px/1.6 Roboto,system-ui,-apple-system,"Segoe UI",sans-serif}a{color:inherit;text-decoration:none}
.top{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 16px;border-bottom:1px solid #2a2412;position:sticky;top:0;background:#050505;z-index:5}
.brand{display:flex;align-items:center;gap:10px;font-weight:900;letter-spacing:.5px;color:#e6b422}.brand img{width:32px;height:32px;border-radius:8px}
.back{font-size:13px;font-weight:700;border:1px solid #e6b422;color:#e6b422;padding:7px 12px;border-radius:999px;white-space:nowrap}
.wrap{max-width:720px;margin:0 auto;padding:16px}
.kb{display:inline-flex;align-items:center;gap:8px;margin:4px 0 14px;padding:9px 20px 9px 14px;border-radius:999px;background:transparent;border:1px solid #e6b422;color:#e6b422;font-weight:900;font-size:.8rem;letter-spacing:.06em;text-transform:uppercase}.kb svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:2.4;stroke-linecap:round;stroke-linejoin:round}
.hero{display:flex;gap:16px;align-items:center}.hero>div{min-width:0}.nm{display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;margin-bottom:6px}.nm h1{margin:0;min-width:0;overflow-wrap:anywhere}.nm .hot{margin:0}
.ico{width:96px;height:96px;flex:none;border-radius:22px;background:#111;border:1px solid #2a2412;display:flex;align-items:center;justify-content:center;font-size:44px;overflow:hidden}.ico img{width:100%;height:100%;object-fit:cover}
h1{font-size:1.5rem;line-height:1.25;margin:0 0 6px;font-weight:900;letter-spacing:.02em;text-transform:uppercase;color:#fff;overflow-wrap:anywhere}
.cat{display:inline-flex;align-items:center;gap:6px;color:#e6b422;font-size:13px;font-weight:700}.cat svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.dl{display:block;text-align:center;margin:20px 0;padding:14px;border-radius:12px;background:#e6b422;color:#050505;font-weight:900;letter-spacing:1px;text-transform:uppercase}
.specs{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.sb{background:#111;border:1px solid #2a2412;border-radius:12px;padding:12px}.sb span{display:block;font-size:12px;color:#9b9686}.sb b{font-size:15px}
h2{font-size:.95rem;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:#f4f1e8;margin:26px 0 10px}
.about{background:#0c0c0c;border:1px solid #2a2412;border-radius:14px;padding:16px;overflow-wrap:anywhere}.about h3.ft{color:#f4f1e8;font-size:.95rem;font-weight:800;letter-spacing:.08em;text-transform:uppercase;margin:16px 0 8px}.about ul{margin:6px 0;padding-left:20px}.sp{height:10px}
.more{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}
.rc{background:#111;border:1px solid #2a2412;border-radius:12px;padding:10px 6px;text-align:center}.ri{display:flex;width:56px;height:56px;margin:0 auto 6px;border-radius:14px;overflow:hidden;align-items:center;justify-content:center;font-size:28px;background:#181818}.ri img{width:100%;height:100%;object-fit:cover}
.rn{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;font-size:12px;font-weight:700;line-height:1.3;overflow-wrap:anywhere}
.foot{margin:20px 0 8px;text-align:center;font-size:13px;color:#9b9686}.foot a{display:block;padding:7px 0;color:#e6b422}
.join{display:flex;gap:10px}.jb{flex:1;text-align:center;padding:12px;border-radius:12px;background:#e6b422;color:#050505;font-weight:900;font-size:.88rem;letter-spacing:.05em;text-transform:uppercase;display:inline-flex;align-items:center;justify-content:center;gap:8px}.jb svg{width:20px;height:20px;flex:none}.jb.alt{background:transparent;border:1px solid #e6b422;color:#e6b422}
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
const DEFAULT_REVIEW = "Agen Aplikasi menyajikan informasi dan ulasan seputar APK gacor, aplikasi hiburan, serta game pilihan. Pembahasan mencakup informasi aplikasi, kategori, fitur, versi, ukuran file, kompatibilitas perangkat, tampilan, dan pembaruan. Setiap konten disusun melalui riset dan peninjauan informasi yang tersedia. Masukan dari member komunitas dapat menjadi referensi tambahan bagi pengunjung.";
function reviewBox(S) {
  const n = S.stars !== undefined && S.stars !== null && S.stars !== "" ? Number(S.stars) : 4.5;
  const hasStat = "statNum" in S;
  const num = hasStat ? S.statNum : "37.252";
  const stat = num ? `<div class="stats"><div><b>${esc(num)}</b><small>${esc(S.statLabel || "Member Komunitas")}</small></div></div>` : "";
  return `<section class="box"><h2>${esc(S.secReviews || "Ulasan Aplikasi")}</h2><div class="stars" role="img" aria-label="Peringkat ${esc(n)} dari 5">${starsHtml(n)}</div><p>${esc(S.reviewsText || DEFAULT_REVIEW)}</p>${stat}</section>`;
}

function standalonePage(apps, a, sd, siteKey) {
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
  const comm = jb(L.group, S.btnGroup || "Whatsapp", true, IC_WA) + jb(L.community, S.btnChannel || "Telegram", false, IC_TG);
  const html = `<!DOCTYPE html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(d)}">
<link rel="canonical" href="${esc(url)}">
<meta name="robots" content="index,follow,max-image-preview:large">
<meta name="theme-color" content="#050505">
${siteKey ? `<meta name="turnstile-site-key" content="${esc(siteKey)}">` : ""}
${favLink(a)}${a.img ? FAV_ROUND : ""}
<link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png?v=3">
<meta property="og:type" content="website"><meta property="og:site_name" content="${esc(HOME_TITLE)}"><meta property="og:locale" content="id_ID">
<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(d)}"><meta property="og:url" content="${esc(url)}">
<meta property="og:image" content="${esc(image)}"><meta property="og:image:alt" content="${esc("Ikon " + a.name)}">${a.img ? "" : '<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">'}
<meta name="twitter:card" content="${a.img ? "summary" : "summary_large_image"}"><meta name="twitter:title" content="${esc(title)}"><meta name="twitter:description" content="${esc(d)}"><meta name="twitter:image" content="${esc(image)}">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Roboto:wght@400;700;900&display=swap">
<style>${PAGE_CSS}</style>
<script type="application/ld+json">${json(ld)}</script>
</head><body>
<header class="top"><a class="brand" href="/"><img src="/logo.png" alt="Logo ${esc(HOME_TITLE)}" width="32" height="32">${esc(HOME_TITLE)}</a><a class="back" href="/semua-aplikasi">Semua Aplikasi</a></header>
<main class="wrap">
<a class="kb" href="/"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12H5M12 19l-7-7 7-7"/></svg>Kembali</a>
<section class="hero"><div class="icw"><div class="ico">${iconNow(a).replace('width="72" height="72"', 'width="96" height="96"')}</div>${rb(a)}</div><div><div class="nm"><h1>${esc(a.name)}</h1>${hot(a)}</div>${a.cat ? `<span class="cat">${GP}${esc(a.cat)}</span>` : ""}</div></section>
<a class="dl" href="${esc(safe(a.url))}" data-id="${esc(a.id)}" target="_blank" rel="noopener nofollow">Unduh Sekarang</a>
<section class="specs" aria-label="Informasi aplikasi">${specs}</section>
${a.about ? `<section><h2>Tentang ${esc(a.name)}</h2><div class="about">${fa(a.about)}</div></section>` : ""}
${rel ? `<section><h2>Aplikasi Lainnya</h2><div class="more">${rel}</div></section>` : ""}
${comm ? `<section><h2>Bergabung dengan Komunitas</h2><div class="join">${comm}</div></section>` : ""}
${reviewBox(S)}
<p class="foot">${esc(S.copyright || "\u00a9 2026 Agen Aplikasi. Hak cipta dilindungi.")}</p>
</main>
<script>${siteKey ? TURNSTILE_CLIENT : ""}</script>
<script>
document.querySelector(".dl").addEventListener("click",function(){
  const id=this.dataset.id;
  // Navigasi unduhan berjalan langsung; statistik tidak boleh menahan pengunjung.
  Promise.resolve().then(async function(){
    try{
      const token=window.aaTurnstileToken?await window.aaTurnstileToken():null;
      if(token) fetch("/api/track",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({t:"download",id:id,turnstileToken:token}),keepalive:true}).catch(function(){});
    }catch(x){}
  });
});
document.querySelector(".kb").addEventListener("click",function(e){try{var r=new URL(document.referrer);if(history.length>1&&r.origin===location.origin&&r.pathname==="/"){e.preventDefault();history.back()}}catch(x){}});
</script>
</body></html>`;
  return htmlResp(html);
}

/* Halaman informasi yang bisa dirayapi. Isi diambil dari index.html, atau dari teks Admin bila diisi. */
const INFO = {"semua-aplikasi": ["", "Semua Aplikasi"], "tentang": ["about", "Tentang Agen Aplikasi"], "panduan-unduh": ["download", "Panduan Unduh"], "panduan-instal": ["install", "Panduan Instal"], "kebijakan-privasi": ["privacy", "Kebijakan Privasi"], "faq": ["faq", "Pertanyaan Umum (FAQ)"]};
async function infoPage(path, request, env, ctx) {
  const [key, name] = INFO[path];
  const url = `${SITE}/${path}`;
  let title = name, body = "";
  if (key) {
    const sd = await getSiteCached(ctx).catch(() => null), P = (sd && sd.pages) || {};
    title = P["t_" + key] || name;
    if ((P["b_" + key] || "").trim()) body = fmt(P["b_" + key].trim().replace(/^#[ \t]+[^\n]+\n?/, ""), key === "faq");
    else {
      const h = await (await homeAsset(request, env)).text();
      const m = h.match(new RegExp('<div class="isec" id="i-' + key + '" hidden>([\\s\\S]*?)<div class="isec" id='));
      body = m ? m[1].slice(0, m[1].lastIndexOf("</div>")) : "";
    }
    if (!body.trim()) return notFound();
  } else {
    body = "<ul>" + (await getApps(ctx)).map(a => `<li><a href="/${esc(a.slug)}">${esc(a.name)}</a></li>`).join("") + "</ul>";
  }
  const t = title + (/agen aplikasi/i.test(title) ? "" : " | " + HOME_TITLE);
  const d = key ? `${title}: ` + body.replace(/<[^>]+>/g, " ").replace(/&[#a-z0-9]+;/g, " ").replace(/\s+/g, " ").trim().slice(0, 140) : "Daftar lengkap aplikasi dan game di Agen Aplikasi, diurutkan dari yang terbaru.";
  const ld = { "@context": "https://schema.org", "@type": "BreadcrumbList", "itemListElement": [
    { "@type": "ListItem", "position": 1, "name": HOME_TITLE, "item": SITE + "/" }, { "@type": "ListItem", "position": 2, "name": title, "item": url }] };
  const nav = Object.entries(INFO).map(([p, v]) => `<a href="/${p}">${esc(v[1])}</a>`).join("");
  return htmlResp(`<!DOCTYPE html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(t)}</title><meta name="description" content="${esc(d)}"><link rel="canonical" href="${url}"><meta name="robots" content="index,follow"><link rel="icon" type="image/png" sizes="192x192" href="/favicon-192.png?v=4"><meta property="og:type" content="website"><meta property="og:site_name" content="${HOME_TITLE}"><meta property="og:locale" content="id_ID"><meta property="og:title" content="${esc(t)}"><meta property="og:description" content="${esc(d)}"><meta property="og:url" content="${url}"><meta property="og:image" content="${SITE}/og-image.jpg"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${esc(t)}"><meta name="twitter:description" content="${esc(d)}"><meta name="twitter:image" content="${SITE}/og-image.jpg"><style>${PAGE_CSS}</style><script type="application/ld+json">${json(ld)}</script></head><body><header class="top"><a class="brand" href="/"><img src="/logo.png" alt="Logo ${HOME_TITLE}" width="32" height="32">${HOME_TITLE}</a></header><main class="wrap"><a class="kb" href="/" onclick="if(history.length>1&&document.referrer.indexOf(location.origin+'/')===0){event.preventDefault();history.back()}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12H5M12 19l-7-7 7-7"/></svg>Kembali</a><h1>${esc(title)}</h1><div class="about">${body}</div><p class="foot">${nav}</p></main></body></html>`);
}

function notFound() {
  return htmlResp(`<!DOCTYPE html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Halaman tidak ditemukan – Agen Aplikasi</title></head><body style="background:#050505;color:#f4f1e8;font-family:system-ui;padding:40px 16px;text-align:center"><h1>Halaman tidak ditemukan</h1><p><a href="/" style="color:#e6b422">Kembali ke Agen Aplikasi</a></p></body></html>`, 404);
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
  const r = await fetch(`${FS}/${path}`);
  if (r.status === 404) return null;
  if (!r.ok) throw new Error("firestore read " + r.status);
  return fromFields((await r.json()).fields || {});
}
async function getSiteData() {
  const [site, links, pages] = await Promise.all([
    getDocument("settings/site"), getDocument("settings/links"), getDocument("settings/pages")
  ]);
  return { site: site || {}, links: links || {}, pages: pages || {} };
}
/* Pengaturan situs di-cache sebentar agar setiap pengunjung tidak memicu 3 pembacaan Firestore. */
let siteInflight = null;
async function getSiteCached(ctx) {
  const cache = caches.default;
  const key = new Request(SITE_KEY);
  const hit = await cache.match(key);
  if (hit) return hit.json();

  // Satu pembacaan Firestore untuk beberapa request yang datang bersamaan.
  if (!siteInflight) {
    siteInflight = (async () => {
      const data = await getSiteData();
      const write = cache.put(key, new Response(JSON.stringify(data), {
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "public, max-age=" + SITE_TTL
        }
      })).catch(e => console.error("[site] cache.put gagal:", e && e.message || e));
      try { ctx.waitUntil(write); } catch (_) {}
      return data;
    })().finally(() => { siteInflight = null; });
  }
  return siteInflight;
}

/* Login service account (secret FIREBASE_SERVICE_ACCOUNT) agar penulisan statistik tidak perlu dibuka untuk publik.
   Tanpa secret, perilaku sama seperti sebelumnya. */
let saToken = { value: "", exp: 0 };
const b64u = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
async function writeHeaders(env) {
  const h = { "Content-Type": "application/json" };
  if (!env.FIREBASE_SERVICE_ACCOUNT) return h;
  const now = Math.floor(Date.now() / 1000);
  if (now >= saToken.exp) {
    const sa = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT);
    const enc = o => b64u(new TextEncoder().encode(JSON.stringify(o)));
    const head = enc({ alg: "RS256", typ: "JWT" }) + "." + enc({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/datastore", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 });
    const der = Uint8Array.from(atob(sa.private_key.replace(/-----[^-]+-----|\s/g, "")), c => c.charCodeAt(0));
    const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
    const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(head));
    const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: head + "." + b64u(sig) }) });
    if (!r.ok) throw new Error("token service account " + r.status);
    saToken = { value: (await r.json()).access_token, exp: now + 3300 };
  }
  h.Authorization = "Bearer " + saToken.value;
  return h;
}

/* Membuat dokumen statistik kosong. Hanya dipanggil jika increment pertama gagal (dokumen belum ada). */
async function ensureStatsDocument(path, env) {
  const [collection, id] = path.split("/");
  const r = await fetch(`${FS}/${collection}?documentId=${encodeURIComponent(id)}`, {
    method: "POST",
    headers: await writeHeaders(env),
    body: JSON.stringify({ fields: { visits: { integerValue: "0" }, downloads: { integerValue: "0" } } })
  });
  if (!r.ok && r.status !== 409) throw new Error("firestore create stats " + r.status);
}
async function commitIncrements(items, env) {
  const writes = items.map(item => ({
    transform: {
      document: `projects/${PROJECT}/databases/(default)/documents/${item.path}`,
      fieldTransforms: [{ fieldPath: item.field, increment: { integerValue: "1" } }]
    }
  }));
  const r = await fetch(`${FS}:commit`, {
    method: "POST",
    headers: await writeHeaders(env),
    body: JSON.stringify({ writes })
  });
  if (!r.ok) throw new Error("firestore increment " + r.status);
}
async function verifyTurnstile(token, request, env) {
  if (!env.TURNSTILE_SECRET_KEY || !env.TURNSTILE_SITE_KEY || typeof token !== "string" || !token || token.length > 4096) return false;
  try {
    const form = new FormData();
    form.append("secret", env.TURNSTILE_SECRET_KEY);
    form.append("response", token);
    const ip = request.headers.get("CF-Connecting-IP");
    if (ip) form.append("remoteip", ip);
    const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      body: form
    });
    if (!response.ok) return false;
    const result = await response.json();
    return result.success === true &&
      result.hostname === "agenaplikasi.site" &&
      result.action === "track";
  } catch (e) {
    console.error("[turnstile] verifikasi gagal:", e && e.message || e);
    return false;
  }
}

async function trackPublic(request, env, ctx) {
  const h = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };
  const origin = request.headers.get("Origin");
  if (origin && origin !== SITE) return new Response(JSON.stringify({ ok: false }), { status: 403, headers: h });
  let body;
  try { body = await request.json(); } catch { return new Response(JSON.stringify({ ok: false }), { status: 400, headers: h }); }
  const type = body && body.t;
  if (type !== "visit" && type !== "download") return new Response(JSON.stringify({ ok: false }), { status: 400, headers: h });
  if (!(await verifyTurnstile(body.turnstileToken, request, env))) {
    return new Response(JSON.stringify({ ok: false, error: "turnstile_failed" }), { status: 403, headers: h });
  }

  try {
    const field = type === "visit" ? "visits" : "downloads";
    const day = new Date().toISOString().slice(0, 10);
    const paths = ["stats/global", "stats/day-" + day];
    const increments = paths.map(path => ({ path, field }));

    /* Cek aplikasi lewat daftar yang sudah di-cache (aplikasi nonaktif/tidak ada diabaikan), tanpa pembacaan Firestore tambahan. */
    if (type === "download" && typeof body.id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(body.id)) {
      try {
        const apps = await getApps(ctx);
        if (apps.some(a => a.id === body.id)) increments.push({ path: "apps/" + body.id, field: "clicks" });
      } catch (e) { /* hitung unduhan tanpa clicks per aplikasi */ }
    }

    try { await commitIncrements(increments, env); }
    catch (e) {
      /* Kemungkinan dokumen statistik belum ada: buat lalu ulangi sekali. */
      await Promise.all(paths.map(p => ensureStatsDocument(p, env)));
      await commitIncrements(increments, env);
    }
    return new Response(JSON.stringify({ ok: true }), { headers: h });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: "tracking_failed" }), { status: 502, headers: h });
  }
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
    headers: { "Authorization": "Bearer " + m[1], "Content-Type": "application/json" },
    body: JSON.stringify({ fields: { cachePurgedAt: { integerValue: String(Date.now()) } } })
  });
  if (!r.ok) return new Response(JSON.stringify({ ok: false, error: "forbidden" }), { status: 403, headers: h });
  await Promise.all([caches.default.delete(new Request(SITE_KEY))]);
  return new Response(JSON.stringify({ ok: true, scope: "this-datacenter", maxStaleSeconds: SITE_TTL }), { headers: h });
}

async function iconResp(id, ctx, v) {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return new Response("Not found", { status: 404 });
  const cache = caches.default;
  const key = new Request("https://cache.local/icon-v1/" + id + "/" + v);
  const hit = await cache.match(key);
  if (hit) return hit;
  const r = await fetch(`${API}/${id}?mask.fieldPaths=icon`);
  if (!r.ok) return new Response("Sementara tidak tersedia", { status: r.status === 404 ? 404 : 503, headers: { "Cache-Control": "no-store" } });
  const j = await r.json();
  const m = String(j.fields?.icon?.stringValue || "").match(/^data:(image\/(?:png|jpeg|webp|gif));base64,(.+)$/);
  if (!m) return new Response("Not found", { status: 404 });
  const bin = atob(m[2]);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const res = new Response(bytes, { headers: { "Content-Type": m[1], "Cache-Control": v ? "public, max-age=31536000, immutable" : "public, max-age=300" } });
  ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

export default {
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
    if (p === "/api/track") {
      if (request.method !== "POST") return new Response("Method Not Allowed", { status: 405, headers: { "Allow": "POST" } });
      return await trackPublic(request, env, ctx);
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
        const a = apps.find(x => x.slug === seg.slice(4).toLowerCase());
        return a ? redirect("/" + a.slug) : notFound();
      }

      if (Object.hasOwn(INFO, seg)) return p === "/" + seg ? await infoPage(seg, request, env, ctx) : redirect("/" + seg);

      /* URL aplikasi: /slug */
      if (single && !RESERVED.has(seg.toLowerCase())) {
        const apps = await getApps(ctx);
        const a = apps.find(x => x.slug === seg.toLowerCase());
        if (a) {
          if (p !== "/" + a.slug) return redirect("/" + a.slug + url.search);
          const sd = await getSiteCached(ctx).catch(() => null);
          return standalonePage(apps, a, sd, env.TURNSTILE_SITE_KEY);
        }
      }
    } catch (e) {
      console.error("[worker] request gagal:", request.method, p, e && e.stack || e);
      if (p === "/") return env.ASSETS.fetch(request);
      return new Response("Layanan sementara tidak tersedia", { status: 503, headers: { "Retry-After": "60", "Cache-Control": "no-store" } });
    }

    const r = await env.ASSETS.fetch(request);
    if (r.status === 404 && single) return notFound();
    return r;
  }
};
