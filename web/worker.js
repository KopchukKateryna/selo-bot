const ASSETS = "https://raw.githubusercontent.com/KopchukKateryna/selo-bot/master/web/";
async function asset(env, name, type) {
  const base = env.ASSETS_URL || ASSETS;
  const r = await fetch(base + name, {cf: {cacheTtl: 300, cacheEverything: true}});
  if (!r.ok) throw new Error("asset " + name + " " + r.status);
  return type === "text" ? r.text() : r.arrayBuffer();
}
// тестова версія сторінки (/dev) — з гілки dev, кеш 30 с
const ASSETS_DEV = "https://raw.githubusercontent.com/KopchukKateryna/selo-bot/dev/web/";
async function devPage() {
  const r = await fetch(ASSETS_DEV + "page.html", {cf: {cacheTtl: 30, cacheEverything: true}});
  if (!r.ok) throw new Error("dev page " + r.status);
  const t = await r.text();
  const badge = '<div style="position:fixed;left:50%;top:calc(env(safe-area-inset-top) + 2px);transform:translateX(-50%);z-index:99;background:#E8A317;color:#111;font:800 12px system-ui;padding:3px 10px;border-radius:9px;pointer-events:none">ТЕСТОВА ВЕРСІЯ</div>';
  return t.replace(/<body([^>]*)>/, "<body$1>" + badge).replace('<meta name="viewport"', '<meta name="robots" content="noindex"><meta name="viewport"');
}
// перевірка: чи пускає ДТЕК запити прямо з Cloudflare (лише читання, з ключем статистики)
async function dtekTest() {
  const base = "https://www.dtek-krem.com.ua", out = {}, t0 = Date.now();
  const H = {"user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36", "accept-language": "uk,en;q=0.9"};
  try {
    const r = await fetch(base + "/ua/shutdowns", {headers: {...H, accept: "text/html"}, redirect: "manual"});
    const html = await r.text();
    const csrf = (html.match(/<meta name="csrf-token" content="([^"]+)"/) || [])[1] || "";
    const ck = [];
    for (const [k, v] of r.headers) if (k === "set-cookie") ck.push(v.split(";")[0]);
    out.page = {status: r.status, ms: Date.now() - t0, len: html.length, csrf: !!csrf, cookies: ck.map(c => c.split("=")[0]), incapsula: /incapsula|_Incapsula_Resource|Request unsuccessful/i.test(html), title: (html.match(/<title>([^<]*)/) || [])[1] || ""};
    if (csrf) {
      const t1 = Date.now();
      const body = new URLSearchParams({"method": "getHomeNum", "data[0][name]": "city", "data[0][value]": "с. Наливайківка", "data[1][name]": "street", "data[1][value]": "вул. Центральна"});
      const a = await fetch(base + "/ua/ajax", {method: "POST", body, headers: {...H, accept: "application/json, text/javascript, */*; q=0.01", "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
        "x-requested-with": "XMLHttpRequest", "x-csrf-token": csrf, origin: base, referer: base + "/ua/shutdowns", cookie: ck.join("; ")}});
      const at = await a.text(); let j = null; try { j = JSON.parse(at); } catch (e) {}
      out.ajax = {status: a.status, ms: Date.now() - t1, json: !!j, keys: j ? Object.keys(j).slice(0, 12) : [], house1: !!(j && j.data && j.data["1"]), group: j && j.data && j.data["1"] ? j.data["1"].sub_type_reason : null, hasFact: !!(j && j.fact), snippet: j ? "" : at.slice(0, 200)};
    }
  } catch (e) { out.error = String(e && e.message || e); }
  return out;
}
let LASTPAGE = null;
const PAGE_BACKUP = "https://selo-bot.backup/page.html";
async function pageHtml(env, ctx) {
  try {
    const page = await asset(env, "page.html", "text");
    if (page !== LASTPAGE && page.indexOf("</html>") > 0) {
      LASTPAGE = page;
      ctx.waitUntil(caches.default.put(new Request(PAGE_BACKUP), new Response(page, {headers: {"content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=2592000"}})).catch(() => {}));
    }
    return page;
  } catch (e) {
    if (LASTPAGE) return LASTPAGE;
    const hit = await caches.default.match(new Request(PAGE_BACKUP)).catch(() => null);
    if (hit) return hit.text();
    throw e;
  }
}
const LAT = 50.476, LON = 29.70;
const GROUPS = ["6.2", "5.1", "5.2", "1.1"];
const DARK_MS = 2 * 3600 * 1000, BACK_MS = 3600 * 1000;
const KEEP_MS = 30 * 60 * 1000;
const json = (o, status = 200, extra = {}) => new Response(JSON.stringify(o), {status, headers: {"content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extra}});
function kyivDate(d = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {timeZone: "Europe/Kyiv", year: "numeric", month: "2-digit", day: "2-digit"}).format(d);
}
function addDay(key, n) { const [y, m, d] = key.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); }
function offMin(iv) { return (iv || []).reduce((a, o) => a + (o[2] === "maybe" ? 0 : o[1] - o[0]), 0); }
function getCookie(req, name) {
  const c = req.headers.get("cookie") || "";
  const m = c.match(new RegExp("(?:^|;\\s*)" + name + "=([^;]+)"));
  return m ? decodeURIComponent(m[1]) : null;
}
function access(req, env, url) {
  const code = env.ACCESS_CODE;
  if (!code) return {ok: true, k: ""};
  const k = url.searchParams.get("k");
  if (k && k === code) return {ok: true, k, set: true};
  if (getCookie(req, "selo") === code) return {ok: true, k: code};
  return {ok: false};
}
const DENY = "<!doctype html><html lang=\"uk\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>Сяйво Наливайківки</title>\n" +
  "<style>body{margin:0;font-family:system-ui,sans-serif;background:#F2F4F7;color:#101A26;display:flex;min-height:100vh;align-items:center;justify-content:center;text-align:center;padding:24px}\n" +
  "@media(prefers-color-scheme:dark){body{background:#0E1621;color:#F1F5FA}}h1{font-size:28px}p{font-size:20px;line-height:1.4;max-width:420px}</style></head>\n" +
  "<body><div><h1>Сяйво Наливайківки</h1><p>Відкрийте, будь ласка, посилання, яке вам надіслали сусіди чи староста.</p></div></body></html>";
// час останньої вдалої перевірки ДТЕК пишемо в базу при кожному приході скрапера (KV пишеться рідше — лише при змінах або раз на 30 хв)
async function markChecked(env, iso, key = "checked") {
  try { const db = await sdb(env); if (db) await db.prepare("INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(key, iso).run(); } catch (e) { console.log("meta error", String(e)); }
}
async function lastCheck(env, s) {
  let t = s.checked_at || null;
  try { const db = await sdb(env); const r = db && await db.prepare("SELECT v FROM meta WHERE k = 'checked'").first(); if (r && r.v && (!t || r.v > t)) t = r.v; } catch (e) {}
  return t;
}
// стан графіка: основна копія — у базі D1 (однакова одразу в усіх дата-центрах Cloudflare),
// запасна — у KV (KV між дата-центрами доходить із запізненням до хвилини)
async function readState(env) {
  try {
    const db = await sdb(env);
    const r = db && await db.prepare("SELECT v FROM meta WHERE k = 'state'").first();
    if (r && r.v) return JSON.parse(r.v);
  } catch (e) { console.log("state read (D1)", String(e)); }
  return (await env.STATE.get("state", "json")) || {days: {}, hist: {}, notice: null, outage: null};
}
async function saveState(env, st) {
  const txt = JSON.stringify(st);
  try { const db = await sdb(env); if (db) await db.prepare("INSERT INTO meta (k, v) VALUES ('state', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(txt).run(); }
  catch (e) { console.log("state write (D1)", String(e)); }
  await env.STATE.put("state", txt);
}
const GH_ISS = "https://token.actions.githubusercontent.com";
let JWKS = null, JWKS_AT = 0;
function b64u(s) { s = s.replace(/-/g, "+").replace(/_/g, "/"); while (s.length % 4) s += "="; const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; }
async function ghOidcOk(tok, env) {
  try {
    const parts = tok.split("."); if (parts.length !== 3) return false;
    const dec = x => JSON.parse(new TextDecoder().decode(b64u(x)));
    const hdr = dec(parts[0]), pl = dec(parts[1]), now = Date.now() / 1000;
    const repo = (env.GH_REPO || "KopchukKateryna/selo-bot").toLowerCase();
    if (pl.iss !== GH_ISS || pl.aud !== "selo-bot" || String(pl.repository || "").toLowerCase() !== repo) return false;
    if (!(pl.exp > now) || (pl.iat && pl.iat > now + 120) || hdr.alg !== "RS256") return false;
    if (!JWKS || Date.now() - JWKS_AT > 3600e3 || !JWKS.some(k => k.kid === hdr.kid)) {
      const r = await fetch(GH_ISS + "/.well-known/jwks", {cf: {cacheTtl: 3600}});
      JWKS = (await r.json()).keys || []; JWKS_AT = Date.now();
    }
    const jwk = JWKS.find(k => k.kid === hdr.kid); if (!jwk) return false;
    const key = await crypto.subtle.importKey("jwk", {kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true}, {name: "RSASSA-PKCS1-v1_5", hash: "SHA-256"}, false, ["verify"]);
    return await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64u(parts[2]), new TextEncoder().encode(parts[0] + "." + parts[1]));
  } catch (e) { return false; }
}
async function ingest(req, env) {
  const auth = req.headers.get("authorization") || "", tok = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  const okTok = env.INGEST_TOKEN && tok === env.INGEST_TOKEN;
  if (!tok || (!okTok && !(await ghOidcOk(tok, env)))) return json({ok: false, error: "unauthorized"}, 401);
  let body;
  try { body = await req.json(); } catch (e) { return json({ok: false, error: "bad json"}, 400); }
  const prev = await readState(env);
  const now = new Date(), today = kyivDate(now);
  if (body.notice_only) {
    if (!body.notice || typeof body.notice !== "object") return json({ok: false, error: "no notice"}, 400);
    if (JSON.stringify(prev.notice || null) === JSON.stringify(body.notice)) return json({ok: true, written: false});
    await saveState(env, {...prev, notice: body.notice, updated_at: now.toISOString(), writtenAt: now.toISOString()});
    return json({ok: true, written: true, changed: true});
  }
  const next = {...prev};
  // запасний графік (kyivshchyna.info): лише сьогодні; показуємо його тільки коли графіка ДТЕК немає
  if (body.backup && typeof body.backup === "object" && body.backup.day === today && body.backup.groups) {
    const g = {};
    for (const name of GROUPS) { const v = body.backup.groups[name];
      if (Array.isArray(v) && v.length && v.every(x => Array.isArray(x) && x[0] >= 0 && x[1] <= 1440 && x[0] < x[1])) g[name] = v.map(x => [+x[0], +x[1], "off"]); }
    const b = {day: today, updated: /^\d{2}:\d{2}$/.test(body.backup.updated || "") ? body.backup.updated : null, emergency: !!body.backup.emergency, g};
    const {at, ...old} = prev.alt || {};
    if (JSON.stringify(old) !== JSON.stringify(b) || !at || now - new Date(at) > 3600e3) next.alt = {...b, at: now.toISOString()};
  }
  // коли скрапер справді перевірив Київщину Інфо (між запитами до неї він тримає копію до 5 хв)
  if (body.backup) await markChecked(env, Date.parse(body.backup.at) <= now ? new Date(body.backup.at).toISOString() : now.toISOString(), "ki");
  next.none = !!(body.ok && body.none);
  if (next.none) {
    // ДТЕК відповів, але графіка на сьогодні немає; отриманий раніше графік не чіпаємо
    next.outage = body.outage || null;
    next.err = null;
    next.checked_at = now.toISOString();
  } else if (body.ok && body.days && typeof body.days === "object") {
    const norm = (src, old) => {
      const days = {};
      for (const [k, v] of Object.entries(src)) {
        if (/^\d{4}-\d{2}-\d{2}$/.test(k) && Array.isArray(v) && k >= today)
          days[k] = v.filter(x => Array.isArray(x) && x.length >= 3).map(x => [Math.max(0, Math.min(1440, +x[0])), Math.max(0, Math.min(1440, +x[1])), x[2] === "maybe" ? "maybe" : "off"]);
      }
      for (const [k, v] of Object.entries(old || {})) if (k >= today && !days[k] && k === addDay(today, 1)) days[k] = v;
      return days;
    };
    const histOf = (days, old) => {
      const hist = {...(old || {})};
      for (const [k, v] of Object.entries(days)) if (k === today) hist[k] = offMin(v);
      for (const k of Object.keys(hist)) if (k < addDay(today, -10)) delete hist[k];
      return hist;
    };
    const days = norm(body.days, prev.days);
    next.days = days;
    next.outage = body.outage || null;
    if (body.notice !== undefined && body.notice !== null) next.notice = body.notice;
    if (body.group) next.group = String(body.group).replace(/^GPV/i, "");
    next.hist = histOf(days, prev.hist);
    // інші черги села (скрапер бере їх тим самим запитом); старий скрапер без них — лишаємо, що було
    if (body.groups && typeof body.groups === "object") {
      const g = {};
      for (const name of GROUPS) {
        const src = body.groups[name];
        if (name === (next.group || "6.2") || !src || typeof src !== "object") continue;
        const old = (prev.g || {})[name] || {};
        const d = norm(src, old.days);
        g[name] = {days: d, hist: histOf(d, old.hist)};
      }
      next.g = g;
    }
    const pair = d => JSON.stringify([(d || {})[today] || null, (d || {})[addDay(today, 1)] || null]);
    const chg = {...(prev.chg || {})}, mainG = next.group || "6.2";
    if (pair(prev.days) !== pair(next.days)) chg[mainG] = now.toISOString();
    for (const [name, v] of Object.entries(next.g || {})) if (pair(((prev.g || {})[name] || {}).days) !== pair(v.days)) chg[name] = now.toISOString();
    next.chg = chg;
    next.err = null;
    next.checked_at = now.toISOString();
  } else {
    next.err = String(body.error || "помилка скрапера").slice(0, 300);
    next.errAt = now.toISOString();
  }
  if (body.ok && next.checked_at) await markChecked(env, next.checked_at);
  else if (!body.ok) await markChecked(env, now.toISOString(), "tried");
  const sig = o => JSON.stringify([o.days, o.outage, o.notice, o.group, o.hist, o.err, o.g || null, o.alt || null, !!o.none]);
  const changed = sig(prev) !== sig(next);
  const stale = !prev.writtenAt || now - new Date(prev.writtenAt) > KEEP_MS;
  if (changed || (body.ok && stale)) {
    next.writtenAt = now.toISOString();
    if (changed) next.updated_at = now.toISOString();
    await saveState(env, next);
    return json({ok: true, written: true, changed});
  }
  return json({ok: true, written: false});
}
async function metaAt(env, k) {
  try { const db = await sdb(env); const r = db && await db.prepare("SELECT v FROM meta WHERE k = ?").bind(k).first(); if (r && r.v) return r.v; } catch (e) {}
  return null;
}
// офіційного графіка на сьогодні немає: Київщина Інфо -> чекаємо. null — графік ДТЕК є
function altView(s, group, days, today, checkAt, nowMs = Date.now()) {
  if (days[today]) return null;
  const out = {day: today, group, checked: s.err ? "blocked" : "none", checkAt: checkAt || null}, b = s.alt;
  out.em = !!(s.notice && s.notice.active && s.notice.noSchedule); // екстрені: зі слів ДТЕК (сайт або Telegram-канал)
  if (b && b.day === today && nowMs - Date.parse(b.at) < 3 * 3600e3) {
    if (b.emergency) return {...out, mode: "emergency", updated: b.updated};
    if (b.g[group]) return {...out, mode: "backup", iv: b.g[group], updated: b.updated};
  }
  return {...out, mode: "wait"};
}
async function apiState(env, g) {
  const s = await readState(env);
  const today = kyivDate();
  const main = s.group || "6.2";
  const group = GROUPS.indexOf(g) >= 0 ? g : main;
  const src = group === main ? s : ((s.g || {})[group] || {days: {}, hist: {}});
  const days = {};
  for (const [k, v] of Object.entries(src.days || {})) if (k >= today) days[k] = v;
  const dk = await darkCount(env);
  const chk = await lastCheck(env, s);
  const tried = [chk, await metaAt(env, "tried")].filter(Boolean).sort().pop() || null; // остання перевірка ДТЕК, навіть якщо він не пустив
  const alt = altView(s, group, days, today, tried);
  if (alt) alt.kiAt = await metaAt(env, "ki");
  return {ok: true, group, days, alt, notice: s.notice || null, outage: s.outage || null,
    hist: src.hist || {}, checked_at: chk, tried_at: tried, updated_at: s.updated_at || null, changed_at: (s.chg || {})[group] || null, err: s.err || null, dark: dk.n, back: dk.b};
}
// «У мене світла немає» / «світло з'явилось»: один запис на браузер (анонімний номер).
// st = 1 — світла немає (діє 2 години), st = 0 — світло з'явилось (рахуємо за останню годину)
async function darkCount(env) {
  try {
    const db = await sdb(env); if (!db) return {n: 0, b: 0};
    const now = Date.now();
    const r = await db.prepare("SELECT SUM(st = 1 AND ts > ?) AS n, SUM(st = 0 AND ts > ?) AS b FROM dark").bind(now - DARK_MS, now - BACK_MS).first();
    return {n: (r && r.n) || 0, b: (r && r.b) || 0};
  } catch (e) { return {n: 0, b: 0}; }
}
async function dark(req, env) {
  let b; try { b = await req.json(); } catch (e) { return json({ok: false, error: "bad json"}, 400); }
  const uid = String(b.uid || "");
  if (!/^[a-z0-9-]{8,40}$/.test(uid) || /bot|crawl|spider|preview/i.test(req.headers.get("user-agent") || "")) return json({ok: false, error: "bad request"}, 400);
  const db = await sdb(env); if (!db) return json({ok: false, error: "немає бази"}, 503);
  const now = Date.now();
  // запобіжник від накрутки: не більше 60 нових позначок за 10 хвилин на все село (свою позначку змінити можна завжди)
  const burst = await db.prepare("SELECT COUNT(*) AS n, SUM(uid = ?) AS me FROM dark WHERE ts > ?").bind(uid, now - 600000).first();
  if (((burst && burst.n) || 0) < 60 || (burst && burst.me))
    await db.prepare("INSERT INTO dark (uid, ts, st) VALUES (?, ?, ?) ON CONFLICT(uid) DO UPDATE SET ts = excluded.ts, st = excluded.st").bind(uid, now, b.on ? 1 : 0).run();
  await db.prepare("DELETE FROM dark WHERE ts < ?").bind(now - 86400000).run();
  const dk = await darkCount(env);
  return json({ok: true, n: dk.n, b: dk.b});
}
// нагляд за скрапером: якщо графік давно не оновлювався — повідомлення в Telegram (лише коли задано секрети ALERT_BOT_TOKEN і ALERT_CHAT_ID)
const WATCH_MS = 75 * 60 * 1000;
async function watch(env, fetcher = fetch) {
  if (!env.ALERT_BOT_TOKEN || !env.ALERT_CHAT_ID) return "off";
  const s = await readState(env);
  const w = (await env.STATE.get("watch", "json")) || {};
  const chk = await lastCheck(env, s);
  const age = chk ? Date.now() - Date.parse(chk) : Infinity;
  const down = age > WATCH_MS;
  if (down === !!w.down) return "same";
  const text = down
    ? "⚠️ Сяйво Наливайківки: графік не оновлюється" + (isFinite(age) ? " уже " + Math.round(age / 60000) + " хв" : "") + ".\nСкрапер у GitHub, схоже, зупинився." + (s.err ? "\nОстання помилка: " + s.err : "")
    : "✅ Сяйво Наливайківки: графік знову оновлюється.";
  const r = await fetcher("https://api.telegram.org/bot" + env.ALERT_BOT_TOKEN + "/sendMessage", {method: "POST", headers: {"content-type": "application/json"},
    body: JSON.stringify({chat_id: env.ALERT_CHAT_ID, text})});
  if (!r.ok) { console.log("watch: telegram", r.status); return "fail"; }
  await env.STATE.put("watch", JSON.stringify({down, at: new Date().toISOString()}));
  return down ? "down" : "up";
}
async function apiWeather() {
  const u = new URL("https://api.open-meteo.com/v1/forecast");
  u.search = new URLSearchParams({
    latitude: LAT, longitude: LON, timezone: "Europe/Kyiv", wind_speed_unit: "ms", forecast_days: "3", forecast_hours: "14",
    current: "temperature_2m,apparent_temperature,weather_code,wind_speed_10m,is_day",
    hourly: "temperature_2m,precipitation_probability,precipitation,weather_code,is_day",
    daily: "weather_code,temperature_2m_max,temperature_2m_min,rain_sum,showers_sum,snowfall_sum,wind_gusts_10m_max",
  }).toString();
  const r = await fetch(u.toString(), {cf: {cacheTtl: 1800, cacheEverything: true}});
  if (!r.ok) throw new Error("open-meteo " + r.status);
  const j = await r.json();
  const c = j.current || {}, h = j.hourly || {}, d = j.daily || {};
  const hourly = (h.time || []).map((t, i) => ({time: t.slice(11, 16), t: h.temperature_2m[i], pp: h.precipitation_probability ? h.precipitation_probability[i] || 0 : 0,
    pr: h.precipitation ? h.precipitation[i] || 0 : 0, code: h.weather_code[i], day: h.is_day ? h.is_day[i] === 1 : true}));
  const daily = (d.time || []).map((t, i) => ({date: t, min: d.temperature_2m_min[i], max: d.temperature_2m_max[i], code: d.weather_code[i],
    rain: (d.rain_sum ? d.rain_sum[i] || 0 : 0) + (d.showers_sum ? d.showers_sum[i] || 0 : 0), snow: d.snowfall_sum ? d.snowfall_sum[i] || 0 : 0, gust: d.wind_gusts_10m_max ? d.wind_gusts_10m_max[i] || 0 : 0}));
  return {ok: true, current: {t: c.temperature_2m, feels: c.apparent_temperature, code: c.weather_code, wind: c.wind_speed_10m, day: c.is_day === 1}, hourly, daily};
}
let DBREADY = false;
async function sdb(env) {
  if (!env.DB) return null;
  if (!DBREADY) {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS hits (ts INTEGER, day TEXT, hour INTEGER, uid TEXT, ev TEXT, sa INTEGER, dev TEXT, fs INTEGER)").run();
    await env.DB.prepare("CREATE INDEX IF NOT EXISTS hits_day ON hits(day)").run();
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS dark (uid TEXT PRIMARY KEY, ts INTEGER, st INTEGER)").run();
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT)").run();
    DBREADY = true;
  }
  return env.DB;
}
function kyivHour(d = new Date()) { return +new Intl.DateTimeFormat("en-GB", {timeZone: "Europe/Kyiv", hour: "2-digit", hourCycle: "h23"}).format(d); }
async function hit(req, env) {
  let b; try { b = await req.json(); } catch (e) { return new Response(null, {status: 204}); }
  const uid = String(b.uid || ""), ev = String(b.ev || "");
  // «не рахувати цей телефон» (5 торкань заголовка): не записуємо і прибираємо старі візити цього браузера
  if (b.me && /^[a-z0-9-]{8,40}$/.test(uid)) { const db0 = await sdb(env); if (db0) await db0.prepare("DELETE FROM hits WHERE uid = ?").bind(uid).run(); return new Response(null, {status: 204}); }
  if (!/^[a-z0-9-]{8,40}$/.test(uid) || ["open", "tour", "font", "share"].indexOf(ev) < 0) return new Response(null, {status: 204});
  if (/bot|crawl|spider|preview/i.test(req.headers.get("user-agent") || "")) return new Response(null, {status: 204});
  try { if (new URL(req.headers.get("referer") || "https://x/").pathname.startsWith("/dev")) return new Response(null, {status: 204}); } catch (e) {}
  const dev = ["ios", "android", "desktop"].indexOf(b.dev) >= 0 ? b.dev : "other";
  const db = await sdb(env); if (!db) return new Response(null, {status: 204});
  const now = new Date();
  await db.prepare("INSERT INTO hits (ts, day, hour, uid, ev, sa, dev, fs) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(now.getTime(), kyivDate(now), kyivHour(now), uid, ev, b.sa ? 1 : 0, dev, Math.max(0, Math.min(4, +b.fs || 0))).run();
  return new Response(null, {status: 204});
}
function statsAccess(req, env, url) {
  const key = env.STATS_KEY; if (!key) return {ok: false};
  const k = url.searchParams.get("k");
  if (k && k === key) return {ok: true, set: true};
  return {ok: getCookie(req, "selost") === key};
}
async function apiStats(env) {
  const db = await sdb(env); if (!db) return {ok: false, error: "немає бази"};
  const today = kyivDate(), from = addDay(today, -13);
  const all = r => (r.results || []);
  const q = (sql, ...a) => db.prepare(sql).bind(...a).all().then(all);
  const one = async (sql, ...a) => (await q(sql, ...a))[0] || {};
  const st = await readState(env);
  const [tot, days, first, sa, dev, tour, big, hours, share] = await Promise.all([
    one("SELECT COUNT(DISTINCT uid) AS users, SUM(ev = 'open') AS opens FROM hits"),
    q("SELECT day, SUM(ev = 'open') AS opens, COUNT(DISTINCT uid) AS users FROM hits WHERE day >= ? GROUP BY day", from),
    q("SELECT f AS day, COUNT(*) AS n FROM (SELECT uid, MIN(day) AS f FROM hits GROUP BY uid) WHERE f >= ? GROUP BY f", from),
    q("SELECT sa, COUNT(*) AS opens, COUNT(DISTINCT uid) AS users FROM hits WHERE ev = 'open' AND day >= ? GROUP BY sa", from),
    q("SELECT dev, COUNT(DISTINCT uid) AS users FROM hits WHERE day >= ? GROUP BY dev", from),
    one("SELECT COUNT(DISTINCT uid) AS users FROM hits WHERE ev = 'tour'"),
    one("SELECT COUNT(DISTINCT uid) AS users FROM hits WHERE fs >= 2"),
    q("SELECT hour, COUNT(*) AS opens FROM hits WHERE ev = 'open' AND day >= ? GROUP BY hour", addDay(today, -6)),
    one("SELECT COUNT(DISTINCT uid) AS users FROM hits WHERE ev = 'share'"),
  ]);
  const nf = {}; first.forEach(r => nf[r.day] = r.n);
  const dm = {}; days.forEach(r => dm[r.day] = r);
  const series = []; for (let i = 13; i >= 0; i--) { const d = addDay(today, -i); series.push({day: d, opens: (dm[d] || {}).opens || 0, users: (dm[d] || {}).users || 0, fresh: nf[d] || 0}); }
  return {ok: true, today, total: {users: tot.users || 0, opens: tot.opens || 0}, series, sa, dev, tour: tour.users || 0, bigFont: big.users || 0, hours, share: share.users || 0, dark: (await darkCount(env)).n,
    scraper: {checked_at: await lastCheck(env, st), err: st.err || null, errAt: st.errAt || null}};
}
const STATS_PAGE = "<!doctype html><html lang=\"uk\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><meta name=\"color-scheme\" content=\"light dark\"><title>Статистика · Сяйво Наливайківки</title><link rel=\"icon\" type=\"image/svg+xml\" href=\"/favicon.svg\"><link href=\"https://fonts.googleapis.com/css2?family=Onest:wght@400;600;800&display=swap\" rel=\"stylesheet\"><style>" +
  ":root{--bg:#F2F4F7;--surface:#fff;--ink:#14202E;--muted:#66758A;--line:#E3E8EE;--accent:#3566D6;--on:#1F8A70;--warm:#E39A1C}@media(prefers-color-scheme:dark){:root{--bg:#0E1621;--surface:#152233;--ink:#E6ECF3;--muted:#8FA0B5;--line:#22324A;--accent:#6E9BFF;--on:#35B88F;--warm:#F0B44A}}" +
  "*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font-family:Onest,system-ui,sans-serif;font-size:15px}.wrap{max-width:1100px;margin:0 auto;padding:16px}h1{margin:4px 0 2px;font-size:22px;text-align:center}.sub{text-align:center;color:var(--muted);font-size:13px;margin:0 0 14px}" +
  ".grid{display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(150px,1fr))}.card{background:var(--surface);border-radius:16px;padding:14px 16px}.card h2{margin:0 0 10px;font-size:15px}.k span{display:block;color:var(--muted);font-size:12.5px}.k b{font-size:28px;font-weight:800;font-variant-numeric:tabular-nums}.k small{display:block;color:var(--muted);font-size:12px}" +
  ".row2{display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));margin-top:12px}.bars{display:flex;align-items:flex-end;gap:4px;height:150px;margin-top:6px}.bars div{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;height:100%;min-width:0}.bars .p{display:flex;align-items:flex-end;gap:2px;width:100%;flex:1}.bars i,.bars u{display:block;flex:1;border-radius:3px 3px 0 0;background:var(--accent)}.bars u{background:var(--on)}.bars em{font-style:normal;font-size:10.5px;color:var(--muted);margin-top:4px;white-space:nowrap}.bars em s{text-decoration:none}@media(max-width:600px){.bars em s{display:none}}.bars b{font-size:11px;font-variant-numeric:tabular-nums}" +
  ".lg{display:flex;gap:14px;font-size:12.5px;color:var(--muted);margin-top:8px}.lg i{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:5px;vertical-align:-1px}.sh{display:flex;align-items:center;gap:10px;margin:8px 0;font-size:14px}.sh span{width:120px;flex:none}.sh .b{flex:1;height:14px;border-radius:7px;background:var(--line);overflow:hidden}.sh .b i{display:block;height:100%;background:var(--accent)}.sh b{width:92px;flex:none;text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}.sh b small{color:var(--muted);font-weight:600}@media(max-width:600px){.sh span{width:104px}}" +
  ".hrs{display:grid;grid-template-columns:repeat(24,1fr);gap:2px;align-items:end;height:90px}.hrs i{display:block;border-radius:2px 2px 0 0;background:var(--warm)}.hx{display:grid;grid-template-columns:repeat(24,1fr);font-size:10px;color:var(--muted);margin-top:3px}.note{color:var(--muted);font-size:12.5px;margin-top:14px;text-align:center}</style></head><body><div class=\"wrap\"><h1>📊 Статистика Сяйва Наливайківки</h1><p class=\"sub\" id=\"sub\">завантаження…</p><div id=\"app\"></div>" +
  "<p class=\"note\">Люди рахуються за анонімним номером браузера (без імен, телефонів і IP). Один телефон = одна людина, навіть якщо відкриває багато разів.</p></div><script>" +
  "function n(x){return String(x||0)}function pct(a,b){return b?Math.round(a*100/b)+'%':'—'}var DW=['Нд','Пн','Вт','Ср','Чт','Пт','Сб'];" +
  "fetch('/api/stats',{cache:'no-store'}).then(function(r){return r.json()}).then(function(s){if(!s.ok){document.getElementById('sub').textContent='Немає даних: '+(s.error||'');return}" +
  "var t=s.series[s.series.length-1],y=s.series[s.series.length-2]||{},mx=Math.max.apply(null,s.series.map(function(d){return Math.max(d.opens,d.users,1)}));" +
  "document.getElementById('sub').textContent='Оновлено '+new Date().toLocaleTimeString('uk-UA',{hour:'2-digit',minute:'2-digit'})+' · дані з першого дня роботи Сяйва села';" +
  "var sc=s.scraper||{},sa2=sc.checked_at?Math.round((Date.now()-Date.parse(sc.checked_at))/60000):null,bad=sa2===null||sa2>75;" +
  "var hc='<div class=\"card\" style=\"margin-bottom:12px;border:2px solid '+(bad?'#C8402B':'transparent')+'\"><b>'+(bad?'⚠️ Графік ДТЕК не оновлюється':'✓ Графік ДТЕК оновлюється')+'</b> <span style=\"color:var(--muted)\">· остання перевірка '+(sa2===null?'— ще не було':sa2<1?'щойно':sa2<60?sa2+' хв тому':Math.floor(sa2/60)+' год тому')+(sc.err?' · помилка: '+String(sc.err).replace(/</g,'&lt;'):'')+'</span></div>';" +
  "var h=hc+'<div class=\"grid\"><div class=\"card k\"><span>Усього людей</span><b>'+n(s.total.users)+'</b><small>за весь час</small></div><div class=\"card k\"><span>Сьогодні відкривали</span><b>'+n(t.opens)+'</b><small>учора '+n(y.opens)+'</small></div><div class=\"card k\"><span>Людей сьогодні</span><b>'+n(t.users)+'</b><small>учора '+n(y.users)+'</small></div><div class=\"card k\"><span>Нових сьогодні</span><b>'+n(t.fresh)+'</b><small>учора '+n(y.fresh)+'</small></div></div>';" +
  "h+='<div class=\"row2\"><div class=\"card\"><h2>Останні 14 днів</h2><div class=\"bars\">'+s.series.map(function(d){var p=d.day.split('-'),w=DW[new Date(Date.UTC(+p[0],+p[1]-1,+p[2])).getUTCDay()];return '<div title=\"'+d.day+': відкриттів '+d.opens+', людей '+d.users+', нових '+d.fresh+'\"><b>'+(d.opens||'')+'</b><span class=\"p\"><i style=\"height:'+(d.opens/mx*100)+'%\"></i><u style=\"height:'+(d.users/mx*100)+'%\"></u></span><em><s>'+w+' </s>'+(+p[2])+'</em></div>'}).join('')+'</div><div class=\"lg\"><span><i style=\"background:var(--accent)\"></i>відкриття</span><span><i style=\"background:var(--on)\"></i>люди</span></div></div>';" +
  "var su=0,ss=0;(s.sa||[]).forEach(function(r){su+=r.opens;if(r.sa)ss+=r.opens});var du=0,dv={};(s.dev||[]).forEach(function(r){du+=r.users;dv[r.dev]=r.users});" +
  "function sh(l,a,b){return '<div class=\"sh\"><span>'+l+'</span><div class=\"b\"><i style=\"width:'+(b?a*100/b:0)+'%\"></i></div><b>'+pct(a,b)+' <small>('+n(a)+')</small></b></div>'}" +
  "h+='<div class=\"card\"><h2>Як користуються (14 днів)</h2>'+sh('📲 зі значка',ss,su)+sh('🌐 у браузері',su-ss,su)+'<div style=\"height:8px\"></div>'+sh('iPhone',dv.ios||0,du)+sh('Android',dv.android||0,du)+sh('Комп’ютер',dv.desktop||0,du)+(dv.other?sh('Інше',dv.other,du):'')+'<div style=\"height:8px\"></div>'+sh('Пройшли тур',s.tour,s.total.users)+sh('Більший шрифт',s.bigFont,s.total.users)+sh('Надсилали графік',s.share,s.total.users)+'</div></div>';" +
  "var hm={},hx=1;(s.hours||[]).forEach(function(r){hm[r.hour]=r.opens;hx=Math.max(hx,r.opens)});var hh='',lb='';for(var i=0;i<24;i++){hh+='<i title=\"'+i+':00 — '+(hm[i]||0)+'\" style=\"height:'+((hm[i]||0)/hx*100)+'%\"></i>';lb+='<span>'+(i%3?'':String(i).padStart(2,'0'))+'</span>'}" +
  "h+='<div class=\"card\" style=\"margin-top:12px\"><h2>Коли відкривають (останні 7 днів, за годинами)</h2><div class=\"hrs\">'+hh+'</div><div class=\"hx\">'+lb+'</div></div>';document.getElementById('app').innerHTML=h})" +
  ".catch(function(){document.getElementById('sub').textContent='Не вдалося завантажити'});</script></body></html>";
function manifest(a) {
  const k = a.k ? "?k=" + encodeURIComponent(a.k) : "";
  return {name: "Сяйво Наливайківки", short_name: "Сяйво", lang: "uk", start_url: "/" + k, scope: "/", display: "standalone",
    background_color: "#F2F4F7", theme_color: "#F2F4F7",
    description: "Графік відключень світла в Наливайківці, погода, схід і захід сонця",
    icons: [{src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any"},
            {src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any"},
            {src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable"}]};
}
const SW = `const C = "selo-v2";
self.addEventListener("install", e => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== C).map(x => caches.delete(x)))).then(() => self.clients.claim())));
self.addEventListener("fetch", e => {
  const r = e.request; if (r.method !== "GET") return;
  const u = new URL(r.url);
  // сторінка: спершу з мережі (до 6 с), без зв'язку чи при збої сервера — остання збережена
  if (r.mode === "navigate" && u.origin === location.origin && (u.pathname === "/" || u.pathname === "/index.html")) {
    e.respondWith((async () => {
      const c = await caches.open(C), saved = await c.match("/");
      try {
        const res = await Promise.race([fetch(r), new Promise((_, no) => setTimeout(() => no(new Error("slow")), saved ? 6000 : 30000))]);
        if (res.ok) { c.put("/", res.clone()); return res; }
        return res.status >= 500 && saved ? saved : res;
      } catch (err) { if (saved) return saved; throw err; }
    })());
    return;
  }
  // шрифт і значки: один раз завантажили — далі з пам'яті телефона
  if (u.hostname === "fonts.googleapis.com" || u.hostname === "fonts.gstatic.com" || (u.origin === location.origin && /^\\/(icon-|favicon|apple-touch)/.test(u.pathname))) {
    e.respondWith(caches.open(C).then(c => c.match(r).then(m => m || fetch(r).then(res => { if (res.ok || res.type === "opaque") c.put(r, res.clone()); return res; }))));
  }
});`;
export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const p = url.pathname;
    try {
      if (p === "/ingest" && req.method === "POST") return await ingest(req, env);
      if (p === "/stats" || p === "/api/stats") {
        const sa = statsAccess(req, env, url);
        if (!sa.ok) return new Response("Немає доступу", {status: 403, headers: {"content-type": "text/plain; charset=utf-8"}});
        const hd = {"cache-control": "no-store", "x-robots-tag": "noindex"};
        if (sa.set) hd["set-cookie"] = "selost=" + encodeURIComponent(env.STATS_KEY) + "; Path=/; Max-Age=31536000; Secure; HttpOnly; SameSite=Lax";
        if (p === "/api/stats") return json(await apiStats(env), 200, hd);
        return new Response(STATS_PAGE, {headers: {...hd, "content-type": "text/html; charset=utf-8"}});
      }
      if (p === "/dtek-test") {
        const sa = statsAccess(req, env, url);
        if (!sa.ok) return new Response("Немає доступу", {status: 403});
        return json(await dtekTest());
      }
      if (p === "/health") { const s = await readState(env); return json({ok: true, checked_at: await lastCheck(env, s), updated_at: s.updated_at || null, err: s.err || null, days: Object.keys(s.days || {})}); }
      const IMG = {"/icon-180.png": "icon-180.png", "/apple-touch-icon.png": "icon-180.png", "/apple-touch-icon-precomposed.png": "icon-180.png",
        "/icon-192.png": "icon-192.png", "/icon-512.png": "icon-512.png", "/favicon.ico": "icon-192.png"};
      if (IMG[p]) return new Response(await asset(env, IMG[p]), {headers: {"content-type": "image/png", "cache-control": "public, max-age=604800"}});
      if (p === "/favicon.svg") return new Response(await asset(env, "favicon.svg", "text"), {headers: {"content-type": "image/svg+xml", "cache-control": "public, max-age=604800"}});
      if (p === "/sw.js") return new Response(SW, {headers: {"content-type": "application/javascript", "cache-control": "no-cache"}});
      if (p === "/robots.txt") return new Response("User-agent: *\nDisallow: /\n", {headers: {"content-type": "text/plain"}});
      const a = access(req, env, url);
      if (p === "/manifest.webmanifest") return new Response(JSON.stringify(manifest(a)), {headers: {"content-type": "application/manifest+json", "cache-control": "no-cache"}});
      if (!a.ok) return p.startsWith("/api/") ? json({ok: false, error: "no access"}, 403) : new Response(DENY, {status: 403, headers: {"content-type": "text/html; charset=utf-8"}});
      if (p === "/api/state") {
        const g = GROUPS.indexOf(url.searchParams.get("g")) >= 0 ? url.searchParams.get("g") : "";
        const cache = caches.default, key = new Request(url.origin + "/api/state?c=2&g=" + g);
        const hit = await cache.match(key);
        if (hit) return new Response(hit.body, {headers: {"content-type": "application/json; charset=utf-8", "cache-control": "no-store"}});
        const body = JSON.stringify(await apiState(env, g));
        ctx.waitUntil(cache.put(key, new Response(body, {headers: {"content-type": "application/json", "cache-control": "public, max-age=10"}})));
        return new Response(body, {headers: {"content-type": "application/json; charset=utf-8", "cache-control": "no-store"}});
      }
      if (p === "/api/dark" && req.method === "POST") {
        const res = await dark(req, env);
        // щоб сусіди побачили нове число одразу, а не через хвилину
        ctx.waitUntil(Promise.all([""].concat(GROUPS).map(g => caches.default.delete(new Request(url.origin + "/api/state?c=2&g=" + g)))).catch(() => {}));
        return res;
      }
      if (p === "/api/hit" && req.method === "POST") { try { return await hit(req, env); } catch (e) { return new Response(null, {status: 204}); } }
      if (p === "/api/weather") {
        try { return json(await apiWeather()); }
        catch (e) { return json({ok: false, error: String(e.message || e)}, 502); }
      }
      if (p === "/" || p === "/index.html") {
        const headers = {"content-type": "text/html; charset=utf-8", "cache-control": "no-cache", "x-robots-tag": "noindex"};
        if (a.set) headers["set-cookie"] = "selo=" + encodeURIComponent(a.k) + "; Path=/; Max-Age=31536000; Secure; HttpOnly; SameSite=Lax";
        let page;
        try { page = await pageHtml(env, ctx); }
        catch (e) { return new Response("<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width'><p style='font:20px system-ui;padding:24px'>Сяйво тимчасово недоступне. Спробуйте за хвилину.</p>", {status: 503, headers: {"content-type": "text/html; charset=utf-8"}}); }
        const html = page.split("/*KQ*/").join(a.k ? "?k=" + encodeURIComponent(a.k) : "");
        return new Response(html, {headers});
      }
      if (p === "/dev" || p === "/dev/") {
        try {
          const html = (await devPage()).split("/*KQ*/").join(a.k ? "?k=" + encodeURIComponent(a.k) : "");
          return new Response(html, {headers: {"content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex"}});
        } catch (e) { return new Response("Тестова версія недоступна: " + String(e.message || e), {status: 502, headers: {"content-type": "text/plain; charset=utf-8"}}); }
      }
      return new Response("Не знайдено", {status: 404});
    } catch (e) {
      console.log("selo error", p, String((e && e.stack) || e));
      return json({ok: false, error: String(e && e.message || e)}, 500);
    }
  },
  async scheduled(ev, env, ctx) {
    ctx.waitUntil(watch(env).catch(e => console.log("watch error", String(e))));
  },
};
export const _test = {watch, dark, darkCount, apiState, ingest};
