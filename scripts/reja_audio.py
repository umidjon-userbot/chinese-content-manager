#!/usr/bin/env python3
"""🔊 /reja dialog audiolari: Laoshi Zhuli darsligidagi HSK 1–3 dialoglari → assets/reja-audio/hsk{L}-{NN}.ogg

Har bir rolga alohida ovoz (Edge TTS, kanaldagi dialog audiolari kabi), matnlar orasida pauza.
Bot (@rest_osbot) ularni sayt manzili orqali ovozli xabar qilib yuboradi. Index: data/dict/reja_audio.json
Faqat yangi yoki o'zgargan darslar qayta yasaladi (matn xeshi bo'yicha).
"""
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import publish as P  # noqa: E402

RAW = "https://raw.githubusercontent.com/darsliklar/laoshi-zhuli/main/ppt/dialogs/hsk{}.json"
OUT = os.path.join(P.ROOT, "assets", "reja-audio")
IDX = os.path.join(P.DATA, "dict", "reja_audio.json")
FEMALE = set("小语雪月丽美玲芳娜婷静红华英梅兰云妈姐妹奶")   # ism/rolga qarab taxminiy jins


def gender(name, k):
    if any(c in FEMALE for c in str(name)):
        return "F"
    if any(w in str(name) for w in ("爸", "哥", "弟", "爷", "先生", "叔")):
        return "M"
    return "F" if k % 2 == 0 else "M"


def main():
    os.makedirs(OUT, exist_ok=True)
    idx = P.load_json(IDX, {})
    ffmpeg = shutil.which("ffmpeg")
    made = 0
    for lv in (1, 2, 3):
        with urllib.request.urlopen(RAW.format(lv), timeout=60) as r:
            lessons = json.load(r)
        for ls in lessons:
            lines, order = [], {}
            for t in ls.get("texts") or []:
                for x in t.get("lines") or []:
                    sp = x.get("speaker") or "?"
                    if sp not in order:
                        order[sp] = len(order)
                    lines.append({"speaker": sp, "zh": x.get("text") or "", "g": gender(sp, order[sp])})
            lines = [x for x in lines if x["zh"].strip()]
            if not lines:
                continue
            key = f"{lv}-{ls['lesson']}"
            name = f"hsk{lv}-{ls['lesson']:02d}.ogg"
            h = hashlib.sha1(json.dumps(lines, ensure_ascii=False).encode()).hexdigest()[:12]
            if idx.get(key, {}).get("h") == h and os.path.exists(os.path.join(OUT, name)):
                continue
            # gaplar orasida pauza (0.7 s) — dialog funksiyasining o'zida
            p = {"type": "dialog", "lesson_title": ls.get("title"), "lines": lines}
            with tempfile.TemporaryDirectory() as d:
                a = P.render_audio(p, d)
                if not a:
                    sys.exit("edge-tts yoki ffmpeg yo'q")
                dst = os.path.join(OUT, name)
                if ffmpeg:   # nutq uchun 32 kbit/s yetarli — repo yengil bo'lsin
                    subprocess.run([ffmpeg, "-y", "-loglevel", "error", "-i", a["path"], "-c:a", "libopus", "-b:a", "32k",
                                    "-application", "voip", dst], check=True, timeout=120)
                else:
                    shutil.copy(a["path"], dst)
            dur = 0.0
            try:
                o = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0",
                                    os.path.join(OUT, name)], capture_output=True, text=True, timeout=30)
                dur = round(float(o.stdout.strip() or 0))
            except Exception:  # noqa
                pass
            idx[key] = {"f": f"assets/reja-audio/{name}", "h": h, "t": ls.get("title"), "s": dur,
                        "kb": round(os.path.getsize(os.path.join(OUT, name)) / 1024)}
            made += 1
            print(f"✅ {name} · {dur}s · {idx[key]['kb']} KB")
    with open(IDX, "w", encoding="utf-8") as f:
        json.dump(idx, f, ensure_ascii=False, indent=1, sort_keys=True)
    print(f"Tayyor: {made} ta yangi, jami {len(idx)} ta dars")


if __name__ == "__main__":
    main()
