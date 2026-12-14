"""🎛 Admin boshqaruvi (botga shaxsiy xabar):

  /obhavo_pauza  — ob-havo postini to'xtatish
  /obhavo_davom  — ob-havo postini qayta yoqish
  /ertaga        — ertangi postlar ro'yxati, har biri ostida ❌ bekor qilish tugmasi
  /holat         — holat: ob-havo yoqilganmi, seriyalarda qancha post qolgan

Har kuni kechqurun (21:00 dan keyin) ertangi ro'yxat o'zi keladi.
Faqat data/config.json → admin_chat_ids dagi odamlarning buyruq va tugmalari bajariladi.
Holat data/stats.json → "settings" da saqlanadi (publish.yml uni o'zi commit qiladi).

Yangilanishlarni (getUpdates) faqat report.py "o'qildi" deb belgilaydi (publish.yml, har 15 daqiqa).
weather.py esa belgilamasdan faqat ko'rib chiqadi — kechasi yozilgan buyruq ham ertalabki postdan oldin hisobga olinadi.
"""
import os
import sys
from datetime import timedelta

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import publish as P  # noqa: E402

ALLOWED = ["chat_member", "message", "callback_query"]   # report.py ham shu ro'yxat bilan chaqiradi
COMMANDS = [
    {"command": "ertaga", "description": "Ertangi postlar (bekor qilish tugmasi bilan)"},
    {"command": "obhavo_pauza", "description": "Ob-havo postini to'xtatish"},
    {"command": "obhavo_davom", "description": "Ob-havo postini qayta yoqish"},
    {"command": "holat", "description": "Kanal holati"},
]
MENU_V = 2
PREVIEW_HOUR = 21
UZ_MONTH = ["yanvar", "fevral", "mart", "aprel", "may", "iyun", "iyul", "avgust", "sentabr", "oktabr", "noyabr", "dekabr"]


def admin_ids():
    from notify import admin_ids as ids
    return {str(i) for i in ids()}


def settings(stats):
    return stats.setdefault("settings", {})


# ---------- O'qish ----------
def parse(updates, last_id):
    """Adminning yangi buyruq va tugmalari: [{uid, chat, cmd, arg, cq, msg}]"""
    admins = admin_ids()
    out = []
    for u in updates or []:
        uid = u.get("update_id", 0)
        if uid <= last_id:
            continue
        m, cq = u.get("message") or {}, u.get("callback_query") or {}
        if m and (m.get("chat") or {}).get("type") == "private" and str((m.get("from") or {}).get("id")) in admins:
            text = (m.get("text") or "").strip()
            if text.startswith("/"):
                out.append({"uid": uid, "chat": m["chat"]["id"], "cmd": text.split()[0][1:].split("@")[0].lower()})
        elif cq and str((cq.get("from") or {}).get("id")) in admins and ":" in (cq.get("data") or ""):
            kind, arg = cq["data"].split(":", 1)
            msg = cq.get("message") or {}
            out.append({"uid": uid, "chat": (msg.get("chat") or {}).get("id"), "cmd": {"c": "cancel", "u": "undo"}.get(kind, kind),
                        "arg": arg, "cq": cq.get("id"), "msg": msg.get("message_id")})
    return out


# ---------- Ertangi postlar ----------
def posts_on(day):
    """O'sha kuni chiqadigan postlar (posts.json + seriyalar), vaqt bo'yicha."""
    pub = {i.get("id") for i in P.load_json(P.PUB_F, {"items": []}).get("items", [])}
    allp = (P.load_json(P.POSTS_F, {"posts": []}).get("posts") or []) + P.load_series()
    out = []
    for p in allp:
        dt = P.parse_dt(p.get("scheduled_at"))
        if dt and dt.astimezone(P.TZ).date() == day and p.get("status") in P.SENDABLE and p.get("id") not in pub:
            out.append((dt.astimezone(P.TZ), p))
    return sorted(out, key=lambda x: x[0])


def label(p):
    t = P.TYPES.get(p.get("type"), {})
    title = P.post_title(p) if hasattr(P, "post_title") else p.get("hanzi") or ""
    return f"{t.get('emoji', '▫️')} {t.get('uz', p.get('type'))} — {title}".strip(" —")


def preview(stats, day):
    """(matn, tugmalar) — ertangi ro'yxat."""
    s = settings(stats)
    cancelled = s.get("cancelled") or {}
    items = posts_on(day)
    lines = [f"📅 <b>{day.day}-{UZ_MONTH[day.month - 1]} kuni chiqadigan postlar</b>", ""]
    lines.append("07:28 · 🌤 Ob-havo" + (" — ⏸ to'xtatilgan" if s.get("weather_paused") else ""))
    rows = []
    for dt, p in items:
        off = p.get("id") in cancelled
        line = f"{dt:%H:%M} · {P.esc(label(p))}"
        lines.append(f"<s>{line}</s> ❌" if off else line)
        btn = (f"↩️ Qaytarish: {dt:%H:%M} {label(p)}" if off else f"❌ {dt:%H:%M} {label(p)}")[:60]
        rows.append([{"text": btn, "callback_data": f"{'u' if off else 'c'}:{p['id']}"[:64]}])
    if not items:
        lines.append("(boshqa post yo'q)")
    lines += ["", "Bekor qilish uchun postning tugmasini bosing. Tugma 15 daqiqa ichida ishlaydi."]
    return "\n".join(lines), {"inline_keyboard": rows}


def tomorrow():
    return (P.now() + timedelta(days=1)).date()


# ---------- Bajarish ----------
def apply(stats, cmds):
    """Buyruqlarni holatga qo'llaydi. Qaytaradi: Telegram chaqiruvlari [(metod, payload)]"""
    s = settings(stats)
    calls = []
    send = lambda chat, text, kb=None: calls.append(("sendMessage", {  # noqa: E731
        "chat_id": chat, "text": text, "parse_mode": "HTML", **({"reply_markup": kb} if kb else {})}))
    for c in cmds:
        cmd, chat = c["cmd"], c["chat"]
        if cmd == "obhavo_pauza":
            s["weather_paused"] = True
            send(chat, "⏸ <b>Ob-havo to'xtatildi.</b>\nQayta yoqish: /obhavo_davom")
        elif cmd == "obhavo_davom":
            s["weather_paused"] = False
            send(chat, "▶️ <b>Ob-havo qayta yoqildi.</b>\nHar kuni 07:28 da kanalga chiqadi.")
        elif cmd == "ertaga":
            send(chat, *preview(stats, tomorrow()))
        elif cmd in ("holat", "start", "yordam"):
            send(chat, status_text(stats))
        elif cmd in ("cancel", "undo"):
            pid = c.get("arg") or ""
            canc = s.setdefault("cancelled", {})
            if cmd == "cancel":
                canc[pid] = P.iso(P.now())
            else:
                canc.pop(pid, None)
            calls.append(("answerCallbackQuery", {"callback_query_id": c.get("cq"),
                                                   "text": ("❌ Bekor qilindi: " if cmd == "cancel" else "↩️ Qaytarildi: ") + pid}))
            # Ro'yxatni yangilash (o'sha kun uchun)
            day = tomorrow()
            for dt, p in posts_on(tomorrow()) + posts_on(P.now().date()):
                if p.get("id") == pid:
                    day = dt.date()
            text, kb = preview(stats, day)
            if chat and c.get("msg"):
                calls.append(("editMessageText", {"chat_id": chat, "message_id": c["msg"], "text": text,
                                                  "parse_mode": "HTML", "reply_markup": kb}))
        s["last_cmd_update_id"] = max(c["uid"], s.get("last_cmd_update_id", 0))
    # 3 kundan eski bekor qilishlarni tozalash
    old = P.now() - timedelta(days=3)
    for pid, at in list((s.get("cancelled") or {}).items()):
        dt = P.parse_dt(at)
        if dt and dt < old:
            s["cancelled"].pop(pid, None)
    return calls


def evening(stats):
    """21:00 dan keyin, kuniga bir marta: ertangi ro'yxat har bir adminga."""
    s = settings(stats)
    t = P.now()
    if t.hour < PREVIEW_HOUR or s.get("preview_sent") == t.date().isoformat():
        return []
    s["preview_sent"] = t.date().isoformat()
    text, kb = preview(stats, tomorrow())
    return [("sendMessage", {"chat_id": int(cid), "text": text, "parse_mode": "HTML", "reply_markup": kb})
            for cid in admin_ids()]


def status_text(stats):
    s = settings(stats)
    lines = ["🎛 <b>Kanal holati</b>", "",
             "🌤 Ob-havo: " + ("⏸ to'xtatilgan" if s.get("weather_paused") else "▶️ yoqilgan (har kuni 07:28)")]
    if s.get("cancelled"):
        lines.append("❌ Bekor qilingan: " + ", ".join(sorted(s["cancelled"])))
    try:
        from datetime import datetime
        import series_check
        rows = series_check.check(datetime.now(series_check.TZ))
        lines += ["", "📚 <b>Seriyalar zaxirasi:</b>"]
        lines += [f"• {r['name']}: {r.get('left', '?')} ta, {r.get('last', '—')} gacha" for r in rows if not r.get("error")]
    except Exception as e:  # noqa
        lines.append(f"(seriyalar: {e})")
    lines += ["", "Buyruqlar: /ertaga · /obhavo_pauza · /obhavo_davom · /holat"]
    return "\n".join(lines)


def run(token, calls):
    for method, payload in calls:
        try:
            P.send_with_retry(token, method, payload)
        except P.TgError as e:
            P.log(f"::warning::{method}: {e}")


def ensure_menu(token, stats):
    """Admin chatida buyruqlar menyusi (versiya o'zgarsa yangilanadi)."""
    s = settings(stats)
    if s.get("menu_v") == MENU_V:
        return
    for cid in admin_ids():
        try:
            P.send_with_retry(token, "setMyCommands", {"commands": COMMANDS,
                                                       "scope": {"type": "chat", "chat_id": int(cid)}})
        except P.TgError as e:
            P.log(f"::warning::setMyCommands: {e}")
            return
    s["menu_v"] = MENU_V


def weather_paused(token):
    """weather.py uchun: saqlangan holat + hali "o'qildi" deb belgilanmagan yangi buyruqlar (belgilamaydi)."""
    stats = P.load_json(os.path.join(P.DATA, "stats.json"), {}) or {}
    s = settings(stats)
    try:
        ups = P.send_with_retry(token, "getUpdates", {"timeout": 0, "limit": 100, "allowed_updates": ALLOWED}) or []
        for c in parse(ups, s.get("last_cmd_update_id", 0)):
            if c["cmd"] == "obhavo_pauza":
                s["weather_paused"] = True
            elif c["cmd"] == "obhavo_davom":
                s["weather_paused"] = False
    except P.TgError as e:
        P.log(f"::warning::getUpdates (ko'rib chiqish): {e}")
    return bool(s.get("weather_paused"))
