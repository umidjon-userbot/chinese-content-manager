#!/usr/bin/env python3
"""✍️ Ieroglifning yozilish tartibi — animatsiya (GIF).

Chiziqlar ma'lumoti: Hanzi Writer ochiq to'plami (hanzi-writer-data, Arphic Public License) —
bepul, reklamasiz, API kaliti kerak emas. Ma'lumot jsDelivr CDN'dan olinadi va keshlanadi.

Foydalanish (sinov):  python3 scripts/stroke_gif.py 谢谢 /tmp/xiexie.gif
Kutubxona: Pillow (pip install pillow).
"""
import json
import os
import re
import sys
import urllib.request

CDN = "https://cdn.jsdelivr.net/npm/hanzi-writer-data@2.0.1/{}.json"
CACHE = os.environ.get("STROKE_CACHE", "/tmp/hanzi-writer-data")
LOCAL = os.environ.get("STROKE_DATA_DIR", "")   # ixtiyoriy: node_modules/hanzi-writer-data

S = 280            # bitta ieroglif kvadrati (piksel)
SS = 2             # silliq chiziq uchun 2x chizib, keyin kichraytiramiz
PAD = 18
INK = (34, 34, 34)
ACTIVE = (199, 40, 40)      # hozir yozilayotgan chiziq — qizil (Doggy uslubi)
GHOST = (226, 226, 226)
GRID = (240, 200, 200)
BG = (255, 255, 255)
STEPS = 7                   # bitta chiziq necha kadrda chiziladi
FRAME_MS = 60


def is_han(c):
    return "㐀" <= c <= "鿿"


def char_data(c):
    """Bitta ieroglifning chiziqlari (strokes) va o'rta chiziqlari (medians)."""
    if LOCAL:
        p = os.path.join(LOCAL, c + ".json")
        if os.path.exists(p):
            return json.load(open(p, encoding="utf-8"))
    os.makedirs(CACHE, exist_ok=True)
    p = os.path.join(CACHE, f"{ord(c):x}.json")
    if os.path.exists(p):
        return json.load(open(p, encoding="utf-8"))
    req = urllib.request.Request(CDN.format(urllib.request.quote(c)), headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=20) as r:
        data = json.loads(r.read().decode("utf-8"))
    json.dump(data, open(p, "w", encoding="utf-8"))
    return data


def stroke_count(c):
    try:
        return len(char_data(c)["strokes"])
    except Exception:  # noqa — ma'lumot topilmasa, GIF shart emas
        return 0


def max_strokes(word):
    return max([stroke_count(c) for c in word if is_han(c)] or [0])


def _num(s):
    return float(s)


def path_points(d, tf):
    """SVG yo'lini (M/L/Q/C/Z) ko'pburchakka aylantiradi."""
    toks = re.findall(r"[MLQCZ]|-?\d+(?:\.\d+)?", d)
    pts, cur, i, cmd = [], (0.0, 0.0), 0, None
    while i < len(toks):
        t = toks[i]
        if t in "MLQCZ":
            cmd = t; i += 1
            if cmd == "Z":
                continue
        if cmd == "M" or cmd == "L":
            cur = (_num(toks[i]), _num(toks[i + 1])); i += 2
            pts.append(cur)
        elif cmd == "Q":
            c1 = (_num(toks[i]), _num(toks[i + 1])); e = (_num(toks[i + 2]), _num(toks[i + 3])); i += 4
            for k in range(1, 9):
                u = k / 8
                pts.append(((1 - u) ** 2 * cur[0] + 2 * (1 - u) * u * c1[0] + u * u * e[0],
                            (1 - u) ** 2 * cur[1] + 2 * (1 - u) * u * c1[1] + u * u * e[1]))
            cur = e
        elif cmd == "C":
            c1 = (_num(toks[i]), _num(toks[i + 1])); c2 = (_num(toks[i + 2]), _num(toks[i + 3]))
            e = (_num(toks[i + 4]), _num(toks[i + 5])); i += 6
            for k in range(1, 11):
                u = k / 10
                pts.append(((1 - u) ** 3 * cur[0] + 3 * (1 - u) ** 2 * u * c1[0] + 3 * (1 - u) * u * u * c2[0] + u ** 3 * e[0],
                            (1 - u) ** 3 * cur[1] + 3 * (1 - u) ** 2 * u * c1[1] + 3 * (1 - u) * u * u * c2[1] + u ** 3 * e[1]))
            cur = e
        else:
            i += 1
    return [tf(p) for p in pts]


def partial_polyline(pts, frac):
    """O'rta chiziqning boshidan frac (0..1) qismini qaytaradi."""
    if frac >= 1 or len(pts) < 2:
        return pts
    seg = [((pts[i + 1][0] - pts[i][0]) ** 2 + (pts[i + 1][1] - pts[i][1]) ** 2) ** 0.5 for i in range(len(pts) - 1)]
    total = sum(seg) or 1
    want, out = total * frac, [pts[0]]
    for i, L in enumerate(seg):
        if want <= L:
            u = want / L if L else 0
            out.append((pts[i][0] + (pts[i + 1][0] - pts[i][0]) * u, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * u))
            return out
        out.append(pts[i + 1]); want -= L
    return out


def make_gif(word, out_path, max_chars=4):
    from PIL import Image, ImageDraw

    chars = [c for c in word if is_han(c)][:max_chars]
    if not chars:
        return None
    datas = [char_data(c) for c in chars]
    n = len(chars)
    W, H = (S * n + PAD * 2) * SS, (S + PAD * 2) * SS
    scale = S * SS / 1024.0

    def tf_for(idx):
        ox = (PAD + idx * S) * SS
        oy = PAD * SS
        return lambda p: (ox + p[0] * scale, oy + (900 - p[1]) * scale)

    polys, meds = [], []
    for idx, d in enumerate(datas):
        tf = tf_for(idx)
        polys.append([path_points(s, tf) for s in d["strokes"]])
        meds.append([[tf(tuple(m)) for m in md] for md in d["medians"]])

    base = Image.new("RGB", (W, H), BG)
    bd = ImageDraw.Draw(base)
    for idx in range(n):   # 田 katakli tayanch chiziqlar
        x0, y0 = (PAD + idx * S) * SS, PAD * SS
        x1, y1 = x0 + S * SS, y0 + S * SS
        bd.rectangle([x0, y0, x1, y1], outline=GRID, width=2 * SS)
        for k in range(0, S * SS, 14 * SS):
            bd.line([(x0 + S * SS / 2, y0 + k), (x0 + S * SS / 2, y0 + k + 7 * SS)], fill=GRID, width=SS)
            bd.line([(x0 + k, y0 + S * SS / 2), (x0 + k + 7 * SS, y0 + S * SS / 2)], fill=GRID, width=SS)
        for poly in polys[idx]:
            bd.polygon(poly, fill=GHOST)

    frames, durs = [], []
    done = base.copy()
    brush = int(150 * scale)

    def shrink(im):
        return im.resize((W // SS, H // SS), Image.LANCZOS)

    frames.append(shrink(done)); durs.append(500)
    total = sum(len(polys[i]) for i in range(n) if chars[i] not in chars[:i])
    steps = 7 if total <= 15 else 5 if total <= 28 else 4    # uzun so'zlarda tezroq
    seen = set()
    for idx in range(n):
        if chars[idx] in seen:          # takrorlangan ieroglif (谢谢) — ikkinchisi birdaniga chiziladi
            dd = ImageDraw.Draw(done)
            for poly in polys[idx]:
                dd.polygon(poly, fill=INK)
            frames.append(shrink(done)); durs.append(350)
            continue
        seen.add(chars[idx])
        for poly, med in zip(polys[idx], meds[idx]):
            for st in range(1, steps + 1):
                mask = Image.new("L", (W, H), 0)
                md = ImageDraw.Draw(mask)
                line = partial_polyline(med, st / steps)
                if len(line) >= 2:
                    md.line(line, fill=255, width=brush, joint="curve")
                for p in (line[0], line[-1]):
                    md.ellipse([p[0] - brush / 2, p[1] - brush / 2, p[0] + brush / 2, p[1] + brush / 2], fill=255)
                smask = Image.new("L", (W, H), 0)
                ImageDraw.Draw(smask).polygon(poly, fill=255)
                from PIL import ImageChops
                m = ImageChops.multiply(mask, smask)
                fr = done.copy()
                fr.paste(Image.new("RGB", (W, H), ACTIVE), (0, 0), m)
                frames.append(shrink(fr)); durs.append(FRAME_MS)
            ImageDraw.Draw(done).polygon(poly, fill=INK)
            frames.append(shrink(done)); durs.append(110)
        durs[-1] = 350   # ieroglif tugagach biroz to'xtash
    durs[-1] = 2200     # oxirida to'liq so'z ko'rinib turadi

    pal = [f.convert("P", palette=Image.ADAPTIVE, colors=32) for f in frames]
    gif = out_path if out_path.endswith(".gif") else out_path + ".gif"
    pal[0].save(gif, save_all=True, append_images=pal[1:], duration=durs, loop=0, disposal=1)
    if out_path.endswith(".mp4"):
        # Telegram uchun MP4 (GIF'dan 10 baravar yengil, sifati bir xil)
        import shutil, subprocess
        ff = shutil.which("ffmpeg")
        if not ff:
            return gif
        subprocess.run([ff, "-y", "-loglevel", "error", "-i", gif, "-movflags", "faststart", "-pix_fmt", "yuv420p",
                        "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2", "-c:v", "libx264", "-preset", "veryfast", "-crf", "26", out_path],
                       check=True, timeout=120)
        return out_path
    return gif


if __name__ == "__main__":
    w = sys.argv[1] if len(sys.argv) > 1 else "谢谢"
    out = sys.argv[2] if len(sys.argv) > 2 else "/tmp/stroke.gif"
    print(make_gif(w, out), {c: stroke_count(c) for c in w})
