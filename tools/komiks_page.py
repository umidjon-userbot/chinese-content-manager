#!/usr/bin/env python3
"""Gemini (yoki boshqa) chizgan BUTUN komiks sahifasini kadrlarga bo'lib, komiks seriyasiga qo'shadi.

python3 tools/komiks_page.py sahifa.jpg komiks-10          — data/drafts/komiks_pages_draft.json dan matn oladi
python3 tools/komiks_page.py sahifa.jpg komiks-10 --date 2027-01-30   — chiqish sanasi (16:30)
python3 tools/komiks_page.py sahifa.jpg komiks-10 --preview           — faqat kadrlarni kesib, /tmp ga ko'rsatadi

Sahifa: 2 ustunli to'r (4 kadr = 2×2, 6 kadr = 2×3), kadrlar orasida oq oraliq yoki qora chegara.
Natija: assets/images/komiks/raw/<id>-<n>.jpg (1024×1024), assets/images/komiks/<id>.jpg (gen_komiks.compose),
        data/series/komiks.json ga post (bor bo'lsa — kadr matnlari draftdan yangilanadi).
"""
import argparse, json, os, sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "scripts"))
import gen_komiks as GK  # noqa
from PIL import Image  # noqa

ROOT = GK.ROOT
DRAFT = os.path.join(ROOT, "data", "drafts", "komiks_pages_draft.json")


def segments(profile, n, min_len):
    """profile: har bir qator/ustundagi 'rasm' ulushi. n ta eng katta uzluksiz bo'lakni topadi."""
    on = [v > 0.002 for v in profile]   # oraliq — deyarli butunlay oq ustun/qator
    segs, start = [], None
    for i, v in enumerate(on + [False]):
        if v and start is None:
            start = i
        elif not v and start is not None:
            if i - start >= min_len:
                segs.append((start, i))
            start = None
    segs.sort(key=lambda s: s[1] - s[0], reverse=True)
    return sorted(segs[:n])


def split(path, n):
    img = Image.open(path).convert("RGB")
    W, H = img.size
    g = img.convert("L")
    px = g.load()
    rows = (n + 1) // 2
    # oq oraliq: ustun/qator bo'yicha "oq bo'lmagan" piksellar ulushi
    step = 2
    col = [sum(px[x, y] < 235 for y in range(0, H, step)) / (H / step) for x in range(W)]
    cs = segments(col, 2, W // 6)
    boxes = []
    if len(cs) == 2:
        for (x0, x1) in cs:
            sub = [sum(px[x, y] < 235 for x in range(x0, x1, step)) / ((x1 - x0) / step) for y in range(H)]
            rs = segments(sub, rows, H // (rows * 3))
            if len(rs) != rows:
                boxes = []
                break
            boxes.append([(x0, y0, x1, y1) for (y0, y1) in rs])
    if not boxes:   # aniqlanmadi — teng bo'lib kesamiz
        print("⚠️ Oraliqlar aniqlanmadi — sahifa teng bo'laklarga kesildi")
        cw, rh = W // 2, H // rows
        boxes = [[(c * cw, r * rh, (c + 1) * cw, (r + 1) * rh) for r in range(rows)] for c in range(2)]
    out = []
    for r in range(rows):
        for c in range(2):
            if len(out) < n:
                x0, y0, x1, y1 = boxes[c][r]
                ins = max(4, (x1 - x0) // 60)   # chegara chizig'ini kesib tashlash
                p = img.crop((x0 + ins, y0 + ins, x1 - ins, y1 - ins))
                side = max(p.size)
                sq = Image.new("RGB", (side, side), (255, 255, 255))
                sq.paste(p, ((side - p.width) // 2, (side - p.height) // 2))
                out.append(sq.resize((1024, 1024), Image.LANCZOS))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("page"); ap.add_argument("id")
    ap.add_argument("--date"); ap.add_argument("--time", default="16:30")
    ap.add_argument("--preview", action="store_true")
    a = ap.parse_args()
    drafts = {d["id"]: d for d in json.load(open(DRAFT))} if os.path.exists(DRAFT) else {}
    doc = json.load(open(GK.SERIES_F))
    post = next((p for p in doc["posts"] if p["id"] == a.id), None)
    d = drafts.get(a.id)
    if not post and not d:
        sys.exit(f"{a.id}: na komiks.json da, na draftda bor")
    n = len((d or post)["panels"])
    panels = split(a.page, n)
    if a.preview:
        for i, p in enumerate(panels, 1):
            p.save(f"/tmp/{a.id}-{i}.jpg", quality=88)
        print(f"/tmp/{a.id}-1..{n}.jpg"); return
    os.makedirs(GK.RAW, exist_ok=True)
    paths = []
    for i, p in enumerate(panels, 1):
        path = os.path.join(GK.RAW, f"{a.id}-{i}.jpg"); p.save(path, "JPEG", quality=90); paths.append(path)
    if not post:
        post = {"id": a.id, "type": "komiks", "title_zh": d["title_zh"], "title_pinyin": d.get("title_pinyin", ""),
                "title_uz": d["title_uz"], "panels": [], "vocab": d.get("vocab", []), "tags": ["DoggyKomiks"],
                "image": f"assets/images/komiks/{a.id}.jpg", "status": "Scheduled", "scheduled_at": None}
        doc["posts"].append(post)
    if d:
        post["panels"] = d["panels"]
    if a.date:
        post["scheduled_at"] = f"{a.date}T{a.time}:00+05:00"
    GK.compose(post, paths, os.path.join(ROOT, post["image"]))
    open(GK.SERIES_F, "w").write(json.dumps(doc, ensure_ascii=False, indent=1))
    print(f"🖼 {a.id}: {n} kadr → {post['image']}  (chiqishi: {post.get('scheduled_at') or 'SANA YOʻQ — --date bering'})")


if __name__ == "__main__":
    main()
