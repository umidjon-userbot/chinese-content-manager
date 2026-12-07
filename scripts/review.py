#!/usr/bin/env python3
"""🔁 "Eslaysizmi?" — oraliqli takrorlash posti.

Har kuni kechqurun (20:30 dan keyin, kuniga bir marta) kanalga 7 kun va 30 kun oldin
chiqqan HSK so'zlarining qisqa ro'yxatini yuboradi. Tarjima yashirin (spoiler) bo'ladi —
o'quvchi avval o'zi eslab ko'radi, keyin bosib tekshiradi.

  python3 scripts/review.py              # publish.yml ichida har safar chaqiriladi
  python3 scripts/review.py --force      # vaqt va "bugun yuborilgan"dan qat'i nazar
  python3 scripts/review.py --dry-run    # faqat matnni ko'rsatadi

Holat data/stats.json dagi "review_last_date" da saqlanadi.
"""
import argparse
import os
import sys
from datetime import timedelta

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import publish as P  # noqa: E402

STATS_F = os.path.join(P.DATA, "stats.json")
SEND_AFTER = (20, 30)   # Toshkent vaqti
PER_SECTION = 12
SECTIONS = [(7, "1 hafta oldin"), (30, "1 oy oldin")]


def published_on(posts, day):
    out = []
    for p in posts:
        if p.get("status") != "Published" or p.get("type") != "hsk" or not p.get("hanzi"):
            continue
        dt = P.parse_dt(p.get("published_at"))
        if dt and dt.astimezone(P.TZ).date() == day:
            out.append(p)
    out.sort(key=lambda p: P.parse_dt(p.get("published_at")))
    return out


def build_text(posts, today):
    parts = ["🔁 <b>Eslaysizmi? | 复习</b>", "", "Avval o'zingiz eslang, keyin yashirin tarjimani bosib tekshiring 👇"]
    total = 0
    for days, label in SECTIONS:
        items = published_on(posts, today - timedelta(days=days))[:PER_SECTION]
        if not items:
            continue
        parts += ["", f"📅 <b>{label}</b>"]
        for p in items:
            line = f"• <b>{P.esc(p['hanzi'])}</b>"
            if p.get("pinyin"):
                line += f" — <i>{P.esc(p['pinyin'])}</i>"
            if p.get("translation_uz"):
                line += f" — <tg-spoiler>{P.esc(p['translation_uz'])}</tg-spoiler>"
            parts.append(line)
            total += 1
    if not total:
        return None
    parts += ["", "#takrorlash #复习"]
    foot = P.footer_line()
    if foot:
        parts += ["", foot]
    return "\n".join(parts)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()

    t = P.now()
    today = t.date()
    stats = P.load_json(STATS_F, {}) or {}
    if not a.force:
        if (t.hour, t.minute) < SEND_AFTER:
            return
        if stats.get("review_last_date") == today.isoformat():
            return

    posts = P.load_json(P.POSTS_F, {"posts": []}).get("posts", [])
    text = build_text(posts, today)
    if a.dry_run:
        P.log(text or "(takrorlash uchun so'z yo'q)")
        return
    if text:
        token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
        chat_id = os.environ.get("TELEGRAM_CHANNEL_ID", "").strip()
        P._TOKEN = token
        if not (token and chat_id):
            P.log("::warning::Secrets yo'q — takrorlash posti yuborilmadi")
            return
        try:
            P.send_with_retry(token, "sendMessage", {
                "chat_id": chat_id, "text": text, "parse_mode": "HTML", "disable_web_page_preview": True,
            })
            P.log("🔁 Takrorlash posti yuborildi")
        except P.TgError as e:
            P.log(f"::warning::Takrorlash posti yuborilmadi: {e}")
            return
    else:
        P.log("Bugun takrorlash uchun so'z yo'q")
    stats["review_last_date"] = today.isoformat()
    P.save_json(STATS_F, stats)


if __name__ == "__main__":
    main()
