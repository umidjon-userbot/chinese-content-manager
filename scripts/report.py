#!/usr/bin/env python3
"""📈 Obunachilarni kuzatish va haftalik hisobot (faqat adminga).

publish.yml ichida har safar chaqiriladi:
  1) Telegram'dan kanalga kim qo'shilgani / chiqqanini oladi (chat_member yangilanishlari).
     Ismlar adminga darhol shaxsiy xabarda yuboriladi va REPOGA YOZILMAYDI (repo ochiq) —
     data/stats.json da faqat haftalik sonlar saqlanadi.
  2) Dushanba kuni 09:00 dan keyin (haftada bir marta) adminga haftalik hisobot yuboradi.

  python3 scripts/report.py                 # odatiy
  python3 scripts/report.py --force-report  # hisobotni hozir yuborish (sinov uchun)
  python3 scripts/report.py --dry-run       # hech narsa yubormaydi, faqat ko'rsatadi
"""
import argparse
import os
import sys
from datetime import datetime, timedelta

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import publish as P  # noqa: E402

STATS_F = os.path.join(P.DATA, "stats.json")
REPORT_AT = (0, 9)          # dushanba (weekday 0), soat 09:00 dan keyin
KEEP_WEEKS = 12
IN = {"member", "administrator", "creator", "restricted"}
OUT = {"left", "kicked"}


def week_key(dt):
    y, w, _ = dt.isocalendar()
    return f"{y}-W{w:02d}"


def notify_admin(text, token):
    try:
        from notify import notify
        notify(text, token, html=True, header="🐶 Daily Chinese with Doggy", link=False)
    except Exception as e:  # noqa
        P.log(f"::warning::admin xabari: {P.redact(str(e))}")


def who(user):
    name = " ".join(x for x in [user.get("first_name"), user.get("last_name")] if x).strip() or "—"
    if user.get("username"):
        name += f" (@{user['username']})"
    return name


def track_members(token, chat, stats, dry_run):
    """chat_member yangilanishlarini o'qiydi va tasdiqlaydi. Qaytaradi: (qo'shilganlar, chiqqanlar)."""
    try:
        ups = P.send_with_retry(token, "getUpdates", {
            "timeout": 0, "limit": 100, "allowed_updates": ["chat_member"],
        }) or []
    except P.TgError as e:
        if "webhook" in str(e).lower() or "conflict" in str(e).lower():
            return [], []   # bot worker/bot.js webhook'ida — obunachilarni Worker kuzatadi (data/bot_state.json)
        P.log(f"::warning::getUpdates: {e}")
        return [], []
    joined, left = [], []
    for u in ups:
        cm = u.get("chat_member") or {}
        if (cm.get("chat") or {}).get("id") != chat.get("id"):
            continue
        old = (cm.get("old_chat_member") or {}).get("status")
        new = (cm.get("new_chat_member") or {}).get("status")
        user = (cm.get("new_chat_member") or {}).get("user") or {}
        if user.get("is_bot"):
            continue
        if old in OUT | {None} and new in IN:
            joined.append(who(user))
        elif old in IN and new in OUT:
            left.append(who(user))
    if ups and not dry_run:
        # O'qilganini tasdiqlaymiz — keyingi safar takrorlanmasin
        try:
            P.send_with_retry(token, "getUpdates", {"offset": ups[-1]["update_id"] + 1, "timeout": 0, "limit": 1,
                                                    "allowed_updates": ["chat_member"]})
        except P.TgError as e:
            P.log(f"::warning::getUpdates tasdiq: {e}")
    if joined or left:
        wk = week_key(P.now())
        m = stats.setdefault("members", {}).setdefault(wk, {"joined": 0, "left": 0})
        m["joined"] += len(joined)
        m["left"] += len(left)
        for k in sorted(stats["members"])[:-KEEP_WEEKS]:
            stats["members"].pop(k, None)
    return joined, left


def week_bounds(t):
    """O'tgan to'liq hafta: dushanba 00:00 — yakshanba 23:59 (Toshkent)."""
    this_monday = datetime(t.year, t.month, t.day, tzinfo=P.TZ) - timedelta(days=t.weekday())
    return this_monday - timedelta(days=7), this_monday


def build_report(t, stats, count, prev_count):
    start, end = week_bounds(t)
    posts = P.load_json(P.POSTS_F, {"posts": []}).get("posts", [])
    pub = P.load_json(P.PUB_F, {"items": []}).get("items", [])
    by_id = {p.get("id"): p for p in posts}

    sent = []
    late = 0
    for it in pub:
        dt = P.parse_dt(it.get("sent_at"))
        if dt and start <= dt < end:
            sent.append(it)
            sch = P.parse_dt((by_id.get(it.get("id")) or {}).get("scheduled_at"))
            if sch and dt - sch > timedelta(minutes=30):
                late += 1
    levels = {}
    for it in sent:
        p = by_id.get(it.get("id")) or {}
        lv = f"HSK{p['hsk_level']}" if p.get("hsk_level") else "boshqa"
        levels[lv] = levels.get(lv, 0) + 1
    failed = [p for p in posts if p.get("status") == "Failed"]

    soon = [p for p in posts if p.get("status") in P.SENDABLE and p.get("type") == "hsk"]
    soon_dt = [(P.parse_dt(p.get("scheduled_at")), p) for p in soon]
    no_img_14 = [p for d, p in soon_dt if d and t <= d <= t + timedelta(days=14) and not p.get("image")]
    last = max((d for d, _ in soon_dt if d), default=None)

    wk = week_key(start)
    m = dict((stats.get("members") or {}).get(wk) or {})
    bm = ((P.load_json(os.path.join(P.DATA, "bot_state.json"), {}) or {}).get("members") or {}).get(wk) or {}
    for k in ("joined", "left"):   # Worker (webhook) hisoblaganlari ham qo'shiladi
        if bm.get(k):
            m[k] = m.get(k, 0) + bm[k]
    if m:
        m.setdefault("joined", 0)
        m.setdefault("left", 0)
    m = m or None
    fmt = lambda d: d.strftime("%d.%m")  # noqa: E731
    L = [f"📈 <b>Haftalik hisobot</b> ({fmt(start)} — {fmt(end - timedelta(days=1))})", ""]
    if count is not None:
        line = f"👥 Obunachilar: <b>{count}</b>"
        if prev_count is not None:
            d = count - prev_count
            line += f" ({'+' if d >= 0 else ''}{d} o'tgan haftaga nisbatan)"
        L.append(line)
    if m:
        L.append(f"➕ Qo'shildi: {m['joined']}   ➖ Chiqdi: {m['left']}")
    else:
        L.append("➕/➖ Kirish-chiqish: ma'lumot yo'q (kuzatish 7-dekabrdan boshlangan)")
    L += ["", f"📤 Chiqqan postlar: <b>{len(sent)}</b>"
          + (" (" + ", ".join(f"{k}: {v}" for k, v in sorted(levels.items())) + ")" if levels else "")]
    L.append(f"⏱ Kechikib chiqqan (30 daqiqadan ko'p): {late}")
    L.append(f"❌ Yuborilmay qolgan (Failed): {len(failed)}"
             + (" — " + ", ".join(p['id'] for p in failed[:8]) if failed else ""))
    L += ["", f"📅 Navbatda: {len(soon)} ta HSK post" + (f", oxirgisi {last.strftime('%d.%m.%Y')}" if last else "")]
    if no_img_14:
        L.append(f"🖼 Keyingi 14 kunda rasmsiz chiqadigan: {len(no_img_14)} ta (birinchisi {no_img_14[0]['id']})")
    return "\n".join(L)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--force-report", action="store_true")
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()

    token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    chat_id = os.environ.get("TELEGRAM_CHANNEL_ID", "").strip()
    P._TOKEN = token
    if not (token and chat_id):
        P.log("::warning::Secrets yo'q — hisobot o'tkazib yuborildi")
        return
    stats = P.load_json(STATS_F, {}) or {}
    before = repr(stats)
    try:
        chat = P.send_with_retry(token, "getChat", {"chat_id": chat_id})
    except P.TgError as e:
        P.log(f"::warning::getChat: {e}")
        return

    joined, left = track_members(token, chat, stats, a.dry_run)
    if joined or left:
        msg = ["👥 <b>Kanal obunachilari</b>"]
        if joined:
            msg.append("➕ Qo'shildi: " + ", ".join(P.esc(x) for x in joined))
        if left:
            msg.append("➖ Chiqdi: " + ", ".join(P.esc(x) for x in left))
        P.log("\n".join(msg) if a.dry_run else f"Kirish/chiqish: +{len(joined)} / -{len(left)}")
        if not a.dry_run:
            notify_admin("\n".join(msg), token)

    t = P.now()
    wk_now = week_key(t)
    due = t.weekday() == REPORT_AT[0] and t.hour >= REPORT_AT[1] and stats.get("report_week") != wk_now
    if due or a.force_report:
        try:
            count = P.send_with_retry(token, "getChatMemberCount", {"chat_id": chat_id})
        except P.TgError as e:
            P.log(f"::warning::getChatMemberCount: {e}")
            count = None
        text = build_report(t, stats, count, stats.get("last_count"))
        if a.dry_run:
            P.log(text)
        else:
            notify_admin(text, token)
            if due:
                stats["report_week"] = wk_now
                if count is not None:
                    stats["last_count"] = count
                    stats["last_count_at"] = P.iso(t)
    if not a.dry_run and repr(stats) != before:
        P.save_json(STATS_F, stats)


if __name__ == "__main__":
    main()
