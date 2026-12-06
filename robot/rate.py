"""Курс злотого к гривне от Нацбанка Украины (бесплатно, без ключа)."""
import json, datetime
from common import http, save, load

URL = "https://bank.gov.ua/NBUStatService/v1/statdirectory/exchange?valcode=PLN&json"

def main():
    try:
        raw, _ = http(URL, timeout=30)
        data = json.loads(raw)
        rate = float(data[0]["rate"])
        date = data[0].get("exchangedate") or datetime.date.today().strftime("%d.%m.%Y")
        save("rate.json", {"uah_per_pln": round(rate, 4), "date": date, "source": "НБУ"})
        print("Курс НБУ:", rate, date)
    except Exception as e:
        print("Не удалось обновить курс, оставляю прежний:", e, load("rate.json"))

if __name__ == "__main__":
    main()
