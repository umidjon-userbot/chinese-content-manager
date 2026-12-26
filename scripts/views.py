#!/usr/bin/env python3
"""👁 Kanal ko'rishlarini yig'ish va «kamroq post» sinovini solishtirish.

Bot API ko'rishlar sonini bermaydi, shuning uchun kanalning ochiq sahifasi (t.me/s/<kanal>) o'qiladi.
Har kuni (views.yml):
  1) oxirgi 17 kundagi xabarlar ko'rishlari data/views.json ga yoziladi. Adolatli taqqoslash uchun
     har post 3 kunlik bo'lganda bir marta «v3» deb muhrlanadi (keyingi ko'rishlar unga qo'shilmaydi);
  2) data/config.json → "trial" bo'yicha sinov tugab, oxirgi postlar ham 3 kunlik bo'lgach, adminga hisobot boradi.

  python3 scripts/views.py              # odatiy
  python3 scripts/views.py --show       # hozirgi holatni ko'rsatish (xabar yubormaydi)
  python3 scripts/views.py --force      # hisobotni hozir yuborish
"""
import argparse
import html
import os
import re
import sys
import time
import urllib.request
from datetime import datetime, timedelta

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import publish as P  # noqa: E402

OUT_F = os.path.join(P.DATA, "views.json")
CHANNEL = os.environ.get("VIEWS_CHANNEL", "xiaogou_hsk")
KEEP_DAYS = 45
AGE = timedelta(hours=72)
NAMES = {"hsk": "HSK so'zi", "dialog": "Dialog", "farq": "Farqi nima?", "xato": "Xato", "fanyi": "Antonim/sinonim", "yizi": "Bir ieroglif", "liangci": "O'lchov so'zi",
         "mnemonika": "Ieroglif hikoyasi", "bushou": "Ieroglif kaliti", "ohang": "Ohang mashqi", "komiks": "Komiks", "kino": "Kino", "vaziyat": "Vaziyatli ibora", "tarix": "Tarix",
         "bayram": "Bayram", "soha": "Sohalar", "toc": "Mundarija"}


def num(s):
    s = s.strip().upper().replace(",", ".")
    k = {"K": 1000, "M": 1000000}.get(s[-1:], 1)
    try:
        return int(float(s.rstrip("KM")) * k)
    except ValueError:
        return None


def parse(page):
    """[(message_id, datetime, views)] — bitta sahifadagi xabarlar"""
    out = []
    for blk in re.split(r'(?=<div class="tgme_widget_message[ "][^>]*data-post=)', page)[1:]:
        m = re.search(r'data-post="[^"/]+/(\d+)"', blk)
        t = re.findall(r'<time[^>]*datetime="([^"]+)"', blk)
        v = re.search(r'tgme_widget_message_views">([^<]+)<', blk)
        if m and t and v and num(v.group(1)) is not None:
            out.append((int(m.group(1)), datetime.fromisoformat(t[-1]).astimezone(P.TZ), num(v.group(1))))
    return out


def fetch(since):
    got, before = {}, None
    for _ in range(80):
        url = f"https://t.me/s/{CHANNEL}" + (f"?before={before}" if before else "")
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0", "Accept-Language": "en"})
        with urllib.request.urlopen(req, timeout=30) as r:
            rows = parse(r.read().decode("utf-8", "replace"))
        new = [x for x in rows if x[0] not in got]
        if not new:
            break
        got.update({x[0]: x for x in new})
        first = min(new)
        if first[1] < since or first[0] <= 1:
            break
        before = first[0]
        time.sleep(1)
    return got


def days(a, b):
    return [a + timedelta(days=i) for i in range((b - a).days + 1)]


def summary(items, a, b):
    """a..b (sana) oralig'idagi postlar: soni, o'rtacha ko'rish, turlar bo'yicha"""
    # faqat 3–5 kunligida o'lchanganlar: kattaroq yoshdagi post ko'rishni ko'proq yig'gan bo'ladi, taqqoslash adolatsiz chiqadi
    L = [x for x in items if a <= x["at"][:10] <= b and x.get("v3") is not None and x.get("age", 9) <= 5]
    by = {}
    for x in L:
        by.setdefault(x["type"], []).append(x["v3"])
    n = len({x["at"][:10] for x in L}) or 1
    tot = sum(x["v3"] for x in L)
    return {"n": len(L), "days": n, "per_day": len(L) / n, "avg": tot / len(L) if L else 0, "sum_day": tot / n,
            "types": sorted(((k, len(v), sum(v) / len(v)) for k, v in by.items()), key=lambda z: -z[2])}


def members(a, b):
    """Haftalik qo'shilgan/chiqqan (dushanbadan boshlanadigan to'liq haftalar)"""
    st = P.load_json(os.path.join(P.DATA, "stats.json"), {}).get("members") or {}
    bs = P.load_json(os.path.join(P.DATA, "bot_state.json"), {}).get("members") or {}
    ks = {"{}-W{:02d}".format(*d.isocalendar()[:2]) for d in days(datetime.fromisoformat(a), datetime.fromisoformat(b))}
    return {k: sum((s.get(w) or {}).get(k, 0) for s in (st, bs) for w in ks) for k in ("joined", "left")}


def text(tr, base, tri, mb, mt):
    f = lambda x: f"{x:.1f}".rstrip("0").rstrip(".")  # noqa: E731
    d = lambda a, b: f" ({'+' if b >= a else ''}{round((b - a) / a * 100)}%)" if a else ""  # noqa: E731
    L = ["🧪 <b>«Kamroq post» sinovi natijasi</b>", f"Oldin: {tr['base_from'][5:]} — {tr['base_to'][5:]} · Sinov: {tr['from'][5:]} — {tr['to'][5:]}", "",
         f"📤 Kuniga post: <b>{f(base['per_day'])} → {f(tri['per_day'])}</b>",
         f"👁 Bitta postga ko'rish: <b>{f(base['avg'])} → {f(tri['avg'])}</b>{d(base['avg'], tri['avg'])}",
         f"👁 Kunlik jami ko'rish: {f(base['sum_day'])} → {f(tri['sum_day'])}{d(base['sum_day'], tri['sum_day'])}",
         f"👥 2 haftada: ➕ qo'shildi {mb['joined']} → {mt['joined']}, ➖ chiqdi {mb['left']} → {mt['left']}", ""]
    if tri["types"]:
        L.append("🏆 <b>Sinovda eng ko'p ko'rilgan turlar</b>")
        L += [f"{i + 1}. {html.escape(NAMES.get(k, k))} — {f(v)} ({n} ta)" for i, (k, n, v) in enumerate(tri["types"][:6])]
    L += ["", "ℹ️ Har post 3–5 kunligida o'lchangan. Bayram kunlari va ta'til ham ta'sir qilgan bo'lishi mumkin.",
          "", "Sinovdan keyin jadval kuniga 10 ta HSK postiga qaytgan. Kamroq variantni qoldirish — dashboard → Jadval rejasi."]
    return "\n".join(L)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--show", action="store_true")
    ap.add_argument("--force", action="store_true")
    a = ap.parse_args()
    t = P.now()
    doc = P.load_json(OUT_F, {"posts": {}})
    posts = doc.setdefault("posts", {})
    pub = {int(x["message_id"]): x for x in P.load_json(P.PUB_F, {"items": []}).get("items", []) if x.get("message_id")}
    got = fetch(t - timedelta(days=17))
    P.log(f"o'qildi: {len(got)} xabar")
    if not got:
        raise SystemExit("Kanal sahifasidan hech narsa o'qilmadi")
    for mid, (_, at, v) in got.items():
        it = pub.get(mid)
        if not it:
            continue
        x = posts.setdefault(it["id"], {"type": it.get("type") or "?", "at": at.strftime("%Y-%m-%dT%H:%M")})
        x["last"] = v
        if t - at >= AGE and x.get("v3") is None:
            x["v3"] = v
            x["age"] = round((t - at).total_seconds() / 86400, 1)
    lim = (t - timedelta(days=KEEP_DAYS)).strftime("%Y-%m-%d")
    for k in [k for k, x in posts.items() if x["at"][:10] < lim]:
        posts.pop(k)
    doc["updated_at"] = t.strftime("%Y-%m-%dT%H:%M")
    items = list(posts.values())
    tr = (P.load_json(P.CONFIG_F, {}) or {}).get("trial") if hasattr(P, "CONFIG_F") else P.load_json(os.path.join(P.DATA, "config.json"), {}).get("trial")
    if tr:
        base, tri = summary(items, tr["base_from"], tr["base_to"]), summary(items, tr["from"], tr["to"])
        msg = text(tr, base, tri, members(tr.get("members_from") or tr["base_from"], tr["base_to"]), members(tr["from"], tr["to"]))
        ready = t.date() > (datetime.fromisoformat(tr["to"]) + timedelta(days=3)).date()
        if a.show:
            P.log(msg)
            P.log("Oldingi davr turlari: " + ", ".join(f"{NAMES.get(k, k)} {v:.1f} ({n})" for k, n, v in base["types"]))
        elif a.force or (ready and doc.get("reported") != tr["from"]):
            from notify import notify
            notify(msg, os.environ.get("TELEGRAM_BOT_TOKEN", "").strip(), html=True, header="🐶 Daily Chinese with Doggy", link=False)
            if not a.force:
                doc["reported"] = tr["from"]
    P.save_json(OUT_F, doc)


if __name__ == "__main__":
    main()
