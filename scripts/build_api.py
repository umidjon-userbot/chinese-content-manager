"""Saytga oddiy "API" — statik JSON fayllar yasaydi (GitHub Pages deploy vaqtida).

    python3 scripts/build_api.py _site

Natija:
    _site/api/index.json   — umumiy ma'lumot va manzillar ro'yxati
    _site/api/words.json   — barcha HSK so'zlari
    _site/api/hsk1.json …  — har bir daraja alohida
"""
import json, os, re, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "_site"), "api")
SITE = "https://umidjon-userbot.github.io/chinese-content-manager/"
RAW = "https://raw.githubusercontent.com/umidjon-userbot/chinese-content-manager/main/"

data = json.load(open(os.path.join(ROOT, "data", "posts.json"), encoding="utf-8"))
doggy_dir = os.path.join(ROOT, "assets", "doggy", "raw")
doggy = set(os.listdir(doggy_dir)) if os.path.isdir(doggy_dir) else set()

words = []
for p in data["posts"]:
    if not re.fullmatch(r"hsk\d-\d+", p.get("id", "")):   # faqat HSK lug'at postlari
        continue
    m = re.search(r"(\d+)\s*/\s*(\d+)", p.get("title_zh") or "")
    img = p.get("image")
    dg = f"{p['id']}.jpg"
    words.append({
        "id": p["id"],
        "level": p["hsk_level"],
        "n": int(m.group(1)) if m else None,
        "hanzi": p.get("hanzi"),
        "pinyin": p.get("pinyin"),
        "uz": p.get("translation_uz"),
        "izoh": p.get("explanation_uz"),
        "examples": p.get("examples") or [],
        "card": SITE + img if img and not img.startswith("http") else img,
        "doggy": RAW + "assets/doggy/raw/" + dg if dg in doggy else None,
        "scheduled_at": p.get("scheduled_at"),
        "status": p.get("status"),
    })
words.sort(key=lambda w: (w["level"], w["n"] or 0))

os.makedirs(OUT, exist_ok=True)
def dump(name, obj):
    with open(os.path.join(OUT, name), "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))

levels = sorted({w["level"] for w in words})
dump("words.json", {"updated_at": data.get("updated_at"), "count": len(words), "words": words})
for lv in levels:
    ws = [w for w in words if w["level"] == lv]
    dump(f"hsk{lv}.json", {"level": lv, "count": len(ws), "words": ws})
dump("index.json", {
    "name": "Daily Chinese with Doggy — API",
    "updated_at": data.get("updated_at"),
    "count": len(words),
    "levels": {f"hsk{lv}": {"count": sum(w["level"] == lv for w in words),
                            "with_card": sum(w["level"] == lv and bool(w["card"]) for w in words),
                            "url": SITE + f"api/hsk{lv}.json"} for lv in levels},
    "all": SITE + "api/words.json",
})
print(f"API: {len(words)} so'z, darajalar: {levels}")
