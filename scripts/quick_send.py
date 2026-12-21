#!/usr/bin/env python3
"""⏰ Dashboard → Tezkor post → «Keyinroq yuborish» navbati (data/quick_queue.json).
Vaqti kelgan postlarni kanalga (yoki faqat adminga) yuboradi: rasm/albom, matn, havola tugmalari, ovozsiz rejim.
Muhit: TELEGRAM_BOT_TOKEN, TELEGRAM_CHANNEL_ID. Admin: data/config.json → admin_chat_ids[0]."""
import json, os, sys, time, datetime as dt
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import publish as P   # tg_call, send_with_retry, tg_length, CAPTION_LIMIT

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
Q_F = os.path.join(ROOT, "data", "quick_queue.json")


def send_item(token, chat, it):
    text = str(it.get("text") or "").strip()
    silent = {"disable_notification": True} if it.get("silent") else {}
    silent_mp = {"disable_notification": "true"} if it.get("silent") else {}   # multipart uchun
    btns = [b for b in it.get("buttons") or [] if b.get("text") and str(b.get("url", "")).startswith("https://")]
    markup = {"inline_keyboard": [[{"text": b["text"], "url": b["url"]}] for b in btns]} if btns else None
    imgs = [os.path.join(ROOT, p) for p in it.get("images") or [] if os.path.isfile(os.path.join(ROOT, p))][:10]
    fits = bool(text) and P.tg_length(text) <= P.CAPTION_LIMIT
    last = None
    if len(imgs) == 1:
        extra = {"chat_id": chat, **silent_mp}
        if fits:
            extra.update({"caption": text, "parse_mode": "HTML"})
        if markup and (fits or not text):
            extra["reply_markup"] = json.dumps(markup, ensure_ascii=False)
        with open(imgs[0], "rb") as fh:
            last = P.send_with_retry(token, "sendPhoto", extra, files={"photo": ("image.jpg", fh.read(), "image/jpeg")})
        if fits or not text:
            return last
    elif len(imgs) > 1:
        files, media = {}, []
        for i, f in enumerate(imgs):
            with open(f, "rb") as fh:
                files[f"f{i}"] = (f"f{i}.jpg", fh.read(), "image/jpeg")
            m = {"type": "photo", "media": f"attach://f{i}"}
            if i == 0 and fits and not markup:
                m.update({"caption": text, "parse_mode": "HTML"})
            media.append(m)
        res = P.send_with_retry(token, "sendMediaGroup", {"chat_id": chat, "media": json.dumps(media), **silent_mp}, files=files)
        last = res[0] if isinstance(res, list) and res else res
        if fits and not markup:
            return last
    if text or markup:
        payload = {"chat_id": chat, "text": text or "👇", "parse_mode": "HTML", "disable_web_page_preview": True, **silent}
        if markup:
            payload["reply_markup"] = markup
        last = P.send_with_retry(token, "sendMessage", payload)
    return last


def main():
    token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    channel = os.environ.get("TELEGRAM_CHANNEL_ID", "").strip()
    try:
        doc = json.load(open(Q_F, encoding="utf-8"))
    except FileNotFoundError:
        print("Navbat yo'q"); return 0
    now = dt.datetime.now(dt.timezone.utc)
    due = [x for x in doc.get("items") or [] if not x.get("sent_at") and not x.get("cancelled") and not x.get("error")
           and dt.datetime.fromisoformat(str(x["at"]).replace("Z", "+00:00")) <= now]
    if not due:
        print("Vaqti kelgan post yo'q"); return 0
    if not token:
        print("::error::TELEGRAM_BOT_TOKEN yo'q"); return 1
    admin = str((P.config().get("admin_chat_ids") or [""])[0])
    for it in due:
        chat = admin if it.get("to") == "admin" else channel
        try:
            msg = send_item(token, chat, it)
            it["sent_at"] = now.isoformat(timespec="seconds")
            u = ((msg or {}).get("chat") or {}).get("username")
            if u and it.get("to") != "admin":
                it["link"] = f"https://t.me/{u}/{msg.get('message_id')}"
            print(f"✅ {it['id']} → {it.get('to')}")
        except Exception as e:  # noqa
            it["error"] = str(e)[:300]
            print(f"::warning::{it['id']}: {e}")
            try:
                from notify import notify
                notify(f"Tezkor post ({it['id']}) yuborilmadi: {e}")
            except Exception:  # noqa
                pass
        time.sleep(1)
    open(Q_F, "w", encoding="utf-8").write(json.dumps(doc, ensure_ascii=False, indent=2) + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
