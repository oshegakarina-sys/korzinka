/**
 * Корзинка — Telegram-бот (Cloudflare Worker, бесплатный тариф).
 *
 * Переменные (Settings → Variables and Secrets):
 *   BOT_TOKEN        — токен от @BotFather                     (Secret)
 *   GH_TOKEN         — GitHub token с правом Actions: write    (Secret)
 *   GH_REPO          — "имя/korzinka"
 *   APP_URL          — адрес приложения, например https://имя.github.io/korzinka/
 *   WEBHOOK_SECRET   — любое слово-пароль, например korzinka2026 (Secret)
 *   ALLOWED_CHAT_IDS — твой chat id (можно несколько через запятую). Пока пусто — бот подскажет твой id.
 *
 * Один раз открой в браузере: https://<адрес-воркера>/setup?key=<WEBHOOK_SECRET>
 */
export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/setup") {
      if (url.searchParams.get("key") !== env.WEBHOOK_SECRET) return new Response("Неверный key", { status: 403 });
      const hook = `${url.origin}/tg`;
      const r1 = await tgApi(env, "setWebhook", { url: hook, secret_token: env.WEBHOOK_SECRET, allowed_updates: ["message"] });
      const r2 = await tgApi(env, "setMyCommands", { commands: [
        { command: "start", description: "Открыть Корзинку" },
        { command: "deals", description: "Лучшие акции сейчас" },
        { command: "help", description: "Как добавить рецепт из видео" }] });
      const r3 = await tgApi(env, "setChatMenuButton", { menu_button: { type: "web_app", text: "Корзинка", web_app: { url: env.APP_URL } } });
      return new Response(JSON.stringify({ webhook: r1, commands: r2, menu: r3 }, null, 2), { headers: { "content-type": "application/json; charset=utf-8" } });
    }

    if (url.pathname === "/tg" && request.method === "POST") {
      if (request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== env.WEBHOOK_SECRET) return new Response("forbidden", { status: 403 });
      const upd = await request.json().catch(() => ({}));
      try { await handle(upd, env); } catch (e) { console.log("error", e && e.stack || e); }
      return new Response("ok");
    }

    return new Response("Корзинка-бот работает 🧺");
  }
};

async function handle(upd, env) {
  const m = upd.message;
  if (!m || !m.chat) return;
  const chat = String(m.chat.id);
  const allowed = String(env.ALLOWED_CHAT_IDS || "").split(",").map(s => s.trim()).filter(Boolean);

  if (!allowed.length) {
    return send(env, chat, `👋 Привет! Твой chat id: <code>${chat}</code>\n\nВпиши его в переменную <b>ALLOWED_CHAT_IDS</b> воркера (и в секрет <b>TELEGRAM_CHAT_ID</b> на GitHub) — и бот заработает.`);
  }
  if (!allowed.includes(chat)) return send(env, chat, "Это личный бот 🙂");

  const text = (m.text || m.caption || "").trim();

  if (text.startsWith("/start")) {
    return send(env, chat, "🧺 <b>Корзинка</b>\n\nСобираю меню и список покупок под акции Biedronka и Kaufland и твой бюджет.\n\n🎬 Пришли мне ссылку на видео с рецептом (TikTok, Reels, Shorts), само видео, скриншот или текст — добавлю рецепт в твоё меню.", true);
  }
  if (text.startsWith("/help")) {
    return send(env, chat, "🎬 <b>Как добавить рецепт</b>\n\n1. В TikTok нажми «Поделиться» → «Копировать ссылку».\n2. Вставь ссылку сюда.\n3. Через 1–3 минуты рецепт появится в «Меню» → «Из видео».\n\nЕсли ссылка не сработала — сохрани видео и пришли файлом. Ещё можно прислать скриншот или текст рецепта.");
  }
  if (text.startsWith("/deals")) return sendDeals(env, chat);

  // Что прислали?
  let fileId = "", url = "";
  if (m.video) fileId = m.video.file_id;
  else if (m.video_note) fileId = m.video_note.file_id;
  else if (m.animation) fileId = m.animation.file_id;
  else if (m.document && /^(video|image)\//.test(m.document.mime_type || "")) fileId = m.document.file_id;
  else if (m.photo && m.photo.length) fileId = m.photo[m.photo.length - 1].file_id;
  const link = text.match(/https?:\/\/\S+/);
  if (link) url = link[0];

  const sizeTooBig = (m.video && m.video.file_size > 20e6) || (m.document && m.document.file_size > 20e6);
  if (sizeTooBig) return send(env, chat, "😕 Видео больше 20 МБ — Telegram не даёт ботам такие скачивать. Пришли ссылку или видео покороче.");

  if (!fileId && !url && text.length < 40) {
    return send(env, chat, "Пришли ссылку на видео с рецептом, само видео, скриншот или текст рецепта 🙂\n/help — подробнее");
  }

  const caption = url ? text.replace(url, "").trim() : text;
  const ok = await dispatch(env, { chat_id: chat, url, file_id: fileId, caption: caption.slice(0, 3000) });
  if (ok) await send(env, chat, "🎬 Смотрю рецепт… Это займёт 1–3 минуты, я напишу.");
  else await send(env, chat, "😕 Не получилось запустить робота. Проверь GH_TOKEN и GH_REPO в настройках воркера.");
}

async function dispatch(env, inputs) {
  const r = await fetch(`https://api.github.com/repos/${env.GH_REPO}/actions/workflows/video.yml/dispatches`, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${env.GH_TOKEN}`, "Accept": "application/vnd.github+json",
      "User-Agent": "korzinka-bot", "X-GitHub-Api-Version": "2022-11-28", "Content-Type": "application/json"
    },
    body: JSON.stringify({ ref: env.GH_BRANCH || "main", inputs })
  });
  if (!r.ok) console.log("dispatch failed", r.status, await r.text());
  return r.ok;
}

async function sendDeals(env, chat) {
  try {
    const raw = await fetch(`https://raw.githubusercontent.com/${env.GH_REPO}/${env.GH_BRANCH || "main"}/data/deals.json?t=${Date.now()}`);
    const d = await raw.json();
    const today = new Date().toISOString().slice(0, 10);
    const names = { biedronka: "🐞 Biedronka", kaufland: "🛒 Kaufland" };
    let out = d.sample ? "🧪 Пока только примерные акции — робот ещё не запускался.\n" : "🏷 <b>Лучшие акции сейчас</b>\n";
    for (const [k, st] of Object.entries(d.stores || {})) {
      const items = (st.items || []).filter(i => (i.to || "9") >= today && (i.from || "0") <= today)
        .sort((a, b) => disc(b) - disc(a)).slice(0, 8);
      if (!items.length) continue;
      out += `\n<b>${names[k] || k}</b>\n` + items.map(i =>
        `• ${esc(i.name)} — ${String(i.price).replace(".", ",")} zł${i.unit === "kg" ? "/кг" : ""}${disc(i) ? " (−" + Math.round(disc(i) * 100) + "%)" : ""}${i.card ? " 💳" : ""} до ${fmt(i.to)}`).join("\n") + "\n";
    }
    return send(env, chat, out + "\n💳 — с картой магазина", true);
  } catch (e) {
    return send(env, chat, "Не получилось прочитать акции 😕");
  }
}
function disc(i) { return i.old_price > i.price ? 1 - i.price / i.old_price : 0; }
function fmt(s) { const p = String(s || "").split("-"); return p.length === 3 ? `${+p[2]}.${p[1]}` : ""; }
function esc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }

async function send(env, chat, text, appButton) {
  const body = { chat_id: chat, text, parse_mode: "HTML", disable_web_page_preview: true };
  if (appButton && env.APP_URL) body.reply_markup = { inline_keyboard: [[{ text: "🧺 Открыть Корзинку", web_app: { url: env.APP_URL } }]] };
  return tgApi(env, "sendMessage", body);
}
async function tgApi(env, method, body) {
  const r = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
  });
  return r.json().catch(() => ({ ok: false }));
}
