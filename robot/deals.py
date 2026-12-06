"""Сбор акций Biedronka и Kaufland.
ИИ (Gemini с поиском Google) находит актуальные газетки и статьи об акциях
и возвращает список продуктов. Бесплатный лимит Gemini — с огромным запасом на 2 запроса в неделю."""
import os, re, json, datetime, html, urllib.parse, email.utils
import xml.etree.ElementTree as ET
from common import gemini, llm, extract_json, save, load, catalog_text, tg_send, http, esc

STORES = {
    "biedronka": {"name": "Biedronka", "card": "Moja Biedronka",
                  "hint": "biedronka.pl (gazetki), kb.pl, se.pl, eska.pl, ding.pl, blix.pl, gazetkapromocyjna.com.pl"},
    "kaufland": {"name": "Kaufland", "card": "Kaufland Card",
                 "hint": "kaufland.pl (oferta / gazetka), kb.pl, se.pl, eska.pl, ding.pl, blix.pl, gazetkapromocyjna.com.pl"},
}
# Дополнительные страницы, которые робот прочитает сам и покажет ИИ (можно добавить свои в robot/sources.json)
SOURCES = load("../robot/sources.json", None) or {}

PROMPT = """Сегодня {today} ({weekday}). Ты помогаешь планировать покупки еды в Польше (город Вроцлав).
Найди в интернете АКТУАЛЬНЫЕ акции на продукты в сети {store} (Польша): действующие сегодня
или начинающиеся в ближайшие 3 дня. Ищи в текущей газетке (gazetka promocyjna) и в свежих статьях
о promocjach {store} на этой неделе. Подсказка, где искать: {hint}.

Бери ТОЛЬКО еду и продукты для готовки (мясо, рыба, овощи, фрукты, молочное, яйца, хлеб, крупы,
макароны, консервы, соусы, масло, сладости). Без алкоголя, напитков, кофе, чая, химии, косметики, техники.
Не выдумывай: если цену или даты не нашёл — пропусти товар. Лучше 15 точных, чем 40 сомнительных.

Для каждого товара подбери product_id из моего каталога (если подходит; иначе null):
{catalog}

{extra}
Ответь ТОЛЬКО JSON-массивом, без пояснений:
[{{"name": "название как в газетке (польский)", "product_id": "id из каталога или null",
  "price": цена_в_злотых_числом (цена 1 шт/упаковки или 1 кг при выполнении условия акции),
  "old_price": обычная_цена_или_null, "unit": "kg" | "l" | "szt" | "opak",
  "size": размер_упаковки_в_г_мл_или_шт_числом_или_null,
  "from": "YYYY-MM-DD", "to": "YYYY-MM-DD",
  "card": true_если_нужна_карта_{card}_или_приложение,
  "min_qty": сколько_штук_нужно_купить_для_акции_(1_если_без_условия),
  "cond": "коротко условие по-польски, например 'drugi 50% taniej' или '2+1 gratis' или ''"}}]
Для акций «2+1», «drugi -50%» и т.п. в price укажи СРЕДНЮЮ цену за 1 штуку при выполнении условия."""

WEEKDAYS = ["понедельник", "вторник", "среда", "четверг", "пятница", "суббота", "воскресенье"]


def page_text(url, limit=25000):
    try:
        raw, _ = http(url, headers={"User-Agent": "Mozilla/5.0 (Linux; Android 13) Chrome/120 Mobile"}, timeout=40)
        t = raw.decode("utf-8", "ignore")
        t = re.sub(r"(?is)<(script|style|noscript)[^>]*>.*?</\1>", " ", t)
        t = html.unescape(re.sub(r"<[^>]+>", " ", t))
        return re.sub(r"\s+", " ", t)[:limit]
    except Exception as e:
        print("  не прочитала", url, e)
        return ""


def num(x):
    try:
        if x is None or x == "":
            return None
        return round(float(str(x).replace(",", ".").replace("zł", "").strip()), 2)
    except Exception:
        return None


def valid_date(s):
    try:
        return datetime.date.fromisoformat(str(s)[:10]).isoformat()
    except Exception:
        return None


def clean(items, today, ids):
    out, seen = [], set()
    if isinstance(items, dict):
        items = items.get("items") or next((v for v in items.values() if isinstance(v, list)), [])
    for it in items if isinstance(items, list) else []:
        if not isinstance(it, dict):
            continue
        price = num(it.get("price"))
        name = str(it.get("name") or "").strip()
        if not name or not price or price <= 0 or price > 500:
            continue
        frm = valid_date(it.get("from")) or today.isoformat()
        to = valid_date(it.get("to")) or (today + datetime.timedelta(days=6)).isoformat()
        if to < today.isoformat() or frm > (today + datetime.timedelta(days=7)).isoformat():
            continue
        old = num(it.get("old_price"))
        if old and old <= price:
            old = None
        unit = str(it.get("unit") or "szt").lower()
        unit = unit if unit in ("kg", "l", "szt", "opak") else "szt"
        pid = it.get("product_id")
        pid = pid if pid in ids else None
        key = (name.lower(), price)
        if key in seen:
            continue
        seen.add(key)
        out.append({"name": name[:90], "product_id": pid, "price": price, "old_price": old, "unit": unit,
                    "size": num(it.get("size")), "from": frm, "to": to, "card": bool(it.get("card")),
                    "min_qty": int(num(it.get("min_qty")) or 1), "cond": str(it.get("cond") or "")[:60]})
    return out


NEWS_LISTS = ["https://kb.pl/aktualnosci/promocje/"]
STEMS = {"biedronka": ["biedron"], "kaufland": ["kaufland"]}


QUERIES = {"biedronka": ["Biedronka promocje", "Biedronka gazetka"], "kaufland": ["Kaufland promocje", "Kaufland gazetka"]}
UA_PC = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36", "Accept-Language": "pl-PL,pl;q=0.9"}


def fresh_news_links(store, days=8):
    """Свежие статьи (за последние дни) из новостного поиска Bing — бесплатно, без ключа."""
    out = []
    for q in QUERIES[store]:
        url = "https://www.bing.com/news/search?" + urllib.parse.urlencode({"q": q, "format": "rss", "setlang": "pl", "cc": "PL"})
        try:
            raw, _ = http(url, headers=UA_PC, timeout=40)
            root = ET.fromstring(raw)
            for it in root.iter("item"):
                link = (it.findtext("link") or "").strip()
                qs = urllib.parse.parse_qs(urllib.parse.urlparse(link).query)
                if "url" in qs:
                    link = qs["url"][0]
                try:
                    pub = email.utils.parsedate_to_datetime(it.findtext("pubDate") or "")
                    age = (datetime.datetime.now(datetime.timezone.utc) - pub).days
                except Exception:
                    age = 0
                title = (it.findtext("title") or "").lower()
                if link and age <= days and link not in out and any(st in (title + link.lower()) for st in STEMS[store]):
                    out.append(link)
        except Exception as e:
            print("  новостной поиск недоступен:", q, e)
    print(f"  {store}: свежих статей в новостях: {len(out)}")
    return out


def news_text(store, limit_articles=5):
    """Запасной путь без поиска Google: свежие статьи об акциях магазина с новостных сайтов."""
    links = fresh_news_links(store)
    for lst in NEWS_LISTS:
        try:
            raw, _ = http(lst, headers=UA_PC, timeout=40)
            html_ = raw.decode("utf-8", "ignore")
            found = 0
            for href in re.findall(r"""href=["']([^"'#]+)["']""", html_):
                full = urllib.parse.urljoin(lst, href)
                low = full.lower()
                if any(st in low for st in STEMS[store]) and "/temat/" not in low and full not in links:
                    links.append(full); found += 1
            print(f"  {lst}: ссылок про {store}: {found}")
        except Exception as e:
            print("  список новостей недоступен:", lst, e)
    text, used = "", 0
    for u in links:
        if used >= limit_articles:
            break
        t = page_text(u, 10000)
        if t and len(t) > 800:
            text += f"\nСтатья {u}:\n{t}\n"; used += 1
    print(f"  {store}: статей прочитано {used}")
    return text


def collect(store, today, ids):
    s = STORES[store]
    extra = ""
    for url in SOURCES.get(store, []):
        t = page_text(url)
        if t:
            extra += f"\nТекст со страницы {url}:\n{t}\n"
    prompt = PROMPT.format(today=today.isoformat(), weekday=WEEKDAYS[today.weekday()], store=s["name"], hint=s["hint"],
                           catalog=catalog_text(), card=s["card"], extra=extra)
    try:
        text, src = gemini([{"text": prompt}], search=True, temperature=0.1)
    except Exception as e:
        print("  поиск Google через ИИ недоступен:", e, "— читаю новости сама")
        news = news_text(store)
        if not news and not extra:
            raise
        prompt2 = PROMPT.format(today=today.isoformat(), weekday=WEEKDAYS[today.weekday()], store=s["name"], hint=s["hint"],
                                catalog=catalog_text(), card=s["card"], extra=extra + news) + "\nИспользуй ТОЛЬКО тексты выше (интернет-поиска нет). Бери акции, которые действуют сегодня или скоро. Если в статье даты указаны без года — это текущий год. Если даты акции не указаны, но статья свежая — ставь from = сегодня, to = через 6 дней."
        text = llm(prompt2 + '\nОтвет оформи как JSON-объект {"items": [...]}', json_mode=True)
        src = [{"uri": u, "title": "kb.pl"} for u in re.findall(r"Статья (https?://\S+):", news)]
    raw_items = extract_json(text)
    n_raw = len(raw_items.get("items", [])) if isinstance(raw_items, dict) else len(raw_items) if isinstance(raw_items, list) else 0
    items = clean(raw_items, today, ids)
    print(f"  {store}: ИИ вернул {n_raw} товаров, после проверки дат и цен осталось {len(items)}")
    print(f"  {store}: найдено {len(items)} акций, источников {len(src)}")
    return items, src[:8]


def should_run(old, today):
    if os.environ.get("FORCE_DEALS") == "1":
        return True
    if not old or old.get("sample"):
        return True
    if today.weekday() in (0, 3):  # понедельник и четверг — новые газетки
        return True
    try:
        upd = datetime.date.fromisoformat(old.get("updated", "")[:10])
        return (today - upd).days >= 4
    except Exception:
        return True


def notify(result):
    chat = os.environ.get("TELEGRAM_CHAT_ID", "")
    if not chat:
        return
    lines = ["🏷 <b>Новые акции!</b>"]
    for store, st in result["stores"].items():
        items = [i for i in st.get("items", []) if i.get("product_id")]
        items.sort(key=lambda i: -((i["old_price"] or i["price"]) - i["price"]) / (i["old_price"] or i["price"]))
        if not items:
            continue
        lines.append(f"\n<b>{STORES[store]['name']}</b>")
        for i in items[:6]:
            pct = f" −{round((1 - i['price'] / i['old_price']) * 100)}%" if i["old_price"] else ""
            u = "/кг" if i["unit"] == "kg" else ""
            lines.append(f"• {esc(i['name'])} — {str(i['price']).replace('.', ',')} zł{u}{pct}" + (" (с картой)" if i["card"] else ""))
    lines.append("\nЗагляни в Корзинку — соберу меню под эти скидки 👇")
    tg_send(chat, "\n".join(lines), app_button=True)


def main():
    today = datetime.date.today()
    old = load("deals.json", None)
    if not should_run(old, today):
        print("Сегодня акции не обновляю (обновление по пн и чт). Для запуска вручную включи force.")
        return
    prods = load("products.json")["products"] + load("user_recipes.json", {"products": []}).get("products", [])
    ids = {p["id"] for p in prods}
    result = {"updated": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "sample": False, "stores": {}}
    ok = False
    for store in STORES:
        try:
            items, src = collect(store, today, ids)
            if items:
                ok = True
                result["stores"][store] = {"items": items, "sources": src}
                continue
        except Exception as e:
            print("Ошибка", store, e)
        # не получилось — оставляем прошлые акции, которые ещё действуют
        prev = ((old or {}).get("stores", {}).get(store, {}) if old and not old.get("sample") else {})
        still = [i for i in prev.get("items", []) if i.get("to", "") >= today.isoformat()]
        result["stores"][store] = {"items": still, "sources": prev.get("sources", []), "stale": True}
    if not ok:
        print("Новых акций не нашлось — файл не трогаю. Проверь ключ Gemini и лог выше.")
        if not old or old.get("sample"):
            raise SystemExit(1)
        return
    save("deals.json", result)
    print("Сохранено.")
    notify(result)


if __name__ == "__main__":
    main()
