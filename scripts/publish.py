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


def format_body(p):
    if p.get("type") == "dialog":
        return format_dialog(p)
    if p.get("type") == "farq":
        return format_farq(p)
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


def post_buttons(p):
    """🎮 Laoshi Zhuli tugmasi (config.json → post_buttons). Faqat ko'rsatilgan turdagi postlarga."""
    cfg = config()
    btns = cfg.get("post_buttons")
    if btns is None:
        btns = [{"text": "🎮 Bugungi HSK chellenj — bepul o'yin",
                 "url": "https://darsliklar.github.io/laoshi-zhuli/hsk-xotira/#dc"}]
    types = cfg.get("button_types") or ["hsk", "vocabulary", "dialog", "farq"]
    btns = [b for b in btns if b.get("text") and re.match(r"^https://", str(b.get("url") or ""))]
    if not btns or p.get("type") not in types:
        return None
    return json.dumps({"inline_keyboard": [[{"text": b["text"], "url": b["url"]}] for b in btns]}, ensure_ascii=False)


def send_post(token, chat_id, text, image=None, markup=None):
    """Rasm bo'lsa sendPhoto (matn sig'sa caption sifatida), aks holda sendMessage. Oxirgi xabarni qaytaradi."""
    extra = {"reply_markup": markup} if markup else {}
    if image:
        if tg_length(text) <= CAPTION_LIMIT:
            return send_photo(token, chat_id, image, {"caption": text, "parse_mode": "HTML", **extra})
        send_photo(token, chat_id, image, {})
    payload = {"chat_id": chat_id, "text": text, "parse_mode": "HTML", "disable_web_page_preview": True}
    if markup:
        payload["reply_markup"] = json.loads(markup)
    return send_with_retry(token, "sendMessage", payload)


AUDIO_TYPES = {"hsk", "vocabulary", "dialog", "farq"}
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
    hanzi = str(p.get("hanzi") or "").strip()
    if not hanzi:
        return ""
    parts = [hanzi, hanzi]
    for x in (p.get("examples") or [])[:2]:
        zh = str((x or {}).get("zh") or "").strip()
        if zh:
            parts.append(zh)
    return "。".join(s.rstrip("。！？!?.") for s in parts) + "。"


def send_audio(token, chat_id, p, reply_to):
    """🔊 Post ostiga talaffuz audiosini (ovozli xabar) qo'shadi. Xato bo'lsa — post baribir chiqqan,
    shuning uchun faqat ogohlantirish yoziladi. Edge TTS (bepul) + ffmpeg (OGG/Opus)."""
    if p.get("type") not in AUDIO_TYPES or config().get("audio_enabled") is False:
        return None
    if p.get("type") == "dialog":
        return send_dialog_audio(token, chat_id, p, reply_to)
    text = audio_text(p)
    tts = shutil.which("edge-tts")
    if not text or not tts:
        if not tts:
            log("::warning::edge-tts o'rnatilmagan — audio qo'shilmadi")
        return None
    title = p.get("hanzi") or " · ".join(w["hanzi"] for w in (p.get("words") or []))
    caption = f"🔊 {title} — talaffuz" if p.get("type") != "farq" else f"🔊 {title} — misollar"
    with tempfile.TemporaryDirectory() as d:
        mp3 = os.path.join(d, "a.mp3")
        subprocess.run([tts, "--voice", AUDIO_VOICE, f"--rate={AUDIO_RATE}", "--text", text,
                        "--write-media", mp3], check=True, timeout=90,
                       stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        payload = {
            "chat_id": chat_id, "caption": caption,
            "disable_notification": "true",
            "reply_parameters": json.dumps({"message_id": reply_to, "allow_sending_without_reply": True}),
        }
        ffmpeg = shutil.which("ffmpeg")
        if ffmpeg:
            ogg = os.path.join(d, "a.ogg")
            subprocess.run([ffmpeg, "-y", "-loglevel", "error", "-i", mp3, "-c:a", "libopus", "-b:a", "48k", ogg],
                           check=True, timeout=60)
            with open(ogg, "rb") as fh:
                return send_with_retry(token, "sendVoice", payload, files={"voice": ("talaffuz.ogg", fh.read(), "audio/ogg")})
        with open(mp3, "rb") as fh:
            return send_with_retry(token, "sendAudio", {**payload, "title": str(title), "performer": "Doggy"},
                                   files={"audio": ("talaffuz.mp3", fh.read(), "audio/mpeg")})


def send_dialog_audio(token, chat_id, p, reply_to):
    """💬 Dialogni rollar bo'yicha o'qiydi: har bir ishtirokchiga alohida ovoz, gaplar orasida pauza."""
    tts, ffmpeg = shutil.which("edge-tts"), shutil.which("ffmpeg")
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
    with tempfile.TemporaryDirectory() as d:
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
        payload = {
            "chat_id": chat_id, "caption": f"🔊 《{p.get('lesson_title')}》 — dialog ovozi",
            "disable_notification": "true",
            "reply_parameters": json.dumps({"message_id": reply_to, "allow_sending_without_reply": True}),
        }
        with open(ogg, "rb") as fh:
            return send_with_retry(token, "sendVoice", payload, files={"voice": ("dialog.ogg", fh.read(), "audio/ogg")})


def send_stroke_gif(token, chat_id, p, reply_to):
    """✍️ Qiyin ieroglif (config: gif_min_strokes, standart 11 chiziq) bo'lsa — yozilish tartibi animatsiyasi."""
    if p.get("type") not in ("hsk", "vocabulary") or config().get("stroke_gif") is False:
        return None
    word = str(p.get("hanzi") or "").strip()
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
    if not word or stroke_gif.max_strokes(word) < need:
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
    """🧠 "Farqi nima?" postidan keyin — Telegram viktorinasi (quiz poll)."""
    q = p.get("quiz") or {}
    opts = [str(o)[:100] for o in (q.get("options") or [])]
    if p.get("type") != "farq" or len(opts) < 2:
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
        for p in doc.get("posts") or []:
            p["_series"] = True
            out.append(p)
    return out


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
    for p in ([] if post_id else posts):
        if p.get("status") not in SENDABLE or p.get("id") in pub_ids:
            continue
        dt = parse_dt(p.get("scheduled_at"))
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
        try:
            msg = send_post(token, chat_id, text, p.get("image"), post_buttons(p))
            result["sent"].append({
                "id": pid, "type": p.get("type"),
                "hanzi": p.get("hanzi") or p.get("lesson_title") or " · ".join(w.get("hanzi", "") for w in (p.get("words") or [])),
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
