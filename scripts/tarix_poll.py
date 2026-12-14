#!/usr/bin/env python3
"""🗳 Tarix: keyingi mavzuni obunachilar tanlaydi.

Har kuni 17:07 (tarix-poll.yml) ishga tushadi:
  1) Ochiq so'rovnoma bor va navbatdagi Tarix posti ertaga (yoki bugun) chiqsa →
     so'rovnoma yopiladi (stopPoll), g'olib mavzu eng yaqin Tarix sanasiga o'tkaziladi (tarix.json).
  2) Ochiq so'rovnoma yo'q, bugun Tarix posti chiqqan va kamida 2 ta mavzu qolgan bo'lsa →
     kanalga so'rovnoma: navbatdagi 3 ta mavzu.
Holat: data/tarix_poll.json   ·   --dry-run: hech narsa yubormaydi/yozmaydi
"""
import argparse
import os
import sys
from datetime import timedelta

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import publish as P  # noqa: E402

SERIES_F = os.path.join(P.SERIES_DIR, "tarix.json")
STATE_F = os.path.join(P.DATA, "tarix_poll.json")
QUESTION = "📜 Keyingi Tarix postida nima haqida o'qiymiz?"
EMOJI = "🐫🏯🧭📜🐎🏛🍵⚔️🦴🗺"


def remaining(doc, pub, t):
    """Hali chiqmagan tarix postlari, sana bo'yicha."""
    out = [p for p in doc.get("posts") or [] if p.get("id") not in pub and p.get("status") in P.SENDABLE
           and P.parse_dt(p.get("scheduled_at")) and P.parse_dt(p.get("scheduled_at")) > t]
    return sorted(out, key=lambda p: P.parse_dt(p["scheduled_at"]))


def option_text(i, p):
    return f"{p.get('emoji') or EMOJI[i % len(EMOJI)]} {p.get('title') or p['id']}"[:100]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()
    token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    chat = os.environ.get("TELEGRAM_CHANNEL_ID", "").strip()
    P._TOKEN = token
    t = P.now()
    doc = P.load_json(SERIES_F, {"posts": []})
    pubs = P.load_json(P.PUB_F, {"items": []}).get("items", [])
    pub = {i.get("id") for i in pubs}
    state = P.load_json(STATE_F, {}) or {}
    rest = remaining(doc, pub, t)
    changed = False

    # 1) Yopish va tartibni o'zgartirish
    op = state.get("open")
    if op and rest:
        nxt = P.parse_dt(rest[0]["scheduled_at"]).astimezone(P.TZ).date()
        if (nxt - t.date()).days <= 1:
            counts = {}
            if a.dry_run or not token:
                print(f"[dry] so'rovnoma {op.get('message_id')} yopilardi")
            else:
                try:
                    res = P.send_with_retry(token, "stopPoll", {"chat_id": chat, "message_id": op["message_id"]})
                    for oid, o in zip(op["options"], (res or {}).get("options") or []):
                        counts[oid] = o.get("voter_count", 0)
                except P.TgError as e:
                    P.log(f"::warning::stopPoll: {e}")
            cand = [i for i in op["options"] if i in {p["id"] for p in rest}]
            if cand:
                win = max(cand, key=lambda i: (counts.get(i, 0), -cand.index(i)))
                first = rest[0]
                if win != first["id"]:   # g'olib eng yaqin sanaga, o'sha sanadagi post g'olibning joyiga
                    wp = next(p for p in doc["posts"] if p["id"] == win)
                    fp = next(p for p in doc["posts"] if p["id"] == first["id"])
                    wp["scheduled_at"], fp["scheduled_at"] = fp["scheduled_at"], wp["scheduled_at"]
                    P.save_json(SERIES_F, doc) if not a.dry_run else None
                msg = (f"🗳 <b>Tarix so'rovnomasi yopildi</b>\n" + "\n".join(
                    f"• {P.esc(next((p.get('title') for p in rest if p['id'] == i), i))}: {counts.get(i, 0)} ovoz" for i in cand)
                    + f"\n\n🏆 Navbatdagi post: <b>{P.esc(next(p.get('title') for p in rest if p['id'] == win))}</b> — {nxt:%d.%m}")
                print(msg)
                if not a.dry_run and token:
                    from notify import notify
                    notify(msg, token, html=True, header="", link=False)
            state.setdefault("history", []).append({**op, "closed": P.iso(t), "counts": counts})
            state["history"] = state["history"][-20:]
            state["open"] = None
            changed = True
            rest = remaining(doc, pub, t)

    # 2) Yangi so'rovnoma
    tarix_today = any(str(i.get("id", "")).startswith("tarix-")
                      and (P.parse_dt(i.get("sent_at")) or t - timedelta(days=9)).astimezone(P.TZ).date() == t.date()
                      for i in pubs)
    if not state.get("open") and tarix_today and len(rest) >= 2:
        opts = rest[:3]
        texts = [option_text(i, p) for i, p in enumerate(opts)]
        print("So'rovnoma:", texts)
        if not a.dry_run and token and chat:
            try:
                msg = P.send_with_retry(token, "sendPoll", {
                    "chat_id": chat, "question": QUESTION, "options": [{"text": x} for x in texts],
                    "is_anonymous": True, "allows_multiple_answers": False})
                state["open"] = {"message_id": msg["message_id"], "options": [p["id"] for p in opts],
                                 "created": P.iso(t)}
                changed = True
            except P.TgError as e:
                P.log(f"::error::sendPoll: {e}")
                sys.exit(1)
    if changed and not a.dry_run:
        P.save_json(STATE_F, state)
    print("O'zgarish:", changed)


if __name__ == "__main__":
    main()
