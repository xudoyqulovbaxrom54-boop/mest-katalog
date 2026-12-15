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
  for (const [k, url] of item.imgs.slice(0, 10).entries()) {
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

async function deliver(env, chat, id8, price) {
  const item = (await posts())[id8];
  if (!item) return tg(env, "sendMessage", { chat_id: chat, text: "Tovar topilmadi, katalogdan qaytadan tanlang." });
  await sendPost(env, chat, item, price);
  return tg(env, "sendMessage", { chat_id: chat, text: "✅ Tayyor. Postni mijozga yuborishingiz mumkin.", reply_markup: keyboard() });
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
    return deliver(env, msg.chat.id, String(d.id || "").slice(0, 8), Number(d.narx) || 0);
  }
  const text = (msg.text || "").trim();
  const m = text.match(/^\/start\s+p_([0-9a-f]{8})_(\d{1,12})$/i);
  if (m) return deliver(env, msg.chat.id, m[1].toLowerCase(), Number(m[2]));
  return tg(env, "sendMessage", { chat_id: msg.chat.id, reply_markup: keyboard(),
    text: "Pastdagi «📦 Katalog» tugmasini bosing: tovar tanlab, narx yozasiz va bot tayyor post yuboradi." });
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!env.BOT_TOKEN) return new Response("BOT_TOKEN hali kiritilmagan");
    if (req.method !== "POST" && url.pathname === "/ulash") {
      const r = await tg(env, "setWebhook", { url: url.origin + "/", secret_token: await hookSecret(env),
        allowed_updates: ["message", "callback_query"], drop_pending_updates: true });
      return new Response(r.ok ? "✅ Bot ulandi. Endi Telegram'da /start bosing." : "❌ " + r.description,
        { headers: { "content-type": "text/plain; charset=utf-8" } });
    }
    if (req.method !== "POST") return new Response("MEST.UZ Tayyor post boti ishlayapti", { headers: { "content-type": "text/plain; charset=utf-8" } });
    if (req.headers.get("X-Telegram-Bot-Api-Secret-Token") !== (await hookSecret(env))) return new Response("no", { status: 403 });
    try { await handle(env, await req.json()); } catch (e) { console.log("xato", e && e.stack); }
    return new Response("ok");
  },
};
