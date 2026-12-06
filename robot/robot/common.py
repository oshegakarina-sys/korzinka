"""Общие функции робота: Gemini, Telegram, файлы. Только стандартная библиотека Python."""
import json, os, re, time, base64, urllib.request, urllib.error

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")

GEMINI_KEY = os.environ.get("GEMINI_API_KEY", "")
BOT_TOKEN = os.environ.get("TELEGRAM_BOT_TOKEN", "")
APP_URL = os.environ.get("APP_URL", "")
# Модель можно задать переменной GEMINI_MODEL. Иначе робот сам спросит у Google, какие модели доступны.
ENV_MODEL = os.environ.get("GEMINI_MODEL", "").strip()
_models_cache = None


def available_models():
    """Список моделей Gemini, доступных этому ключу: сначала быстрые flash, потом остальные."""
    global _models_cache
    if _models_cache is not None:
        return _models_cache
    names = []
    try:
        url = f"https://generativelanguage.googleapis.com/v1beta/models?pageSize=200&key={GEMINI_KEY}"
        raw, _ = http(url, timeout=30)
        for m in json.loads(raw).get("models", []):
            n = m.get("name", "").replace("models/", "")
            meth = m.get("supportedGenerationMethods") or []
            if "generateContent" not in meth or not n.startswith("gemini"):
                continue
            if any(x in n for x in ("embedding", "tts", "image", "audio", "live", "thinking-exp", "robotics", "computer")):
                continue
            names.append(n)
    except Exception as e:
        print("[gemini] не смогла получить список моделей:", e)

    def rank(n):
        r = 0
        if "flash" not in n: r += 20          # pro — медленнее и строже лимиты
        if "lite" in n: r += 1                 # lite — запасной вариант
        if "preview" in n or "exp" in n: r += 5
        if "latest" in n: r -= 2
        v = re.findall(r"gemini-(\d+(?:\.\d+)?)", n)
        if v: r -= float(v[0])                 # новее — раньше
        return r
    names = sorted(set(names), key=rank)
    order = ([ENV_MODEL] if ENV_MODEL else []) + names + ["gemini-flash-latest", "gemini-flash-lite-latest"]
    seen, out = set(), []
    for n in order:
        if n and n not in seen:
            seen.add(n); out.append(n)
    print("[gemini] модели по порядку:", ", ".join(out[:8]))
    _models_cache = out[:8]
    return _models_cache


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
    """Запрос к Gemini. Перебирает доступные модели; при лимите ждёт или переходит к следующей.
    Возвращает (текст, источники)."""
    if not GEMINI_KEY:
        raise RuntimeError("Нет GEMINI_API_KEY в секретах репозитория")
    if globals().get("_gemini_dead"):
        raise RuntimeError("Gemini: лимит исчерпан (пропускаю)")
    if search and globals().get("_search_dead"):
        raise RuntimeError("Поиск Google через Gemini недоступен на бесплатном тарифе (пропускаю)")
    payload = {"contents": [{"role": "user", "parts": parts}],
               "generationConfig": {"temperature": temperature}}
    if search:
        payload["tools"] = [{"google_search": {}}]
    if json_mode:
        payload["generationConfig"]["responseMimeType"] = "application/json"
    last = None
    for model in available_models():
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={GEMINI_KEY}"
        for attempt in range(2):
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
                    print(f"[gemini] модель {model} ответила" + (" (с поиском)" if search else ""))
                    return text, src
                last = RuntimeError("пустой ответ: " + json.dumps(res)[:300])
                break
            except urllib.error.HTTPError as e:
                body = e.read().decode("utf-8", "ignore")
                last = RuntimeError(f"{model}: HTTP {e.code}")
                if e.code == 429:
                    quota, delay = "", 0
                    try:
                        for d in json.loads(body)["error"].get("details", []):
                            for v in d.get("violations", []) or []:
                                quota += (v.get("quotaId") or "") + " "
                            if d.get("retryDelay"):
                                delay = float(str(d["retryDelay"]).rstrip("s") or 0)
                    except Exception:
                        pass
                    print(f"[gemini] {model}: лимит исчерпан {quota.strip()} (повтор через {delay:.0f} c)")
                    if not globals().get("_shown429"):
                        globals()["_shown429"] = True
                        print("[gemini] подробности от Google:", re.sub(r"\s+", " ", body)[:700])
                    if "PerDay" in quota or delay > 70 or attempt == 1:
                        break  # дневной лимит или ноль — следующая модель
                    time.sleep(max(5, delay + 1))
                    continue
                print(f"[gemini] {model}: HTTP {e.code} {body[:200]}")
                break  # 404/400/403 — следующая модель
            except Exception as e:
                last = e
                print("[gemini] ошибка", model, e)
                time.sleep(3)
    if last and "429" in str(last) and search:
        globals()["_search_dead"] = True  # бесплатный тариф не даёт поиск Google — дальше без него
    if last and "429" in str(last) and not search:
        globals()["_gemini_dead"] = True  # лимит на всех моделях — больше не тратим время
    raise last or RuntimeError("Gemini не ответил")


GH_TOKEN = os.environ.get("GITHUB_TOKEN", "")
GH_MODELS = [m for m in [os.environ.get("GH_MODEL", "").strip(), "openai/gpt-4.1-mini", "openai/gpt-4o-mini", "openai/gpt-4.1", "openai/gpt-4o"] if m]


def github_models_list():
    try:
        raw, _ = http("https://models.github.ai/catalog/models", headers={"Authorization": f"Bearer {GH_TOKEN}", "Accept": "application/json"}, timeout=30)
        ids = [m.get("id") for m in json.loads(raw) if m.get("id")]
        good = [i for i in ids if "mini" in i and ("gpt" in i or "llama" in i or "phi" in i)]
        return list(dict.fromkeys(GH_MODELS + good + ids[:5]))
    except Exception as e:
        print("[github-models] каталог недоступен:", e)
        return GH_MODELS


def github_llm(prompt, images=None, json_mode=False):
    """Бесплатный ИИ от GitHub (GitHub Models) — работает прямо в Actions, без отдельного ключа."""
    if not GH_TOKEN:
        raise RuntimeError("Нет GITHUB_TOKEN для GitHub Models")
    content = [{"type": "text", "text": prompt}]
    for b64, mime in (images or []):
        content.append({"type": "image_url", "image_url": {"url": f"data:{mime};base64,{b64}"}})
    last = None
    for model in github_models_list()[:6]:
        body = {"model": model, "messages": [{"role": "user", "content": content}], "temperature": 0.1}
        if json_mode:
            body["response_format"] = {"type": "json_object"}
        try:
            raw, _ = http("https://models.github.ai/inference/chat/completions", body,
                          headers={"Authorization": f"Bearer {GH_TOKEN}", "Accept": "application/json"}, timeout=180)
            text = json.loads(raw)["choices"][0]["message"]["content"]
            if text and text.strip():
                print(f"[github-models] модель {model} ответила")
                return text
        except urllib.error.HTTPError as e:
            last = RuntimeError(f"{model}: HTTP {e.code} {e.read().decode('utf-8','ignore')[:200]}")
            print("[github-models]", last)
        except Exception as e:
            last = e
            print("[github-models] ошибка", model, e)
    raise last or RuntimeError("GitHub Models не ответил")


def llm(prompt, json_mode=False, images=None):
    """Текстовый запрос: сначала Gemini (без поиска), если лимит — бесплатный ИИ GitHub."""
    try:
        parts = [{"text": prompt}] + [{"inline_data": {"mime_type": m, "data": b}} for b, m in (images or [])]
        return gemini(parts, json_mode=json_mode)[0]
    except Exception as e:
        print("[llm] Gemini недоступен:", e, "— пробую GitHub Models")
        return github_llm(prompt, images=images, json_mode=json_mode)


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
