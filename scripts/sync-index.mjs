// Menyalin teks dari Admin (/api/site) ke index.html.
import { readFileSync, writeFileSync } from "node:fs";

const URL_API = "https://agenaplikasi.site/api/site";
let data;
if (process.env.SITE_JSON) data = JSON.parse(readFileSync(process.env.SITE_JSON, "utf8"));
else {
  const r = await fetch(URL_API, { signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error("Gagal mengambil " + URL_API + ": " + r.status);
  data = await r.json();
}
const S = data.site || {}, P = data.pages || {};
if (!Object.keys(S).length) throw new Error("Data admin kosong, index.html tidak diubah.");

const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
let html = readFileSync("index.html", "utf8");

// Ganti isi elemen ber-id tertentu (menghitung tag bersarang).
function setInner(id, inner) {
  const open = new RegExp('<([a-z0-9]+)\\b[^>]*\\sid="' + id + '"[^>]*>').exec(html);
  if (!open) return;
  const start = open.index + open[0].length;
  const tags = new RegExp("<(/?)" + open[1] + "\\b[^>]*>", "g");
  tags.lastIndex = start;
  let depth = 1, m;
  while ((m = tags.exec(html))) {
    depth += m[1] ? -1 : 1;
    if (!depth) { html = html.slice(0, start) + inner + html.slice(m.index); return; }
  }
}

for (const [id, k] of [["sn","siteName"],["fh","siteName"],["fi","footerIntro"],["fd","disclaimer"],["fc","copyright"],["katalog","secCatalog"],["sr","secReviews"],["srp","reviewsText"],["si","secInfo"],["sk","secCommunity"],["skp","communityText"],["jtgt","btnTgGroup"],["jct","btnTgChannel"],["jwct","btnWaChannel"],["jgt","btnWaGroup"],["snum","statNum"],["slbl","statLabel"]])
  if (S[k]) setInner(id, esc(S[k]));

if (S.tagline && !/^Kumpulan\b/i.test(S.tagline.trim()))
  setInner("st", S.tagline.split("|").map(l => "<span>" + esc(l.trim()) + "</span>").join(""));

// Format teks halaman, sama dengan fmt() di worker.js
function fmt(tx, faq) {
  let h = "", ul = false, p = [], open = false;
  const lk = s => s.replace(/\[([^\]]+)\]\((https:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  const fp = () => { if (p.length) { h += "<p>" + lk(p.join(" ")) + "</p>"; p = []; } };
  const fu = () => { if (ul) { h += "</ul>"; ul = false; } };
  esc(tx).split("\n").forEach(l => {
    l = l.trim();
    if (!l) { fp(); fu(); return; }
    if (l.startsWith("## ")) { fp(); fu(); if (faq) { if (open) h += "</details>"; h += "<details><summary>" + lk(l.slice(3)) + "</summary>"; open = true; } else h += "<h3>" + lk(l.slice(3)) + "</h3>"; return; }
    if (l.startsWith("- ")) { fp(); if (!ul) { h += "<ul>"; ul = true; } h += "<li>" + lk(l.slice(2)) + "</li>"; return; }
    fu(); p.push(l);
  });
  fp(); fu(); if (open) h += "</details>";
  return h;
}

const NAMES = { about: "Tentang Kami", download: "Panduan Unduh", install: "Panduan Pemasangan", privacy: "Kebijakan Privasi", faq: "Pertanyaan Umum", reviews: "Ulasan" };
for (const k of Object.keys(NAMES)) {
  let title = P["t_" + k], body = String(P["b_" + k] || "").trim();
  const m = body.match(/^#[ \t]+([^\n]+)\n?/);
  if (m) { title = m[1].trim(); body = body.slice(m[0].length).trim(); }
  if (body) setInner("i-" + k, "<h2>" + esc(title || NAMES[k]) + "</h2>" + fmt(body, k === "faq"));
}

const md = String(S.metaDesc || "").replace(/\s+/g, " ").trim();
if (md) {
  html = html.replace(/(<meta (?:name="description"|property="og:description"|name="twitter:description") content=")[^"]*(")/g, (_, a, b) => a + esc(md) + b);
  html = html.replace(/(<script type="application\/ld\+json">)([\s\S]*?)(<\/script>)/, (all, a, body, b) => {
    const j = JSON.parse(body);
    for (const x of j["@graph"] || []) if (x.description && /^(WebSite|WebPage)$/.test(x["@type"])) x.description = md;
    return a + JSON.stringify(j).replace(/</g, "\\u003c") + b;
  });
}

writeFileSync("index.html", html);
console.log("Selesai.");
