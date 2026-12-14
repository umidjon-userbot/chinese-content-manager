"""🎛 Admin buyruqlari (botga shaxsiy xabar):

  /obhavo_pauza  — ob-havo postini to'xtatish
  /obhavo_davom  — ob-havo postini qayta yoqish
  /holat         — holat: ob-havo yoqilganmi, seriyalarda qancha post qolgan

Faqat data/config.json → admin_chat_ids dagi odamlarning buyruqlari bajariladi.
Holat data/stats.json → "settings" da saqlanadi (publish.yml uni o'zi commit qiladi).

Yangilanishlarni (getUpdates) faqat report.py "o'qildi" deb belgilaydi (publish.yml, har 15 daqiqa).
weather.py esa belgilamasdan faqat ko'rib chiqadi — kechasi yozilgan buyruq ham ertalabki postdan oldin hisobga olinadi.
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import publish as P  # noqa: E402

ALLOWED = ["chat_member", "message"]   # report.py ham shu ro'yxat bilan chaqiradi (Telegram filtri umumiy)
COMMANDS = [
    {"command": "obhavo_pauza", "description": "Ob-havo postini to'xtatish"},
    {"command": "obhavo_davom", "description": "Ob-havo postini qayta yoqish"},
    {"command": "holat", "description": "Kanal holati"},
]


def admin_ids():
    from notify import admin_ids as ids
    return {str(i) for i in ids()}


def settings(stats):
    return stats.setdefault("settings", {})


def parse(updates, last_id):
    """Adminning yangi buyruqlari: [(update_id, chat_id, buyruq)]"""
    admins = admin_ids()
    out = []
    for u in updates or []:
        m = u.get("message") or {}
        if u.get("update_id", 0) <= last_id or (m.get("chat") or {}).get("type") != "private":
            continue
        if str((m.get("from") or {}).get("id")) not in admins:
            continue
        text = (m.get("text") or "").strip()
        if text.startswith("/"):
            cmd = text.split()[0][1:].split("@")[0].lower()
            out.append((u["update_id"], m["chat"]["id"], cmd))
    return out


def apply(stats, cmds):
    """Buyruqlarni holatga qo'llaydi. Qaytaradi: [(chat_id, javob matni)]"""
    s = settings(stats)
    replies = []
    for uid, chat, cmd in cmds:
        if cmd == "obhavo_pauza":
            s["weather_paused"] = True
            replies.append((chat, "⏸ <b>Ob-havo to'xtatildi.</b>\nQayta yoqish: /obhavo_davom"))
        elif cmd == "obhavo_davom":
            s["weather_paused"] = False
            replies.append((chat, "▶️ <b>Ob-havo qayta yoqildi.</b>\nHar kuni 07:28 da kanalga chiqadi."))
        elif cmd in ("holat", "start", "yordam"):
            replies.append((chat, status_text(stats)))
        s["last_cmd_update_id"] = max(uid, s.get("last_cmd_update_id", 0))
    return replies


def status_text(stats):
    s = settings(stats)
    lines = ["🎛 <b>Kanal holati</b>", "",
             "🌤 Ob-havo: " + ("⏸ to'xtatilgan" if s.get("weather_paused") else "▶️ yoqilgan (har kuni 07:28)")]
    try:
        from datetime import datetime
        import series_check
        rows = series_check.check(datetime.now(series_check.TZ))
        lines += ["", "📚 <b>Seriyalar zaxirasi:</b>"]
        lines += [f"• {r['name']}: {r.get('left', '?')} ta, {r.get('last', '—')} gacha" for r in rows if not r.get("error")]
    except Exception as e:  # noqa
        lines.append(f"(seriyalar: {e})")
    lines += ["", "Buyruqlar: /obhavo_pauza · /obhavo_davom · /holat"]
    return "\n".join(lines)


def reply(token, replies):
    for chat, text in replies:
        try:
            P.send_with_retry(token, "sendMessage", {"chat_id": chat, "text": text, "parse_mode": "HTML"})
        except P.TgError as e:
            P.log(f"::warning::buyruq javobi: {e}")


def ensure_menu(token, stats):
    """Admin chatida buyruqlar menyusi (bir marta)."""
    s = settings(stats)
    if s.get("menu_v") == 1:
        return
    for cid in admin_ids():
        try:
            P.send_with_retry(token, "setMyCommands", {"commands": COMMANDS,
                                                       "scope": {"type": "chat", "chat_id": int(cid)}})
        except P.TgError as e:
            P.log(f"::warning::setMyCommands: {e}")
            return
    s["menu_v"] = 1


def weather_paused(token):
    """weather.py uchun: saqlangan holat + hali "o'qildi" deb belgilanmagan yangi buyruqlar (belgilamaydi)."""
    stats = P.load_json(os.path.join(P.DATA, "stats.json"), {}) or {}
    s = settings(stats)
    try:
        ups = P.send_with_retry(token, "getUpdates", {"timeout": 0, "limit": 100, "allowed_updates": ALLOWED}) or []
        for _, _, cmd in parse(ups, s.get("last_cmd_update_id", 0)):
            if cmd == "obhavo_pauza":
                s["weather_paused"] = True
            elif cmd == "obhavo_davom":
                s["weather_paused"] = False
    except P.TgError as e:
        P.log(f"::warning::getUpdates (ko'rib chiqish): {e}")
    return bool(s.get("weather_paused"))
