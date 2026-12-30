#!/usr/bin/env python3
"""🎬 So'z postidan Instagram Reels videosi (1080×1920, 12–15 soniya): Doggy rasmi, ovoz (Edge TTS, bepul), misol va kanal.
Ishlatish: python3 tools/reels/make_reel.py hsk3-577 [--story] [--out reel.mp4] [--send] [--fake]
  --send — videoni Telegram'da FAQAT adminga yuboradi;  --fake — internetsiz sinov (ovoz o'rniga signal)."""
import asyncio
import json
import os
import re
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, os.path.join(ROOT, "scripts"))
ZH, UZ = "zh-CN-XiaoxiaoNeural", "uz-UZ-MadinaNeural"


def ff(*a):
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", *a], check=True, timeout=180)


def dur(f):
    r = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", f], capture_output=True, text=True, check=True)
    return float(r.stdout.strip())


async def _say(text, voice, rate, out):
    import edge_tts
    try:
        c = edge_tts.Communicate(text, voice, rate=rate, boundary="WordBoundary")
    except TypeError:   # eski versiyada bu parametr yo'q, o'zi so'zma-so'z beradi
        c = edge_tts.Communicate(text, voice, rate=rate)
    marks = []
    with open(out, "wb") as fh:
        async for x in c.stream():
            if x["type"] == "audio":
                fh.write(x["data"])
            elif x["type"] == "WordBoundary":
                marks.append((x["offset"] / 1e7, (x["offset"] + x["duration"]) / 1e7, x["text"]))
    return marks


def say(text, voice, rate, out, fake=False):
    """Ovoz fayli (jimligi kesilgan WAV), uzunligi va so'zlar vaqti."""
    raw = out + ".mp3"
    if fake:
        ff("-f", "lavfi", "-i", f"sine=frequency=330:duration={max(.6, len(text) * (.22 if voice == ZH else .075))}", raw); marks = []
    else:
        marks = asyncio.run(_say(text, voice, rate, raw))
    # boshidagi va oxiridagi jimlikni kesamiz; vaqt belgilari shunga moslanadi
    p = subprocess.run(["ffmpeg", "-i", raw, "-af", "silencedetect=n=-42dB:d=0.05", "-f", "null", "-"], capture_output=True, text=True).stderr
    total = dur(raw)
    st = [float(x) for x in re.findall(r"silence_start: (-?[\d.]+)", p)]; en = [float(x) for x in re.findall(r"silence_end: ([\d.]+)", p)]
    a = max(0, en[0] - .04) if st and st[0] <= .02 and en else 0
    z = min(total, st[-1] + .12) if st and (len(en) < len(st) or en[-1] >= total - .05) and st[-1] > a else total
    ff("-i", raw, "-ss", f"{a:.3f}", "-to", f"{z:.3f}", "-ar", "48000", "-ac", "1", out)
    return dur(out), [(s - a, e - a, w) for s, e, w in marks]


def char_times(zh, marks, start, length):
    """Gapdagi har bir belgi aytiladigan vaqt: [[boshi, oxiri] | None, …]"""
    out = [None] * len(zh); pos = 0
    for s, e, w in marks:
        i = zh.find(w, pos)
        if i < 0:
            continue
        step = (e - s) / max(1, len(w))
        for k in range(len(w)):
            out[i + k] = [round(start + s + step * k, 3), round(start + s + step * (k + 1), 3)]
        pos = i + len(w)
    if not any(out):   # belgi yo'q bo'lsa — teng taqsimlaymiz
        idx = [i for i, c in enumerate(zh) if "\u4e00" <= c <= "\u9fff"]; step = length / max(1, len(idx))
        for n, i in enumerate(idx):
            out[i] = [round(start + step * n, 3), round(start + step * (n + 1), 3)]
    return out


def sticker(src, out, edge=16, gap=48):
    """Doggy rasmi → oq hoshiyali stiker (foni shaffof): qizil va oq fonda bir xil toza ko'rinadi.
    gap — chiziqdagi shu radiusgacha uzilishlar yopiladi, aks holda Doggy ichidan orqa fon ko'rinib qoladi."""
    from PIL import Image, ImageDraw, ImageFilter
    im = Image.open(src)
    if im.mode == "RGBA":
        bg = Image.new("RGB", im.size, "white"); bg.paste(im, mask=im.getchannel("A")); im = bg
    im = im.convert("RGB").point(lambda v: 255 if v >= 240 else round(v * 255 / 240))   # sarg'ish fon → toza oq
    pad = gap + edge + 8; m = Image.new("RGB", (im.width + 2 * pad, im.height + 2 * pad), "white"); m.paste(im, (pad, pad)); im = m
    k = 4; g, e = gap // k, edge // k   # tezlik uchun 1/4 o'lchamda
    line = im.convert("L").filter(ImageFilter.MinFilter(5)).resize((im.width // k, im.height // k)).point(lambda v: 0 if v < 236 else 255)
    disk = lambda x, r: x.filter(ImageFilter.GaussianBlur(r / 1.8))  # noqa: E731 — yumaloq kengaytirish
    fat = disk(line, g).point(lambda v: 0 if v < 238 else 255)
    ImageDraw.floodfill(fat, (0, 0), 128)
    outside = fat.point(lambda v: 0 if v == 128 else 255)
    body = disk(outside, max(1, g - e)).point(lambda v: 255 if v > 200 else 0)   # tashqarini qaytarib toraytiramiz
    near = disk(line, e).point(lambda v: 255 if v < 238 else 0)                    # chiziq atrofi doim oq hoshiyada
    from PIL import ImageChops
    a = ImageChops.lighter(body, near).filter(ImageFilter.GaussianBlur(2)).resize(im.size, Image.BICUBIC).point(lambda v: max(0, min(255, (v - 96) * 4)))
    im.putalpha(a); im.crop(a.getbbox()).save(out)


def short_uz(s):
    """Birinchi ma'nosi, qavssiz: «qirg'oq, sohil» → «qirg'oq»"""
    s = re.sub(r"\([^)]*\)", "", str(s or ""))
    return re.split(r"[,;/]", s)[0].strip()


def tts_uz(s):
    return re.sub(r"([oOgG])'", "\\1\u02bb", s).replace("'", "\u02bc")


def build(p, out, fake=False, uz=None):
    tmp = os.path.join(HERE, "_tmp"); os.makedirs(tmp, exist_ok=True)
    f = lambda n: os.path.join(tmp, n)  # noqa: E731
    uz = uz or short_uz(p["translation_uz"]); ex = p["examples"][0]
    dog = os.path.join(ROOT, "assets", "doggy", "raw", f"{p['id']}.jpg")
    if not os.path.exists(dog):
        sys.exit(f"::error::{p['id']}: Doggy rasmi yo'q")
    sticker(dog, f("dog.png")); sticker(os.path.join(ROOT, "tools", "cards", "mascot_heart.png"), f("mascot.png"))
    h, _ = say(f"{tts_uz(uz)} — xitoychada nima deyiladi?", UZ, "+4%", f("hook.wav"), fake)
    w1, _ = say(p["hanzi"] + "。", ZH, "-15%", f("w1.wav"), fake)
    w2, _ = say(p["hanzi"] + "。", ZH, "-35%", f("w2.wav"), fake)
    x, marks = say(ex["zh"], ZH, "-18%", f("ex.wav"), fake)
    e, _ = say(tts_uz("Har kuni yangi so'z. Havola sahifamizda!"), UZ, "+4%", f("end.wav"), fake)
    hs = .3; b = hs + h + .35; s1 = b + .4; s2 = s1 + w1 + .5; c = s2 + w2 + .4; sx = c + .55; d = sx + x + .75; se = d + .45; end = round(se + e + .7, 2)
    t = {"b": b, "w": [[s1, s1 + w1], [s2, s2 + w2]], "x": [[sx, sx + x]], "c": c, "d": d, "end": end}
    # Ovozlarni o'z vaqtiga qo'yamiz; so'z ochilganda yengil "pop"
    ff("-f", "lavfi", "-i", "sine=frequency=520:duration=0.14", "-af", "afade=t=out:st=0.01:d=0.13:curve=exp,volume=0.5", "-ar", "48000", "-ac", "1", f("pop.wav"))
    parts = [("hook.wav", hs), ("pop.wav", b), ("w1.wav", s1), ("w2.wav", s2), ("ex.wav", sx), ("pop.wav", d), ("end.wav", se)]
    mix(parts, end, f)
    data = {"id": p["id"], "hanzi": p["hanzi"], "pinyin": p["pinyin"], "uz": uz, "ex_zh": ex["zh"], "ex_py": ex["pinyin"], "ex_uz": ex["uz"], "channel": "@xiaogou_hsk",
            "dog": "file://" + f("dog.png"), "mascot": "file://" + f("mascot.png"),
            "audio": f("audio.wav"), "chars": char_times(ex["zh"], marks, sx, x), "t": t}
    with open(f("reel.json"), "w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=1)
    print(json.dumps(t), "| karaoke:", len(marks), "so'z")
    subprocess.run(["node", os.path.join(HERE, "render.js"), f("reel.json"), out], check=True, timeout=900)
    print(f"✅ {out}: {os.path.getsize(out) / 1e6:.1f} MB, {end} s")
    return data


def mix(parts, end, f):
    """[(fayl, soniya)] ovozlarni o'z vaqtiga qo'yib, bitta audio.wav qiladi."""
    ins = [a for n, _ in parts for a in ("-i", f(n))]
    flt = "".join(f"[{i}]adelay={round(at * 1000)}[a{i}];" for i, (_, at) in enumerate(parts))
    flt += "".join(f"[a{i}]" for i in range(len(parts))) + f"amix=inputs={len(parts)}:normalize=0:duration=longest,loudnorm=I=-15:TP=-1.5:LRA=9,apad=whole_dur={end}[o]"
    ff(*ins, "-filter_complex", flt, "-map", "[o]", "-ar", "48000", "-ac", "2", f("audio.wav"))


def build_story(p, out, topic="", fake=False, uz=None):
    """📱 Storis: ovozli so'z kartasi (so'z 2 marta, keyin misol), 6–9 soniya."""
    tmp = os.path.join(HERE, "_tmp"); os.makedirs(tmp, exist_ok=True)
    f = lambda n: os.path.join(tmp, n)  # noqa: E731
    dog = os.path.join(ROOT, "assets", "doggy", "raw", f"{p['id']}.jpg"); ex = p["examples"][0]
    if not os.path.exists(dog):
        sys.exit(f"::error::{p['id']}: Doggy rasmi yo'q")
    sticker(dog, f("dog.png"))
    w1, _ = say(p["hanzi"] + "。", ZH, "-15%", f("w1.wav"), fake)
    w2, _ = say(p["hanzi"] + "。", ZH, "-35%", f("w2.wav"), fake)
    x, marks = say(ex["zh"], ZH, "-18%", f("ex.wav"), fake)
    s1 = .5; s2 = s1 + w1 + .6; sx = s2 + w2 + .8; end = round(max(6, sx + x + 1.2), 2)
    mix([("w1.wav", s1), ("w2.wav", s2), ("ex.wav", sx)], end, f)
    data = {"page": "story.html", "id": p["id"], "level": f"HSK {p.get('hsk_level') or p['id'][3]}", "topic": topic, "hanzi": p["hanzi"], "pinyin": p["pinyin"],
            "uz": uz or short_uz(p["translation_uz"]), "ex_zh": ex["zh"], "ex_py": ex["pinyin"], "ex_uz": ex["uz"], "channel": "t.me/xiaogou_hsk",
            "dog": "file://" + f("dog.png"), "audio": f("audio.wav"), "chars": char_times(ex["zh"], marks, sx, x),
            "t": {"w": [[s1, s1 + w1], [s2, s2 + w2]], "x": [[sx, sx + x]], "end": end}}
    with open(f("story.json"), "w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=1)
    subprocess.run(["node", os.path.join(HERE, "render.js"), f("story.json"), out], check=True, timeout=900)
    print(f"✅ storis {p['hanzi']}: {os.path.getsize(out) / 1e6:.1f} MB, {end} s")
    return data


HSK_N = {"1": 300, "2": 200, "3": 500, "4": 1000, "5": 1600, "6": 1800}   # HSK 3.0


def build_cover(key, out, topic=None):
    """🗂 Highlights sarlavhasi (rasm): key — «hsk1»…«hsk6» yoki soha; topic — [belgi, nomi, muqova so'zi ID si]."""
    tmp = os.path.join(HERE, "_tmp"); os.makedirs(tmp, exist_ok=True)
    m = re.fullmatch(r"hsk(\d)", key)
    if m:
        d = {"title": f"HSK {m[1]} so'zlari", "num": m[1], "sub": f"{HSK_N[m[1]]} ta so'zdan eng keraklilari:\ntalaffuzi va misoli bilan"}
    else:
        dog = os.path.join(tmp, "cover.png"); sticker(os.path.join(ROOT, "assets", "doggy", "raw", f"{topic[2]}.jpg"), dog)
        d = {"title": topic[1], "dog": "file://" + dog, "sub": "Xitoycha qanday aytiladi?\nKeyingi storislarni ko'ring"}
    d.update(page="cover.html", t={"end": 0}, chars=[])
    with open(os.path.join(tmp, "cover.json"), "w", encoding="utf-8") as fh:
        json.dump(d, fh, ensure_ascii=False)
    subprocess.run(["node", os.path.join(HERE, "render.js"), os.path.join(tmp, "cover.json"), out, "--still"], check=True, timeout=120)


def main(argv):
    a = [x for x in argv if not x.startswith("--")]
    out = os.path.abspath(argv[argv.index("--out") + 1]) if "--out" in argv else os.path.join(HERE, "_tmp", "reel.mp4")
    pid = next(x for x in a if "--out" not in argv or x != argv[argv.index("--out") + 1])
    with open(os.path.join(ROOT, "data", "posts.json"), encoding="utf-8") as fh:
        p = next((x for x in json.load(fh)["posts"] if x["id"] == pid), None)
    if not p or not p.get("examples"):
        sys.exit(f"::error::{pid}: post yoki misol topilmadi")
    with open(os.path.join(ROOT, "data", "instagram_pool.json"), encoding="utf-8") as fh:
        pool = json.load(fh)
    w = next((x for x in pool["words"] if x["id"] == pid), {}); story = "--story" in argv
    if story:
        build_story(p, out, pool["topics"].get(w.get("t"), ["", ""])[1], "--fake" in argv, w.get("uz"))
    else:
        build(p, out, "--fake" in argv, w.get("uz"))
    if "--send" in argv:
        import publish as P
        from notify import admin_ids
        chat = next(c for c in admin_ids() if c.isdigit())   # faqat shaxsiy chat, kanal emas
        with open(out, "rb") as fh:
            data = fh.read()
        P.send_with_retry(os.environ["TELEGRAM_BOT_TOKEN"].strip(), "sendVideo",
                          {"chat_id": chat, "caption": f"🎬 Namuna {'storis' if story else 'Reels'} · {p['hanzi']} — hech qayerga chiqmadi", "width": 1080, "height": 1920, "supports_streaming": "true"},
                          files={"video": (f"reel-{pid}.mp4", data, "video/mp4")})
        print("📨 adminga yuborildi")


if __name__ == "__main__":
    main(sys.argv[1:])
