#!/usr/bin/env python3
"""🔊 Bitta gapni bir nechta ovoz va yozilishda o'qitib, raqamlangan ovozli xabarlar qilib FAQAT adminga yuboradi — qaysi biri to'g'riligini tanlash uchun.
python3 tools/reels/voices.py "M|matn" "S|matn" …   (M — Madina, S — Sardor)"""
import os
import subprocess
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import make_reel as M  # noqa: E402
import publish as P  # noqa: E402
from notify import admin_ids  # noqa: E402

V = {"M": ("uz-UZ-MadinaNeural", "Madina"), "S": ("uz-UZ-SardorNeural", "Sardor")}
chat = next(c for c in admin_ids() if c.isdigit())
for n, x in enumerate(sys.argv[1:], 1):
    v, text = x.split("|", 1)
    with tempfile.TemporaryDirectory() as d:
        wav, ogg = os.path.join(d, "a.wav"), os.path.join(d, "a.ogg")
        M.say(M.tts_uz(text), V[v][0], "+0%", wav)
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", wav, "-c:a", "libopus", "-b:a", "48k", ogg], check=True)
        P.send_with_retry(os.environ["TELEGRAM_BOT_TOKEN"].strip(), "sendVoice", {"chat_id": chat, "caption": f"{n}️⃣ {V[v][1]}: {text}"},
                          files={"voice": ("a.ogg", open(ogg, "rb").read(), "audio/ogg")})
        print(n, V[v][1], text)
