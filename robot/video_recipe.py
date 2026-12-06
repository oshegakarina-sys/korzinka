"""Рецепт из видео (TikTok, Reels, Shorts), из файла видео, скриншота или текста.
Запускается ботом через GitHub Actions. Gemini смотрит видео целиком и возвращает рецепт."""
import os, re, json, glob, time, base64, datetime, subprocess, urllib.request
from common import (gemini, github_llm, extract_json, load, save, tg_send, tg, http, catalog_text, esc,
                    BOT_TOKEN, GEMINI_KEY, DATA)

CHAT = os.environ.get("CHAT_ID", "")
URL = os.environ.get("VIDEO_URL", "").strip()
FILE_ID = os.environ.get("FILE_ID", "").strip()
CAPTION = os.environ.get("CAPTION", "").strip()
TMP = "/tmp/korzinka_media"

CATS = {"zav": "Завтраки", "perv": "Первое", "myas": "Мясное", "ryba": "Рыба", "ovosh": "Овощное", "garn": "Гарниры",
        "salat": "Салаты", "perek": "Перекусы", "desert": "Десерты", "vkus": "Вкусняшки"}
DEPTS = ["veg", "meat", "fish", "dairy", "bread", "dry", "cans", "frozen", "sweet", "basic"]
MIME = {".mp4": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm", ".mkv": "video/x-matroska",
        ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp"}

PROMPT = """Посмотри это видео/изображение/текст и вытащи из него РЕЦЕПТ.
{desc}
Если тут нет рецепта блюда — ответь {{"is_recipe": false}}.

Каталог продуктов (используй product_id, если ингредиент совпадает):
{catalog}

Ответь ТОЛЬКО JSON:
{{"is_recipe": true,
 "name": "название блюда по-русски",
 "cat": "zav|perv|myas|ryba|ovosh|garn|salat|perek|desert|vkus",   (zav=завтрак, perv=суп, myas=мясное второе, ryba=рыба, ovosh=овощное второе, garn=гарнир, salat=салат, perek=перекус, desert=десерт, vkus=фастфуд/вкусняшки)
 "time": минут_всего,
 "servings": на_сколько_порций_рецепт_в_видео,
 "equip": "техника: p=кастрюля, s=сковородка, d=духовка, a=аэрогриль, m=микроволновка, v=мультиварка, b=блендер, t=тостер; через запятую — нужны все, через | — любая из (например 'p,s' или 'd|a')",
 "tags": ["k"=домашняя классика, "l"=лёгкое, "b"=много белка — только подходящие],
 "side": true_если_к_блюду_нужен_гарнир,
 "ingredients": [{{"product_id": "id из каталога или null", "name_ru": "...", "name_pl": "название в польском магазине",
     "emoji": "один эмодзи", "dept": "{depts}", "unit": "g|ml|pcs", "kind": "meat|pork|fish|dairy|other",
     "amount": количество_на_ВЕСЬ_рецепт_в_unit, "approx": true_если_количество_в_видео_не_назвали_и_ты_оценил,
     "pack_size": типичная_упаковка_в_польском_магазине_в_unit, "pack_price": примерная_цена_упаковки_в_злотых}}],
 "steps": ["короткие понятные шаги по-русски, 3–8 штук"]}}
Правила: воду не включай. Соль, перец, масло — product_id salt / blackpepper / oil.
Штуки переводи в граммы, где это продаётся на вес (1 луковица ≈ 100 г, 1 морковь ≈ 80 г, 1 зубчик чеснока ≈ 5 г,
1 помидор ≈ 120 г, 1 картофелина ≈ 120 г, 1 ложка ≈ 15 г/мл, 1 чайная ложка ≈ 5 г, 1 стакан ≈ 250 мл). Яйца — pcs."""


def fail(text):
    tg_send(CHAT, text)
    raise SystemExit(0)


def download_tg(file_id):
    r = tg("getFile", file_id=file_id)
    if not r or not r.get("ok"):
        fail("😕 Не смогла получить файл из Telegram. Файлы больше 20 МБ боты скачивать не могут — пришли ссылку или видео покороче.")
    path = r["result"]["file_path"]
    ext = os.path.splitext(path)[1].lower() or ".mp4"
    raw, _ = http(f"https://api.telegram.org/file/bot{BOT_TOKEN}/{path}", timeout=180)
    os.makedirs(TMP, exist_ok=True)
    out = os.path.join(TMP, "media" + ext)
    open(out, "wb").write(raw)
    return out, ""


def download_url(url):
    os.makedirs(TMP, exist_ok=True)
    cmd = ["yt-dlp", "--no-playlist", "--max-filesize", "80M", "-f", "best[ext=mp4][filesize<60M]/best[filesize<60M]/best",
           "--write-info-json", "-o", os.path.join(TMP, "media.%(ext)s"), url]
    print(" ".join(cmd))
    p = subprocess.run(cmd, capture_output=True, text=True, timeout=300)
    print(p.stdout[-1500:], p.stderr[-1500:])
    desc = ""
    for j in glob.glob(os.path.join(TMP, "*.info.json")):
        try:
            info = json.load(open(j, encoding="utf-8"))
            desc = ((info.get("title") or "") + "\n" + (info.get("description") or "")).strip()
        except Exception:
            pass
    files = [f for f in glob.glob(os.path.join(TMP, "media.*")) if not f.endswith(".json")]
    if not files:
        return None, desc
    return files[0], desc


def upload_gemini(path, mime):
    size = os.path.getsize(path)
    req = urllib.request.Request(
        f"https://generativelanguage.googleapis.com/upload/v1beta/files?key={GEMINI_KEY}",
        data=json.dumps({"file": {"display_name": "korzinka"}}).encode(), method="POST",
        headers={"X-Goog-Upload-Protocol": "resumable", "X-Goog-Upload-Command": "start",
                 "X-Goog-Upload-Header-Content-Length": str(size), "X-Goog-Upload-Header-Content-Type": mime,
                 "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as r:
        up = r.headers.get("X-Goog-Upload-URL") or r.headers.get("x-goog-upload-url")
    req = urllib.request.Request(up, data=open(path, "rb").read(), method="POST",
                                 headers={"Content-Length": str(size), "X-Goog-Upload-Offset": "0",
                                          "X-Goog-Upload-Command": "upload, finalize"})
    with urllib.request.urlopen(req, timeout=600) as r:
        f = json.loads(r.read())["file"]
    for _ in range(60):
        if f.get("state") == "ACTIVE":
            break
        time.sleep(4)
        raw, _ = http(f"https://generativelanguage.googleapis.com/v1beta/{f['name']}?key={GEMINI_KEY}")
        f = json.loads(raw)
    return {"file_data": {"mime_type": mime, "file_uri": f["uri"]}}


def media_part(path):
    ext = os.path.splitext(path)[1].lower()
    mime = MIME.get(ext, "video/mp4")
    size = os.path.getsize(path)
    if size < 15 * 1024 * 1024:
        return {"inline_data": {"mime_type": mime, "data": base64.b64encode(open(path, "rb").read()).decode()}}
    return upload_gemini(path, mime)


def slug(s):
    tr = dict(zip("абвгдеёжзийклмнопрстуфхцчшщъыьэюяąćęłńóśźż",
                  ["a", "b", "v", "g", "d", "e", "e", "zh", "z", "i", "y", "k", "l", "m", "n", "o", "p", "r", "s", "t", "u", "f", "h", "c", "ch", "sh", "sch", "", "y", "", "e", "yu", "ya",
                   "a", "c", "e", "l", "n", "o", "s", "z", "z"]))
    s = "".join(tr.get(c, c) for c in str(s).lower())
    return re.sub(r"[^a-z0-9]+", "_", s).strip("_")[:24] or "item"


def plural(n, a, b, c):
    m, mm = n % 10, n % 100
    return a if m == 1 and mm != 11 else (b if 2 <= m <= 4 and not 12 <= mm <= 14 else c)


def num(x, d=0):
    try:
        return float(str(x).replace(",", "."))
    except Exception:
        return d


def main():
    if not CHAT:
        print("Нет CHAT_ID")
    path, desc = None, CAPTION
    if FILE_ID:
        path, _ = download_tg(FILE_ID)
    elif URL:
        path, d2 = download_url(URL)
        desc = (desc + "\n" + d2).strip()
        if not path and not d2:
            fail("😕 Не получилось скачать видео по ссылке (TikTok иногда блокирует).\n"
                 "Сохрани видео на телефон и пришли мне сам файл — так работает всегда.")
    elif not CAPTION:
        fail("Пришли ссылку на видео, само видео, скриншот или текст рецепта.")

    parts = []
    if path:
        try:
            parts.append(media_part(path))
        except Exception as e:
            print("media error", e)
            if not desc:
                fail("😕 Не смогла открыть видео. Попробуй прислать его файлом.")
    dtext = f"Описание/подпись к видео:\n{desc[:4000]}" if desc else ""
    parts.append({"text": PROMPT.format(desc=dtext, catalog=catalog_text(), depts="|".join(DEPTS))})
    try:
        text, _ = gemini(parts, json_mode=True, temperature=0.2)
        data = extract_json(text)
    except Exception as e:
        print("gemini error", e, "— пробую GitHub Models по кадрам видео")
        try:
            frames = []
            if path:
                is_img = os.path.splitext(path)[1].lower() in (".jpg", ".jpeg", ".png", ".webp")
                if is_img:
                    frames.append((base64.b64encode(open(path, "rb").read()).decode(), MIME.get(os.path.splitext(path)[1].lower(), "image/jpeg")))
                else:
                    for k, ss in enumerate(("1", "25%", "50%", "75%")):
                        out = os.path.join(TMP, f"f{k}.jpg")
                        try:
                            dur = float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path], capture_output=True, text=True).stdout.strip() or 20)
                        except Exception:
                            dur = 20
                        t = 1 if ss == "1" else dur * float(ss.rstrip("%")) / 100
                        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-ss", str(t), "-i", path, "-frames:v", "1", "-vf", "scale=512:-2", out], timeout=60)
                        if os.path.exists(out):
                            frames.append((base64.b64encode(open(out, "rb").read()).decode(), "image/jpeg"))
            ptxt = PROMPT.format(desc=dtext, catalog=catalog_text(), depts="|".join(DEPTS)) + "\nУ тебя есть только кадры из видео и подпись — оцени граммовки разумно и пометь их approx."
            data = extract_json(github_llm(ptxt, images=frames, json_mode=True))
        except Exception as e2:
            print("github models error", e2)
            fail("😕 ИИ сейчас не ответил (возможно, лимит). Попробуй через пару минут.")
    if not isinstance(data, dict) or not data.get("is_recipe"):
        fail("🤔 Не нашла в этом видео рецепта. Если он там есть — пришли ещё описание текстом.")

    cat_ids = load("products.json")["products"]
    ur = load("user_recipes.json", {"recipes": [], "products": []})
    known = {p["id"]: p for p in cat_ids + ur.get("products", [])}
    serv = max(1.0, num(data.get("servings"), 2) or 2)
    items, approx, new_products = [], [], []
    for ing in data.get("ingredients") or []:
        amt = num(ing.get("amount"))
        if amt <= 0:
            continue
        pid = ing.get("product_id")
        if pid not in known:
            name_pl = str(ing.get("name_pl") or ing.get("name_ru") or "produkt")
            pid = "x_" + slug(name_pl)
            if pid not in known:
                unit = ing.get("unit") if ing.get("unit") in ("g", "ml", "pcs") else "g"
                kind = ing.get("kind")
                tags = {"meat": ["m"], "pork": ["m", "pk"], "fish": ["f"], "dairy": ["an"]}.get(kind, [])
                size = num(ing.get("pack_size"), 0) or (1 if unit == "pcs" else 250)
                price = num(ing.get("pack_price"), 0) or 5.0
                p = {"id": pid, "e": str(ing.get("emoji") or "🛒")[:2], "ru": str(ing.get("name_ru") or name_pl)[:40],
                     "pl": name_pl[:50], "dept": ing.get("dept") if ing.get("dept") in DEPTS else "dry", "u": unit,
                     "loose": False, "packs": [[size, round(price, 2)]], "tags": tags, "kw": [slug(name_pl).replace("_", " ")[:12]]}
                known[pid] = p
                new_products.append(p)
        per = amt / serv
        per = round(per, 2) if known[pid]["u"] == "pcs" else round(per)
        if per <= 0:
            continue
        items.append([pid, per])
        if ing.get("approx"):
            approx.append(pid)
    if not items:
        fail("🤔 Не смогла разобрать ингредиенты. Пришли, пожалуйста, ещё описание рецепта текстом.")

    cat = data.get("cat") if data.get("cat") in CATS else "myas"
    eq = re.sub(r"[^psdamvbt,|]", "", str(data.get("equip") or ""))
    rid = "u_" + slug(data.get("name") or "recipe") + "_" + format(int(time.time()) % 10**6, "x")
    recipe = {"id": rid, "n": str(data.get("name") or "Рецепт из видео")[:70], "c": cat, "t": int(num(data.get("time"), 30)) or 30,
              "eq": eq, "tags": [t for t in (data.get("tags") or []) if t in ("k", "l", "b")], "side": bool(data.get("side")),
              "i": items, "st": [str(s)[:400] for s in (data.get("steps") or [])][:12] or ["Смотри видео."],
              "approx": approx, "src": URL or "", "added": datetime.date.today().isoformat(), "user": True}
    # картинка: кадр из видео или сама фотография
    if path:
        try:
            os.makedirs(os.path.join(DATA, "img"), exist_ok=True)
            out = os.path.join(DATA, "img", rid + ".jpg")
            is_img = os.path.splitext(path)[1].lower() in (".jpg", ".jpeg", ".png", ".webp")
            cmd = ["ffmpeg", "-y", "-loglevel", "error"] + ([] if is_img else ["-ss", "2"]) + ["-i", path, "-frames:v", "1", "-vf", "scale='min(480,iw)':-2", "-q:v", "5", out]
            subprocess.run(cmd, check=True, timeout=60)
            if os.path.exists(out):
                imgs = load("images.json", {}) or {}
                imgs[rid] = {"f": rid + ".jpg", "by": "кадр из твоего видео", "lic": "", "link": URL, "src": "видео"}
                save("images.json", imgs)
        except Exception as e:
            print("кадр не сохранился:", e)
    ur.setdefault("recipes", []).append(recipe)
    ur.setdefault("products", []).extend(new_products)
    save("user_recipes.json", ur)

    names = []
    for pid, amt in items:
        p = known[pid]
        names.append(("≈" if pid in approx else "") + p["ru"].lower())
    msg = (f"✅ Добавила «<b>{esc(recipe['n'])}</b>» в раздел «{CATS[cat]}»\n"
           f"⏱ {recipe['t']} мин · {len(items)} {plural(len(items), "ингредиент", "ингредиента", "ингредиентов")}\n\n{esc(', '.join(names))}")
    if approx:
        msg += "\n\n«≈» — в видео не назвали граммовку, поставила примерно."
    msg += "\n\nЧерез минуту рецепт появится в «Меню» → «Из видео»."
    tg_send(CHAT, msg, app_button=True)


if __name__ == "__main__":
    main()
