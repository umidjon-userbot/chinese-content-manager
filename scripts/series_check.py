#!/usr/bin/env python3
"""⏳ Seriyalar zaxirasi: data/series/*.json da navbatda qancha post qolganini tekshiradi.

Biror seriya tugashiga oz qolsa — adminga (notify.py orqali) Telegram xabar yuboradi:
  • 21 kundan kam qolsa — haftada bir marta (dushanba kuni);
  • 7 kundan kam qolsa — har kuni;
  • rasmi hali yo'q komiks 3 kun ichida chiqishi kerak bo'lsa — har kuni.
Chegaralar: data/config.json → "series_warn_days" (21), "series_urgent_days" (7).

python3 scripts/series_check.py            — tekshirish va kerak bo'lsa xabar
python3 scripts/series_check.py --dry-run  — faqat ekranga chiqaradi
python3 scripts/series_check.py --force    — kun qanday bo'lmasin, holatni yuboradi
"""
import argparse
import json
import os
import sys
from datetime import datetime, timedelta, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
SERIES_DIR = os.path.join(DATA, "series")
TZ = timezone(timedelta(hours=5))  # Asia/Tashkent

NAMES = {
    "dialog": "💬 Kunlik dialog", "farq": "🤔 Farqi nima?", "xato": "❌ O'zbeklar ko'p qiladigan xato",
    "bushou": "🔤 Ieroglif kaliti", "ohang": "🎧 Ohang mashqi", "liangci": "📏 O'lchov so'zlari",
    "yizi": "🀄 Bir ieroglif, ko'p so'z", "mnemonika": "🧠 Ieroglif hikoyasi", "fanyi": "↔️ Antonim va sinonim",
    "komiks": "🐶 Doggy komiksi", "tarix": "📜 Tarix", "kino": "🎬 Kinodan bir ibora", "vaziyat": "🗣 Vaziyatli iboralar",
}
SKIP_TYPES = {"toc"}   # bir martalik postlar — zaxira hisoblanmaydi


def load(path, default):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except Exception:  # noqa
        return default


def parse_dt(s):
    try:
        dt = datetime.fromisoformat(str(s).replace("Z", "+00:00"))
        return dt if dt.tzinfo else dt.replace(tzinfo=TZ)
    except Exception:  # noqa
        return None


def check(now):
    """Har bir seriya fayli bo'yicha holat ro'yxati."""
    pub = {i.get("id") for i in load(os.path.join(DATA, "published.json"), {"items": []}).get("items", [])}
    out = []
    if not os.path.isdir(SERIES_DIR):
        return out
    for name in sorted(os.listdir(SERIES_DIR)):
        if not name.endswith(".json"):
            continue
        doc = load(os.path.join(SERIES_DIR, name), None)
        if not isinstance(doc, dict):
            out.append({"file": name, "name": name, "error": "JSON o'qilmadi"})
            continue
        if doc.get("disabled"):
            continue
        posts = [p for p in doc.get("posts") or [] if p.get("type") not in SKIP_TYPES]
        if not posts:
            continue
        typ = posts[0].get("type")
        left = sorted((parse_dt(p.get("scheduled_at")), p) for p in posts
                      if p.get("id") not in pub and p.get("status") in ("Approved", "Scheduled")
                      and parse_dt(p.get("scheduled_at")) and parse_dt(p.get("scheduled_at")) > now)
        last = left[-1][0] if left else None
        days = (last - now).days if last else 0
        no_img = [p.get("id") for dt, p in left
                  if p.get("image") and dt - now < timedelta(days=3)
                  and not os.path.isfile(os.path.join(ROOT, str(p["image"]).lstrip("/")))]
        out.append({"file": name, "type": typ, "name": NAMES.get(typ) or ((doc.get("meta") or {}).get("emoji", "") + " " + str(doc.get("title") or name)).strip(), "left": len(left), "days": days,
                    "last": last.astimezone(TZ).strftime("%d.%m.%Y") if last else "—", "no_image": no_img})
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--force", action="store_true")
    a = ap.parse_args()
    cfg = load(os.path.join(DATA, "config.json"), {}) or {}
    warn = int(cfg.get("series_warn_days") or 21)
    urgent = int(cfg.get("series_urgent_days") or 7)
    now = datetime.now(TZ)
    rows = check(now)

    alerts, is_urgent = [], False
    for r in rows:
        if r.get("error"):
            alerts.append(f"🛑 <b>{r['file']}</b>: {r['error']}"); is_urgent = True
            continue
        if r["days"] < urgent:
            alerts.append(f"🔴 <b>{r['name']}</b>: {r['left']} ta post qoldi, oxirgisi {r['last']} — <b>{r['days']} kun</b>")
            is_urgent = True
        elif r["days"] < warn:
            alerts.append(f"🟡 <b>{r['name']}</b>: {r['left']} ta post qoldi, oxirgisi {r['last']} — {r['days']} kun")
        if r["no_image"]:
            alerts.append(f"🖼 <b>{r['name']}</b>: rasmi hali yo'q — {', '.join(r['no_image'])}")
            is_urgent = True

    for r in rows:
        print(r)
    if not alerts and not a.force:
        print("Hamma seriyada zaxira yetarli.")
        return
    if not (is_urgent or now.weekday() == 0 or a.force):
        print("Ogohlantirish bor, lekin bugun dushanba emas va shoshilinch emas — xabar yuborilmaydi.")
        return
    full = [f"{('🟢' if r.get('days', 0) >= warn else '•')} {r['name']}: {r.get('left', '?')} ta, {r.get('last', '—')} gacha"
            for r in rows if not r.get("error")]
    text = "⏳ <b>Seriyalar zaxirasi</b>\n\n" + ("\n".join(alerts) if alerts else "Hammasi joyida.") \
        + "\n\n<b>Umumiy holat:</b>\n" + "\n".join(full) \
        + "\n\nYangi postlar qo'shish uchun data/series/ dagi faylni to'ldiring."
    if a.dry_run:
        print(text)
        return
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    from notify import notify
    notify(text, html=True, header="", link=False)


if __name__ == "__main__":
    main()
