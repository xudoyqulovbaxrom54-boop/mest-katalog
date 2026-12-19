// MEST.UZ Tayyor post boti — Cloudflare Worker (bepul, 24 soat ishlaydi).
// Sozlamalar: faqat BOT_TOKEN (Secret). KV namespace binding: USERS (ruxsat berilgan ishchilar).
// Webhook'ni ulash: brauzerda https://<worker-manzili>/ulash ni bir marta oching.
const SITE = "https://xudoyqulovbaxrom54-boop.github.io/mest-katalog/";
const OWNER = "6925175367";
let cache = { t: 0, posts: null };

// Telegram'dan kelgan so'rovni tekshirish uchun kalit tokendan hosil qilinadi (alohida kiritish shart emas)
async function hookSecret(env) {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("mest-hook:" + env.BOT_TOKEN));
  return [...new Uint8Array(h)].slice(0, 24).map(b => b.toString(16).padStart(2, "0")).join("");
}

async function posts() {
  if (!cache.posts || Date.now() - cache.t > 10 * 60 * 1000) {
    const r = await fetch(SITE + "posts.json?t=" + Date.now(), { cf: { cacheTtl: 0 } });
    cache = { t: Date.now(), posts: await r.json() };
  }
  return cache.posts;
}

// Rasmlar har safar saytning o'zidan olinadi (2026-12-19, Baxrom: "avtomatik qilish kerak").
// mest.uz/api/market 2 daqiqa keshlanadi; ishlamasa posts.json dagi rasmlar ishlatiladi.
let live = { t: 0, imgs: null };
async function liveImgs() {
  if (!live.imgs || Date.now() - live.t > 2 * 60 * 1000) {
    try {
      const r = await fetch("https://mest.uz/api/market", { headers: { accept: "application/json" }, cf: { cacheTtl: 0 } });
      const d = await r.json();
      const m = {};
      for (const p of d.products || []) {
        const im = (p.images || []).map(i => (String(i).startsWith("http") ? i : "https://mest.uz" + i)).slice(0, 10);
        if (im.length) m[String(p.id).slice(0, 8)] = im;
      }
      if (Object.keys(m).length) live = { t: Date.now(), imgs: m };
    } catch (e) { /* sayt javob bermasa eski ro'yxat qoladi */ }
  }
  return live.imgs || {};
}
async function imgsOf(item) {
  return (await liveImgs())[String(item.id || "").slice(0, 8)] || item.imgs || [];
}

async function tg(env, method, body, form) {
  const r = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, form
    ? { method: "POST", body: form }
    : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return r.json();
}

const fmt = n => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, " ") + " so'm";
const esc = s => String(s || "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const keyboard = () => ({ keyboard: [[{ text: "📦 Katalog", web_app: { url: SITE } }]], resize_keyboard: true, is_persistent: true });

async function allowed(env, uid) {
  return String(uid) === String((env.OWNER_ID || OWNER)) || (await env.USERS.get("ok:" + uid)) !== null;
}

async function sendPost(env, chat, item, price) {
  let cap = item.cap;
  if (price) { const i = cap.indexOf("\n"); cap = cap.slice(0, i) + "\n💰 " + esc(fmt(price)) + cap.slice(i); }
  const form = new FormData();
  form.append("chat_id", String(chat));
  const media = [];
  for (const [k, url] of (await imgsOf(item)).slice(0, 10).entries()) {
    try {
      const r = await fetch(url);
      if (!r.ok) continue;
      form.append("p" + k, new Blob([await r.arrayBuffer()], { type: "image/jpeg" }), k + ".jpg");
      media.push({ type: "photo", media: "attach://p" + k });
    } catch (e) { /* rasm yuklanmadi */ }
  }
  if (!media.length) return tg(env, "sendMessage", { chat_id: chat, text: cap, parse_mode: "HTML", disable_web_page_preview: true });
  Object.assign(media[0], { caption: cap, parse_mode: "HTML" });
  if (media.length === 1) {
    form.append("photo", form.get("p0")); form.delete("p0");
    form.append("caption", cap); form.append("parse_mode", "HTML");
    return tg(env, "sendPhoto", null, form);
  }
  form.append("media", JSON.stringify(media));
  return tg(env, "sendMediaGroup", null, form);
}

// Bir nechta tovar: har biri — nomi va 4 ta asosiy xarakteristika; narx alohida yoki jami
function multiCaption(list, alohida, nspec) {
  const parts = list.map(({ item, narx }, i) => {
    const lines = [`<b>${i + 1}. ${esc(item.t)}</b>`, ...(item.top || []).slice(0, nspec).map(x => "• " + esc(x))];
    if (alohida && narx) lines.push("💰 " + esc(fmt(narx)));
    return lines.join("\n");
  });
  const jami = list.reduce((a, x) => a + (x.narx || 0), 0);
  if (!alohida && jami) parts.push("💰 <b>Jami: " + esc(fmt(jami)) + "</b>");
  parts.push('<a href="https://mest.uz">MEST.UZ</a>');
  return parts.join("\n\n");
}
const visible = h => h.replace(/<[^>]+>/g, "").replace(/&(amp|lt|gt|quot);/g, "x").length;

async function deliverMany(env, chat, wanted, alohida) {
  const all = await posts();
  const list = wanted.map(w => ({ item: all[w.id8], narx: w.narx })).filter(x => x.item).slice(0, 10);
  if (!list.length) return tg(env, "sendMessage", { chat_id: chat, text: "Tovarlar topilmadi, katalogdan qaytadan tanlang." });
  if (list.length === 1) return deliver(env, chat, wanted[0].id8, list[0].narx);
  let cap = "", n = 4;
  for (; n >= 0; n--) { cap = multiCaption(list, alohida, n); if (visible(cap) <= 1024) break; }
  const long = visible(cap) > 1024;
  if (long) cap = multiCaption(list, alohida, 4);
  const form = new FormData();
  form.append("chat_id", String(chat));
  const media = [];
  for (const [k, x] of list.entries()) {
    try {
      const r = await fetch((await imgsOf(x.item))[0]);
      if (!r.ok) continue;
      form.append("p" + k, new Blob([await r.arrayBuffer()], { type: "image/jpeg" }), k + ".jpg");
      media.push({ type: "photo", media: "attach://p" + k });
    } catch (e) { /* rasm yuklanmadi */ }
  }
  if (media.length >= 2) {
    if (!long) Object.assign(media[0], { caption: cap, parse_mode: "HTML" });
    form.append("media", JSON.stringify(media));
    await tg(env, "sendMediaGroup", null, form);
  } else if (media.length === 1) {
    form.append("photo", form.get(media[0].media.slice(9))); form.delete(media[0].media.slice(9));
    if (!long) { form.append("caption", cap); form.append("parse_mode", "HTML"); }
    await tg(env, "sendPhoto", null, form);
  }
  if (long || !media.length) await tg(env, "sendMessage", { chat_id: chat, text: cap, parse_mode: "HTML", disable_web_page_preview: true });
  return tg(env, "sendMessage", { chat_id: chat, text: "✅ Tayyor. Postni mijozga yuborishingiz mumkin.", reply_markup: keyboard() });
}

// "ma_826fec30a1b2-1feb99190" → alohida (a) yoki jami (j); har tovar: id8 + narx (36-lik sanoqda)
function parseMany(code) {
  const m = code.match(/^m([aj])_([0-9a-z-]+)$/i);
  if (!m) return null;
  const wanted = m[2].split("-").filter(Boolean).map(x => ({ id8: x.slice(0, 8).toLowerCase(), narx: parseInt(x.slice(8) || "0", 36) || 0 }));
  return { alohida: m[1] === "a", wanted };
}

async function deliver(env, chat, id8, price) {
  const item = (await posts())[id8];
  if (!item) return tg(env, "sendMessage", { chat_id: chat, text: "Tovar topilmadi, katalogdan qaytadan tanlang." });
  await sendPost(env, chat, item, price);
  return tg(env, "sendMessage", { chat_id: chat, text: "✅ Tayyor. Postni mijozga yuborishingiz mumkin.", reply_markup: keyboard() });
}

// Rahbarga xabar: qaysi sotuvchi qaysi tovarga post tayyorladi (2026-12-19, Baxrom)
async function report(env, from, wanted) {
  if (String(from.id) === String(env.OWNER_ID || OWNER)) return;
  try {
    const all = await posts();
    const who = [from.first_name, from.last_name].filter(Boolean).join(" ") + (from.username ? ` (@${from.username})` : "");
    const fmt = n => n ? String(n).replace(/\B(?=(\d{3})+(?!\d))/g, " ") + " so'm" : "narxsiz";
    const lines = wanted.slice(0, 10).map((w, i) => `${i + 1}. ${(all[w.id8] || {}).t || w.id8} — ${fmt(w.narx)}`);
    const t = new Date(Date.now() + 5 * 3600e3).toISOString().slice(11, 16);
    await tg(env, "sendMessage", { chat_id: env.OWNER_ID || OWNER, disable_web_page_preview: true,
      text: `📤 ${who} post tayyorladi (${t}):\n` + lines.join("\n") });
  } catch (e) { /* xabar yuborilmasa ham post ishlayveradi */ }
}

async function askAccess(env, msg) {
  const u = msg.from || {};
  const who = [u.first_name, u.last_name].filter(Boolean).join(" ") + (u.username ? ` (@${u.username})` : "");
  // "seen:" hech qachon o'chirilmaydi: bir odam uchun egaga so'rov faqat bir marta boradi
  // (KV yangilanishi 1 daqiqagacha kechikadi, shu sababli takror so'rov bo'lmasligi uchun)
  if (!(await env.USERS.get("seen:" + u.id))) {
    await env.USERS.put("seen:" + u.id, who);
    await env.USERS.put("wait:" + u.id, who);
    await tg(env, "sendMessage", { chat_id: (env.OWNER_ID || OWNER), text: `👷 ${who} botdan foydalanmoqchi. Ruxsat berasizmi?`,
      reply_markup: { inline_keyboard: [[{ text: "✅ Ruxsat", callback_data: "a|" + u.id }, { text: "❌ Yo'q", callback_data: "r|" + u.id }]] } });
  }
  return tg(env, "sendMessage", { chat_id: msg.chat.id, text: "So'rovingiz rahbarga yuborildi. Ruxsat berilgach 1 daqiqadan keyin /start bosing." });
}

async function handle(env, upd) {
  if (upd.callback_query) {
    const q = upd.callback_query;
    await tg(env, "answerCallbackQuery", { callback_query_id: q.id });
    if (String(q.from.id) !== String((env.OWNER_ID || OWNER))) return;
    const [act, uid] = (q.data || "").split("|");
    const who = (await env.USERS.get("wait:" + uid)) || uid;
    await env.USERS.delete("wait:" + uid);
    if (act === "a") {
      await env.USERS.put("ok:" + uid, who);
      await tg(env, "sendMessage", { chat_id: uid, text: "✅ Ruxsat berildi. /start bosing." });
    }
    return tg(env, "editMessageText", { chat_id: q.message.chat.id, message_id: q.message.message_id,
      text: act === "a" ? `✅ ${who} ga ruxsat berildi.` : `❌ ${who} ga ruxsat berilmadi.` });
  }
  const msg = upd.message;
  if (!msg || msg.chat.type !== "private") return;
  if (!(await allowed(env, msg.from.id))) return askAccess(env, msg);
  if (msg.web_app_data) {
    let d = {};
    try { d = JSON.parse(msg.web_app_data.data); } catch (e) {}
    if (Array.isArray(d.items)) {
      const w = d.items.map(x => ({ id8: String(x.id || "").slice(0, 8), narx: Number(x.narx) || 0 }));
      await deliverMany(env, msg.chat.id, w, !!d.alohida);
      return report(env, msg.from, w);
    }
    const w1 = { id8: String(d.id || "").slice(0, 8), narx: Number(d.narx) || 0 };
    await deliver(env, msg.chat.id, w1.id8, w1.narx);
    return report(env, msg.from, [w1]);
  }
  const text = (msg.text || "").trim();
  const m = text.match(/^\/start\s+p_([0-9a-f]{8})_(\d{1,12})$/i);
  if (m) {
    await deliver(env, msg.chat.id, m[1].toLowerCase(), Number(m[2]));
    return report(env, msg.from, [{ id8: m[1].toLowerCase(), narx: Number(m[2]) }]);
  }
  const sm = text.match(/^\/start\s+(m[aj]_[0-9a-z-]+|s_[0-9a-z]{6,12})$/i);
  if (sm) {
    let code = sm[1];
    if (code.startsWith("s_")) code = (await env.USERS.get("savat:" + code.slice(2), { cacheTtl: 60 })) || "";
    const many = parseMany(code);
    if (!many) return tg(env, "sendMessage", { chat_id: msg.chat.id, text: "Savat topilmadi yoki eskirgan, katalogdan qaytadan tanlang." });
    await deliverMany(env, msg.chat.id, many.wanted, many.alohida);
    return report(env, msg.from, many.wanted);
  }
  return tg(env, "sendMessage", { chat_id: msg.chat.id, reply_markup: keyboard(),
    text: "Pastdagi «📦 Katalog» tugmasini bosing: tovar tanlab, narx yozasiz va bot tayyor post yuboradi." });
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!env.BOT_TOKEN) return new Response("BOT_TOKEN hali kiritilmagan");
    if (req.method !== "POST" && url.pathname === "/holat") {
      const n = Object.keys(await liveImgs()).length;
      return new Response(n ? `✅ Saytdan ${n} ta tovar rasmi olinmoqda` : "⚠️ Sayt javob bermadi, posts.json rasmlari ishlatiladi");
    }
    if (req.method !== "POST" && url.pathname === "/ulash") {
      const r = await tg(env, "setWebhook", { url: url.origin + "/", secret_token: await hookSecret(env),
        allowed_updates: ["message", "callback_query"], drop_pending_updates: true });
      return new Response(r.ok ? "✅ Bot ulandi. Endi Telegram'da /start bosing." : "❌ " + r.description,
        { headers: { "content-type": "text/plain; charset=utf-8" } });
    }
    const cors = { "Access-Control-Allow-Origin": "https://xudoyqulovbaxrom54-boop.github.io", "Access-Control-Allow-Headers": "content-type" };
    if (url.pathname === "/savat" && req.method === "OPTIONS") return new Response(null, { headers: cors });
    if (url.pathname === "/savat" && req.method === "POST") {
      const b = await req.json().catch(() => ({}));
      const code = String(b.kod || "");
      if (!parseMany(code) || code.length > 400) return new Response("{}", { status: 400, headers: cors });
      const id = [...crypto.getRandomValues(new Uint8Array(6))].map(x => (x % 36).toString(36)).join("") + Date.now().toString(36).slice(-3);
      await env.USERS.put("savat:" + id, code, { expirationTtl: 86400 });
      return new Response(JSON.stringify({ id }), { headers: { ...cors, "content-type": "application/json" } });
    }
    if (req.method !== "POST") return new Response("MEST.UZ Tayyor post boti ishlayapti", { headers: { "content-type": "text/plain; charset=utf-8" } });
    if (req.headers.get("X-Telegram-Bot-Api-Secret-Token") !== (await hookSecret(env))) return new Response("no", { status: 403 });
    try { await handle(env, await req.json()); } catch (e) { console.log("xato", e && e.stack); }
    return new Response("ok");
  },
};
