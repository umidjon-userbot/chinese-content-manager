#!/usr/bin/env python3
"""Rejalashtirilgan postlarni Telegram kanalga yuboradi (GitHub Actions uchun).

Foydalanish:
  python3 scripts/publish.py --result-out /tmp/result.json      # oddiy ishga tushirish
  python3 scripts/publish.py --dry-run --result-out /tmp/r.json # sinov: hech narsa yuborilmaydi
  python3 scripts/publish.py --apply-result /tmp/result.json    # natijani yangi checkout'ga qayta yozish

Muhit o'zgaruvchilari (GitHub Secrets): TELEGRAM_BOT_TOKEN, TELEGRAM_CHANNEL_ID
Faqat Python standart kutubxonasi ishlatiladi.
"""
import argparse
import html
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone

TZ = timezone(timedelta(hours=5))  # Asia/Tashkent (yozgi vaqt yo'q)
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
POSTS_F = os.path.join(DATA, "posts.json")
PUB_F = os.path.join(DATA, "published.json")
STATUS_F = os.path.join(DATA, "status.json")
CONFIG_F = os.path.join(DATA, "config.json")
SERIES_DIR = os.path.join(DATA, "series")   # 💬 kunlik dialog, 🤔 "Farqi nima?" va boshqa seriyalar

WINDOW = timedelta(hours=12)   # shu muddatdan eski postlar avtomatik yuborilmaydi
MAX_PER_RUN = 2
SENDABLE = {"Approved", "Scheduled"}
TG_LIMIT = 4096
CAPTION_LIMIT = 1024

# js/formatter.js dagi TYPES bilan bir xil bo'lishi shart
TYPES = {
    "vocabulary":   {"emoji": "📚", "zh": "今日词汇", "uz": "Kun so'zi"},
    "grammar":      {"emoji": "📐", "zh": "语法",     "uz": "Grammatika"},
    "chengyu":      {"emoji": "🐉", "zh": "成语故事", "uz": "Chengyu hikoyasi"},
    "culture":      {"emoji": "🏮", "zh": "中国文化", "uz": "Xitoy madaniyati"},
    "characters":   {"emoji": "✍️", "zh": "汉字",     "uz": "Ieroglif sirlari"},
    "conversation": {"emoji": "💬", "zh": "日常对话", "uz": "Kundalik suhbat"},
    "slang":        {"emoji": "😎", "zh": "流行语",   "uz": "Xitoycha slang"},
    "facts":        {"emoji": "💡", "zh": "趣味知识", "uz": "Qiziqarli faktlar"},
    "hsk":          {"emoji": "🎯", "zh": "HSK词汇",  "uz": "HSK so'zlari"},
    "internet":     {"emoji": "🌐", "zh": "网络用语", "uz": "Internet tili"},
    "dialog":       {"emoji": "💬", "zh": "每日对话", "uz": "Kunlik dialog"},
    "farq":         {"emoji": "🤔", "zh": "有什么区别", "uz": "Farqi nima?"},
    "xato":         {"emoji": "❌", "zh": "常见错误", "uz": "O'zbeklar ko'p qiladigan xato"},
    "bushou":       {"emoji": "🔤", "zh": "部首",     "uz": "Ieroglif kaliti"},
    "ohang":        {"emoji": "🎧", "zh": "声调练习", "uz": "Ohang mashqi"},
    "liangci":      {"emoji": "📏", "zh": "量词",     "uz": "O'lchov so'zlari"},
    "yizi":         {"emoji": "🀄", "zh": "一字多词", "uz": "Bir ieroglif, ko'p so'z"},
    "mnemonika":    {"emoji": "🧠", "zh": "汉字故事", "uz": "Ieroglif hikoyasi"},
    "fanyi":        {"emoji": "↔️", "zh": "反义词·近义词", "uz": "Antonim va sinonim"},
    "komiks":       {"emoji": "🐶", "zh": "狗狗漫画", "uz": "Doggy komiksi"},
    "toc":          {"emoji": "📚", "zh": "目录",     "uz": "Kanal mundarijasi"},
    "tarix":        {"emoji": "📜", "zh": "历史",     "uz": "Tarix"},
    "kino":         {"emoji": "🎬", "zh": "电影台词", "uz": "Kinodan bir ibora"},
    "vaziyat":      {"emoji": "🗣", "zh": "情景汉语", "uz": "Vaziyatli iboralar"},
}
# Seriya turlari (data/series/*.json) — o'z formatlash funksiyasi bor
SERIES_TYPES = {"dialog", "farq", "xato", "bushou", "ohang", "liangci", "yizi", "mnemonika", "fanyi", "komiks", "toc", "tarix", "kino", "vaziyat"}
# 📜 Tarix: ishonchlilik belgisi (manbalar — "sources", "note_admin" — kanalga chiqmaydi, faqat admin uchun)
TARIX_STATUS = {
    "tasdiqlangan": ("✅", "Tasdiqlangan", "tarixiy manbalar va olimlar bir xil gapiradi"),
    "munozarali":   ("⚖️", "Munozarali", "olimlar orasida bahs bor"),
    "taxmin":       ("🤔", "Taxmin", "ehtimoli bor, lekin aniq dalil yo'q"),
    "afsona":       ("❌", "Afsona", "keng tarqalgan, lekin noto'g'ri"),
}

_TOKEN = ""


def log(msg):
    print(redact(str(msg)), flush=True)


def redact(text):
    text = str(text)
    if _TOKEN:
        text = text.replace(_TOKEN, "***")
    return re.sub(r"bot\d+:[A-Za-z0-9_-]+", "bot***", text)


def now():
    return datetime.now(TZ).replace(microsecond=0)


def iso(dt):
    return dt.astimezone(TZ).isoformat()


def parse_dt(value):
    if not value:
        return None
    try:
        dt = datetime.fromisoformat(str(value).strip().replace("Z", "+00:00"))
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=TZ)
    return dt


def load_json(path, default):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return default
    except json.JSONDecodeError as e:
        log(f"::error::{os.path.basename(path)} JSON xato: {e}")
        raise


def save_json(path, data):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
        f.write("\n")
    os.replace(tmp, path)


# ---------- Formatlash (js/formatter.js formatPost bilan bir xil) ----------

def esc(s):
    return html.escape("" if s is None else str(s), quote=False)


def hashtag(s):
    return re.sub(r"[^\w]", "", "" if s is None else str(s))


_CONFIG = None


def config():
    global _CONFIG
    if _CONFIG is None:
        _CONFIG = load_json(CONFIG_F, {}) or {}
    return _CONFIG


def footer_line():
    url = str(config().get("channel_link") or "").strip()
    if not url:
        return ""
    text = str(config().get("footer_text") or "").strip() or url
    href = url.replace("&", "&amp;").replace('"', "&quot;")
    return f'👉 <a href="{href}">{esc(text)}</a>'


def format_post(p):
    body = format_body(p)
    foot = footer_line()
    return f"{body}\n\n{foot}" if foot else body


def format_dialog(p):
    """💬 Kunlik dialog: har bir gap — xitoycha, pinyin, o'zbekcha."""
    lv, les = p.get("hsk_level"), p.get("lesson")
    lines = [f"💬 <b>每日对话 | Kunlik dialog</b>",
             f"📗 HSK {lv} · {les}-dars · {p.get('text_number')}/{p.get('text_count')}-matn — 《{esc(p.get('lesson_title'))}》", ""]
    if p.get("context_zh"):
        lines.append(f"📍 {esc(p['context_zh'])}")
    if p.get("context_uz"):
        lines.append(f"<i>{esc(p['context_uz'])}</i>")
    seen, cast = set(), []
    for x in p.get("lines") or []:
        if x["speaker"] not in seen:
            seen.add(x["speaker"]); cast.append(f"{esc(x['speaker'])} ({esc(x.get('speaker_uz') or '')})")
    if cast:
        lines += ["", "👥 " + ", ".join(cast)]
    for x in p.get("lines") or []:
        lines += ["", f"<b>{esc(x['speaker'])}:</b> {esc(x['zh'])}", f"<i>{esc(x.get('pinyin') or '')}</i>", f"🇺🇿 {esc(x.get('uz') or '')}"]
    lines += ["", "🔊 Ovozli dialog — pastda", "", " ".join("#" + hashtag(t) for t in (p.get("tags") or []))]
    return "\n".join(lines)


def format_farq(p):
    """🤔 Farqi nima? — adashtiriladigan so'zlar."""
    ws = p.get("words") or []
    nums = ["1️⃣", "2️⃣", "3️⃣", "4️⃣"]
    lines = ["🤔 <b>有什么区别？ | Farqi nima?</b>", "",
             "<b>" + " · ".join(esc(w["hanzi"]) for w in ws) + "</b>"]
    if p.get("intro"):
        lines.append(esc(p["intro"]))
    for i, w in enumerate(ws):
        lines += ["", f"{nums[i] if i < len(nums) else '▫️'} <b>{esc(w['hanzi'])}</b> <i>{esc(w.get('pinyin') or '')}</i> — {esc(w.get('uz') or '')}"]
        if w.get("use"):
            lines.append(f"📌 {esc(w['use'])}")
        for x in w.get("ex") or []:
            lines.append(f"✏️ {esc(x['zh'])}")
            if x.get("pinyin"):
                lines.append(f"<i>{esc(x['pinyin'])}</i>")
            if x.get("uz"):
                lines.append(f"🇺🇿 {esc(x['uz'])}")
    m = p.get("mistake") or {}
    if m:
        lines += ["", "⚠️ <b>Ko'p uchraydigan xato</b>", f"❌ {esc(m.get('wrong'))}", f"✅ {esc(m.get('right'))}"]
        if m.get("why"):
            lines.append(f"💬 {esc(m['why'])}")
    if p.get("tip"):
        lines += ["", f"💡 <b>Eslab qoling:</b> {esc(p['tip'])}"]
    if p.get("quiz"):
        lines += ["", "🧠 Pastdagi testda o'zingizni sinang!"]
    lines += ["", " ".join("#" + hashtag(t) for t in (p.get("tags") or []))]
    return "\n".join(lines)


# ---------- Yangi seriyalar (❌ xato, 🔤 kalit, 🎧 ohang, 📏 o'lchov, 🀄 bir ieroglif, 🧠 hikoya, ↔️ juftlik, 🐶 komiks) ----------

def _head(p):
    t = TYPES[p["type"]]
    return f"{t['emoji']} <b>{esc(t['zh'])} | {esc(t['uz'])}</b>"


def _word(w, lead="▫️"):
    """▫️ 汉字 pinyin — o'zbekcha"""
    s = f"{lead} <b>{esc(w.get('hanzi') or w.get('zh') or '')}</b> <i>{esc(w.get('pinyin') or '')}</i>"
    return s + (f" — {esc(w['uz'])}" if w.get("uz") else "")


def _sentence(x, lead="✏️"):
    out = [f"{lead} {esc(x.get('zh') or '')}"]
    if x.get("pinyin"):
        out.append(f"<i>{esc(x['pinyin'])}</i>")
    if x.get("uz"):
        out.append(f"🇺🇿 {esc(x['uz'])}")
    return out


def _tail(p):
    lines = []
    if p.get("tip"):
        lines += ["", f"💡 <b>Eslab qoling:</b> {esc(p['tip'])}"]
    if p.get("quiz"):
        lines += ["", "🧠 Pastdagi testda o'zingizni sinang!"]
    tags = " ".join("#" + hashtag(t) for t in (p.get("tags") or []))
    return lines + (["", tags] if tags else [])


def format_xato(p):
    w, r = p.get("wrong") or {}, p.get("right") or {}
    lines = [_head(p), ""]
    if p.get("title"):
        lines += [f"<b>{esc(p['title'])}</b>", ""]
    lines += [f"❌ {esc(w.get('zh'))}", f"<i>{esc(w.get('pinyin') or '')}</i>", "",
              f"✅ {esc(r.get('zh'))}", f"<i>{esc(r.get('pinyin') or '')}</i>"]
    if r.get("uz"):
        lines.append(f"🇺🇿 {esc(r['uz'])}")
    if p.get("why"):
        lines += ["", f"📌 <b>Nega?</b> {esc(p['why'])}"]
    if p.get("more"):
        lines += ["", "✏️ <b>Yana misollar:</b>"]
        for x in p["more"]:
            lines += _sentence(x, "▫️")
    return "\n".join(lines + _tail(p))


def format_bushou(p):
    lines = [_head(p), "", f"<b>{esc(p.get('radical'))}</b>  {esc(p.get('name_zh') or '')} <i>{esc(p.get('pinyin') or '')}</i>"]
    if p.get("from"):
        lines.append(f"🌱 Kelib chiqishi: {esc(p['from'])}")
    if p.get("meaning"):
        lines.append(f"📖 Ma'nosi: {esc(p['meaning'])}")
    if p.get("note"):
        lines += ["", esc(p["note"])]
    if p.get("words"):
        lines += ["", "🔎 <b>Shu kalitli ierogliflar:</b>"] + [_word(w) for w in p["words"]]
    return "\n".join(lines + _tail(p))


def format_mnemonika(p):
    lines = [_head(p), "", f"<b>{esc(p.get('char'))}</b> <i>{esc(p.get('pinyin') or '')}</i> — {esc(p.get('uz') or '')}", ""]
    parts = p.get("parts") or []
    if parts:
        lines.append("🧩 " + " + ".join(f"{esc(x['part'])} ({esc(x.get('uz') or '')})" for x in parts)
                     + f" = <b>{esc(p.get('char'))}</b>")
    if p.get("story"):
        lines += ["", f"📖 {esc(p['story'])}"]
    if p.get("words"):
        lines += ["", "✏️ <b>So'zlarda:</b>"] + [_word(w) for w in p["words"]]
    return "\n".join(lines + _tail(p))


def format_yizi(p):
    lines = [_head(p), "", f"<b>{esc(p.get('char'))}</b> <i>{esc(p.get('pinyin') or '')}</i> — {esc(p.get('uz') or '')}"]
    if p.get("note"):
        lines.append(esc(p["note"]))
    if p.get("words"):
        lines += ["", f"🌳 <b>{esc(p.get('char'))} + ? =</b>"] + [_word(w) for w in p["words"]]
    for x in p.get("ex") or []:
        lines += [""] + _sentence(x)
    return "\n".join(lines + _tail(p))


def format_ohang(p):
    lines = [_head(p), ""]
    if p.get("title"):
        lines += [f"<b>{esc(p['title'])}</b>"]
    if p.get("intro"):
        lines.append(esc(p["intro"]))
    for x in p.get("pairs") or []:
        a, b = x.get("a") or {}, x.get("b") or {}
        lines += ["", _word(a, "🔹"), _word(b, "🔸")]
    lines += ["", "🔊 Pastdagi audioda juftliklar o'qiladi. Eng oxirida bitta so'z yana aytiladi — qaysi biri ekanini testda toping!"]
    return "\n".join(lines + _tail(p))


def format_liangci(p):
    lines = [_head(p), "", f"<b>{esc(p.get('mw'))}</b> <i>{esc(p.get('pinyin') or '')}</i> — {esc(p.get('uz') or '')}"]
    if p.get("use"):
        lines.append(f"📌 {esc(p['use'])}")
    if p.get("nouns"):
        lines += ["", f"📦 <b>{esc(p.get('mw'))} bilan sanaladi:</b>"] + [_word(w) for w in p["nouns"]]
    for x in p.get("ex") or []:
        lines += [""] + _sentence(x)
    m = p.get("mistake") or {}
    if m:
        lines += ["", "⚠️ <b>Ko'p uchraydigan xato</b>", f"❌ {esc(m.get('wrong'))}", f"✅ {esc(m.get('right'))}"]
        if m.get("why"):
            lines.append(f"💬 {esc(m['why'])}")
    return "\n".join(lines + _tail(p))


def format_fanyi(p):
    lines = [_head(p)]
    if p.get("title"):
        lines += ["", f"<b>{esc(p['title'])}</b>"]
    for x in p.get("pairs") or []:
        a, b = x.get("a") or {}, x.get("b") or {}
        sign = "⇄ <b>antonim</b>" if x.get("kind") == "ant" else "≈ <b>sinonim</b>"
        lines += ["", f"{esc(a.get('hanzi'))} {sign} {esc(b.get('hanzi'))}", _word(a), _word(b)]
        if x.get("note"):
            lines.append(f"📌 {esc(x['note'])}")
    for x in p.get("ex") or []:
        lines += [""] + _sentence(x)
    return "\n".join(lines + _tail(p))


def format_komiks(p):
    lines = [_head(p), "", f"<b>《{esc(p.get('title_zh'))}》</b> <i>{esc(p.get('title_pinyin') or '')}</i>"]
    if p.get("title_uz"):
        lines.append(f"🇺🇿 {esc(p['title_uz'])}")
    for i, x in enumerate(p.get("panels") or [], 1):
        lines += ["", f"{i}️⃣ {esc(x.get('zh'))}"]
        if x.get("uz"):
            lines.append(f"🇺🇿 {esc(x['uz'])}")
    if p.get("vocab"):
        lines += ["", "📚 <b>Lug'at:</b>"] + [_word(w) for w in p["vocab"]]
    return "\n".join(lines + _tail(p))


def format_toc(p):
    lines = [_head(p), ""]
    if p.get("intro"):
        lines += [esc(p["intro"]), ""]
    for x in p.get("items") or []:
        lines.append(f"{x.get('emoji', '▫️')} <b>{esc(x.get('title'))}</b> — #{hashtag(x.get('tag'))}")
        if x.get("when"):
            lines.append(f"<i>{esc(x['when'])}</i>")
    if p.get("outro"):
        lines += ["", esc(p["outro"])]
    return "\n".join(lines)


def format_tarix(p):
    """📜 Tarix — manbalar (sources) va note_admin ATAYIN chiqarilmaydi."""
    lines = [_head(p), "", f"<b>{esc(p.get('title'))}</b>"]
    if p.get("zh"):
        lines.append(f"{esc(p['zh'])} <i>{esc(p.get('zh_pinyin') or '')}</i>")
    if p.get("text"):
        lines += ["", esc(p["text"])]
    if p.get("words"):
        lines += ["", "🔑 <b>So'zlar:</b>"] + [_word(w) for w in p["words"]]
    lk = p.get("link") or {}
    if lk.get("url"):
        lines += ["", f"🏛 <a href=\"{esc(lk['url'])}\">{esc(lk.get('text') or lk['url'])}</a>"]
    em, name, expl = TARIX_STATUS.get(p.get("trust"), TARIX_STATUS["taxmin"])
    lines += ["", f"{em} <b>{name}</b> — {esc(p.get('trust_note') or expl)}"]
    return "\n".join(lines + _tail(p))


def format_kino(p):
    """🎬 Kinodan bir ibora: film, ibora, pinyin, tarjima, so'zlar, qachon ishlatiladi, misol."""
    kind = {"serial": "serial", "multfilm": "multfilm"}.get(p.get("kind"), "film")
    lines = [_head(p), "",
             f"🎞 <b>《{esc(p.get('film_zh'))}》</b> <i>{esc(p.get('film_pinyin') or '')}</i>",
             f"{esc(p.get('film_uz') or '')} ({kind}, {esc(p.get('year') or '')})", "",
             f"💬 <b>{esc(p.get('line'))}</b>", f"<i>{esc(p.get('pinyin') or '')}</i>", f"🇺🇿 {esc(p.get('uz') or '')}"]
    if p.get("words"):
        lines += ["", "🔑 <b>So'zlar:</b>"] + [_word(w) for w in p["words"]]
    if p.get("usage"):
        lines += ["", f"📌 <b>Qachon ishlatiladi:</b> {esc(p['usage'])}"]
    for x in p.get("ex") or []:
        lines += [""] + _sentence(x)
    lk = p.get("link") or {}
    if lk.get("url"):
        lines += ["", f"▶️ <a href=\"{esc(lk['url'])}\">{esc(lk.get('text') or 'Sahnani topish')}</a>"]
    return "\n".join(lines + _tail(p))


def format_vaziyat(p):
    """🗣 Vaziyatli iboralar: joy, 5 ta tayyor ibora, qisqa dialog, madaniy maslahat."""
    lines = [_head(p), "", f"{esc(p.get('emoji') or '📍')} <b>{esc(p.get('title_uz'))}</b> · {esc(p.get('place_zh') or '')} <i>{esc(p.get('place_pinyin') or '')}</i>",
             "", "🔑 <b>Tayyor iboralar:</b>"]
    for x in p.get("phrases") or []:
        lines += [f"▫️ <b>{esc(x.get('zh'))}</b>", f"<i>{esc(x.get('pinyin') or '')}</i> — {esc(x.get('uz') or '')}"]
    if p.get("dialog"):
        lines += ["", "💬 <b>Qisqa dialog:</b>"]
        for x in p["dialog"]:
            lines += [f"<b>{esc(x.get('who') or '')}:</b> {esc(x.get('zh'))}", f"<i>{esc(x.get('pinyin') or '')}</i>", f"🇺🇿 {esc(x.get('uz') or '')}"]
    return "\n".join(lines + _tail(p))


SERIES_FORMAT = {"vaziyat": format_vaziyat, "kino": format_kino, "tarix": format_tarix, "xato": format_xato, "bushou": format_bushou, "mnemonika": format_mnemonika, "yizi": format_yizi,
                 "ohang": format_ohang, "liangci": format_liangci, "fanyi": format_fanyi, "komiks": format_komiks,
                 "toc": format_toc}


def post_title(p):
    """Natija/log uchun qisqa nom."""
    return (p.get("hanzi") or (p.get("film_zh") and f"《{p['film_zh']}》") or p.get("place_zh") or p.get("lesson_title") or p.get("char") or p.get("radical") or p.get("mw")
            or p.get("title_zh") or p.get("title")
            or " · ".join(w.get("hanzi", "") for w in (p.get("words") or []))
            or TYPES.get(p.get("type"), {}).get("uz", ""))


def format_body(p):
    if p.get("type") == "dialog":
        return format_dialog(p)
    if p.get("type") == "farq":
        return format_farq(p)
    if p.get("type") in SERIES_FORMAT:
        return SERIES_FORMAT[p["type"]](p)
    override = p.get("text_override")
    if override and str(override).strip():
        return str(override).strip()
    t = TYPES.get(p.get("type")) or TYPES["vocabulary"]
    emoji = str(p.get("emoji") or "").strip() or t["emoji"]
    title = str(p.get("title_zh") or "").strip() or t["zh"]
    lines = [f"{emoji} <b>{esc(title)} | {esc(t['uz'])}</b>", ""]
    head = f"<b>{esc(p.get('hanzi') or '')}</b>"
    if p.get("pinyin"):
        head += f" — <i>{esc(p['pinyin'])}</i>"
    lines.append(head)
    if p.get("translation_uz"):
        lines.append(f"🇺🇿 {esc(p['translation_uz'])}")
    if p.get("explanation_uz"):
        lines.append("")
        lines.append(f"📖 {esc(p['explanation_uz'])}")
    examples = [x for x in (p.get("examples") or []) if x and (x.get("zh") or x.get("uz"))]
    if examples:
        lines.append("")
        lines.append("✏️ <b>Misollar:</b>")
        for i, x in enumerate(examples, 1):
            lines.append(f"{i}. {esc(x.get('zh') or '')}")
            if x.get("pinyin"):
                lines.append(f"   <i>{esc(x['pinyin'])}</i>")
            if x.get("uz"):
                lines.append(f"   {esc(x['uz'])}")
    tags = []
    for raw in list(p.get("tags") or []) + [p.get("type")]:
        h = hashtag(raw)
        if h and h not in tags:
            tags.append(h)
    if tags:
        lines.append("")
        lines.append(" ".join("#" + x for x in tags))
    return "\n".join(lines)


def tg_length(text):
    visible = html.unescape(re.sub(r"<[^>]*>", "", text))
    return len(visible.encode("utf-16-le")) // 2


# ---------- Telegram ----------

class TgError(Exception):
    def __init__(self, message, code=None, retry_after=None):
        super().__init__(message)
        self.code = code
        self.retry_after = retry_after


def _multipart(payload, files):
    """multipart/form-data tanasini yasaydi (rasm faylini to'g'ridan-to'g'ri yuklash uchun)."""
    boundary = "----ccm" + os.urandom(12).hex()
    parts = []
    for k, v in payload.items():
        parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode("utf-8"))
    for k, (name, data, ctype) in files.items():
        parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"; filename="{name}"\r\n'
                     f'Content-Type: {ctype}\r\n\r\n'.encode("utf-8") + data + b"\r\n")
    parts.append(f"--{boundary}--\r\n".encode("utf-8"))
    return b"".join(parts), f"multipart/form-data; boundary={boundary}"


def tg_call(token, method, payload, files=None):
    url = f"https://api.telegram.org/bot{token}/{method}"
    if files:
        body_bytes, ctype = _multipart(payload, files)
    else:
        body_bytes, ctype = json.dumps(payload).encode("utf-8"), "application/json"
    req = urllib.request.Request(
        url,
        data=body_bytes,
        headers={"Content-Type": ctype},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            body = json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        try:
            body = json.loads(e.read().decode("utf-8"))
        except Exception:
            raise TgError(f"HTTP {e.code}", code=e.code) from None
    except urllib.error.URLError as e:
        raise TgError(f"Tarmoq xatosi: {redact(e.reason)}") from None
    except TimeoutError:
        raise TgError("Telegram javob bermadi (timeout)") from None
    except OSError as e:  # masalan, [Errno 104] Connection reset by peer javobni o'qish paytida
        raise TgError(f"Tarmoq xatosi: {redact(str(e))}") from None
    if not body.get("ok"):
        params = body.get("parameters") or {}
        raise TgError(
            redact(body.get("description") or "Noma'lum xato"),
            code=body.get("error_code"),
            retry_after=params.get("retry_after"),
        )
    return body.get("result")


def image_url(image):
    s = str(image or "").strip()
    if not s:
        return ""
    if re.match(r"^https?://", s, re.I):
        return s
    repo = os.environ.get("GITHUB_REPOSITORY", "")
    branch = os.environ.get("GITHUB_REF_NAME", "main")
    if not repo:
        raise TgError("Rasm yo'li uchun GITHUB_REPOSITORY topilmadi")
    path = "/".join(urllib.parse.quote(part) for part in s.lstrip("/").split("/"))
    return f"https://raw.githubusercontent.com/{repo}/{branch}/{path}"


def local_image(image):
    """Rasm repoda bo'lsa, uning faylini qaytaradi (Telegram'ga to'g'ridan-to'g'ri yuklash uchun)."""
    s = str(image or "").strip()
    if not s or re.match(r"^https?://", s, re.I):
        return None
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    path = os.path.normpath(os.path.join(root, s.lstrip("/")))
    if not path.startswith(root + os.sep) or not os.path.isfile(path):
        return None
    return path


def local_anim(p):
    """🎞 Post animatsiyasi ("anim": "assets/anim/<id>.mp4" yoki .gif). Fayl bo'lmasa — None, oddiy rasm yuboriladi."""
    a = str((p or {}).get("anim") or "").strip()
    return a if re.match(r"^assets/anim/[\w-]+\.(mp4|gif)$", a) and local_image(a) else None


def send_animation(token, chat_id, path, extra):
    with open(local_image(path), "rb") as fh:
        data = fh.read()
    ctype = "video/mp4" if path.endswith(".mp4") else "image/gif"
    return send_with_retry(token, "sendAnimation", {"chat_id": chat_id, **extra},
                           files={"animation": (os.path.basename(path), data, ctype)})


def send_photo(token, chat_id, image, extra):
    """Avval rasm faylini o'zini yuklaydi. Shunda Telegram GitHub'dan rasmni yuklab ololmay
    qoladigan ("failed to get HTTP URL content") xato bo'lmaydi. Fayl topilmasa — havola orqali."""
    path = local_image(image)
    payload = {"chat_id": chat_id, **extra}
    if path:
        with open(path, "rb") as fh:
            data = fh.read()
        ctype = "image/png" if path.lower().endswith(".png") else "image/jpeg"
        return send_with_retry(token, "sendPhoto", payload, files={"photo": (os.path.basename(path), data, ctype)})
    return send_with_retry(token, "sendPhoto", {**payload, "photo": image_url(image)})


DEFAULT_BUTTONS = [{"text": "🎮 Bugungi HSK chellenj — bepul o'yin",
                    "url": "https://darsliklar.github.io/laoshi-zhuli/hsk-xotira/#dc", "on": True,
                    "types": ["hsk", "vocabulary", "dialog", "farq", "xato", "bushou", "ohang",
                              "liangci", "yizi", "mnemonika", "fanyi", "tarix", "kino", "vaziyat", "soha", "duoyin"]}]


def pick_buttons(p, cfg):
    """Post ostidagi tugmalar ro'yxati (js/formatter.js → postButtons bilan bir xil qoida).
    config.json: post_buttons — [{text, url, on, types}] (types bo'sh — hamma postlarda), button_mode: all | rotate (navbat bilan bittadan)."""
    btns = cfg.get("post_buttons")
    if not isinstance(btns, list):
        btns = DEFAULT_BUTTONS
    kind = "hsk" if p.get("type") == "vocabulary" else p.get("type")
    out = [b for b in btns if isinstance(b, dict) and str(b.get("text") or "").strip() and b.get("on") is not False
           and re.match(r"^https://\S+$", str(b.get("url") or "")) and (not b.get("types") or kind in b["types"])]
    if cfg.get("button_mode") == "rotate" and out:
        out = [out[sum(map(ord, str(p.get("id") or ""))) % len(out)]]
    return [{"text": str(b["text"]).strip()[:64], "url": b["url"]} for b in out[:8]]


def post_buttons(p):
    """🔘 Tugmalar dashboard'dagi «Post tugmalari» sahifasidan boshqariladi."""
    rows = [[b] for b in pick_buttons(p, config())]
    return json.dumps({"inline_keyboard": rows}, ensure_ascii=False) if rows else None


def send_post(token, chat_id, text, image=None, markup=None, anim=None):
    """Animatsiya bo'lsa sendAnimation, rasm bo'lsa sendPhoto (matn sig'sa caption sifatida), aks holda sendMessage.
    Oxirgi xabarni qaytaradi. Animatsiya yuborilmasa — rasmning o'zi chiqadi."""
    extra = {"reply_markup": markup} if markup else {}
    if anim and tg_length(text) <= CAPTION_LIMIT:
        try:
            return send_animation(token, chat_id, anim, {"caption": text, "parse_mode": "HTML", **extra})
        except TgError as e:
            if e.code != 400:   # tarmoq xatosida qayta yuborsak, post ikki marta chiqib qolishi mumkin
                raise
            log(f"::warning::animatsiya qabul qilinmadi ({anim}), rasm yuboriladi: {redact(str(e))[:200]}")
    if image:
        if tg_length(text) <= CAPTION_LIMIT:
            return send_photo(token, chat_id, image, {"caption": text, "parse_mode": "HTML", **extra})
        send_photo(token, chat_id, image, {})
    payload = {"chat_id": chat_id, "text": text, "parse_mode": "HTML", "disable_web_page_preview": True}
    if markup:
        payload["reply_markup"] = json.loads(markup)
    return send_with_retry(token, "sendMessage", payload)


AUDIO_TYPES = {"hsk", "vocabulary", "dialog", "farq", "tarix", "kino", "vaziyat", "xato", "bushou", "ohang", "liangci", "yizi", "mnemonika", "fanyi"}
# Dialog rollari uchun ovozlar (Edge TTS, bepul): F — ayol, M — erkak, G — qizcha, B — o'g'il bola, R — robot
VOICES = {"F": ["zh-CN-XiaoxiaoNeural", "zh-CN-XiaoyiNeural"], "M": ["zh-CN-YunxiNeural", "zh-CN-YunjianNeural"],
          "G": ["zh-CN-XiaoyiNeural"], "B": ["zh-CN-YunxiaNeural"], "R": ["zh-CN-YunyangNeural"]}
AUDIO_VOICE = "zh-CN-XiaoxiaoNeural"
AUDIO_RATE = "-20%"


def audio_text(p):
    """So'z ikki marta, keyin misollar — orasida pauza (。)."""
    if p.get("type") == "farq":
        parts = [x["zh"] for w in (p.get("words") or []) for x in (w.get("ex") or []) if x.get("zh")]
        return "。".join(s.rstrip("。！？!?.") for s in parts) + "。" if parts else ""
    if p.get("type") in SERIES_FORMAT:
        parts = series_audio_parts(p)
        return "。".join(s.rstrip("。！？!?.") for s in parts if s) + "。" if parts else ""
    hanzi = str(p.get("hanzi") or "").strip()
    if not hanzi:
        return ""
    parts = [hanzi, hanzi]
    for x in (p.get("examples") or [])[:2]:
        zh = str((x or {}).get("zh") or "").strip()
        if zh:
            parts.append(zh)
    return "。".join(s.rstrip("。！？!?.") for s in parts) + "。"


def series_audio_parts(p):
    """Yangi seriyalar uchun o'qiladigan xitoycha qismlar."""
    t = p.get("type")
    ws = lambda k: [w.get("hanzi") or w.get("zh") for w in (p.get(k) or [])]  # noqa: E731
    exs = lambda k: [x.get("zh") for x in (p.get(k) or [])]  # noqa: E731
    if t == "xato":
        return [(p.get("right") or {}).get("zh")] + exs("more")
    if t in ("bushou", "tarix"):
        return ws("words")
    if t == "kino":
        return [p.get("line"), p.get("line")] + exs("ex")
    if t == "vaziyat":
        return exs("phrases") + exs("dialog")
    if t in CUSTOM_TYPES:
        return [p.get("zh")] + ws("words") + exs("ex")
    if t == "mnemonika":
        return [p.get("char"), p.get("char")] + ws("words")
    if t == "yizi":
        return [p.get("char")] + ws("words") + exs("ex")
    if t == "liangci":
        return [f"一{p.get('mw')}{n.get('hanzi')}" for n in (p.get("nouns") or [])] + exs("ex")
    if t == "fanyi":
        out = []
        for x in p.get("pairs") or []:
            out += [(x.get("a") or {}).get("hanzi"), (x.get("b") or {}).get("hanzi")]
        return out + exs("ex")
    if t == "ohang":
        out = []
        for x in p.get("pairs") or []:
            out += [(x.get("a") or {}).get("zh"), (x.get("b") or {}).get("zh")]
        # Oxirida — topishmoq so'z (viktorina javobi), ikki marta
        return out + ([p["listen"], p["listen"]] if p.get("listen") else [])
    return []


def render_audio(p, d):
    """Post audiosini d papkasida yaratadi (kanalga yuboriladigan aynan o'sha fayl).
    Qaytaradi: {path, mime, kind (voice|audio), caption, text, voice} yoki None."""
    if p.get("type") not in AUDIO_TYPES:
        return None
    tts, ffmpeg = shutil.which("edge-tts"), shutil.which("ffmpeg")
    title = post_title(p)
    if p.get("type") == "dialog":
        if not tts or not ffmpeg:
            log("::warning::edge-tts yoki ffmpeg yo'q — dialog audiosi qo'shilmadi")
            return None
        cast, used = {}, {}
        for x in p.get("lines") or []:
            sp = x["speaker"]
            if sp not in cast:
                g = x.get("g") or "M"
                pool = VOICES.get(g) or VOICES["M"]
                k = used.get(g, 0); used[g] = k + 1
                cast[sp] = pool[k % len(pool)]
        parts = []
        sil = os.path.join(d, "sil.mp3")
        subprocess.run([ffmpeg, "-y", "-loglevel", "error", "-f", "lavfi", "-i", "anullsrc=r=24000:cl=mono", "-t", "0.7",
                        "-c:a", "libmp3lame", "-b:a", "48k", sil], check=True, timeout=30)
        for i, x in enumerate(p.get("lines") or []):
            f = os.path.join(d, f"{i:02d}.mp3")
            subprocess.run([tts, "--voice", cast[x["speaker"]], "--rate=-15%", "--text", x["zh"], "--write-media", f],
                           check=True, timeout=90, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
            parts += [f, sil]
        lst = os.path.join(d, "list.txt")
        with open(lst, "w") as fh:
            fh.write("".join(f"file '{x}'\n" for x in parts))
        ogg = os.path.join(d, "dialog.ogg")
        subprocess.run([ffmpeg, "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", lst,
                        "-c:a", "libopus", "-b:a", "48k", "-ar", "48000", ogg], check=True, timeout=120)
        return {"path": ogg, "mime": "audio/ogg", "kind": "voice", "caption": f"🔊 《{p.get('lesson_title')}》 — dialog ovozi",
                "text": " / ".join(f"{x['speaker']}: {x['zh']}" for x in p.get("lines") or []),
                "voice": ", ".join(f"{k}={v}" for k, v in cast.items()) + " · -15%"}
    text = audio_text(p)
    if not text or not tts:
        if not tts:
            log("::warning::edge-tts o'rnatilmagan — audio qo'shilmadi")
        return None
    caption = {"farq": f"🔊 {title} — misollar", "ohang": "🔊 Tinglang: juftliklar, oxirida — topishmoq so'z"}.get(
        p.get("type"), f"🔊 {title} — talaffuz")
    mp3 = os.path.join(d, "a.mp3")
    subprocess.run([tts, "--voice", AUDIO_VOICE, f"--rate={AUDIO_RATE}", "--text", text,
                    "--write-media", mp3], check=True, timeout=90,
                   stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    out = {"path": mp3, "mime": "audio/mpeg", "kind": "audio", "caption": caption, "text": text,
           "voice": f"{AUDIO_VOICE} · {AUDIO_RATE}"}
    if ffmpeg:
        ogg = os.path.join(d, "a.ogg")
        subprocess.run([ffmpeg, "-y", "-loglevel", "error", "-i", mp3, "-c:a", "libopus", "-b:a", "48k", ogg],
                       check=True, timeout=60)
        out.update(path=ogg, mime="audio/ogg", kind="voice")
    return out


# 🎵 Audio ko'rinishi (config.json → audio_style; js/buttons.js → DEFAULT_AUDIO bilan bir xil):
#   mode: "voice" — ovozli xabar (to'lqinli), "music" — musiqa fayli: nomida kanal va so'z, tagida havolalar, muqovasida Doggy.
DEFAULT_AUDIO = {"mode": "voice", "performer": "@xiaogou_hsk", "links": [
    {"text": "Daily Chinese with Doggy 🐶", "url": "https://t.me/xiaogou_hsk"},
    {"text": "🏹 Doggy o'yini", "url": "https://t.me/rest_osbot?start=doggy"}]}


def audio_style():
    c = config().get("audio_style")
    return {**DEFAULT_AUDIO, **(c if isinstance(c, dict) else {})}


def audio_title(p):
    """Pleyerda ko'rinadigan nom: 爱护 (àihù)."""
    title = str(post_title(p))
    if p.get("type") == "dialog":
        return f"《{title}》"
    py = str(p.get("pinyin") or "").strip()
    return f"{title} ({py})" if py and p.get("hanzi") else title


def audio_caption(p, st, lead=""):
    """Musiqa fayli tagidagi havolalar (HTML)."""
    out = [esc(lead)] if lead else []
    for x in st.get("links") or []:
        text, url = str((x or {}).get("text") or "").strip(), str((x or {}).get("url") or "").strip()
        if text and re.match(r"^https://\S+$", url):
            href = url.replace("&", "&amp;").replace('"', "&quot;")
            out.append(f'<a href="{href}">{esc(text[:64])}</a>')
    return "\n\n".join(out)


def make_music(p, a, d, st):
    """Tayyor ovozdan MP3 (ichida nomi, ijrochisi va muqovasi bilan). Qaytaradi: (mp3, muqova yoki None, soniya)."""
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        return None
    run = lambda *x, **k: subprocess.run(list(x), check=True, timeout=120, capture_output=True, text=True, **k)  # noqa: E731
    cover = None
    pic = next((x for x in (local_image(f"assets/doggy/raw/{p.get('id')}.jpg"), local_image(p.get("image")),
                            local_image("assets/channel/avatar.jpg")) if x), None)
    if pic:
        cover = os.path.join(d, "cover.jpg")
        try:
            run(ffmpeg, "-y", "-loglevel", "error", "-i", pic, "-vf",
                "scale=320:320:force_original_aspect_ratio=increase,crop=320:320", "-frames:v", "1", "-q:v", "4", cover)
        except (subprocess.SubprocessError, OSError):
            cover = None
    lst, one = os.path.join(d, "list.txt"), os.path.join(d, "a.mp3")   # render_audio qoldirgan asl MP3 — sifat yo'qolmaydi
    src = ["-f", "concat", "-safe", "0", "-i", lst] if os.path.exists(lst) else ["-i", one if os.path.exists(one) else a["path"]]
    out = os.path.join(d, "music.mp3")
    run(ffmpeg, "-y", "-loglevel", "error", *src, *(["-i", cover] if cover else []), "-map", "0:a", *(["-map", "1:v"] if cover else []),
        "-c:a", "libmp3lame", "-b:a", "64k", *(["-c:v", "copy", "-disposition:v", "attached_pic"] if cover else []),
        "-id3v2_version", "3", "-metadata", f"title={audio_title(p)}", "-metadata", f"artist={st['performer']}",
        "-metadata", "album=Daily Chinese with Doggy", out)
    sec = 0
    if shutil.which("ffprobe"):
        try:
            sec = round(float(run("ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", out).stdout.strip() or 0))
        except (subprocess.SubprocessError, OSError, ValueError):
            pass
    return out, cover, sec


def send_audio(token, chat_id, p, reply_to, mode=None):
    """🔊 Post ostiga talaffuz audiosini qo'shadi: ovozli xabar yoki nomi va havolalari bor musiqa fayli (audio_style).
    Xato bo'lsa — post baribir chiqqan, shuning uchun faqat ogohlantirish yoziladi. Edge TTS (bepul) + ffmpeg."""
    if p.get("type") not in AUDIO_TYPES or config().get("audio_enabled") is False:
        return None
    st = audio_style()
    with tempfile.TemporaryDirectory() as d:
        a = render_audio(p, d)
        if not a:
            return None
        payload = {
            "chat_id": chat_id, "caption": a["caption"],
            "disable_notification": "true",
            "reply_parameters": json.dumps({"message_id": reply_to, "allow_sending_without_reply": True}),
        }
        read = lambda f: open(f, "rb").read()  # noqa: E731
        if (mode or st["mode"]) == "music":
            m = None
            try:
                m = make_music(p, a, d, st)
            except (subprocess.SubprocessError, OSError) as e:
                log(f"::warning::{p.get('id')}: musiqa fayli yasalmadi, ovozli xabar yuboriladi: {str(getattr(e, 'stderr', '') or e)[:200]}")
            if m:
                mp3, cover, sec = m
                files = {"audio": (re.sub(r'[\\/:*?"<>|\r\n]+', " ", f"{st['performer']} - {post_title(p)}").strip()[:80] + ".mp3", read(mp3), "audio/mpeg")}
                if cover:
                    files["thumb"] = ("cover.jpg", read(cover), "image/jpeg")
                    payload["thumbnail"] = "attach://thumb"
                if sec:
                    payload["duration"] = sec
                # Ohang seriyasida tinglash topshirig'i yo'qolmasin
                lead = a["caption"] if p.get("type") == "ohang" else ""
                return send_with_retry(token, "sendAudio", {**payload, "caption": audio_caption(p, st, lead), "parse_mode": "HTML",
                                                            "title": audio_title(p), "performer": st["performer"]}, files=files)
        data = read(a["path"])
        if a["kind"] == "voice":
            name = "dialog.ogg" if p.get("type") == "dialog" else "talaffuz.ogg"
            return send_with_retry(token, "sendVoice", payload, files={"voice": (name, data, "audio/ogg")})
        return send_with_retry(token, "sendAudio", {**payload, "title": str(post_title(p)), "performer": "Doggy"},
                               files={"audio": ("talaffuz.mp3", data, "audio/mpeg")})


def send_stroke_gif(token, chat_id, p, reply_to):
    """✍️ Qiyin ieroglif (config: gif_min_strokes, standart 11 chiziq) bo'lsa — yozilish tartibi animatsiyasi."""
    if config().get("stroke_gif") is False:
        return None
    forced = str(p.get("gif") or "").strip()   # seriya postida aniq ko'rsatilgan ieroglif — chiziqlar soni muhim emas
    if p.get("type") not in ("hsk", "vocabulary") and not forced:
        return None
    word = forced or str(p.get("hanzi") or "").strip()
    try:
        sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
        import stroke_gif
        try:
            import PIL  # noqa
        except ImportError:   # Pillow yo'q bo'lsa — bir marta o'rnatamiz (workflow'ni o'zgartirish shart emas)
            subprocess.run([sys.executable, "-m", "pip", "install", "--user", "--quiet", "--break-system-packages", "pillow"],
                           check=False, timeout=180, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            import site, importlib
            importlib.invalidate_caches()
            sp = site.getusersitepackages()
            if sp not in sys.path:
                sys.path.append(sp)
            import PIL  # noqa
    except Exception as e:  # noqa
        log(f"::warning::stroke_gif: {e}")
        return None
    need = int(config().get("gif_min_strokes") or 11)
    if not word or (not forced and stroke_gif.max_strokes(word) < need):
        return None
    with tempfile.TemporaryDirectory() as d:
        out = stroke_gif.make_gif(word, os.path.join(d, "stroke.mp4"))
        if not out:
            return None
        ctype = "video/mp4" if out.endswith(".mp4") else "image/gif"
        payload = {
            "chat_id": chat_id, "caption": f"✍️ {word} — yozilish tartibi", "disable_notification": "true",
            "reply_parameters": json.dumps({"message_id": reply_to, "allow_sending_without_reply": True}),
        }
        with open(out, "rb") as fh:
            return send_with_retry(token, "sendAnimation", payload,
                                   files={"animation": (os.path.basename(out), fh.read(), ctype)})


def send_farq_quiz(token, chat_id, p, reply_to):
    """🧠 "Farqi nima?" va boshqa seriya postlaridan keyin — Telegram viktorinasi (quiz poll)."""
    q = p.get("quiz") or {}
    opts = [str(o)[:100] for o in (q.get("options") or [])]
    if p.get("type") not in SERIES_TYPES or len(opts) < 2:
        return None
    payload = {
        "chat_id": chat_id, "question": ("🧠 " + str(q.get("q") or ""))[:300],
        "options": [{"text": o} for o in opts], "type": "quiz", "is_anonymous": True,
        "correct_option_id": int(q.get("answer") or 0), "explanation": str(q.get("why") or "")[:200],
        "reply_parameters": {"message_id": reply_to, "allow_sending_without_reply": True},
    }
    return send_with_retry(token, "sendPoll", payload)


def load_series():
    """data/series/*.json — alohida seriyalar (posts.json'ga tegmaydi). Holati published.json orqali kuzatiladi."""
    out = []
    if not os.path.isdir(SERIES_DIR):
        return out
    for name in sorted(os.listdir(SERIES_DIR)):
        if not name.endswith(".json"):
            continue
        try:
            doc = load_json(os.path.join(SERIES_DIR, name), {"posts": []})
        except Exception:  # noqa — bitta buzuq fayl boshqalarga xalaqit bermasin
            continue
        if doc.get("disabled"):
            continue   # dashboard'da o'chirilgan seriya
        if doc.get("custom"):
            register_custom(doc)
        for p in doc.get("posts") or []:
            p["_series"] = True
            out.append(p)
    return out


def register_custom(doc):
    """Dashboard'da yaratilgan (custom) seriya: turini ro'yxatga qo'shadi, umumiy shablon bilan formatlanadi."""
    key = str(doc.get("series") or "").strip()
    if not re.match(r"^[a-z][a-z0-9_]{1,30}$", key) or (key in TYPES and key not in CUSTOM_TYPES):
        return
    m = doc.get("meta") or {}
    TYPES[key] = {"emoji": m.get("emoji") or "📌", "zh": m.get("zh") or "", "uz": m.get("uz") or doc.get("title") or key}
    SERIES_TYPES.add(key); AUDIO_TYPES.add(key); CUSTOM_TYPES.add(key)
    SERIES_FORMAT[key] = format_custom


CUSTOM_TYPES = set()


def format_custom(p):
    """✨ Umumiy shablon: sarlavha, asosiy ibora (zh/pinyin/uz), matn, so'zlar, misollar, havola."""
    lines = [_head(p), ""]
    if p.get("title"):
        lines += [f"<b>{esc(p['title'])}</b>"]
    if p.get("zh"):
        lines += [f"💬 <b>{esc(p['zh'])}</b>"] + ([f"<i>{esc(p['pinyin'])}</i>"] if p.get("pinyin") else []) + ([f"🇺🇿 {esc(p['uz'])}"] if p.get("uz") else [])
    if p.get("text"):
        lines += ["", esc(p["text"])]
    if p.get("words"):
        lines += ["", "🔑 <b>So'zlar:</b>"] + [_word(w) for w in p["words"]]
    for x in p.get("ex") or []:
        lines += [""] + _sentence(x)
    lk = p.get("link") or {}
    if lk.get("url"):
        lines += ["", f"🔗 <a href=\"{esc(lk['url'])}\">{esc(lk.get('text') or lk['url'])}</a>"]
    return "\n".join(lines + _tail(p))


def send_with_retry(token, method, payload, attempts=3, files=None):
    for i in range(attempts):
        try:
            return tg_call(token, method, payload, files=files)
        except TgError as e:
            permanent = e.code in (400, 401, 403, 404)
            if permanent or i == attempts - 1:
                raise
            wait = (e.retry_after + 1) if e.retry_after else 5
            log(f"Qayta urinish {i + 2}/{attempts} ({wait}s): {e}")
            time.sleep(min(wait, 60))


# ---------- Asosiy mantiq ----------

def run(dry_run, post_id=None):
    global _TOKEN
    token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    chat_id = os.environ.get("TELEGRAM_CHANNEL_ID", "").strip()
    _TOKEN = token

    posts = load_json(POSTS_F, {"posts": []}).get("posts", []) + load_series()
    pub_ids = {i.get("id") for i in load_json(PUB_F, {"items": []}).get("items", [])}
    t = now()

    result = {
        "run_at": iso(t), "dry_run": dry_run, "sent": [], "failed": [], "expired": [],
        "secrets_ok": bool(token and chat_id), "bot_ok": None, "bot_username": None,
        "channel_ok": None, "channel_title": None, "message": "",
    }

    due = []
    if post_id:
        # Qo'lda "hozir yuborish": vaqt va statusdan qat'i nazar (faqat hali yuborilmagan bo'lsa)
        match = [p for p in posts if p.get("id") == post_id]
        if not match:
            result["message"] = f"Post topilmadi: {post_id} — avval posts.json ni repo'ga yuklang"
            log(f"::error::{result['message']}")
            return result
        if post_id in pub_ids:
            result["message"] = f"{post_id} allaqachon yuborilgan"
            log(f"::warning::{result['message']}")
            return result
        due.append((t, match[0]))
    # ❌ Admin bot orqali bekor qilgan postlar (worker/bot.js → data/bot_state.json → cancelled)
    bot_state = load_json(os.path.join(DATA, "bot_state.json"), {}) or {}
    cancelled = set(bot_state.get("cancelled") or {})
    # ⏩ Admin bot orqali keyinroqqa surgan postlar: {id: yangi vaqt}
    postponed = bot_state.get("postponed") or {}
    for p in ([] if post_id else posts):
        if p.get("status") not in SENDABLE or p.get("id") in pub_ids or p.get("id") in cancelled:
            continue
        dt = parse_dt(postponed.get(p.get("id"))) or parse_dt(p.get("scheduled_at"))
        if not dt or dt > t:
            continue
        if t - dt > WINDOW:
            if not p.get("_series"):   # seriya postining vaqti o'tsa — jim o'tkazib yuboriladi
                result["expired"].append(p.get("id"))
            continue
        due.append((dt, p))
    due.sort(key=lambda x: x[0])
    batch = due[:MAX_PER_RUN]
    result["due_now"] = len(batch)
    log(f"Vaqt: {iso(t)} | navbatda: {len(due)} | bu safar: {len(batch)} | muddati o'tgan: {len(result['expired'])}")

    if not result["secrets_ok"]:
        result["message"] = "Secrets sozlanmagan: TELEGRAM_BOT_TOKEN va TELEGRAM_CHANNEL_ID qo'shing"
        log(f"::warning::{result['message']}")
        return result

    try:
        me = send_with_retry(token, "getMe", {})  # tarmoq uzilishida qayta urinadi
        result["bot_ok"] = True
        result["bot_username"] = me.get("username")
    except TgError as e:
        result["bot_ok"] = False
        result["message"] = f"Bot tekshiruvi muvaffaqiyatsiz: {e}"
        log(f"::error::{result['message']}")
        return result

    try:
        chat = send_with_retry(token, "getChat", {"chat_id": chat_id})
        result["channel_ok"] = True
        result["channel_title"] = chat.get("title") or chat.get("username")
    except TgError as e:
        result["channel_ok"] = False
        result["message"] = f"Kanal topilmadi yoki bot kanalga qo'shilmagan: {e}"
        log(f"::error::{result['message']}")
        return result

    for _, p in batch:
        pid = p.get("id")
        text = format_post(p)
        length = tg_length(text)
        if length > TG_LIMIT:
            result["failed"].append({"id": pid, "error": f"Matn juda uzun: {length}/{TG_LIMIT}"})
            continue
        if dry_run:
            log(f"[dry-run] {pid} yuborilardi ({length} belgi):\n{text}\n")
            continue
        image = p.get("image")
        if image and p.get("_series") and not re.match(r"^https?://", str(image), re.I) and not local_image(image):
            if p.get("type") == "komiks":   # komiks rasmsiz ma'nosiz — rasm tayyor bo'lguncha kutamiz (komiks.yml)
                log(f"::warning::{pid}: komiks rasmi hali yo'q ({image}) — keyingi safar")
                continue
            log(f"::warning::{pid}: rasm topilmadi ({image}) — rasmsiz yuboriladi")
            image = None
        try:
            msg = send_post(token, chat_id, text, image, post_buttons(p), local_anim(p))
            if p.get("pin") and (msg or {}).get("message_id"):
                try:
                    send_with_retry(token, "pinChatMessage", {"chat_id": chat_id, "message_id": msg["message_id"],
                                                              "disable_notification": True})
                    log(f"📌 Pin qilindi: {pid}")
                except TgError as e:
                    log(f"::warning::{pid} pin qilinmadi (botga 'Xabarlarni qadash' huquqi kerak): {e}")
            result["sent"].append({
                "id": pid, "type": p.get("type"),
                "hanzi": post_title(p),
                "sent_at": iso(now()), "message_id": (msg or {}).get("message_id"),
            })
            log(f"✅ Yuborildi: {pid}")
            if (msg or {}).get("message_id"):
                try:
                    if send_audio(token, chat_id, p, msg["message_id"]):
                        log(f"🔊 Audio qo'shildi: {pid}")
                except Exception as e:  # noqa — audio ixtiyoriy, post allaqachon chiqqan
                    log(f"::warning::{pid} audio qo'shilmadi: {redact(str(e))[:200]}")
                for extra, what in ((send_stroke_gif, "yozilish GIF"), (send_farq_quiz, "test")):
                    try:
                        if extra(token, chat_id, p, msg["message_id"]):
                            log(f"➕ {what}: {pid}")
                    except Exception as e:  # noqa — qo'shimcha, post allaqachon chiqqan
                        log(f"::warning::{pid} {what} qo'shilmadi: {redact(str(e))[:200]}")
        except TgError as e:
            result["failed"].append({"id": pid, "error": redact(str(e))})
            log(f"::error::❌ {pid}: {e}")
    if result["failed"]:
        result["message"] = f"{len(result['failed'])} ta post yuborilmadi"
    return result


def apply_result(result):
    """Natijani diskdagi (eng so'nggi) JSON fayllarga yozadi. Qayta ishlatilsa ham xavfsiz."""
    posts_doc = load_json(POSTS_F, {"version": 1, "posts": []})
    pub = load_json(PUB_F, {"items": []})
    prev_status = load_json(STATUS_F, {}) or {}
    items = pub.setdefault("items", [])
    ids = {i.get("id") for i in items}
    ts = result["run_at"]
    by_id = {p.get("id"): p for p in posts_doc.get("posts", [])}

    changed = False
    if not result.get("dry_run"):
        # ⏩ Bot orqali surilgan vaqtni posts.json ga ham yozamiz — dashboard ham yangi vaqtni ko'rsin
        moved = (load_json(os.path.join(DATA, "bot_state.json"), {}) or {}).get("postponed") or {}
        for pid, at in moved.items():
            p = by_id.get(pid)
            if p and p.get("status") in SENDABLE and parse_dt(at) and p.get("scheduled_at") != at:
                p["scheduled_at"] = at
                p["status_updated_at"] = ts
                changed = True
        for s in result["sent"]:
            if s["id"] not in ids:
                items.append(s)
                ids.add(s["id"])
                changed = True
            p = by_id.get(s["id"])
            if p and p.get("status") != "Published":
                p["status"] = "Published"
                p["published_at"] = s["sent_at"]
                p["message_id"] = s.get("message_id")
                p["status_updated_at"] = ts
                p.pop("last_error", None)
                changed = True
        for f in result["failed"]:
            p = by_id.get(f["id"])
            if p and f["id"] not in ids and p.get("status") in SENDABLE:
                p["status"] = "Failed"
                p["last_error"] = f["error"]
                p["status_updated_at"] = ts
                changed = True
        if changed:
            save_json(PUB_F, pub)
            save_json(POSTS_F, posts_doc)

    sent_at = [s["sent_at"] for s in result["sent"]] if not result.get("dry_run") else []
    status = {
        "last_run": ts,
        "ok": bool(result["secrets_ok"] and result["bot_ok"] and result["channel_ok"] and not result["failed"]),
        "dry_run": bool(result.get("dry_run")),
        "secrets_ok": result["secrets_ok"],
        "bot_ok": result["bot_ok"],
        "bot_username": result["bot_username"],
        "channel_ok": result["channel_ok"],
        "channel_title": result["channel_title"],
        "sent": [s["id"] for s in result["sent"]] if not result.get("dry_run") else [],
        "failed": result["failed"],
        "expired": result["expired"],
        "message": result["message"],
        "last_sent_at": max(sent_at) if sent_at else prev_status.get("last_sent_at"),
    }
    save_json(STATUS_F, status)
    return changed


def alert_admin(result, prev_expired):
    """Muammo bo'lsa kanal egasiga shaxsiy xabar (notify.py)."""
    lines = []
    # Bot/kanal tekshiruvi vaqtincha (tarmoq) xato bersa, lekin bu safar yuboriladigan post bo'lmasa —
    # adminni bezovta qilmaymiz: keyingi tekshiruvda o'zi qayta urinadi.
    check_failed = result["bot_ok"] is False or result["channel_ok"] is False
    transient = "Tarmoq xatosi" in str(result.get("message")) or "timeout" in str(result.get("message"))
    if not result["secrets_ok"] or (check_failed and (result.get("due_now") or not transient)):
        lines.append("❌ " + (result.get("message") or "Bot/kanal tekshiruvi o'tmadi"))
    for f in result["failed"]:
        lines.append(f"❌ {f['id']} yuborilmadi: {f['error'][:200]}")
    new_exp = [e for e in result["expired"] if e not in prev_expired]
    if new_exp:
        lines.append(f"⏰ Vaqti o'tib ketgan (12 soatdan ko'p), yuborilmagan: {', '.join(new_exp[:15])}"
                     + (f" va yana {len(new_exp) - 15} ta" if len(new_exp) > 15 else ""))
    if not lines:
        return
    try:
        sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
        from notify import notify
        notify("Post yuborishda muammo:\n" + "\n".join(lines), _TOKEN or None)
    except Exception as e:  # noqa
        log(f"::warning::admin xabari: {redact(str(e))}")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--dry-run", action="store_true", help="hech narsa yubormaydi")
    ap.add_argument("--result-out", help="natijani shu faylga yozadi")
    ap.add_argument("--apply-result", help="avvalgi natijani qayta qo'llaydi (yuborishsiz)")
    ap.add_argument("--post-id", help="shu postni vaqtidan qat'i nazar hozir yuboradi")
    args = ap.parse_args()

    if args.apply_result:
        with open(args.apply_result, encoding="utf-8") as f:
            result = json.load(f)
        apply_result(result)
        log("Natija qayta qo'llandi")
        return 0

    pid = (args.post_id or '').strip() or None
    if pid and not re.fullmatch(r"[A-Za-z0-9._:-]{1,80}", pid):
        log('::error::Post ID noto\'g\'ri formatda')
        return 1
    result = run(args.dry_run, pid)
    prev_expired = set((load_json(STATUS_F, {}) or {}).get("expired") or [])
    if not args.dry_run:
        alert_admin(result, prev_expired)
    if args.result_out:
        with open(args.result_out, "w", encoding="utf-8") as f:
            json.dump(result, f, ensure_ascii=False)
    apply_result(result)
    log(f"Tugadi: yuborildi {len(result['sent'])}, xato {len(result['failed'])}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
