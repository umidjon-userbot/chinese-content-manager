#!/usr/bin/env python3
"""🧪 Postni kanalga chiqarmasdan, FAQAT adminga sinov uchun yuboradi — kanaldagidek: rasm + matn, audio, GIF, viktorina.
Hech narsa «chiqdi» deb belgilanmaydi, post o'z vaqtida kanalga baribir chiqadi.
Ishlatish: python3 scripts/test_send.py duoyin-01 [duoyin-02 …] [--audio] [--music]   (--audio — faqat ovozi, --music — ovoz musiqa fayli ko'rinishida)"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import publish as P  # noqa: E402
from notify import admin_ids  # noqa: E402


def main(argv):
    only_audio = "--audio" in argv
    mode = "music" if "--music" in argv else None   # None — config.json dagi sozlama bo'yicha
    ids = [a for a in argv if a.strip() and not a.startswith("--")][:30]
    token = os.environ["TELEGRAM_BOT_TOKEN"].strip()
    P._TOKEN = token
    # Faqat shaxsiy chat (musbat raqamli ID): kanal va guruhlar manfiy yoki @nom bo'ladi
    chats = [c for c in admin_ids() if c.isdigit()]
    if not chats:
        print("::error::config.json da admin_chat_ids yo'q"); return 1
    posts = {p.get("id"): p for p in P.load_json(P.POSTS_F, {"posts": []}).get("posts", []) + P.load_series()}
    bad = 0
    for pid in ids:
        p = posts.get(pid)
        if not p:
            print(f"::error::{pid}: post topilmadi"); bad += 1; continue
        image = p.get("image")
        if image and not str(image).startswith("http") and not P.local_image(image):
            print(f"::warning::{pid}: rasm topilmadi ({image})"); image = None
        chat = chats[0]
        try:
            head = f"🧪 <b>Sinov</b> · {P.esc(pid)} · kanalga chiqmadi\n🗓 Kanalda: {P.esc(str(p.get('scheduled_at') or '—')[:16].replace('T', ' '))}"
            msg = P.send_with_retry(token, "sendMessage", {"chat_id": chat, "text": head, "parse_mode": "HTML"})
            if not only_audio:
                msg = P.send_post(token, chat, P.format_post(p), image, P.post_buttons(p), P.local_anim(p))
        except P.TgError as e:
            print(f"::error::{pid}: {P.redact(str(e))}"); bad += 1; continue
        print(f"✅ {pid}: adminga yuborildi")
        extras = [("audio", lambda *a: P.send_audio(*a, mode=mode))] + ([] if only_audio else [("GIF", P.send_stroke_gif), ("viktorina", P.send_farq_quiz)])
        for what, fn in extras:
            try:
                print(f"   {what}: {'✅' if fn(token, chat, p, msg['message_id']) else '—'}")
            except Exception as e:  # noqa
                print(f"::error::{pid} {what}: {P.redact(str(e))[:200]}"); bad += 1
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
