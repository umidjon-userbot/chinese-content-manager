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


def postponed_map():
    """Bot orqali surilgan postlar: {id: yangi vaqt (ISO)}"""
    st = P.load_json(os.path.join(P.DATA, "bot_state.json"), {}) or {}
    return {k: v for k, v in (st.get("postponed") or {}).items() if P.parse_dt(v)}


def image_of(p):
    """Post rasmi (repo ichidagi yo'l). HSK karta rasmi hali yasalmagan bo'lsa ham, qayerda bo'lishi ma'lum."""
    img = str(p.get("image") or "").strip()
    if img and not img.lower().startswith("http"):
        return img.lstrip("/")
    if not img and p.get("type") == "hsk":
        return f"assets/images/{p['id']}.jpg"
    return None


def problems(p):
    out = []
    try:
        n = P.tg_length(P.format_post(p))
        if n > P.TG_LIMIT:
            out.append(f"matn juda uzun ({n}/{P.TG_LIMIT})")
    except Exception as e:  # noqa
        out.append(f"matn yasalmadi: {str(e)[:60]}")
    if p.get("type") == "hsk" and not (p.get("translation_uz") or p.get("text_override")):
        out.append("tarjima yo'q")
    return out


def main():
    t = P.now()
    pub_items = P.load_json(P.PUB_F, {"items": []}).get("items", [])
    pub = {i.get("id") for i in pub_items}
    posts = P.load_json(P.POSTS_F, {"posts": []}).get("posts") or []
    allp = posts + P.load_series()
    moved = postponed_map()
    days = {}
    for p in allp:
        dt = P.parse_dt(moved.get(p.get("id")) or p.get("scheduled_at"))
        if not dt or p.get("status") not in P.SENDABLE or p.get("id") in pub:
            continue
        local = dt.astimezone(P.TZ)
        if 0 <= (local.date() - t.date()).days <= 2:
            it = {"id": p["id"], "time": local.strftime("%H:%M"), "at": P.iso(local), "label": label(p)}
            img = image_of(p)
            if img:
                it["image"] = img
            pr = problems(p)
            if pr:
                it["problems"] = pr
            if p.get("id") in moved:
                it["moved"] = True
            days.setdefault(local.date().isoformat(), []).append(it)
    for v in days.values():
        v.sort(key=lambda x: (x["time"], x["id"]))
    reserve = [{"name": r["name"], "type": r.get("type"), "left": r.get("left"), "last": r.get("last"), "days": r.get("days")}
               for r in series_check.check(datetime.now(series_check.TZ)) if not r.get("error")]
    # Bugungi natija (ertalabki xabarda "kecha" sifatida ko'rinadi)
    today = t.date().isoformat()
    sent = [i for i in pub_items if str(i.get("sent_at", ""))[:10] == today]
    failed = [{"id": p["id"], "error": str(p.get("last_error") or "")[:120]} for p in posts
              if p.get("status") == "Failed" and str(p.get("status_updated_at", ""))[:10] == today]
    st = P.load_json(os.path.join(P.DATA, "status.json"), {}) or {}
    summary = {"date": today, "sent": len(sent), "failed": failed, "expired": (st.get("expired") or [])[:10]}
    doc = {"generated_at": P.iso(t), "days": days, "reserve": reserve, "summary": summary}
    old = P.load_json(OUT, {})
    if {k: v for k, v in old.items() if k != "generated_at"} == {k: v for k, v in doc.items() if k != "generated_at"} \
            and str(old.get("generated_at", ""))[:10] == P.iso(t)[:10]:
        print("O'zgarish yo'q")
        return
    P.save_json(OUT, doc)
    print(f"upcoming.json: {', '.join(f'{k}: {len(v)} ta' for k, v in sorted(days.items()))}")


if __name__ == "__main__":
    main()
