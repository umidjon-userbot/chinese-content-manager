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
SOURCE = "Ma'lumot: Open-Meteo.com, CAMS · Kurs: O'zbekiston Markaziy banki"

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
    """0..999 → [(ieroglif, pinyin)] — 14 → 十四, 105 → 一百零五, 354 → 三百五十四"""
    if n <= 10:
        return [(NUM_ZH[n], NUM[n])]
    if n >= 100:
        h, r = divmod(n, 100)
        out = [(NUM_ZH[h], NUM[h] if h != 2 else "èr"), ("百", "bǎi")]
        if r == 0:
            return out
        if r < 10:
            return out + [("零", "líng"), (NUM_ZH[r], NUM[r])]
        return out + ([(NUM_ZH[1], "yī")] if r < 20 else []) + num_ruby(r)
    t, u = divmod(n, 10)
    out = ([] if t == 1 else [(NUM_ZH[t], NUM[t])]) + [("十", "shí")]
    return out + ([(NUM_ZH[u], NUM[u])] if u else [])


# ---------- 🏮 Oy kalendari (农历) va Bahor bayramigacha sanoq ----------
LUNAR_MONTH = {1: [("正", "zhēng")], 2: [("二", "èr")], 3: [("三", "sān")], 4: [("四", "sì")], 5: [("五", "wǔ")],
               6: [("六", "liù")], 7: [("七", "qī")], 8: [("八", "bā")], 9: [("九", "jiǔ")], 10: [("十", "shí")],
               11: [("冬", "dōng")], 12: [("腊", "là")]}


def lunar_day(d):
    if d <= 10:
        return [("初", "chū"), (NUM_ZH[d], NUM[d])]
    if d < 20:
        return [("十", "shí"), (NUM_ZH[d - 10], NUM[d - 10])]
    if d == 20:
        return [("二", "èr"), ("十", "shí")]
    if d < 30:
        return [("廿", "niàn"), (NUM_ZH[d - 20], NUM[d - 20])]
    return [("三", "sān"), ("十", "shí")]


def lunar_info(day):
    """(农历 sanasi ruby, Bahor bayramigacha kun) yoki None (kutubxona yo'q bo'lsa)."""
    try:
        from lunardate import LunarDate
    except ImportError:
        return None
    frm = getattr(LunarDate, "from_solar_date", None) or LunarDate.fromSolarDate
    l = frm(day.year, day.month, day.day)
    ruby_ = [("农", "nóng"), ("历", "lì")] + ([("闰", "rùn")] if l.isLeapMonth else []) \
        + LUNAR_MONTH[l.month] + [("月", "yuè")] + lunar_day(l.day)
    to = lambda ld: (getattr(ld, "to_solar_date", None) or ld.toSolarDate)()  # noqa: E731
    cny = to(LunarDate(day.year, 1, 1))
    if cny < day:
        cny = to(LunarDate(day.year + 1, 1, 1))
    return ruby_, (cny - day).days


# ---------- 🧥 Nima kiyamiz ----------
def clothes(r):
    """Toshkentning bugungi ob-havosiga qarab: [(ieroglif, pinyin)], o'zbekcha, so'zlar"""
    if r["max"] <= 0 or r["min"] <= -6:
        main = ([("穿", "chuān"), ("羽", "yǔ"), ("绒", "róng"), ("服", "fú")], "puxovik kiying", ("羽绒服", "yǔróngfú", "puxovik"))
    elif r["max"] <= 10:
        main = ([("穿", "chuān"), ("大", "dà"), ("衣", "yī")], "palto kiying", ("大衣", "dàyī", "palto"))
    elif r["max"] <= 18:
        main = ([("穿", "chuān"), ("外", "wài"), ("套", "tào")], "kurtka kiying", ("外套", "wàitào", "kurtka"))
    elif r["max"] <= 26:
        main = ([("穿", "chuān"), ("长", "cháng"), ("袖", "xiù")], "uzun yengli kiyim kiying", ("长袖", "chángxiù", "uzun yeng"))
    else:
        main = ([("穿", "chuān"), ("短", "duǎn"), ("袖", "xiù")], "kalta yengli kiyim kiying", ("短袖", "duǎnxiù", "kalta yeng"))
    pairs, uz, words = [("今", "jīn"), ("天", "tiān")] + main[0], main[1], [main[2]]
    py = "Jīntiān chuān " + main[2][1]
    if r["state"] == "rain":
        pairs += [("，", ""), ("带", "dài"), ("伞", "sǎn")]
        uz += ", soyabon oling"
        py += ", dài sǎn"
        words.append(("带伞", "dài sǎn", "soyabon olmoq"))
    elif r["state"] == "snow":
        pairs += [("，", ""), ("小", "xiǎo"), ("心", "xīn"), ("路", "lù"), ("滑", "huá")]
        uz += ", yo'l sirpanchiq — ehtiyot bo'ling"
        py += ", xiǎoxīn lù huá"
        words.append(("小心路滑", "xiǎoxīn lù huá", "yo'l sirpanchiq, ehtiyot bo'ling"))
    elif r["max"] >= 33:
        pairs += [("，", ""), ("多", "duō"), ("喝", "hē"), ("水", "shuǐ")]
        uz += ", ko'p suv iching"
        py += ", duō hē shuǐ"
        words.append(("多喝水", "duō hē shuǐ", "ko'p suv ichmoq"))
    return pairs + [("！", "")], "Bugun " + uz + "!", words, py + "!"


# ---------- 🀄 Kun iborasi: ob-havoga mos chengyu ----------
IDIOMS = {
    "sun":   ("风和日丽", ["fēng", "hé", "rì", "lì"], "Shamol mayin, quyosh charaqlagan — ajoyib kun"),
    "cloud": ("云淡风轻", ["yún", "dàn", "fēng", "qīng"], "Bulutlar siyrak, shamol yengil — osuda kun"),
    "fog":   ("云雾缭绕", ["yún", "wù", "liáo", "rào"], "Tuman va bulutlar o'ralib turibdi"),
    "rain":  ("雨过天晴", ["yǔ", "guò", "tiān", "qíng"], "Yomg'irdan keyin havo ochiladi — qiyinchilikdan keyin yaxshi kunlar keladi"),
    "snow":  ("瑞雪兆丰年", ["ruì", "xuě", "zhào", "fēng", "nián"], "O'z vaqtida yoqqan qor — mo'l hosildan darak"),
    "hot":   ("烈日炎炎", ["liè", "rì", "yán", "yán"], "Jazirama quyosh kuydirmoqda"),
    "cold":  ("天寒地冻", ["tiān", "hán", "dì", "dòng"], "Osmon sovuq, yer muzlagan — qahraton qish"),
}


def idiom(r):
    return IDIOMS.get(r["state"], IDIOMS["cloud"])


# ---------- 😷 Havo sifati (Xitoy shkalasi bo'yicha nom) ----------
def aqi_label(v):
    for lim, zh, syl, uz in ((50, "优", ["yōu"], "a'lo"), (100, "良", ["liáng"], "yaxshi"),
                             (150, "轻度污染", ["qīng", "dù", "wū", "rǎn"], "biroz ifloslangan"),
                             (200, "中度污染", ["zhōng", "dù", "wū", "rǎn"], "ifloslangan"),
                             (300, "重度污染", ["zhòng", "dù", "wū", "rǎn"], "kuchli ifloslangan")):
        if v <= lim:
            return zh, syl, uz
    return "严重污染", ["yán", "zhòng", "wū", "rǎn"], "juda xavfli"


def aqi_color(v):
    return next(c for lim, c in ((50, (46, 160, 67)), (100, (196, 150, 0)), (150, (230, 120, 20)),
                                 (200, (215, 38, 30)), (300, (150, 40, 120)), (10 ** 9, (110, 20, 40))) if v <= lim)


def fetch_json(url):
    req = urllib.request.Request(url, headers={"User-Agent": "xiaogou-hsk-channel/1.0"})
    return json.loads(urllib.request.urlopen(req, timeout=30).read())


def fetch_extra(day):
    """Toshkent havo sifati va yuan kursi. Biri ishlamasa — o'sha qism shunchaki chiqmaydi."""
    extra = {}
    c = CITIES[0]
    try:
        d = fetch_json(f"https://air-quality-api.open-meteo.com/v1/air-quality?latitude={c[3]}&longitude={c[4]}"
                       "&current=us_aqi&timezone=Asia%2FTashkent")
        v = (d.get("current") or {}).get("us_aqi")
        if v is not None:
            extra["aqi"] = int(round(v))
    except Exception as e:  # noqa
        print(f"::warning::havo sifati: {e}")
    try:
        d = fetch_json(f"https://cbu.uz/uz/arkhiv-kursov-valyut/json/CNY/{day.isoformat()}/")
        row = d[0] if isinstance(d, list) and d else {}
        if row.get("Rate"):
            extra["cny"] = float(row["Rate"])
            extra["cny_diff"] = float(row.get("Diff") or 0)
    except Exception as e:  # noqa
        print(f"::warning::yuan kursi: {e}")
    return extra


def som(v):
    return f"{v:,.0f}".replace(",", " ")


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


def card(rows, day, out, extra=None):
    """rows: har shahar uchun [bugun, ertaga]. Pinyin har bir ieroglif ustida."""
    from PIL import Image, ImageDraw
    extra = extra or {}
    lunar = lunar_info(day)
    W, ROW = 1080, 96
    H = 2400   # vaqtincha; oxirida kesiladi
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
    # Doggy (Toshkent bugungi holati)
    dog = Image.open(doggy_image(rows[0][0]["state"])).convert("RGB").resize((170, 170), Image.LANCZOS)
    img.paste(dog, (W - 215, 196))
    # Sana: 12月14日 星期一
    date = num_ruby(day.month) + [("月", "yuè")] + num_ruby(day.day) + [("日", "rì")] + [(" ", " ")] \
        + [("星", "xīng"), ("期", "qī"), WEEK[day.weekday()]]
    ruby(d, 50, 210, date, 44, 22)
    d.text((52, 300), f"{day.day}-{UZ_MONTH[day.month - 1]}", font=font("py", 24), fill=SOFT)
    y = 372

    # ── Uchta plitka: 🏮 oy kalendari · 😷 havo sifati · 💴 kurs ──
    tiles = []
    if lunar:
        lr, left = lunar
        tiles.append(("Oy kalendari", [(lr, INK), ([("春", "chūn"), ("节", "jié"), ("还", "hái"), ("有", "yǒu")]
                                                  + num_ruby(left) + [("天", "tiān")], RED)],
                      f"Bahor bayramigacha {left} kun", None))
    if "aqi" in extra:
        zh, syl, uz = aqi_label(extra["aqi"])
        tiles.append(("Havo sifati · Toshkent", [([("空", "kōng"), ("气", "qì"), ("质", "zhì"), ("量", "liàng")], INK),
                                                 (list(zip(zh, syl)), aqi_color(extra["aqi"]))],
                      f"{uz} · AQI {extra['aqi']}", aqi_color(extra["aqi"])))
    if "cny" in extra:
        tiles.append(("Yuan kursi", [([("一", "yī"), ("人", "rén"), ("民", "mín"), ("币", "bì"), ("=", "")], INK),
                                     (None, som(extra["cny"]))],
                      f"1 yuan = {som(extra['cny'])} so'm", None))
    if tiles:
        n, gap = len(tiles), 18
        tw = (W - 80 - gap * (n - 1)) / n
        for i, (head, lines_, foot, accent) in enumerate(tiles):
            x0 = 40 + i * (tw + gap)
            d.rounded_rectangle([x0, y, x0 + tw, y + 225], radius=22, fill=(248, 246, 245))
            d.rounded_rectangle([x0, y, x0 + 8, y + 225], radius=4, fill=accent or RED)
            d.text((x0 + 26, y + 16), head, font=font("py", 20), fill=SOFT)
            yy = y + 48
            for content, color in lines_:
                if content is None:       # katta raqam + 苏姆 (so'm)
                    fb = font("py", 40)
                    d.text((x0 + 24, yy + 6), color, font=fb, fill=INK)
                    ruby(d, x0 + 30 + d.textlength(color, font=fb), yy - 6, [("苏", "sū"), ("姆", "mǔ")], 27, 15, gap=2)
                    yy += 60
                    continue
                size = 27 if len(content) <= 7 else 22
                ruby(d, x0 + 22, yy, content, size, 15, fill=color, gap=2)
                yy += size + 44
            d.text((x0 + 26, y + 192), foot, font=font("py", 19), fill=SOFT)
        y += 250

    # ── 🧥 Nima kiyamiz ──
    cl, cl_uz, _, _ = clothes(rows[0][0])
    fcl = font("py", 24)
    cw_ = ruby(d, 0, 0, cl, 36, 18, measure=True)
    side = 70 + cw_ + 40 + d.textlength(cl_uz, font=fcl) <= W - 70   # tarjima o'ngga sig'adimi
    bh = 135 if side else 165
    d.rounded_rectangle([40, y, W - 40, y + bh], radius=24, fill=(253, 238, 236))
    d.text((70, y + 14), "Bugun nima kiyamiz?", font=font("py", 20), fill=SOFT)
    ruby(d, 70, y + 40, cl, 36, 18, fill=RED)
    if side:
        d.text((W - 70 - d.textlength(cl_uz, font=fcl), y + 75), cl_uz, font=fcl, fill=INK)
    else:
        d.text((72, y + 118), cl_uz, font=fcl, fill=INK)
    y += bh + 15
    # ── 🀄 Kun iborasi ──
    iz, isyl, iuz = idiom(rows[0][0])
    d.rounded_rectangle([40, y, W - 40, y + 135], radius=24, fill=(248, 246, 245))
    d.text((70, y + 14), "Kun iborasi", font=font("py", 20), fill=SOFT)
    iw = ruby(d, 70, y + 40, list(zip(iz, isyl)), 36, 18, fill=INK)
    fz = font("py", 22)
    words_, line_, lines_ = iuz.split(), "", []
    maxw = W - 110 - (70 + iw + 30)
    for wd in words_:   # o'ngdagi tarjimani 2 qatorga sig'diramiz
        t_ = (line_ + " " + wd).strip()
        if d.textlength(t_, font=fz) > maxw and line_:
            lines_.append(line_); line_ = wd
        else:
            line_ = t_
    lines_.append(line_)
    for k, ln in enumerate(lines_[:2]):
        d.text((W - 70 - d.textlength(ln, font=fz), y + 58 + k * 30 - (15 if len(lines_) > 1 else 0)), ln, font=fz, fill=INK)
    y += 160
    # ── Bugun: shaharlar ikki ustunda ──
    w = ruby(d, 50, y, [("今", "jīn"), ("天", "tiān"), ("各", "gè"), ("地", "dì"), ("天", "tiān"), ("气", "qì")], 36, 18, fill=RED)
    d.text((50 + w + 16, y + 30), "Bugun viloyatlarda · eng yuqori / eng past", font=font("py", 22), fill=SOFT)
    top = y + 98
    d.line([40, top - 12, W - 40, top - 12], fill=RED, width=3)
    half = (len(rows) + 1) // 2
    cw = (W - 80 - 20) / 2
    fpy, fl = font("py", 30), font("py", 24)
    for i, (c, days) in enumerate(zip(CITIES, rows)):
        col, row = divmod(i, half)
        x0 = 40 + col * (cw + 20)
        y = top + row * ROW
        if row % 2:
            d.rounded_rectangle([x0, y - 6, x0 + cw, y + ROW - 10], radius=14, fill=(250, 246, 245))
        ruby(d, x0 + 10, y, list(zip(c[0], c[1])), 30, 15, gap=2)
        d.text((x0 + 12, y + 64), c[2], font=font("py", 17), fill=SOFT)
        r = days[0]
        ruby(d, x0 + 215, y, list(zip(r["zh"], r["syl"])), 30, 15, fill=RED, gap=2)
        hi, lo = f"{r['max']}°", f" / {r['min']}°"
        wl = d.textlength(lo, font=fl)
        d.text((x0 + cw - 12 - wl, y + 30), lo, font=fl, fill=SOFT)
        d.text((x0 + cw - 12 - wl - d.textlength(hi, font=fpy), y + 24), hi, font=fpy, fill=INK)
    d.line([40 + cw + 10, top - 4, 40 + cw + 10, top + half * ROW - 14], fill=(236, 230, 229), width=2)
    rows = rows[:half]   # balandlik hisobi uchun
    H = top + ROW * len(rows) + 60
    img = img.crop((0, 0, W, H))
    d = ImageDraw.Draw(img)
    d.text(((W - d.textlength(SOURCE, font=font("py", 22))) / 2, H - 42), SOURCE, font=font("py", 22), fill=SOFT)
    img.save(out, "JPEG", quality=90)
    return out


def caption(rows, day, extra=None):
    extra = extra or {}
    c, (t, m) = CITIES[0], rows[0]
    cl, cl_uz, cl_words, cl_py = clothes(t)
    lines = [f"🌤 <b>乌兹别克斯坦天气 | O'zbekiston ob-havosi</b> — {day.day}-{UZ_MONTH[day.month - 1]}", "",
             "💬 " + f"今天{c[0]}{t['zh']}，明天{m['zh']}。",
             f"<i>Jīntiān {pyjoin(c[1])} {' '.join(t['syl'])}, míngtiān {' '.join(m['syl'])}.</i>",
             f"🇺🇿 Bugun Toshkentda {t['uz']}, ertaga {m['uz']}.", "",
             "🧥 " + "".join(z for z, _ in cl), f"<i>{cl_py}</i>", f"🇺🇿 {cl_uz}"]
    iz, isyl, iuz = idiom(t)
    lines += ["", f"🀄 <b>{iz}</b> <i>{' '.join(isyl)}</i>", f"🇺🇿 {iuz}"]
    if "aqi" in extra:
        zh, syl, uz = aqi_label(extra["aqi"])
        lines += ["", f"😷 空气质量：{zh} <i>kōngqì zhìliàng: {' '.join(syl)}</i> — Toshkent havosi {uz} (AQI {extra['aqi']})"]
    if "cny" in extra:
        lines += [f"💴 1 人民币 = {som(extra['cny'])} 苏姆 <i>rénmínbì · sūmǔ</i> — yuan kursi (Markaziy bank)"]
    lunar = lunar_info(day)
    if lunar:
        lines += ["🏮 " + "".join(z for z, _ in lunar[0]) + f" · 春节还有{lunar[1]}天 — Bahor bayramigacha {lunar[1]} kun"]
    lines += ["", "📚 <b>So'zlar:</b>", "▫️ <b>天气</b> <i>tiānqì</i> — ob-havo"]
    seen = []
    for r in [x for pair in rows for x in pair]:
        if r["zh"] not in seen:
            seen.append(r["zh"])
            lines.append(f"▫️ <b>{r['zh']}</b> <i>{' '.join(r['syl'])}</i> — {r['uz']}")
    lines += [f"▫️ <b>{z}</b> <i>{p}</i> — {u}" for z, p, u in cl_words]
    lines += ["", "#ObHavo", f"🌐 {SOURCE}"]
    return "\n".join(lines)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--sample", action="store_true", help="internetsiz, o'ylab topilgan sonlar bilan")
    ap.add_argument("--out", default=os.path.join(ROOT, ".cache", "weather.jpg"))
    ap.add_argument("--admin", action="store_true", help="kanalga emas, faqat adminga (sinov)")
    ap.add_argument("--no-send", action="store_true")
    a = ap.parse_args()
    day = datetime.now(TZ).date()
    if not (a.sample or a.no_send or a.admin):
        try:   # ⏸ bot orqali to'xtatilgan bo'lsa (worker/bot.js → data/bot_state.json)
            paused = json.load(open(os.path.join(ROOT, "data", "bot_state.json"), encoding="utf-8")).get("weather_paused")
        except (OSError, ValueError):
            paused = False
        if paused:
            print("⏸ Ob-havo admin tomonidan to'xtatilgan (/obhavo_davom bilan yoqiladi) — bugun chiqmaydi.")
            return
    if a.sample:   # o'ylab topilgan sonlar — faqat ko'rinishni tekshirish uchun
        import random
        rnd = random.Random(7)
        codes = [0, 0, 1, 2, 3, 2, 61, 71, 45]
        raw = [[{"code": rnd.choice(codes), "max": rnd.randint(2, 12), "min": rnd.randint(-6, 1)} for _ in (0, 1)] for _ in CITIES]
        raw[0][0] = {"code": 3, "max": 4, "min": -3}
        extra = {"aqi": 132, "cny": 1755.95, "cny_diff": -5.34}
    else:
        raw = fetch()
        extra = fetch_extra(day)
    rows = [[describe(w) for w in pair] for pair in raw]
    os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    card(rows, day, a.out, extra)
    text = caption(rows, day, extra)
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
