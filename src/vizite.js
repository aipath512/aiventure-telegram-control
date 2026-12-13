// vizite.js v1.1 · 2026-12-13 — raportul contorului de vizite aiventure.ro (tabelul vizite din D1 aiventure-leads, scris de site).
// /vizite = ieri și azi; /vizite 7 = ultimele 7 zile. Apare și în mesajul zilnic de la 8:45.
const zi = (d) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Bucharest" }).format(d);
const ETICHETE = { "om": "👤 oameni", "robot-ai": "🤖 roboți AI", "motor-cautare": "🔎 Google/Bing", "alt-robot": "⚙️ alți roboți" };

export async function raportVizite(env, zile = 1) {
  if (!env.LEADS) return "Vizite: lipsește legătura cu baza aiventure-leads.";
  const n = Math.min(Math.max(Number(zile) || 1, 1), 90);
  const azi = zi(new Date());
  const de = zi(new Date(Date.now() - n * 86400000));
  const pana = n === 1 ? de : azi;   // 1 = doar ieri; N = ultimele N zile, cu azi inclus
  try {
    // corecție unică: primele ~40 de minute din 13.12.2026 au numărat drept „oameni” ~260 de pagini citite de auditorul automat AiVenture
    if (env.BLOG && !(await env.BLOG.get("vizite:corectie-20261213"))) {
      await env.LEADS.prepare("DELETE FROM vizite WHERE zi = '2026-12-13'").run();
      await env.BLOG.put("vizite:corectie-20261213", new Date().toISOString());
    }
    const tot = await env.LEADS.prepare("SELECT tip, SUM(n) s FROM vizite WHERE zi BETWEEN ?1 AND ?2 GROUP BY tip").bind(de, pana).all();
    const ghid = await env.LEADS.prepare("SELECT tip, SUM(n) s FROM vizite WHERE zi BETWEEN ?1 AND ?2 AND pagina LIKE '/intrebari/%' GROUP BY tip").bind(de, pana).all();
    const top = await env.LEADS.prepare("SELECT pagina, SUM(n) s FROM vizite WHERE zi BETWEEN ?1 AND ?2 AND tip = 'om' AND pagina LIKE '/intrebari/geo/%/' GROUP BY pagina ORDER BY s DESC LIMIT 3").bind(de, pana).all();
    const ai = await env.LEADS.prepare("SELECT pagina, SUM(n) s FROM vizite WHERE zi BETWEEN ?1 AND ?2 AND tip = 'robot-ai' GROUP BY pagina ORDER BY s DESC LIMIT 3").bind(de, pana).all();
    const azis = await env.LEADS.prepare("SELECT SUM(n) s FROM vizite WHERE zi = ?1 AND tip = 'om'").bind(azi).first();
    const fmt = (rows) => { const m = Object.fromEntries((rows.results || []).map((r) => [r.tip, r.s])); return ["om", "robot-ai", "motor-cautare", "alt-robot"].map((t) => `${ETICHETE[t]}: ${m[t] || 0}`).join(" · "); };
    const titlu = n === 1 ? `👁 VIZITE IERI (${de})` : `👁 VIZITE ULTIMELE ${n} ZILE (${de} → ${azi})`;
    const lines = [titlu, `Ghidul de întrebări: ${fmt(ghid)}`, `Tot site-ul: ${fmt(tot)}`];
    if ((top.results || []).length) lines.push("Cele mai citite întrebări (oameni):", ...top.results.map((r, i) => `${i + 1}. ${r.pagina.replace("/intrebari/geo/", "").replace(/\/$/, "")} — ${r.s}`));
    if ((ai.results || []).length) lines.push("Ce citesc roboții AI:", ...ai.results.map((r, i) => `${i + 1}. ${r.pagina} — ${r.s}`));
    lines.push(`Azi până acum: ${(azis && azis.s) || 0} oameni pe site.`);
    return lines.join("\n");
  } catch (e) {
    if (/no such table/i.test(String(e && e.message))) return "👁 Contorul de vizite a pornit azi; prima cifră apare după primele vizite.";
    return "Vizite: eroare la citire.";
  }
}
