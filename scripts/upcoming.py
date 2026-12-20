#!/usr/bin/env python3
"""📅 data/upcoming.json — bugungi va ertangi postlar + seriyalar zaxirasi (kichik fayl).

Telegram bot (Cloudflare Worker, worker/bot.js) /ertaga, /holat va kechki ro'yxat uchun shu faylni o'qiydi:
posts.json 2 MB — Worker'ning bepul tarifida uni har safar o'qishga vaqt yetmaydi.
upcoming.yml kuniga ikki marta yangilaydi (08:03 va 20:33).
"""
import json
import os
import sys
from datetime import datetime, timedelta

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import publish as P  # noqa: E402
import series_check  # noqa: E402

OUT = os.path.join(P.DATA, "upcoming.json")


def label(p):
    t = P.TYPES.get(p.get("type"), {})
    return f"{t.get('emoji', '▫️')} {t.get('uz', p.get('type'))} — {P.post_title(p)}".strip(" —")


def main():
    t = P.now()
    pub = {i.get("id") for i in P.load_json(P.PUB_F, {"items": []}).get("items", [])}
    allp = (P.load_json(P.POSTS_F, {"posts": []}).get("posts") or []) + P.load_series()
    days = {}
    for p in allp:
        dt = P.parse_dt(p.get("scheduled_at"))
        if not dt or p.get("status") not in P.SENDABLE or p.get("id") in pub:
            continue
        local = dt.astimezone(P.TZ)
        if 0 <= (local.date() - t.date()).days <= 2:
            days.setdefault(local.date().isoformat(), []).append(
                {"id": p["id"], "time": local.strftime("%H:%M"), "label": label(p)})
    for v in days.values():
        v.sort(key=lambda x: (x["time"], x["id"]))
    reserve = [{"name": r["name"], "type": r.get("type"), "left": r.get("left"), "last": r.get("last"), "days": r.get("days")}
               for r in series_check.check(datetime.now(series_check.TZ)) if not r.get("error")]
    doc = {"generated_at": P.iso(t), "days": days, "reserve": reserve}
    old = P.load_json(OUT, {})
    if {k: v for k, v in old.items() if k != "generated_at"} == {k: v for k, v in doc.items() if k != "generated_at"} \
            and str(old.get("generated_at", ""))[:10] == P.iso(t)[:10]:
        print("O'zgarish yo'q")
        return
    P.save_json(OUT, doc)
    print(f"upcoming.json: {', '.join(f'{k}: {len(v)} ta' for k, v in sorted(days.items()))}")


if __name__ == "__main__":
    main()
