#!/usr/bin/env python3
"""🔀 多音字 («Bitta ieroglif, ikki o'qilish») seriyasi uchun rasm kartalari.

    python3 tools/cards/make_duoyin.py                    # rasmi yo'q, hali chiqmagan postlar
    python3 tools/cards/make_duoyin.py --ids duoyin-01    # shu postlar qayta chiziladi

Yangi rasm CHIZDIRILMAYDI (AI limiti sarflanmaydi): har o'qilish uchun kanaldagi tayyor Doggy rasmi topiladi.
Sarlavha «行 — xíng / háng» ko'rinishida bo'lishi kerak. Har o'qilishga:
  1) postdagi so'zlar tartibi bilan: so'zning o'z rasmi yoki shu ieroglifning (shu o'qilishdagi) rasmi,
  2) shu o'qilishli boshqa HSK so'zining rasmi, 3) umumiy Doggy. Mosrog'i bo'lsa — PICK ga yoziladi.
Qo'lda qo'yilgan rasmga tegilmaydi (fayl bor bo'lsa o'tkazib yuboriladi).
"""
import argparse
import json
import os
import re
import subprocess
import sys
import unicodedata

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, HERE)
from make_cards import RAW, TMP, cutout  # noqa: E402

# Qo'lda tanlangan rasmlar (avtomatik topilgani so'zga mos kelmaganda yoki doskasida soxta yozuv bo'lganda)
PICK = {
    "duoyin-07": {"zhī": ("一只猫", "hsk1-119")},
    "duoyin-10": {"jiāo": ("教汉语", "hsk1-107")},
    "duoyin-11": {"biàn": ("便利店", "hsk5-2059")},
    "duoyin-19": {"shù": ("人数", "hsk4-1611")},
    "duoyin-21": {"bèi": ("背单词", "hsk5-2036")},
}
MASCOTS = ["mascot_heart.png", "mascot_sun.png", "mascot_glasses.png"]
SYL = re.compile(r"(?:zh|ch|sh|[bpmfdtnlgkhjqxrzcsyw])?(?:iang|iong|uang|ang|eng|ing|ong|ian|iao|uai|uan|van|ai|ei|ao|ou|an|en|er|ia|ie|iu|in|ua|uo|ui|un|ue|ve|vn|a|o|e|i|u|v)(?![aeiouv])")


def nfc(s):
    return unicodedata.normalize("NFC", str(s or "")).lower()


def syllables(py):
    """'zìxíngchē' → ['zì', 'xíng', 'chē'] (ton belgilari bilan)."""
    out = []
    for part in re.split(r"[^a-zü\u00c0-\u024f]+", nfc(py)):
        plain = "".join(unicodedata.normalize("NFD", c.replace("ü", "v") if c in "üǖǘǚǜ" else c)[0] if c not in "üǖǘǚǜ" else "v" for c in part)
        i = 0
        while i < len(plain):
            m = SYL.match(plain, i)
            if not m:   # erizatsiya r (huór) yoki noma'lum belgi
                i += 1
                continue
            out.append(part[m.start():m.end()])
            i = m.end()
    return out


def reading_at(hanzi, py, char):
    """So'zdagi shu ieroglifning o'qilishi (ton belgisi bilan) yoki None."""
    s = syllables(py)
    for hs in ([c for c in hanzi if "\u4e00" <= c <= "\u9fff"], [c for c in hanzi if "\u4e00" <= c <= "\u9fff" and c != "儿"]):
        if len(hs) == len(s) and char in hs:
            return s[hs.index(char)]
    return None


def short(uz):
    t = re.split(r"[;,(/]", str(uz or ""))[0].strip(" …")
    return t if len(t) <= 26 else t[:25].rstrip() + "…"


def parse_title(t):
    m = re.match(r"\s*([\u4e00-\u9fff])\s*[—–-]\s*(.+)$", str(t or ""))
    return (m.group(1), [x.strip() for x in m.group(2).split("/") if x.strip()][:3]) if m else (None, [])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ids", default="")
    ap.add_argument("--count", action="store_true", help="faqat nechta karta kerakligini chiqaradi")
    a = ap.parse_args()
    want = {i.strip() for i in a.ids.split(",") if i.strip()}
    load = lambda *p: json.load(open(os.path.join(ROOT, "data", *p), encoding="utf-8"))  # noqa: E731
    posts = load("series", "duoyin.json").get("posts") or []
    pub = {i.get("id") for i in load("published.json").get("items", [])}
    hsk = [p for p in load("posts.json")["posts"] if re.fullmatch(r"hsk\d-\d+", p["id"]) and os.path.isfile(os.path.join(RAW, p["id"] + ".jpg"))]
    exact = {}
    for p in hsk:
        exact.setdefault((p["hanzi"], nfc(p["pinyin"]).replace(" ", "")), p["id"])
    os.makedirs(TMP, exist_ok=True)
    cards, bad, todo = [], 0, 0
    for p in posts:
        img = str(p.get("image") or "")
        if want and p["id"] not in want or not re.fullmatch(r"assets/images/custom/[\w-]+\.jpg", img):
            continue
        if not want and (p["id"] in pub or os.path.isfile(os.path.join(ROOT, img))):
            continue
        todo += 1
        if a.count:
            continue
        char, reads = parse_title(p.get("title"))
        if not char or len(reads) < 2:
            print(f"::warning::{p['id']}: sarlavha «行 — xíng / háng» ko'rinishida emas — karta yasalmadi"); bad += 1
            continue
        rows, used = [], set()
        for n, r in enumerate(reads):
            mine = [w for w in p.get("words") or [] if reading_at(w.get("hanzi") or "", w.get("pinyin"), char) == nfc(r)]
            pick = None
            hand = PICK.get(p["id"], {}).get(r)
            w = next((x for x in mine if hand and x["hanzi"] == hand[0]), None)
            if w and os.path.isfile(os.path.join(RAW, hand[1] + ".jpg")):   # so'z postdan olib tashlangan bo'lsa — avtomatik
                pick = (w, hand[1])
            for w in [] if pick else mine:
                src = exact.get((w["hanzi"], nfc(w["pinyin"]).replace(" ", ""))) or exact.get((char, nfc(r)))
                if src and src not in used:
                    pick = (w, src)
                    break
            if pick:
                word, src = pick
            else:
                same = [x for x in hsk if char in x["hanzi"] and x["id"] not in used and reading_at(x["hanzi"], x["pinyin"], char) == nfc(r)]
                same.sort(key=lambda x: (len(x["hanzi"]), x["id"]))
                src = same[0]["id"] if same else None
                word = mine[0] if mine else {"hanzi": same[0]["hanzi"], "uz": same[0].get("translation_uz")} if same else {"hanzi": char, "uz": ""}
            if src:
                used.add(src); png = os.path.join(TMP, f"{src}.png"); cutout(os.path.join(RAW, src + ".jpg"), png)
                im = Image.open(png); box = im.getchannel("A").point(lambda v: 255 if v > 40 else 0).getbbox()
                if box:
                    im.crop(box).save(png)
            else:
                png = os.path.join(HERE, MASCOTS[n])
            rows.append({"pinyin": r, "word": word["hanzi"], "uz": short(word.get("uz")), "img": "file://" + png})
            print(f"{p['id']} {char} {r}: {word['hanzi']} ← {src or 'umumiy Doggy'}")
        cards.append({"id": p["id"], "char": char, "readings": rows, "out": img})
    if a.count:
        print(todo); return
    if not cards:
        print("Yangi karta kerak emas"); return
    jf = os.path.join(TMP, "duoyin.json")
    json.dump(cards, open(jf, "w", encoding="utf-8"), ensure_ascii=False)
    subprocess.run(["node", os.path.join(HERE, "render_duoyin.js"), jf], check=True, cwd=HERE)
    for c in cards:
        dst = os.path.join(ROOT, c["out"]); os.makedirs(os.path.dirname(dst), exist_ok=True)
        Image.open(os.path.join(TMP, c["id"] + ".png")).convert("RGB").save(dst, quality=85)
    print(f"Tayyor: {len(cards)} ta karta" + (f", {bad} ta postda sarlavha noto'g'ri" if bad else ""))


if __name__ == "__main__":
    main()
