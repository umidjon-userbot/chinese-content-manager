#!/usr/bin/env python3
"""Chiqmay qolgan post audiosini kanalga qayta yuborish — asl post ostiga javob (reply) sifatida.
Ishlatish: python3 scripts/resend_audio.py dlg-h1-01-1 dlg-h1-01-2"""
import os, sys
sys.path.insert(0, os.path.dirname(__file__))
import publish as P

def main(ids):
    token = os.environ["TELEGRAM_BOT_TOKEN"].strip()
    chat = os.environ["TELEGRAM_CHANNEL_ID"].strip()
    P._TOKEN = token
    posts = {p.get("id"): p for p in P.load_json(P.POSTS_F, {"posts": []}).get("posts", []) + P.load_series()}
    pub = {i.get("id"): i for i in P.load_json(P.PUB_F, {"items": []}).get("items", [])}
    bad = 0
    for pid in ids:
        p, rec = posts.get(pid), pub.get(pid)
        if not p or not rec or not rec.get("message_id"):
            print(f"::error::{pid}: post yoki message_id topilmadi"); bad += 1; continue
        r = P.send_audio(token, chat, p, rec["message_id"])
        if r:
            print(f"✅ {pid}: audio yuborildi (javob → {rec['message_id']})")
        else:
            print(f"::error::{pid}: audio yuborilmadi"); bad += 1
    sys.exit(1 if bad else 0)

if __name__ == "__main__":
    main([a for a in sys.argv[1:] if a.strip()])
