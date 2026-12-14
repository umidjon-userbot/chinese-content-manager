#!/usr/bin/env python3
"""📖 @rest_osbot lug'ati: data/dict/NN.json (64 bo'lak) + data/dict/chars.json (ieroglif → pinyin).

Manba: posts.json (HSK so'zlari) va seriyalar (words/nouns/vocab). Bot (worker/rest.js) so'zning
birinchi ieroglifi bo'yicha bitta kichik bo'lakni o'qiydi — bepul Worker uchun yengil.
chars.json — lug'atda yo'q ieroglif uchun pinyin (pypinyin; 3755 ta keng tarqalgan + bizdagilar).
upcoming.yml kuniga ikki marta yangilaydi.
"""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import publish as P  # noqa: E402

OUT = os.path.join(P.DATA, "dict")
N = 64
CHANNEL = "xiaogou_hsk"


def shard(h):
    return ord(h[0]) % N


def main():
    pub = {i.get("id"): i for i in P.load_json(P.PUB_F, {"items": []}).get("items", [])}
    d = {}

    def add(h, py, uz, **extra):
        h = (h or "").strip()
        if not h or not py or not uz or not any("一" <= c <= "鿿" for c in h):
            return
        e = d.setdefault(h, {"h": h, "p": py, "u": uz})
        for k, v in extra.items():
            if v and k not in e:
                e[k] = v

    for p in P.load_json(P.POSTS_F, {"posts": []}).get("posts") or []:
        if p.get("hanzi") and p.get("pinyin") and (p.get("translation_uz") or p.get("meaning_uz")):
            ex = (p.get("examples") or [{}])[0]
            it = pub.get(p.get("id")) or {}
            mid = it.get("message_id") or (p.get("message_id") if p.get("status") == "Published" else None)
            add(p["hanzi"], p["pinyin"], p.get("translation_uz") or p.get("meaning_uz"),
                l=p.get("hsk_level"), x=(p.get("explanation_uz") or "")[:200] or None,
                e=[ex.get("zh"), ex.get("pinyin"), ex.get("uz")] if ex.get("zh") else None,
                m=f"https://t.me/{CHANNEL}/{mid}" if mid else None)
    for p in P.load_series():
        for k in ("words", "nouns", "vocab"):
            for w in p.get(k) or []:
                add(w.get("hanzi"), w.get("pinyin"), w.get("uz"))

    shards = [{} for _ in range(N)]
    for h, e in d.items():
        shards[shard(h)][h] = e
    os.makedirs(OUT, exist_ok=True)
    for i, s in enumerate(shards):
        with open(os.path.join(OUT, f"{i:02d}.json"), "w", encoding="utf-8") as f:
            json.dump(s, f, ensure_ascii=False, separators=(",", ":"), sort_keys=True)

    build_topics(pub)

    # Ieroglif → pinyin (lug'atda yo'q so'zlar uchun)
    try:
        from pypinyin import pinyin, Style
    except ImportError:
        print("::warning::pypinyin yo'q — chars.json yangilanmadi")
    else:
        chars = set("".join(d))
        for b in range(0xB0, 0xD8):          # GB2312 1-daraja: 3755 ta keng tarqalgan ieroglif
            for c in range(0xA1, 0xFF):
                try:
                    chars.add(bytes([b, c]).decode("gb2312"))
                except UnicodeDecodeError:
                    pass
        cp = {c: pinyin(c, style=Style.TONE)[0][0] for c in sorted(chars) if "一" <= c <= "鿿"}
        with open(os.path.join(OUT, "chars.json"), "w", encoding="utf-8") as f:
            json.dump(cp, f, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
        print(f"chars.json: {len(cp)} ta ieroglif")
    print(f"Lug'at: {len(d)} ta so'z, {N} bo'lak")


def _texts(v, out):
    """Postdagi barcha matnlarni yig'adi (qidiruv uchun)."""
    if isinstance(v, str):
        out.append(v)
    elif isinstance(v, dict):
        for k, x in v.items():
            if k not in ("id", "image", "gif", "audio", "scheduled_at", "status", "sources", "note_admin", "_series", "link",
                         "examples", "quiz", "lines", "dialog", "created_at", "updated_at", "sent_at", "text_override", "zh", "pinyin", "zh_pinyin"):
                _texts(x, out)
    elif isinstance(v, list):
        for x in v:
            _texts(x, out)


def build_topics(pub):
    """data/dict/topics.json — kanalda chiqqan postlar (havola bilan) mavzu bo'yicha qidirish uchun."""
    src = {p.get("id"): p for p in (P.load_json(P.POSTS_F, {"posts": []}).get("posts") or [])}
    src.update({p.get("id"): p for p in P.load_series()})
    out = []
    for it in pub.values():
        mid = it.get("message_id")
        p = src.get(it.get("id"))
        if not mid or not p:
            continue
        parts = []
        _texts(p, parts)
        s = " ".join(parts).lower()
        for a in "ʼ‘’`ʻ":
            s = s.replace(a, "'")
        uz = (p.get("translation_uz") or p.get("meaning_uz") or p.get("meaning") or p.get("title") or p.get("uz") or "")
        out.append({"m": mid, "t": str(P.post_title(p))[:40], "p": p.get("pinyin") or "", "u": str(uz)[:60],
                    "k": p.get("type") or "", "s": s[:1500]})
    out.sort(key=lambda x: -x["m"])
    with open(os.path.join(OUT, "topics.json"), "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    print(f"topics.json: {len(out)} ta post")


if __name__ == "__main__":
    main()
