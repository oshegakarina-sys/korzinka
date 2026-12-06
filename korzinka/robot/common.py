"""Общие функции робота: Gemini, Telegram, файлы. Только стандартная библиотека Python."""
import json, os, re, time, base64, urllib.request, urllib.error

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")

GEMINI_KEY = os.environ.get("GEMINI_API_KEY", "")
BOT_TOKEN = os.environ.get("TELEGRAM_BOT_TOKEN", "")
APP_URL = os.environ.get("APP_URL", "")
# Модели пробуем по очереди: если Google переименует модель — сработает следующая.
MODELS = [m for m in [os.environ.get("GEMINI_MODEL", "").strip(), "gemini-flash-latest", "gemini-2.5-flash", "gemini-2.0-flash"] if m]


def load(name, default=None):
    try:
        with open(os.path.join(DATA, name), encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return default


def save(name, obj):
    with open(os.path.join(DATA, name), "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=1)


def http(url, data=None, headers=None, method=None, timeout=120):
    body = None
    if data is not None:
        body = data if isinstance(data, (bytes, bytearray)) else json.dumps(data).encode("utf-8")
    req = urllib.request.Request(url, data=body, headers=headers or {}, method=method)
    if data is not None and not isinstance(data, (bytes, bytearray)):
        req.add_header("Content-Type", "application/json")
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read(), dict(r.headers)


def gemini(parts, search=False, json_mode=False, temperature=0.2):
    """Запрос к Gemini. parts — список частей (text / inline_data / file_data). Возвращает (текст, источники)."""
    if not GEMINI_KEY:
        raise RuntimeError("Нет GEMINI_API_KEY в секретах репозитория")
    payload = {"contents": [{"role": "user", "parts": parts}],
               "generationConfig": {"temperature": temperature}}
    if search:
        payload["tools"] = [{"google_search": {}}]
    if json_mode:
        payload["generationConfig"]["responseMimeType"] = "application/json"
    last = None
    for model in MODELS:
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={GEMINI_KEY}"
        for attempt in range(3):
            try:
                raw, _ = http(url, payload, timeout=300)
                res = json.loads(raw)
                cand = (res.get("candidates") or [{}])[0]
                text = "".join(p.get("text", "") for p in (cand.get("content") or {}).get("parts", []))
                src = []
                for ch in (cand.get("groundingMetadata") or {}).get("groundingChunks", []) or []:
                    w = ch.get("web") or {}
                    if w.get("uri"):
                        src.append({"uri": w["uri"], "title": w.get("title", "")})
                if text.strip():
                    print(f"[gemini] model={model} ok")
                    return text, src
                last = RuntimeError("пустой ответ: " + json.dumps(res)[:300])
            except urllib.error.HTTPError as e:
                msg = e.read().decode("utf-8", "ignore")[:400]
                last = RuntimeError(f"{model}: HTTP {e.code} {msg}")
                print("[gemini]", last)
                if e.code == 404 or e.code == 400:
                    break  # модель не существует/не поддерживает — следующая
                time.sleep(8 * (attempt + 1))  # лимит / перегрузка — подождать
            except Exception as e:
                last = e
                print("[gemini] error", e)
                time.sleep(5)
    raise last or RuntimeError("Gemini не ответил")


def extract_json(text):
    """Достаёт JSON из ответа (даже если вокруг есть текст или ```json)."""
    t = text.strip()
    m = re.search(r"```(?:json)?\s*([\s\S]*?)```", t)
    if m:
        t = m.group(1).strip()
    for opener, closer in (("[", "]"), ("{", "}")):
        i, j = t.find(opener), t.rfind(closer)
        if i >= 0 and j > i:
            try:
                return json.loads(t[i:j + 1])
            except Exception:
                pass
    return json.loads(t)


def tg(method, **params):
    if not BOT_TOKEN:
        print("[tg] нет токена, пропускаю", method)
        return None
    try:
        raw, _ = http(f"https://api.telegram.org/bot{BOT_TOKEN}/{method}", params, timeout=60)
        return json.loads(raw)
    except Exception as e:
        print("[tg] error", method, e)
        return None


def tg_send(chat_id, text, app_button=False):
    if not chat_id:
        return
    params = {"chat_id": chat_id, "text": text[:4000], "parse_mode": "HTML", "disable_web_page_preview": True}
    if app_button and APP_URL:
        params["reply_markup"] = {"inline_keyboard": [[{"text": "🧺 Открыть Корзинку", "web_app": {"url": APP_URL}}]]}
    tg("sendMessage", **params)


def catalog_text():
    """Короткий список продуктов каталога для подсказки ИИ."""
    pr = load("products.json", {"products": []})["products"]
    ur = load("user_recipes.json", {"products": []}).get("products", [])
    return "\n".join(f"{p['id']}: {p['pl']} / {p['ru']} ({p['u']})" for p in pr + ur)


def esc(s):
    return str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
