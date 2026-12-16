const PROJECT = "agen-aplikasi";
const SITE = "https://agenaplikasi.site";
const FS = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`;
const API = `${FS}/apps`;
const FIELDS = ["name", "cat", "desc", "about", "version", "size", "minOs", "updated", "url", "icon", "slug", "active", "seoTitle", "seoDesc"];
const HOME_COUNT = 1e6;
const HOME_TITLE = "Agen Aplikasi";
const APPS_KEY = "https://cache.local/apps-v2";
const SITE_KEY = "https://cache.local/site-v1";
/* Daftar aplikasi dibaca dari Firestore paling sering sekali per APPS_TTL detik per lokasi server (menghemat kuota baca). */
const APPS_TTL = 3600;
const SITE_TTL = 60;
/* true = /slug berupa halaman HTML mandiri (tanpa popup). false = kembali ke perilaku lama (beranda + popup). */
const STANDALONE_PAGES = true;

/* Slug yang tidak boleh dipakai aplikasi (bentrok dengan endpoint/berkas sistem).
   Harus sama dengan RES di admin.html dan index.html. */
const RESERVED = new Set(["admin", "api", "app", "icon", "kategori", "sitemap", "sitemap-pages", "sitemap-apps", "sitemap-categories", "robots", "video-promo", "logo", "favicon", "apple-touch-icon", "manifest", "sw", "worker", "firebase-config", "assets", "index"]);

const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const slugify = s => String(s || "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/, "") || "app";
const json = o => JSON.stringify(o).replace(/</g, "\\u003c");
const safe = u => (/^https?:\/\//i.test(u || "") ? u : "#");
const validDate = d => /^\d{4}-\d{2}-\d{2}$/.test(d || "");
const hv = s => { let h = 5381; for (let i = 0; i < s.length; i++) h = (h * 33 ^ s.charCodeAt(i)) >>> 0; return h.toString(36); };
const EM = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu;
const JSON_H = { "Content-Type": "application/json; charset=utf-8" };

const GP = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 11h4M8 9v4M15 12h.01M18 10h.01"/><path d="M17.32 5H6.68a4 4 0 0 0-3.98 3.59C2.6 9.42 2 14.46 2 16a3 3 0 0 0 3 3c1 0 1.5-.5 2-1l1.41-1.41A2 2 0 0 1 9.83 16h4.34a2 2 0 0 1 1.41.59L17 18c.5.5 1 1 2 1a3 3 0 0 0 3-3c0-1.55-.6-6.58-.69-7.26A4 4 0 0 0 17.32 5z"/></svg>';

/* Jika Firestore gagal (mis. kuota habis), pakai salinan terakhir yang berhasil (maks. 7 hari, per lokasi server). */
async function getApps(ctx) {
  const cache = caches.default;
  const backup = new Request(APPS_KEY + "-backup");
  const hit = await cache.match(new Request(APPS_KEY));
  if (hit) return hit.json();

  const refresh = async () => {
    const apps = await loadApps(ctx);
    ctx.waitUntil(cache.put(backup, new Response(JSON.stringify(apps), { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=604800" } })));
    return apps;
  };

  const old = await cache.match(backup);
  if (!old) return refresh();

  /* Salinan lama langsung dikirim ke pengunjung; data baru diambil di belakang. Jika gagal, salinan lama dipakai 5 menit lagi. */
  const text = await old.text();
  await cache.put(new Request(APPS_KEY), new Response(text, { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=300" } }));
  ctx.waitUntil(refresh().catch(() => {}));
  return JSON.parse(text);
}

async function loadApps(ctx) {
  const cache = caches.default;
  const key = new Request(APPS_KEY);

  let docs = [], token = "";
  do {
    const u = API + "?pageSize=300" + FIELDS.map(f => "&mask.fieldPaths=" + f).join("") + (token ? "&pageToken=" + encodeURIComponent(token) : "");
    const r = await fetch(u);
    if (!r.ok) throw new Error("firestore " + r.status);
    const j = await r.json();
    docs = docs.concat(j.documents || []);
    token = j.nextPageToken || "";
  } while (token);

  const apps = docs.map(d => {
    const o = { id: d.name.split("/").pop() };
    for (const k in d.fields) {
      const v = d.fields[k];
      o[k] = v.stringValue !== undefined ? v.stringValue : v.integerValue !== undefined ? Number(v.integerValue) : v.booleanValue !== undefined ? v.booleanValue : "";
    }
    o.img = /^data:image\/(png|jpeg|webp|gif);base64,/.test(o.icon || "");
    o.iv = o.img ? hv(o.icon) : "";
    o.emoji = o.img ? "" : String(o.icon || "");
    delete o.icon;
    return o;
  })
    /* aplikasi dengan active === false dianggap nonaktif: tidak tampil, tidak masuk sitemap, URL = 404 */
    .filter(a => a.name && a.active !== false)
    .sort((x, y) => String(x.name).localeCompare(String(y.name)) || x.id.localeCompare(y.id));

  /* Slug: yang diisi admin (field "slug") didahulukan; sisanya dibuat dari nama. Harus unik. */
  const seen = new Set(RESERVED);
  const sfx = a => "-" + a.id.slice(0, 4).toLowerCase();
  apps.forEach(a => { a._s = a.slug ? slugify(a.slug) : ""; });
  [true, false].forEach(explicit => apps.forEach(a => {
    if (!!a._s !== explicit) return;
    let s = a._s || slugify(a.name);
    if (seen.has(s)) s += sfx(a);
    seen.add(s);
    a.slug = s;
  }));
  apps.forEach(a => { delete a._s; });

  ctx.waitUntil(cache.put(key, new Response(JSON.stringify(apps), { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=" + APPS_TTL } })));
  return apps;
}

const iconHtml = a => a.img ? `<img src="/icon/${esc(a.id)}${a.iv ? "?v=" + a.iv : ""}" alt="Ikon ${esc(a.name)}" width="72" height="72" loading="lazy" decoding="async">` : esc(a.emoji || "📱");
const iconNow = a => iconHtml(a).replace('loading="lazy" ', "");
const iconUrl = a => a.img ? `${SITE}/icon/${a.id}${a.iv ? "?v=" + a.iv : ""}` : `${SITE}/logo.png`;

/* Kartu katalog: tautan asli ke /slug. Dengan JavaScript, klik membuka popup dan URL berubah (pushState). */
const card = (a, i) => `<article class="card"><div class="ico">${i < 6 ? iconNow(a) : iconHtml(a)}</div><h3>${esc(a.name)}</h3><a class="btn" data-a="${esc(a.id)}" href="/${esc(a.slug)}">Unduh</a></article>`;

/* Sama dengan fungsi fa() di index.html agar isi popup dari server identik dengan popup di browser */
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

const fmtDate = d => validDate(d) ? new Date(d + "T00:00:00Z").toLocaleDateString("id-ID", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" }) : "—";

function htmlResp(body, status = 200, cc = "public, max-age=60") {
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
  r.headers.set("Cache-Control", "public, max-age=60");
  return r;
}
/* Klik kartu di beranda langsung membuka halaman /slug (bukan popup): handler popup milik index.html dihentikan pada fase capture,
   sedangkan tautan aslinya tetap berjalan. Aktif hanya saat STANDALONE_PAGES = true. */
const NO_POPUP = '<script>document.addEventListener("click",function(e){var b=e.target.closest&&e.target.closest("#grid [data-a]");if(b)e.stopPropagation()},true)</script>';

async function home(request, env, ctx) {
  const res = await homeAsset(request, env);
  let apps;
  try { apps = await getApps(ctx); } catch (e) { return res; }
  if (!apps.length) return res;

  const ld = {
    "@context": "https://schema.org",
    "@type": "ItemList", "name": "Daftar Aplikasi", "numberOfItems": apps.length,
    "itemListElement": apps.map((a, i) => ({ "@type": "ListItem", "position": i + 1, "url": `${SITE}/${a.slug}`, "name": a.name }))
  };

  return finish(new HTMLRewriter()
    .on("#grid", { element(e) { e.setInnerContent(apps.slice(0, HOME_COUNT).map(card).join(""), { html: true }); } })
    .on("head", { element(e) { e.append(`<script type="application/ld+json">${json(ld)}</script>${STANDALONE_PAGES ? NO_POPUP : ""}`, { html: true }); } })
    .transform(res));
}

/* ---------- SEO otomatis per aplikasi ----------
   Judul dan deskripsi dibuat dari data tiap aplikasi (nama, versi, ukuran, Android, kalimat pembuka deskripsi),
   jadi setiap halaman berbeda. Kalau admin mengisi seoTitle / seoDesc, isian admin yang dipakai. */
const leadLine = a => {
  const lines = String(a.about || "").split("\n").map(l => l.replace(EM, "").replace(/\s+/g, " ").trim());
  return lines.find(x => x.length >= 25 && !/^[*\-\u2022]/.test(x) && !/^fitur\s+(dan|&)\s+keunggulan/i.test(x)) || "";
};

function autoTitle(a) {
  const tail = ` \u2013 Informasi dan Unduh | ${HOME_TITLE}`;
  const name = String(a.name);
  const v = a.version ? (/^\d/.test(a.version) ? "v" + a.version : a.version) : "";
  const withV = v ? `${name} ${v}${tail}` : "";
  return withV && withV.length <= 70 ? withV : name + tail;
}

const osLabel = a => a.minOs ? (/^android/i.test(a.minOs) ? a.minOs : "Android " + a.minOs) : "";

function autoDesc(a) {
  const spec = [a.version && "versi " + a.version, a.size && "ukuran " + a.size, osLabel(a)].filter(Boolean).join(", ");
  const tail = (spec ? " " + spec.charAt(0).toUpperCase() + spec.slice(1) + "." : "") + ` Unduh di ${HOME_TITLE}.`;
  const lead = leadLine(a);
  if (!lead) return `Informasi ${a.name}${a.cat ? " kategori " + a.cat : ""}${spec ? ": " + spec : ""}. Lihat deskripsi dan tautan unduhan di ${HOME_TITLE}.`;
  /* teks pembuka dari deskripsi aplikasi dipakai penuh, tanpa dipotong */
  let l = lead;
  if (!/[.!?\u2026]$/.test(l)) l += ".";
  return l + tail;
}

function appSeo(a) {
  const url = `${SITE}/${a.slug}`;
  const title = (a.seoTitle || autoTitle(a)).slice(0, 120);
  const d = (a.seoDesc || autoDesc(a)).replace(/\s+/g, " ").trim();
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
   Beranda dan popup di beranda tidak disentuh sama sekali. */
const PAGE_CSS = `*{box-sizing:border-box}body{margin:0;background:#050505;color:#f4f1e8;font:400 16px/1.6 Roboto,system-ui,-apple-system,"Segoe UI",sans-serif}a{color:inherit;text-decoration:none}
.top{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 16px;border-bottom:1px solid #2a2412;position:sticky;top:0;background:#050505;z-index:5}
.brand{display:flex;align-items:center;gap:10px;font-weight:900;letter-spacing:.5px;color:#e6b422}.brand img{width:32px;height:32px;border-radius:8px}
.back{font-size:13px;font-weight:700;border:1px solid #e6b422;color:#e6b422;padding:7px 12px;border-radius:999px;white-space:nowrap}
.wrap{max-width:720px;margin:0 auto;padding:16px}
.kb{display:inline-flex;align-items:center;gap:8px;margin:4px 0 14px;padding:9px 20px 9px 14px;border-radius:999px;background:transparent;border:1px solid #e6b422;color:#e6b422;font-weight:900;font-size:.8rem;letter-spacing:.06em;text-transform:uppercase}.kb svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:2.4;stroke-linecap:round;stroke-linejoin:round}
.hero{display:flex;gap:16px;align-items:center}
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
.foot{margin:20px 0 8px;text-align:center;font-size:13px;color:#9b9686}.foot a{color:#e6b422}
.join{display:flex;gap:10px}.jb{flex:1;text-align:center;padding:12px;border-radius:12px;background:#e6b422;color:#050505;font-weight:700}.jb.alt{background:transparent;border:1px solid #e6b422;color:#e6b422}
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
const DEFAULT_REVIEW = "Agen Aplikasi menyajikan ulasan aplikasi dan game berdasarkan riset dan penelusuran informasi dari berbagai sumber yang relevan. Setiap ulasan disusun dengan mempertimbangkan informasi mengenai fitur, fungsi, keunggulan, serta karakteristik masing-masing aplikasi dan game. Kami juga terbuka terhadap masukan, pendapat, dan pengalaman pengguna dari komunitas sebagai bahan pertimbangan untuk melengkapi dan meningkatkan kualitas informasi. Dengan demikian, pengunjung dapat memperoleh gambaran yang lebih jelas sebelum mengunduh aplikasi atau game sesuai kebutuhan.";
function reviewBox(S) {
  const n = S.stars !== undefined && S.stars !== null && S.stars !== "" ? Number(S.stars) : 4.5;
  const hasStat = "statNum" in S;
  const num = hasStat ? S.statNum : "37.252";
  const stat = num ? `<div class="stats"><div><b>${esc(num)}</b><small>${esc(S.statLabel || "Member Komunitas")}</small></div></div>` : "";
  return `<section class="box"><h2>${esc(S.secReviews || "Ulasan Aplikasi dan Game")}</h2><div class="stars" role="img" aria-label="Peringkat ${esc(n)} dari 5">${starsHtml(n)}</div><p>${esc(S.reviewsText || DEFAULT_REVIEW)}</p>${stat}</section>`;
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
  const jb = (u, t, alt) => safe(u) !== "#" ? `<a class="jb${alt ? " alt" : ""}" href="${esc(safe(u))}" target="_blank" rel="noopener noreferrer">${esc(t)}</a>` : "";
  const comm = jb(L.group, S.btnGroup || "Whatsapp", true) + jb(L.community, S.btnChannel || "Telegram", false);
  const html = `<!DOCTYPE html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(d)}">
<link rel="canonical" href="${esc(url)}">
<meta name="robots" content="index,follow,max-image-preview:large">
<meta name="theme-color" content="#050505">
${a.img ? `<link rel="icon" href="${esc(image)}"><link rel="apple-touch-icon" href="${esc(image)}">` : `<link rel="icon" href="/favicon.png"><link rel="apple-touch-icon" href="/apple-touch-icon.png">`}
<meta property="og:type" content="website"><meta property="og:site_name" content="${esc(HOME_TITLE)}"><meta property="og:locale" content="id_ID">
<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(d)}"><meta property="og:url" content="${esc(url)}">
<meta property="og:image" content="${esc(image)}"><meta property="og:image:alt" content="${esc("Ikon " + a.name)}">
<meta name="twitter:card" content="summary"><meta name="twitter:title" content="${esc(title)}"><meta name="twitter:description" content="${esc(d)}"><meta name="twitter:image" content="${esc(image)}">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Roboto:wght@400;700;900&display=swap">
<style>${PAGE_CSS}</style>
<script type="application/ld+json">${json(ld)}</script>
</head><body>
<header class="top"><a class="brand" href="/"><img src="/logo.png" alt="Logo ${esc(HOME_TITLE)}" width="32" height="32">${esc(HOME_TITLE)}</a><a class="back" href="/">Semua Aplikasi</a></header>
<main class="wrap">
<a class="kb" href="/"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12H5M12 19l-7-7 7-7"/></svg>Kembali</a>
<section class="hero"><div class="ico">${iconNow(a).replace('width="72" height="72"', 'width="96" height="96"')}</div><div><h1>${esc(a.name)}</h1>${a.cat ? `<span class="cat">${GP}${esc(a.cat)}</span>` : ""}</div></section>
<a class="dl" href="${esc(safe(a.url))}" data-id="${esc(a.id)}" target="_blank" rel="noopener nofollow">Unduh Sekarang</a>
<section class="specs" aria-label="Informasi aplikasi">${specs}</section>
${a.about ? `<section><h2>Tentang ${esc(a.name)}</h2><div class="about">${fa(a.about)}</div></section>` : ""}
${rel ? `<section><h2>Aplikasi Lainnya</h2><div class="more">${rel}</div></section>` : ""}
${comm ? `<section><h2>Bergabung dengan Komunitas</h2><div class="join">${comm}</div></section>` : ""}
${reviewBox(S)}
<p class="foot">${esc(S.copyright || "\u00a9 2026 Agen Aplikasi. Hak cipta dilindungi.")}</p>
</main>
<script>document.querySelector(".dl").addEventListener("click",function(){try{fetch("/api/track",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({t:"download",id:this.dataset.id}),keepalive:true}).catch(function(){})}catch(e){}});document.querySelector(".kb").addEventListener("click",function(e){try{var r=new URL(document.referrer);if(history.length>1&&r.origin===location.origin&&r.pathname==="/"){e.preventDefault();history.back()}}catch(x){}})</script>
</body></html>`;
  return htmlResp(html);
}

/* Halaman /slug: tampilan sama dengan beranda (katalog di belakang), popup aplikasi sudah terisi di HTML dan dibuka oleh JavaScript. */
async function appPage(request, env, apps, a) {
  const res = await homeAsset(request, env);
  const { url, title, d, image, ld } = appSeo(a);
  const metas = [
    ['meta[name="description"]', "content", d],
    ['link[rel="canonical"]', "href", url],
    ['meta[property="og:title"]', "content", title],
    ['meta[property="og:description"]', "content", d],
    ['meta[property="og:url"]', "content", url],
    ['meta[property="og:image"]', "content", image],
    ['meta[property="og:image:alt"]', "content", "Ikon " + a.name],
    ['meta[name="twitter:title"]', "content", title],
    ['meta[name="twitter:description"]', "content", d],
    ['meta[name="twitter:image"]', "content", image]
  ];
  const grid = apps.slice(0, HOME_COUNT).map(card).join("");
  const rw = new HTMLRewriter()
    .on("title", { element(e) { e.setInnerContent(title); } })
    .on("#grid", { element(e) { e.setInnerContent(grid, { html: true }); } })
    .on("dialog#dlg", { element(e) { e.setAttribute("data-slug", a.slug); e.setAttribute("data-ht", HOME_TITLE); } })
    .on("#di", { element(e) { e.setInnerContent(iconNow(a), { html: true }); } })
    .on("#dt", { element(e) { e.setInnerContent(a.name); } })
    .on("#dc", { element(e) { e.setInnerContent(GP + esc(a.cat || ""), { html: true }); } })
    .on("#da", { element(e) { e.setInnerContent(fa(a.about || a.desc), { html: true }); } })
    .on("#iu", { element(e) { e.setInnerContent(fmtDate(a.updated)); } })
    .on("#iv", { element(e) { e.setInnerContent(a.version || "—"); } })
    .on("#io", { element(e) { e.setInnerContent(a.minOs || "—"); } })
    .on("#is", { element(e) { e.setInnerContent(a.size || "—"); } })
    .on("#du", { element(e) { e.setAttribute("href", safe(a.url)); e.setAttribute("data-id", a.id); } })
    .on("head", { element(e) {
      e.append(`<script type="application/ld+json">${json(ld)}</script><noscript><style>#dlg{display:block!important;position:static;margin:16px auto}</style></noscript>`, { html: true });
    } });
  metas.forEach(([sel, attr, val]) => rw.on(sel, { element(e) { e.setAttribute(attr, val); } }));
  return finish(rw.transform(res));
}

function notFound() {
  return htmlResp(`<!DOCTYPE html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Halaman tidak ditemukan – Agen Aplikasi</title></head><body style="background:#050505;color:#f4f1e8;font-family:system-ui;padding:40px 16px;text-align:center"><h1>Halaman tidak ditemukan</h1><p><a href="/" style="color:#e6b422">Kembali ke Agen Aplikasi</a></p></body></html>`, 404);
}

const redirect = to => new Response(null, { status: 301, headers: { "Location": to, "Cache-Control": "public, max-age=300" } });
const xml = (body, cc = "public, max-age=300") => new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<?xml-stylesheet type="text/css" href="/sitemap"?>\n${body}\n`, { headers: { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": cc } });

/* Konversi nilai Firestore REST ke objek JavaScript. */
function fromValue(v) {
  if (!v) return null;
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
async function getSiteCached(ctx) {
  const cache = caches.default;
  const key = new Request(SITE_KEY);
  const hit = await cache.match(key);
  if (hit) return hit.json();
  const data = await getSiteData();
  ctx.waitUntil(cache.put(key, new Response(JSON.stringify(data), { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=" + SITE_TTL } })));
  return data;
}

/* Membuat dokumen statistik kosong. Hanya dipanggil jika increment pertama gagal (dokumen belum ada). */
async function ensureStatsDocument(path) {
  const [collection, id] = path.split("/");
  const r = await fetch(`${FS}/${collection}?documentId=${encodeURIComponent(id)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fields: { visits: { integerValue: "0" }, downloads: { integerValue: "0" } } })
  });
  if (!r.ok && r.status !== 409) throw new Error("firestore create stats " + r.status);
}
async function commitIncrements(items) {
  const writes = items.map(item => ({
    transform: {
      document: `projects/${PROJECT}/databases/(default)/documents/${item.path}`,
      fieldTransforms: [{ fieldPath: item.field, increment: { integerValue: "1" } }]
    }
  }));
  const r = await fetch(`${FS}:commit`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ writes })
  });
  if (!r.ok) throw new Error("firestore increment " + r.status);
}
async function trackPublic(request, ctx) {
  const h = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };
  const origin = request.headers.get("Origin");
  if (origin && origin !== SITE) return new Response(JSON.stringify({ ok: false }), { status: 403, headers: h });
  let body;
  try { body = await request.json(); } catch { return new Response(JSON.stringify({ ok: false }), { status: 400, headers: h }); }
  const type = body && body.t;
  if (type !== "visit" && type !== "download") return new Response(JSON.stringify({ ok: false }), { status: 400, headers: h });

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

    try { await commitIncrements(increments); }
    catch (e) {
      /* Kemungkinan dokumen statistik belum ada: buat lalu ulangi sekali. */
      await Promise.all(paths.map(ensureStatsDocument));
      await commitIncrements(increments);
    }
    return new Response(JSON.stringify({ ok: true }), { headers: h });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: "tracking_failed" }), { status: 502, headers: h });
  }
}
/* Invalidasi cache: hanya untuk admin. Token login Firebase diteruskan ke Firestore REST; aturan Firestore
   hanya mengizinkan admin menulis settings/site, jadi pemanggil non-admin ditolak di sini sebelum cache disentuh.
   Catatan: Cache API bersifat per lokasi data center, jadi yang dihapus hanya cache lokasi yang melayani permintaan ini.
   Lokasi lain menyegarkan sendiri paling lama APPS_TTL detik. */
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
  await Promise.all([caches.default.delete(new Request(APPS_KEY)), caches.default.delete(new Request(APPS_KEY + "-backup")), caches.default.delete(new Request(SITE_KEY))]);
  return new Response(JSON.stringify({ ok: true, scope: "this-datacenter", maxStaleSeconds: APPS_TTL }), { headers: h });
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
      try { return new Response(JSON.stringify(await getSiteCached(ctx)), { headers: { ...JSON_H, "Cache-Control": "public, max-age=60" } }); }
      catch (e) { return new Response(JSON.stringify({ site: {}, links: {}, pages: {} }), { status: 502, headers: { ...JSON_H, "Cache-Control": "no-store" } }); }
    }
    if (p === "/api/track") {
      if (request.method !== "POST") return new Response("Method Not Allowed", { status: 405, headers: { "Allow": "POST" } });
      return await trackPublic(request, ctx);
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
        return new Response(JSON.stringify(apps.map(a => ({ id: a.id, slug: a.slug, name: a.name, cat: a.cat, desc: a.desc, about: a.about, version: a.version, size: a.size, minOs: a.minOs, updated: a.updated, url: a.url, icon: a.img ? "img" : a.emoji, iv: a.iv }))), { headers: { ...JSON_H, "Cache-Control": "public, max-age=60" } });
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
        return xml(`<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n<url><loc>${SITE}/</loc></url>\n</urlset>`);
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

      /* URL aplikasi: /slug */
      if (single && !RESERVED.has(seg.toLowerCase())) {
        const apps = await getApps(ctx);
        const a = apps.find(x => x.slug === seg.toLowerCase());
        if (a) {
          if (p !== "/" + a.slug) return redirect("/" + a.slug + url.search);
          if (STANDALONE_PAGES) {
            const sd = await getSiteCached(ctx).catch(() => null);
            return standalonePage(apps, a, sd);
          }
          return await appPage(request, env, apps, a);
        }
      }
    } catch (e) {
      if (p === "/") return env.ASSETS.fetch(request);
      return new Response("Layanan sementara tidak tersedia", { status: 503, headers: { "Retry-After": "60" } });
    }

    const r = await env.ASSETS.fetch(request);
    if (r.status === 404 && single) return notFound();
    return r;
  }
};
