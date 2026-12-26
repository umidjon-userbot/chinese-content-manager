#!/usr/bin/env python3
"""🐶 Doggy komiksi: 4 kadrlik rasm yasaydi (data/series/komiks.json).

Har bir kadr — gen_doggy.py dagi uslubda AI rasm (Pollinations yoki Cloudflare, FLUX).
AI matnni yaxshi yoza olmaydi, shuning uchun xitoycha gap va pinyin rasm ostiga Pillow bilan yoziladi.

python3 scripts/gen_komiks.py             — rasmi yo'q komikslar (eng yaqin sanadan), ko'pi bilan 2 ta
python3 scripts/gen_komiks.py --ids komiks-01 --force
python3 scripts/gen_komiks.py --compose-only   — AI'siz: bor kadrlardan qayta yig'adi (sinov uchun)

Kadrlar keshi: assets/images/komiks/raw/<id>-<n>.jpg (limit tugasa, ertaga qolganidan davom etadi)
Natija:       post'dagi "image" yo'li (masalan assets/images/komiks/komiks-01.jpg)
Shriftlar: fonts-noto-cjk (xitoycha), DejaVu Sans (pinyin) — workflow o'rnatadi.
"""
import argparse
import glob
import json
import os
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SERIES_F = os.path.join(ROOT, "data", "series", "komiks.json")
RAW = os.path.join(ROOT, "assets", "images", "komiks", "raw")

W = 1080                # rasm kengligi
GAP = 16
CELL = (W - 3 * GAP) // 2   # bitta kadr (kvadrat)
CAP_H = 150             # kadr ostidagi matn joyi
HEAD_H = 130
INK = (34, 34, 34)
RED = (199, 40, 40)
SOFT = (110, 110, 110)
BG = (255, 255, 255)
LINE = (230, 230, 230)


def font(kind, size):
    from PIL import ImageFont
    pats = {
        "zh": ["/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc", "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
               "/usr/share/fonts/**/NotoSansCJK*.ttc", "/usr/share/fonts/**/NotoSansSC*.[ot]tf", "/usr/share/fonts/**/wqy*.tt[cf]"],
        "py": ["/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "/usr/share/fonts/**/DejaVuSans.ttf"],
    }[kind]
    for pat in pats:
        for path in sorted(glob.glob(pat, recursive=True)):
            if path.endswith(".ttc"):   # Noto CJK to'plamida yaponcha shakl birinchi — soddalashtirilgan (SC) yuzni tanlaymiz
                for idx in range(10):
                    try:
                        f = ImageFont.truetype(path, size, index=idx)
                    except Exception:  # noqa
                        break
                    if " SC" in f.getname()[0]:
                        return f
            try:
                return ImageFont.truetype(path, size)
            except Exception:  # noqa
                continue
    raise RuntimeError(f"Shrift topilmadi ({kind}). Ubuntu: sudo apt-get install fonts-noto-cjk fonts-dejavu-core")


def fit(draw, text, kind, size, max_w, min_size=18):
    """Matn kenglikka sig'guncha shriftni kichraytiradi."""
    while size > min_size:
        f = font(kind, size)
        if draw.textlength(text, font=f) <= max_w:
            return f
        size -= 2
    return font(kind, min_size)


def centered(draw, y, text, f, fill, x0=0, width=W):
    w = draw.textlength(text, font=f)
    draw.text((x0 + (width - w) / 2, y), text, font=f, fill=fill)


def compose(post, panels, out_path):
    """panels: 4 yoki 6 ta rasm fayli yo'li (2 ustunli to'r). Pinyin har doim xitoycha matnning ustida."""
    from PIL import Image, ImageDraw
    rows = (len(panels) + 1) // 2
    H = HEAD_H + rows * (CELL + CAP_H) + (rows + 1) * GAP
    img = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(img)
    # Sarlavha: pinyin (yuqorida), xitoycha (pastda)
    centered(d, 18, post.get("title_pinyin") or "", fit(d, post.get("title_pinyin") or "", "py", 28, W - 80), SOFT)
    tz = f"《{post.get('title_zh') or ''}》"
    centered(d, 52, tz, fit(d, tz, "zh", 54, W - 80), RED)
    for i, (path, x) in enumerate(zip(panels, post.get("panels") or [])):
        col, row = i % 2, i // 2
        x0 = GAP + col * (CELL + GAP)
        y0 = HEAD_H + row * (CELL + CAP_H + GAP)
        pic = Image.open(path).convert("RGB").resize((CELL, CELL), Image.LANCZOS)
        img.paste(pic, (x0, y0))
        d.rectangle([x0, y0, x0 + CELL - 1, y0 + CELL + CAP_H - 1], outline=LINE, width=3)
        # kadr raqami
        d.ellipse([x0 + 12, y0 + 12, x0 + 56, y0 + 56], fill=RED)
        centered(d, y0 + 15, str(i + 1), font("py", 28), BG, x0 + 12, 44)
        py, zh = x.get("pinyin") or "", x.get("zh") or ""
        centered(d, y0 + CELL + 18, py, fit(d, py, "py", 24, CELL - 30, 14), SOFT, x0, CELL)
        centered(d, y0 + CELL + 54, zh, fit(d, zh, "zh", 44, CELL - 30, 20), INK, x0, CELL)
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    img.save(out_path, "JPEG", quality=88)
    return out_path


def gen_panel(gd, scene, seed, use_poll, use_cf):
    """gen_doggy.py dagi provayderlar bilan bitta kadr. (bytes, provayder) yoki xato."""
    prompt = gd.STYLE.format(scene=scene)
    err = None
    if use_poll:
        try:
            return gd.run_pollinations(prompt, seed), "pollinations"
        except Exception as e:  # noqa
            err = e
    if use_cf:
        try:
            return gd.run(prompt, seed), "cloudflare"
        except Exception as e:  # noqa
            err = e
            if gd.is_nsfw(e):
                return gd.run(gd.SAFE_STYLE.format(scene=scene), seed + 1), "cloudflare"
    raise RuntimeError(err or "provayder yo'q")


SINGLE_FILES = ["tarix.json", "kino.json", "vaziyat.json"]   # bitta rasmli seriyalar


def single_posts(want, pub, force, limit=6):
    """Rasmi yo'q (yoki --ids bilan tanlangan) bitta rasmli postlar, eng yaqin sanadan."""
    out = []
    sd = os.path.join(ROOT, "data", "series")
    custom = []
    for f in sorted(os.listdir(sd)):
        try:
            d = json.load(open(os.path.join(sd, f), encoding="utf-8")) if f.endswith(".json") else {}
        except Exception:  # noqa
            d = {}
        if isinstance(d, dict) and d.get("custom") and d.get("images") and not d.get("disabled"):
            if d.get("draw") == "gemini" and not want:   # rasmlari Gemini'da chiziladi — Cloudflare o'zi chizmasin
                continue
            custom.append(f)
    for name in SINGLE_FILES + custom:
        path = os.path.join(sd, name)
        if not os.path.isfile(path):
            continue
        for p in json.load(open(path, encoding="utf-8")).get("posts") or []:
            if not (p.get("scene") and p.get("image")):
                continue
            if want:
                if p["id"] in want:
                    out.append(p)
            elif p["id"] not in pub and (force or not os.path.isfile(os.path.join(ROOT, p["image"]))):
                out.append(p)
    out.sort(key=lambda p: p.get("scheduled_at") or "9999")
    return out if want else out[:limit]


def flag_posts(doc, pub):
    """Dashboard buyruqlarini bajaradi (sahifani bo'lish, kadrni o'chirish). Qayta yig'iladigan post ID'larini qaytaradi."""
    out = set()
    for p in doc.get("posts") or []:
        if p.get("type") != "komiks" or p.get("id") in pub:
            continue
        pid, n = p["id"], len(p.get("panels") or [])
        page = p.get("page")
        if page and os.path.isfile(os.path.join(ROOT, page)) and (p.pop("split", False) or not all(
                os.path.isfile(os.path.join(RAW, f"{pid}-{i}.jpg")) for i in range(1, n + 1))):
            sys.path.insert(0, os.path.join(ROOT, "tools"))
            import komiks_page   # noqa
            os.makedirs(RAW, exist_ok=True)
            for i, im in enumerate(komiks_page.split(os.path.join(ROOT, page), n), 1):
                im.save(os.path.join(RAW, f"{pid}-{i}.jpg"), "JPEG", quality=90)
            print(f"✂️ {pid}: sahifa {n} kadrga bo'lindi")
            out.add(pid)
        pm = p.pop("panel_map", None)
        if pm:   # dashboard'da kadrlar o'chirildi/qo'shildi: [eski raqam yoki 0 (yangi)]
            old = {i: open(os.path.join(RAW, f"{pid}-{i}.jpg"), "rb").read()
                   for i in set(pm) if i and os.path.isfile(os.path.join(RAW, f"{pid}-{i}.jpg"))}
            for f in os.listdir(RAW) if os.path.isdir(RAW) else []:
                if f.startswith(f"{pid}-") and f.endswith(".jpg"):
                    os.remove(os.path.join(RAW, f))
            for n_new, i in enumerate(pm, 1):
                if i in old:
                    open(os.path.join(RAW, f"{pid}-{n_new}.jpg"), "wb").write(old[i])
            out.add(pid)
        for i in p.pop("redo_panels", []) or []:
            f = os.path.join(RAW, f"{pid}-{int(i)}.jpg")
            if os.path.isfile(f):
                os.remove(f)
            out.add(pid)
        if p.pop("rebuild", False):
            out.add(pid)
        p.pop("split", None)
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ids", default="")
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--max", type=int, default=2, help="bir ishga tushishda ko'pi bilan nechta komiks")
    ap.add_argument("--compose-only", action="store_true")
    ap.add_argument("--flagged-only", action="store_true", help="faqat dashboard buyruqlari (push'da)")
    a = ap.parse_args()

    doc = json.load(open(SERIES_F, encoding="utf-8"))
    pub = set()
    try:
        pub = {i.get("id") for i in json.load(open(os.path.join(ROOT, "data", "published.json"), encoding="utf-8")).get("items", [])}
    except Exception:  # noqa
        pass
    want = [i.strip() for i in a.ids.split(",") if i.strip()]
    # ✏️ Dashboard'dan kelgan buyruqlar (komiks.json ichida):
    #   "page": "assets/komiks_pages/<id>.jpg" — Gemini chizgan butun sahifa → kadrlarga bo'linadi
    #   "redo_panels": [2, 4] — shu kadrlar AI bilan qayta chiziladi
    #   "rebuild": true — matn o'zgardi, rasm qayta yig'iladi (kadrlar o'sha)
    flagged = flag_posts(doc, pub)
    posts = [p for p in doc.get("posts") or [] if p.get("type") == "komiks" and p.get("image")]
    if want:
        posts = [p for p in posts if p["id"] in want or p["id"] in flagged]
    else:
        posts = [p for p in posts if p["id"] not in pub
                 and (a.force or p["id"] in flagged or not os.path.isfile(os.path.join(ROOT, p["image"])))]
    posts.sort(key=lambda p: (p["id"] not in flagged, p.get("scheduled_at") or "9999"))
    if not want:
        posts = [p for p in posts if p["id"] in flagged] + ([] if a.flagged_only else [p for p in posts if p["id"] not in flagged][:a.max])
    singles = [] if a.flagged_only else single_posts(want, pub, a.force)
    if not posts and not singles:
        print("Rasmi yo'q komiks va tarix posti yo'q.")
        return

    gd = None
    if not a.compose_only:
        sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
        import gen_doggy as gd   # noqa — kalitlar va uslub shu yerda
        use_poll, use_cf = bool(gd.POLL_KEY), bool(gd.ACC and gd.TOK)
        if not (use_poll or use_cf):
            print("::error::Kalitlar yo'q (POLLINATIONS_API_KEY yoki CF_ACCOUNT_ID/CF_API_TOKEN)"); sys.exit(1)
    os.makedirs(RAW, exist_ok=True)
    done = fail = quota = 0
    for p in posts:
        pid = p["id"]
        paths = []
        for n, x in enumerate(p.get("panels") or [], 1):
            path = os.path.join(RAW, f"{pid}-{n}.jpg")
            paths.append(path)
            if os.path.exists(path) and not a.force or a.compose_only:
                continue
            seed = (sum(map(ord, pid)) * 131 + n * 7919) % 100000
            try:
                data, who = gen_panel(gd, x["scene"], seed, use_poll, use_cf)
                open(path, "wb").write(data)
                print(f"✅ {pid} kadr {n} [{who}]: {x['scene'][:60]}")
                time.sleep(2)
            except Exception as e:  # noqa
                fail += 1
                quota += "daily free allocation" in str(e) or "429" in str(e)[:12]
                print(f"::warning::{pid} kadr {n}: {str(e)[:300]}")
        if all(os.path.exists(x) for x in paths) and len(paths) in (3, 4, 5, 6):
            compose(p, paths, os.path.join(ROOT, p["image"]))
            done += 1
            print(f"🖼 {pid} → {p['image']}")
        else:
            print(f"⏳ {pid}: kadrlar to'liq emas — keyingi safar davom etadi")
    if flagged:
        open(SERIES_F, "w", encoding="utf-8").write(json.dumps(doc, ensure_ascii=False, indent=1))
        print(f"✏️ Dashboard buyruqlari bajarildi: {', '.join(sorted(flagged))}")
    # 📜 Bitta rasmli seriya postlari (tarix): "scene" → Doggy rasmi
    for p in singles:
        if a.compose_only:
            break
        seed = (sum(map(ord, p["id"])) * 131) % 100000
        try:
            data, who = gen_panel(gd, p["scene"], seed, use_poll, use_cf)
            out = os.path.join(ROOT, p["image"])
            os.makedirs(os.path.dirname(out), exist_ok=True)
            open(out, "wb").write(data)
            done += 1
            print(f"🖼 {p['id']} [{who}] → {p['image']}")
            time.sleep(2)
        except Exception as e:  # noqa
            fail += 1
            quota += "daily free allocation" in str(e) or "429" in str(e)[:12]
            print(f"::warning::{p['id']}: {str(e)[:300]}")
    print(f"Tayyor: {done}, xatolar: {fail}")
    if fail and quota == fail:
        print("ℹ️ AI kunlik limiti tugagan — ertaga davom etadi (xato emas)")
        return
    if fail and not done:
        sys.exit(1)


if __name__ == "__main__":
    main()
