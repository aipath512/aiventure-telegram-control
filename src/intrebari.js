import { waSig } from "./index.js";
/**
 * AIVENTURE ÎNTREBĂRI PRIN TELEGRAM — v1.0 · 2026-12-13
 *
 * Adaugă întrebări și răspunsuri în ghidul https://aiventure.ro/intrebari/<domeniu>/ direct din Telegram.
 *   /intrebare            -> lipiți întrebarea și răspunsul (în oricâte mesaje), de forma:
 *                              Q: Cât costă GEO?
 *                              R: răspunsul...
 *                            (mai multe perechi Q:/R: odată sunt permise; merge și „Întrebare:” / „Răspuns:”)
 *   /verific              -> AI-ul (Workers AI) completează titlul SEO, descrierea, cuvintele cheie și capitolul
 *                            (ales DOAR din lista de capitole a registrului) și arată previzualizarea
 *   /adaug                -> scrie în registrul unic data/intrebari.json din aipath512/aiventure (un commit);
 *                            workflow-ul „intrebari” regenerează paginile, sitemap-ul și anunță IndexNow (~2 minute)
 *   /anulez               -> șterge ciorna de întrebări (dacă e deschisă; altfel ciorna de blog, ca înainte)
 * /intrebare #12      -> răspuns la întrebarea vizitatorului #12: la /adaug primește linkul pe e-mail (dacă l-a lăsat).
 * Opțional, pe un rând separat în text: „Domeniu: geo” (doar domeniile din registru) și „Sursă: https://...”.
 *
 * Textul răspunsului NU e rescris de AI: se publică exact cum l-ați trimis (se scot doar marcajele [1][2] și lista „Sources”).
 * NEVOI: KV BLOG (aceeași ca blogul), secretul GITHUB_TOKEN (deja folosit de blog), binding AI (Workers AI).
 */
export const INTREBARI_VERSION = "intrebari v1.6 · 2026-12-13";
const REPO = "aipath512/aiventure";
const BRANCH = "main";
const SITE = "https://aiventure.ro";
const REG_PATH = "data/intrebari.json";
const TTL = 7 * 24 * 3600;
const MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";

const kState = (c) => `q:state:${c}`;
const kPart = (c, id) => `q:part:${c}:${String(id).padStart(12, "0")}`;
const kPartPrefix = (c) => `q:part:${c}:`;
const kPreview = (c) => `q:preview:${c}`;

export async function intrebareOpen(env, chatId) {
  return !!(env.BLOG && await env.BLOG.get(kState(chatId)));
}

export async function intrebareCollect(env, chatId, msg) {
  if (!env.BLOG || !(await env.BLOG.get(kState(chatId)))) return false;
  const text = String(msg.text || "");
  if (!text) return false;
  await env.BLOG.put(kPart(chatId, msg.message_id), text, { expirationTtl: TTL });
  await env.BLOG.delete(kPreview(chatId));
  return true;
}

export async function intrebareCommand(env, chatId, cmd, rawText, msgId) {
  if (!env.BLOG) return "Întrebări: lipsește KV BLOG.";
  if (cmd === "/intrebare") {
    await clear(env, chatId);
    let inline = String(rawText || "").replace(/^\/intrebare(@\S+)?\s*/i, "");
    const m = inline.match(/^#\s*(\d{1,9})\b\s*/);
    let viz = null, vizLine = "";
    if (m) {
      inline = inline.slice(m[0].length);
      viz = Number(m[1]);
      const row = env.LEADS ? await env.LEADS.prepare("SELECT * FROM intrebari_vizitatori WHERE id = ?").bind(viz).first().catch(() => null) : null;
      vizLine = row ? `\n\nLegată de întrebarea vizitatorului #${viz}: „${String(row.intrebare).slice(0, 160)}”\n${row.email ? "La /adaug îi trimit linkul pe e-mail: " + row.email : "Vizitatorul nu a lăsat e-mail."}${row.telefon ? "\nLa /adaug primiți și linkul de WhatsApp: +" + row.telefon : ""}` : `\n\n⚠️ Nu găsesc întrebarea vizitatorului #${viz}.`;
      if (!row) viz = null;
    }
    await env.BLOG.put(kState(chatId), JSON.stringify({ t: Date.now(), viz }), { expirationTtl: TTL });
    if (inline.trim()) await env.BLOG.put(kPart(chatId, msgId || 1), inline, { expirationTtl: TTL });
    return "ÎNTREBARE NOUĂ ✍️\nLipiți acum întrebarea și răspunsul (în oricâte mesaje):\n\nQ: întrebarea?\nR: răspunsul...\n\nPuteți pune mai multe perechi Q:/R:. Apoi trimiteți /verific." + vizLine;
  }
  if (cmd === "/verific") return verific(env, chatId);
  if (cmd === "/adaug") return adaug(env, chatId);
  if (cmd === "/anulez") { const n = await clear(env, chatId); return n ? "Ciorna de întrebări a fost ștearsă." : "Nicio ciornă de întrebări deschisă."; }
  return "Comandă necunoscută.";
}

async function clear(env, chatId) {
  let n = 0, cursor;
  do {
    const r = await env.BLOG.list({ prefix: kPartPrefix(chatId), cursor });
    for (const k of r.keys) { await env.BLOG.delete(k.name); n++; }
    cursor = r.list_complete ? undefined : r.cursor;
  } while (cursor);
  if (await env.BLOG.get(kState(chatId))) n++;
  await env.BLOG.delete(kState(chatId));
  await env.BLOG.delete(kPreview(chatId));
  return n;
}

async function loadText(env, chatId) {
  const keys = []; let cursor;
  do {
    const r = await env.BLOG.list({ prefix: kPartPrefix(chatId), cursor });
    keys.push(...r.keys.map((k) => k.name));
    cursor = r.list_complete ? undefined : r.cursor;
  } while (cursor);
  keys.sort();
  const parts = [];
  for (const k of keys) { const v = await env.BLOG.get(k); if (v) parts.push(v); }
  return parts.join("\n");
}

// ---------- citirea perechilor Q/R ----------
const Q_RE = /^\s*(?:q|î|i|intrebare|întrebare|intrebarea|întrebarea)\s*[:.)-]\s*/i;
const R_RE = /^\s*(?:r|a|raspuns|răspuns|raspunsul|răspunsul)\s*[:.)-]\s*/i;

export function parsePairs(text) {
  let domeniu = "", sursa = "", capitol = "";
  const lines = String(text).replace(/\r/g, "").split("\n");
  const pairs = []; let cur = null, mode = "";
  for (let line of lines) {
    const d = line.match(/^\s*domeniu\s*:\s*([a-z0-9-]+)\s*$/i);
    if (d) { domeniu = d[1].toLowerCase(); continue; }
    const c = line.match(/^\s*capitol(?:ul)?\s*:\s*(\d{1,2})\b/i);
    if (c) { capitol = c[1].padStart(2, "0"); continue; }
    const s = line.match(/^\s*(?:sursa|sursă)\s*:\s*(https?:\/\/\S+)\s*$/i);
    if (s) { sursa = s[1]; continue; }
    if (/^\s*(sources|surse)\s*:?\s*$/i.test(line)) { mode = "sources"; continue; }
    if (mode === "sources") {
      const u = line.match(/https?:\/\/\S+/);
      if (u && cur && !cur.sursa) cur.sursa = u[0];
      if (!Q_RE.test(line)) continue;
    }
    if (Q_RE.test(line)) { cur = { q: line.replace(Q_RE, "").trim(), a: [] }; pairs.push(cur); mode = "q"; continue; }
    if (R_RE.test(line) && cur) { cur.a.push(line.replace(R_RE, "")); mode = "a"; continue; }
    if (!cur) continue;
    if (mode === "q" && !cur.a.length && line.trim()) cur.q += " " + line.trim();
    else if (mode === "a") cur.a.push(line);
  }
  return {
    domeniu, sursa, capitol,
    pairs: pairs.map((p) => ({
      q: p.q.replace(/\s+/g, " ").trim(),
      a: cleanAnswer(p.a.join("\n")),
      sursa: p.sursa || ""
    })).filter((p) => p.q && p.a)
  };
}

function cleanAnswer(a) {
  return String(a)
    .replace(/\s*\[(?:web|source|sursa)?:?\s*\d+(?:\s*[,–-]\s*\d+)*\]/gi, "")   // marcajele [1][2], [1, 2], [1-3], [web:3] ale Perplexity / ChatGPT
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*(?=[•▪◦*-]\s|\d{1,2}[.)]\s)/g, "\n\n")   // fiecare punct de listă sau pas numerotat = paragraf separat
    .split(/\n\s*\n+/).map((p) => p.replace(/\s*\n\s*/g, " ").replace(/^[•▪◦*]\s+/, "• ").trim()).filter(Boolean)
    .join(";;");                                   // ;; = paragraf nou în generator
}

// ---------- registrul din GitHub ----------
async function gh(env, path, opt = {}) {
  const res = await fetch(`https://api.github.com/repos/${REPO}${path}`, {
    method: opt.method || "GET",
    headers: {
      "Authorization": `Bearer ${env.GITHUB_TOKEN}`, "Accept": "application/vnd.github+json",
      "User-Agent": "aiventure-telegram-control", "X-GitHub-Api-Version": "2022-11-28",
      ...(opt.body ? { "Content-Type": "application/json" } : {})
    },
    body: opt.body ? JSON.stringify(opt.body) : undefined
  });
  if (!res.ok) {
    const t = await res.text().catch(() => "");
    throw new Error(`GitHub ${opt.method || "GET"} ${path.split("?")[0]} -> HTTP ${res.status} ${t.slice(0, 120)}`);
  }
  return res.json();
}
function b64ToUtf8(b64) {
  const bin = atob(String(b64).replace(/\n/g, ""));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder("utf-8").decode(bytes);
}
function utf8ToB64(s) {
  const u8 = new TextEncoder().encode(s);
  let b = ""; for (let i = 0; i < u8.length; i += 0x8000) b += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(b);
}
async function readRegistry(env) {
  const j = await gh(env, `/contents/${REG_PATH}?ref=${BRANCH}`);
  return { reg: JSON.parse(b64ToUtf8(j.content)), sha: j.sha };
}

export function slugify(s) {
  return String(s).normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 70).replace(/-+$/, "");
}

// ---------- AI: titlu, descriere, cuvinte cheie, capitol ----------
async function aiMeta(env, q, a, capitole) {
  const caps = Object.entries(capitole).map(([k, v]) => `${k} = ${v}`).join("\n");
  const fallback = {
    titlu_seo: q.length <= 65 ? q : q.slice(0, 62).replace(/\s+\S*$/, "") + "…",
    descriere: shortDesc(a),
    cuvinte_cheie: [],
    capitol: guessChapter(q + " " + a, capitole),
    ai: false
  };
  if (!env.AI) return fallback;
  const prompt = `Ești editor SEO pentru site-ul românesc aiventure.ro (firma AiVenture S.R.L., București).
Primești o întrebare și răspunsul ei. Întoarce DOAR un obiect JSON, fără alt text:
{"titlu_seo": "titlu de maximum 60 de caractere, în română, cu cuvântul cheie principal la început",
 "descriere": "meta description de 120-155 de caractere, în română, care rezumă răspunsul",
 "cuvinte_cheie": ["5-8 cuvinte cheie în română, așa cum le-ar căuta un patron de firmă"],
 "capitol": "codul de 2 cifre al capitolului potrivit, ales STRICT din lista de mai jos"}
Capitole:
${caps}

Întrebare: ${q}
Răspuns: ${a.replace(/;;/g, " ").slice(0, 3000)}`;
  try {
    const out = await env.AI.run(MODEL, { messages: [{ role: "user", content: prompt }], max_tokens: 500, temperature: 0.2 });
    const txt = String(out && (out.response ?? out.result ?? "") || "");
    const m = (typeof out?.response === "object") ? null : txt.match(/\{[\s\S]*\}/);
    const j = typeof out?.response === "object" ? out.response : JSON.parse(m ? m[0] : "{}");
    const cap = String(j.capitol || "").padStart(2, "0");
    return {
      titlu_seo: String(j.titlu_seo || fallback.titlu_seo).trim().slice(0, 70),
      descriere: String(j.descriere || fallback.descriere).trim().slice(0, 160),
      cuvinte_cheie: (Array.isArray(j.cuvinte_cheie) ? j.cuvinte_cheie : []).map((x) => String(x).trim()).filter(Boolean).slice(0, 8),
      capitol: capitole[cap] ? cap : fallback.capitol,
      ai: true
    };
  } catch (_) {
    return fallback;
  }
}
function shortDesc(a) {
  const t = String(a).replace(/;;/g, " ").replace(/\s+/g, " ").trim();
  return t.length <= 155 ? t : t.slice(0, 152).replace(/\s+\S*$/, "") + "…";
}
// Reguli sigure, aplicate DOAR pe întrebare, peste alegerea AI-ului.
function strongChapter(q, capitole) {
  const s = q.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  if (capitole["10"] && /\b(cat costa|cost|pret|preturi|tarif|buget|lei|euro)\b/.test(s)) return "10";
  if (capitole["07"] && /google business|fisa google|google maps|\bgbp\b/.test(s)) return "07";
  return "";
}
function guessChapter(t, capitole) {
  const s = t.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const rules = [["07", /google business|fisa google|google maps|gbp/], ["02", /diferenta|seo vs|aeo|aio|fata de seo/],
    ["10", /cost|pret|lei|buget|cat dureaza|implement|roi|garant/], ["09", /masur|scor|verific|monitoriz|search console/],
    ["06", /schema|llms\.txt|date structurate|identitat|\bcui\b/], ["08", /incredere|autoritat|recenz|dovez|mentiun/],
    ["05", /site|pagin|continut|crawler|robots/], ["03", /recomand|chatgpt|gemini|perplexity|claude|citeaz|rag/],
    ["04", /client|vanz|vizibilitat|concuren/]];
  for (const [c, re] of rules) if (capitole[c] && re.test(s)) return c;
  return Object.keys(capitole)[0];
}

// ---------- /verific ----------
async function verific(env, chatId) {
  if (!(await env.BLOG.get(kState(chatId)))) return "Nicio întrebare deschisă. Trimiteți /intrebare.";
  if (!env.GITHUB_TOKEN) return "Întrebări: lipsește secretul GITHUB_TOKEN.";
  const { domeniu, sursa, capitol, pairs } = parsePairs(await loadText(env, chatId));
  if (!pairs.length) return "Nu am găsit nicio pereche. Scrieți așa:\n\nQ: întrebarea?\nR: răspunsul...\n\nApoi /verific.";
  if (pairs.length > 10) return `Ați trimis ${pairs.length} perechi; maximum 10 odată. /anulez și trimiteți în mai multe tranșe.`;
  const { reg } = await readRegistry(env);
  const domenii = reg._meta.domenii || {};
  const dom = domeniu || Object.keys(domenii)[0];
  if (!domenii[dom]) return `Domeniul „${domeniu}” nu există în registru. Domenii: ${Object.keys(domenii).join(", ")}.`;
  const capitole = reg._meta.capitole[dom];
  const used = new Set(reg.intrebari.filter((x) => x.domeniu === dom).map((x) => x.slug));
  const usedQ = new Set(reg.intrebari.map((x) => slugify(x.q)));
  const items = [], lines = [`PREVIZUALIZARE · ${pairs.length} ${pairs.length === 1 ? "întrebare" : "întrebări"} · ghid ${domenii[dom]}`];
  for (const [i, p] of pairs.entries()) {
    const meta = await aiMeta(env, p.q, p.a, capitole);
    const rule = strongChapter(p.q, capitole);
    if (capitol && capitole[capitol]) meta.capitol = capitol;          // ales de dumneavoastră: „Capitol: 10”
    else if (rule) meta.capitol = rule;                                 // regulă sigură (ex. prețuri -> 10)
    let slug = slugify(p.q) || "intrebare", n = 2;
    const dup = usedQ.has(slugify(p.q));
    while (used.has(slug)) slug = `${slugify(p.q)}-${n++}`;
    used.add(slug);
    const item = {
      domeniu: dom, capitol: meta.capitol, slug, q: p.q, a: p.a, sursa: p.sursa || sursa || "",
      serviciu: "GEO-01", publicat: true, data: new Date().toISOString().slice(0, 10),
      titlu_seo: meta.titlu_seo, descriere: meta.descriere, cuvinte_cheie: meta.cuvinte_cheie, origine: "telegram"
    };
    items.push(item);
    lines.push("",
      `${i + 1}. ${p.q}${dup ? "\n⚠️ O întrebare asemănătoare există deja în ghid." : ""}`,
      `Capitol: ${meta.capitol} · ${capitole[meta.capitol]}`,
      `Titlu SEO: ${meta.titlu_seo}`,
      `Descriere: ${meta.descriere}`,
      `Cuvinte cheie: ${meta.cuvinte_cheie.join(", ") || "(AI indisponibil — fără)"}`,
      `Răspuns: ${p.a.split(";;").length} paragrafe, ${p.a.replace(/;;/g, " ").length} caractere`,
      `Adresa: ${SITE}/intrebari/${dom}/${slug}/`);
    if (!meta.ai) lines.push("(AI indisponibil: am completat automat, fără AI)");
  }
  await env.BLOG.put(kPreview(chatId), JSON.stringify(items), { expirationTtl: TTL });
  lines.push("", "✅ /adaug — publică pe site", "✏️ Alt capitol: trimiteți „Capitol: 10” (numărul dorit), apoi /verific", "✏️ Corectare text: trimiteți textul corectat (Q:/R:), apoi /verific", "🗑 /anulez — renunțați");
  return lines.join("\n");
}

// ---------- /adaug ----------
async function adaug(env, chatId) {
  const raw = await env.BLOG.get(kPreview(chatId));
  if (!raw) return "Întâi /verific (previzualizarea), apoi /adaug.";
  const items = JSON.parse(raw);
  let state = {}; try { state = JSON.parse(await env.BLOG.get(kState(chatId)) || "{}"); } catch (_) {}
  const { reg, sha } = await readRegistry(env);
  const used = new Set(reg.intrebari.map((x) => `${x.domeniu}/${x.slug}`));
  const added = [];
  for (const it of items) {
    let slug = it.slug, n = 2;
    while (used.has(`${it.domeniu}/${slug}`)) slug = `${it.slug}-${n++}`;
    used.add(`${it.domeniu}/${slug}`);
    reg.intrebari.push({ ...it, slug });
    added.push(`${SITE}/intrebari/${it.domeniu}/${slug}/`);
  }
  reg._meta.data = new Date().toISOString().slice(0, 10);
  const content = JSON.stringify(reg, null, 1) + "\n";
  await gh(env, `/contents/${REG_PATH}`, {
    method: "PUT",
    body: { message: `Telegram: ${added.length} ${added.length === 1 ? "întrebare nouă" : "întrebări noi"} în ghid`, content: utf8ToB64(content), sha, branch: BRANCH }
  });
  await clear(env, chatId);
  let mailLine = "";
  if (state.viz) mailLine = "\n\n" + await emailVizitator(env, state.viz, items[0], added[0]);
  return `PUBLICAT ✅ ${added.length} ${added.length === 1 ? "întrebare" : "întrebări"}.\nPaginile apar în ~2 minute (generare + sitemap + IndexNow):\n\n${added.join("\n")}${mailLine}`;
}

// ---------- e-mail către vizitatorul care a pus întrebarea (aiventure-email, Resend) ----------
const escH = (t) => String(t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
async function emailVizitator(env, viz, item, url) {
  if (!env.LEADS || !env.EMAIL) return "E-mail: neconfigurat (LEADS / EMAIL).";
  const row = await env.LEADS.prepare("SELECT * FROM intrebari_vizitatori WHERE id = ?").bind(viz).first().catch(() => null);
  if (!row) return `E-mail: nu găsesc întrebarea vizitatorului #${viz}.`;
  try { await env.LEADS.prepare("ALTER TABLE intrebari_vizitatori ADD COLUMN raspuns_url TEXT").run(); } catch (_) { /* există */ }
  await env.LEADS.prepare("UPDATE intrebari_vizitatori SET raspuns_url = ? WHERE id = ?").bind(url, viz).run().catch(() => {});
  const wa = row.telefon ? `\n📲 Trimiteți-i și pe WhatsApp: https://aiventure-telegram-control.aipath512.workers.dev/wa/${viz}/${await waSig(env, viz)}` : "";
  await env.LEADS.prepare("UPDATE intrebari_vizitatori SET stare = 'raspunsa' WHERE id = ?").bind(viz).run().catch(() => {});
  if (!row.email) return `Întrebarea vizitatorului #${viz} marcată „răspunsă” (nu a lăsat e-mail).${wa}`;
  const link = url + "?utm_source=email&utm_medium=raspuns-vizitator&utm_campaign=ghid-intrebari";
  const html = `<p>Bună ziua,</p>
<p>Ne-ați întrebat pe aiventure.ro: <em>„${escH(row.intrebare)}”</em></p>
<p>Am publicat răspunsul în ghidul nostru:<br><a href="${link}"><strong>${escH(item.q)}</strong></a></p>
<p>Dacă vreți să știți cum apare firma dumneavoastră în ChatGPT, Gemini, Claude și Perplexity, puteți solicita
<a href="https://aiventure.ro/servicii-geo/?serviciu=01&amp;utm_source=email&amp;utm_medium=raspuns-vizitator#cerere">Verificarea profesională GEO · 49 lei*</a>.</p>
<p>Cu stimă,<br>Dan Ionescu<br>Fondator, AiVenture S.R.L. · București<br>contact@aiventure.ro · WhatsApp +40 737 123 540</p>
<p style="font-size:12px;color:#777">* Prețurile sunt fără TVA. Ați primit acest e-mail pentru că ați lăsat adresa la întrebarea trimisă pe aiventure.ro. Adresa nu este folosită în alt scop.</p>`;
  const r = await env.EMAIL.trimite({ catre: row.email, subiect: "Răspunsul la întrebarea dumneavoastră · AiVenture", html, site: "aiventure.ro" }).catch((e) => ({ ok: false, eroare: String(e && e.message || e) }));
  return (r && r.ok ? `📧 E-mail trimis vizitatorului #${viz} (${row.email}).` : `⚠️ E-mailul către ${row.email} nu a plecat: ${r && r.eroare || "eroare"}.`) + wa;
}
