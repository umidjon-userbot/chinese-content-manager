#!/usr/bin/env python3
"""🌤 Doggy ob-havo kartasi: Toshkent va Samarqand ob-havosi xitoycha (Open-Meteo, bepul, kalitsiz).

python3 scripts/weather.py --sample --out /tmp/w.jpg    — internetsiz namuna (sonlar o'ylab topilgan)
python3 scripts/weather.py --admin                      — haqiqiy ob-havo, faqat adminga (sinov rejimi)
python3 scripts/weather.py                              — kanalga

Ma'lumot: Open-Meteo.com (CC BY 4.0 — manba qatori majburiy). Pinyin har bir ieroglif ustida.
Doggy rasmlari: assets/images/weather/<holat>.jpg bo'lsa o'sha, bo'lmasa mavjud doggy rasmlaridan.
"""
import argparse
import glob
import json
import os
import sys
import urllib.request
from datetime import datetime, timedelta, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TZ = timezone(timedelta(hours=5))
CHANNEL = "@xiaogou_hsk"
SOURCE = "Ma'lumot: Open-Meteo.com"

CITIES = [  # (xitoycha, bo'g'inlar, o'zbekcha, lat, lon) — Toshkent shahri, viloyat markazlari va Nukus
    ("塔什干", ["tǎ", "shí", "gān"], "Toshkent", 41.31, 69.28),
    ("撒马尔罕", ["sā", "mǎ", "ěr", "hǎn"], "Samarqand", 39.65, 66.96),
    ("布哈拉", ["bù", "hā", "lā"], "Buxoro", 39.77, 64.42),
    ("安集延", ["ān", "jí", "yán"], "Andijon", 40.78, 72.34),
    ("纳曼干", ["nà", "màn", "gān"], "Namangan", 41.00, 71.67),
    ("费尔干纳", ["fèi", "ěr", "gàn", "nà"], "Farg'ona", 40.38, 71.79),
    ("吉扎克", ["jí", "zhā", "kè"], "Jizzax", 40.12, 67.84),
    ("古利斯坦", ["gǔ", "lì", "sī", "tǎn"], "Guliston", 40.49, 68.78),
    ("纳沃伊", ["nà", "wò", "yī"], "Navoiy", 40.10, 65.38),
    ("卡尔希", ["kǎ", "ěr", "xī"], "Qarshi", 38.86, 65.79),
    ("铁尔梅兹", ["tiě", "ěr", "méi", "zī"], "Termiz", 37.22, 67.28),
    ("乌尔根奇", ["wū", "ěr", "gēn", "qí"], "Urganch", 41.55, 60.63),
    ("努库斯", ["nǔ", "kù", "sī"], "Nukus", 42.46, 59.60),
]

# WMO ob-havo kodi → (xitoycha, bo'g'inlar, o'zbekcha, doggy holati)
WMO = {
    0: ("晴", ["qíng"], "ochiq, quyoshli", "sun"),
    1: ("晴", ["qíng"], "asosan ochiq", "sun"),
    2: ("多云", ["duō", "yún"], "bulutli", "cloud"),
    3: ("阴", ["yīn"], "bulut qoplagan", "cloud"),
    45: ("雾", ["wù"], "tuman", "fog"), 48: ("雾", ["wù"], "tuman", "fog"),
    51: ("毛毛雨", ["máo", "mao", "yǔ"], "shivalab yomg'ir", "rain"),
    53: ("毛毛雨", ["máo", "mao", "yǔ"], "shivalab yomg'ir", "rain"),
    55: ("毛毛雨", ["máo", "mao", "yǔ"], "shivalab yomg'ir", "rain"),
    56: ("冻雨", ["dòng", "yǔ"], "muzli yomg'ir", "rain"), 57: ("冻雨", ["dòng", "yǔ"], "muzli yomg'ir", "rain"),
    61: ("小雨", ["xiǎo", "yǔ"], "biroz yomg'ir", "rain"), 80: ("小雨", ["xiǎo", "yǔ"], "biroz yomg'ir", "rain"),
    63: ("中雨", ["zhōng", "yǔ"], "yomg'ir", "rain"), 81: ("中雨", ["zhōng", "yǔ"], "yomg'ir", "rain"),
    65: ("大雨", ["dà", "yǔ"], "kuchli yomg'ir", "rain"), 82: ("大雨", ["dà", "yǔ"], "kuchli yomg'ir", "rain"),
    66: ("冻雨", ["dòng", "yǔ"], "muzli yomg'ir", "rain"), 67: ("冻雨", ["dòng", "yǔ"], "muzli yomg'ir", "rain"),
    71: ("小雪", ["xiǎo", "xuě"], "biroz qor", "snow"), 77: ("小雪", ["xiǎo", "xuě"], "biroz qor", "snow"),
    85: ("小雪", ["xiǎo", "xuě"], "biroz qor", "snow"),
    73: ("中雪", ["zhōng", "xuě"], "qor", "snow"),
    75: ("大雪", ["dà", "xuě"], "kuchli qor", "snow"), 86: ("大雪", ["dà", "xuě"], "kuchli qor", "snow"),
    95: ("雷阵雨", ["léi", "zhèn", "yǔ"], "momaqaldiroqli yomg'ir", "rain"),
    96: ("雷阵雨", ["léi", "zhèn", "yǔ"], "momaqaldiroqli yomg'ir", "rain"),
    99: ("雷阵雨", ["léi", "zhèn", "yǔ"], "momaqaldiroqli yomg'ir", "rain"),
}
# Holat → doggy rasmi (assets/images/weather/<holat>.jpg bo'lmasa — shu mavjud rasmlar)
DOGGY = {"sun": "hsk1-207", "cloud": "hsk1-208", "fog": "hsk1-208", "rain": "hsk1-227",
         "snow": "hsk1-109", "hot": "hsk1-169", "cold": "hsk1-109"}

NUM = ["líng", "yī", "èr", "sān", "sì", "wǔ", "liù", "qī", "bā", "jiǔ", "shí"]
NUM_ZH = "零一二三四五六七八九十"
WEEK = [("一", "yī"), ("二", "èr"), ("三", "sān"), ("四", "sì"), ("五", "wǔ"), ("六", "liù"), ("日", "rì")]
UZ_MONTH = ["yanvar", "fevral", "mart", "aprel", "may", "iyun", "iyul", "avgust", "sentabr", "oktabr", "noyabr", "dekabr"]

RED = (215, 38, 30)
INK = (30, 30, 30)
SOFT = (120, 120, 120)
WHITE = (255, 255, 255)


def num_ruby(n):
    """1..99 → [(ieroglif, pinyin)] — 14 → 十四 shí sì"""
    if n <= 10:
        return [(NUM_ZH[n], NUM[n])]
    t, u = divmod(n, 10)
    out = ([] if t == 1 else [(NUM_ZH[t], NUM[t])]) + [("十", "shí")]
    return out + ([(NUM_ZH[u], NUM[u])] if u else [])


def pyjoin(syl):
    """Bo'g'inlarni qo'shadi; a/o/e bilan boshlanganidan oldin apostrof: Sāmǎ'ěrhǎn"""
    out = ""
    for i, x in enumerate(syl):
        if i and x[:1].lower() in "aāáǎàoōóǒòeēéěè":
            out += "'"
        out += x
    return out.capitalize()


def fetch():
    lat = ",".join(str(c[3]) for c in CITIES)
    lon = ",".join(str(c[4]) for c in CITIES)
    url = (f"https://api.open-meteo.com/v1/forecast?latitude={lat}&longitude={lon}"
           "&daily=weather_code,temperature_2m_max,temperature_2m_min&timezone=Asia%2FTashkent&forecast_days=2")
    req = urllib.request.Request(url, headers={"User-Agent": "xiaogou-hsk-channel/1.0"})
    data = json.loads(urllib.request.urlopen(req, timeout=30).read())
    data = data if isinstance(data, list) else [data]
    out = []
    for c, d in zip(CITIES, data):
        dd = d["daily"]
        out.append([{"code": int(dd["weather_code"][i]), "max": round(dd["temperature_2m_max"][i]),
                     "min": round(dd["temperature_2m_min"][i])} for i in (0, 1)])
    return out


def describe(w):
    zh, syl, uz, state = WMO.get(w["code"], WMO[3])
    if w["max"] >= 33:
        state = "hot"
    elif w["max"] <= 0 and state in ("sun", "cloud"):
        state = "cold"
    return {**w, "zh": zh, "syl": syl, "uz": uz, "state": state}


def doggy_image(state):
    own = os.path.join(ROOT, "assets", "images", "weather", f"{state}.jpg")
    if os.path.isfile(own):
        return own
    return os.path.join(ROOT, "assets", "doggy", "raw", f"{DOGGY[state]}.jpg")


def font(kind, size):
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    from gen_komiks import font as f
    return f(kind, size)


def ruby(d, x, y, pairs, zh_size, py_size, fill=INK, py_fill=SOFT, gap=4, measure=False):
    """Har bir ieroglif ustida o'z pinyini. Kenglikni qaytaradi."""
    fz, fp = font("zh", zh_size), font("py", py_size)
    cx = x
    for ch, py in pairs:
        wz, wp = d.textlength(ch, font=fz), d.textlength(py, font=fp)
        cw = max(wz, wp) + gap
        if not measure:
            d.text((cx + (cw - wp) / 2, y), py, font=fp, fill=py_fill)
            d.text((cx + (cw - wz) / 2, y + py_size + 6), ch, font=fz, fill=fill)
        cx += cw
    return cx - x


def card(rows, day, out):
    """rows: har shahar uchun [bugun, ertaga]. Pinyin har bir ieroglif ustida."""
    from PIL import Image, ImageDraw
    W, ROW, TOP = 1080, 106, 495
    H = TOP + ROW * len(rows) + 70
    img = Image.new("RGB", (W, H), WHITE)
    d = ImageDraw.Draw(img)
    # Qizil sarlavha + logo
    d.rectangle([0, 0, W, 190], fill=RED)
    logo = Image.open(os.path.join(ROOT, "assets", "channel", "avatar.jpg")).convert("RGB").resize((140, 140), Image.LANCZOS)
    mask = Image.new("L", (140, 140), 0)
    ImageDraw.Draw(mask).ellipse([0, 0, 139, 139], fill=255)
    img.paste(logo, (40, 25), mask)
    d.ellipse([38, 23, 182, 167], outline=WHITE, width=4)
    title = [("乌", "wū"), ("兹", "zī"), ("别", "bié"), ("克", "kè"), ("斯", "sī"), ("坦", "tǎn"), ("天", "tiān"), ("气", "qì")]
    ruby(d, 210, 22, title, 62, 24, fill=WHITE, py_fill=(255, 220, 215))
    d.text((W - 40 - d.textlength(CHANNEL, font=font("py", 30)), 140), CHANNEL, font=font("py", 30), fill=WHITE)
    # Sana va Doggy (Toshkent bugungi holati)
    date = num_ruby(day.month) + [("月", "yuè")] + num_ruby(day.day) + [("日", "rì")] + [(" ", " ")] \
        + [("星", "xīng"), ("期", "qī"), WEEK[day.weekday()]]
    ruby(d, 50, 222, date, 44, 22)
    uz = f"{day.day}-{UZ_MONTH[day.month - 1]}, Ob-havo bugun va ertaga"
    d.text((52, 322), uz, font=font("py", 26), fill=SOFT)
    dog = Image.open(doggy_image(rows[0][0]["state"])).convert("RGB").resize((205, 205), Image.LANCZOS)
    img.paste(dog, (W - 245, 196))
    # Ustun sarlavhalari: 今天 / 明天
    xc, xt, xm = 50, 400, 720
    for x, pairs, label in ((xt, [("今", "jīn"), ("天", "tiān")], "bugun"), (xm, [("明", "míng"), ("天", "tiān")], "ertaga")):
        ruby(d, x, 398, pairs, 38, 20, fill=RED)
        d.text((x + 100, 435), label, font=font("py", 24), fill=SOFT)
    d.line([40, TOP - 12, W - 40, TOP - 12], fill=RED, width=3)
    fpy = font("py", 32)
    for i, (c, days) in enumerate(zip(CITIES, rows)):
        y = TOP + i * ROW
        if i % 2:
            d.rectangle([40, y - 6, W - 40, y + ROW - 8], fill=(250, 245, 244))
        ruby(d, xc, y, list(zip(c[0], c[1])), 34, 17)
        d.text((xc + 2, y + 70), c[2], font=font("py", 18), fill=SOFT)
        for x, r in ((xt, days[0]), (xm, days[1])):
            ruby(d, x, y, list(zip(r["zh"], r["syl"])), 34, 17, fill=RED)
            t = f"{r['max']}° / {r['min']}°"
            d.text((x + 290 - d.textlength(t, font=fpy), y + 28), t, font=fpy, fill=INK)
    d.text(((W - d.textlength(SOURCE, font=font("py", 22))) / 2, H - 45), SOURCE, font=font("py", 22), fill=SOFT)
    img.save(out, "JPEG", quality=90)
    return out


def caption(rows, day):
    c, (t, m) = CITIES[0], rows[0]
    lines = [f"🌤 <b>乌兹别克斯坦天气 | O'zbekiston ob-havosi</b> — {day.day}-{UZ_MONTH[day.month - 1]}", "",
             "Rasmda 13 ta shahar: bugun (今天) va ertaga (明天).", "",
             "💬 " + f"今天{c[0]}{t['zh']}，明天{m['zh']}。",
             f"<i>Jīntiān {pyjoin(c[1])} {' '.join(t['syl'])}, míngtiān {' '.join(m['syl'])}.</i>",
             f"🇺🇿 Bugun Toshkentda {t['uz']}, ertaga {m['uz']}.", "", "📚 <b>So'zlar:</b>",
             "▫️ <b>天气</b> <i>tiānqì</i> — ob-havo", "▫️ <b>今天 · 明天</b> <i>jīntiān · míngtiān</i> — bugun · ertaga",
             "▫️ <b>最高 · 最低</b> <i>zuì gāo · zuì dī</i> — eng yuqori · eng past"]
    seen = []
    for r in [x for pair in rows for x in pair]:
        if r["zh"] not in seen:
            seen.append(r["zh"])
            lines.append(f"▫️ <b>{r['zh']}</b> <i>{' '.join(r['syl'])}</i> — {r['uz']}")
    lines += ["", "❓ Sizning shahringiz xitoychada qanday yoziladi? Rasmdan toping!", "", "#ObHavo", f"🌐 {SOURCE}"]
    return "\n".join(lines)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--sample", action="store_true", help="internetsiz, o'ylab topilgan sonlar bilan")
    ap.add_argument("--out", default=os.path.join(ROOT, ".cache", "weather.jpg"))
    ap.add_argument("--admin", action="store_true", help="kanalga emas, faqat adminga (sinov)")
    ap.add_argument("--no-send", action="store_true")
    a = ap.parse_args()
    day = datetime.now(TZ).date()
    if not (a.sample or a.no_send or a.admin) and os.environ.get("TELEGRAM_BOT_TOKEN"):
        sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
        import bot_cmd
        if bot_cmd.weather_paused(os.environ["TELEGRAM_BOT_TOKEN"].strip()):
            print("⏸ Ob-havo admin tomonidan to'xtatilgan (/obhavo_davom bilan yoqiladi) — bugun chiqmaydi.")
            return
    if a.sample:   # o'ylab topilgan sonlar — faqat ko'rinishni tekshirish uchun
        import random
        rnd = random.Random(7)
        codes = [0, 0, 1, 2, 3, 2, 61, 71, 45]
        raw = [[{"code": rnd.choice(codes), "max": rnd.randint(2, 12), "min": rnd.randint(-6, 1)} for _ in (0, 1)] for _ in CITIES]
    else:
        raw = fetch()
    rows = [[describe(w) for w in pair] for pair in raw]
    os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    card(rows, day, a.out)
    text = caption(rows, day)
    if not a.sample:
        sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
        import publish as P
        foot = P.footer_line()   # 👉 kanalga qo'shilish havolasi (boshqa postlardagi kabi)
        text = f"{text}\n\n{foot}" if foot else text
    print(text)
    if a.sample or a.no_send:
        return
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import publish as P
    from notify import admin_ids
    token = os.environ["TELEGRAM_BOT_TOKEN"].strip()
    img = os.path.relpath(os.path.abspath(a.out), ROOT)   # publish.local_image repo ichidagi nisbiy yo'lni kutadi
    if a.admin:
        ids = admin_ids()
        if not ids:
            print("::error::data/config.json da admin_chat_ids yo'q"); sys.exit(1)
        for cid in ids:
            P.send_post(token, str(cid), "🧪 <b>SINOV — faqat siz ko'ryapsiz</b>\n\n" + text, img, None)
        print(f"Adminga yuborildi: {len(ids)} ta")
    else:
        chat = os.environ.get("TELEGRAM_CHANNEL_ID", "").strip()
        if not chat:
            print("::error::TELEGRAM_CHANNEL_ID yo'q"); sys.exit(1)
        P.send_post(token, chat, text, img, None)
        print("Kanalga yuborildi")


if __name__ == "__main__":
    main()
