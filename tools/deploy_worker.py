#!/usr/bin/env python3
"""🐶 doggy-bot Worker'ni Cloudflare'ga joylash va Telegram webhook'ni unga ulash.

GitHub Actions (bot-worker.yml) ishga tushiradi. Kerakli secrets:
  CF_ACCOUNT_ID, CF_WORKERS_TOKEN (Workers Scripts: Edit), TELEGRAM_BOT_TOKEN, BOT_GITHUB_TOKEN (Contents: RW)
Qadamlar: skriptni yuklash (secrets bilan) → 21:00 cron → workers.dev manzil → setWebhook → buyruqlar menyusi.
--unhook: webhook'ni o'chirish (bot yana getUpdates rejimiga qaytadi — report.py ishlaydi).
"""
import hashlib
import hmac
import json
import os
import sys
import time
import urllib.error
import urllib.request
import uuid

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
# Botlar: doggy (BotPapa — admin boshqaruvi) va rest (@rest_osbot — lug'at, inline)
BOTS = {
    "doggy": {"name": "doggy-bot", "script": "bot.js", "token_env": "TELEGRAM_BOT_TOKEN", "cron": ["0 16 * * *", "28 * * * *"],   # Cloudflare bepul rejasi: akkauntga 5 ta cron — ertalabki ro'yxat ham soatlik cron ichida (03:28 UTC)
              "updates": ["message", "callback_query", "chat_member"], "needs_github": True},
    "rest": {"name": "rest-osbot", "script": "rest.js", "token_env": "REST_BOT_TOKEN", "cron": "* * * * *",
             "updates": ["message", "inline_query", "callback_query", "poll_answer"], "needs_github": False},
}
SITE = "https://umidjon-userbot.github.io/chinese-content-manager"
CHANNEL = "xiaogou_hsk"
REST_COMMANDS = [{"command": "about", "description": "Bot nimalar qila oladi"},
                 {"command": "taklif", "description": "🎁 Do'stni kanalga taklif qilish — shaxsiy havola va sovg'alar"},
                 {"command": "lugat", "description": "Xitoycha lug'at haqida"},
                 {"command": "mavzu", "description": "Kanal postlari — mavzu bo'yicha"},
                 {"command": "xatolar", "description": "Xatolar daftari (testdagi xatolarim)"},
                 {"command": "sessiyalar", "description": "📱 Sessiyalarim: qurilmalar, IP, chiqarish"},
                 {"command": "secret_code", "description": "🔑 Maxfiy kodim: ko'rish va yangilash"},
                 {"command": "til", "description": "Til / 语言: o'zbekcha · 中文"}]
REST_COMMANDS_ZH = [{"command": "about", "description": "机器人功能说明"},
                    {"command": "lugat", "description": "汉语词典说明"},
                    {"command": "mavzu", "description": "按主题查找频道帖子"},
                    {"command": "xatolar", "description": "错题本"},
                    {"command": "sessiyalar", "description": "📱 我的会话：设备、IP、退出"},
                    {"command": "secret_code", "description": "🔑 我的密码：查看和更换"},
                    {"command": "til", "description": "界面语言：乌兹别克语 / 中文"}]
CF = "https://api.cloudflare.com/client/v4"
COMMANDS = [
    {"command": "ertaga", "description": "Ertangi postlar (⏩ surish, ❌ bekor qilish)"},
    {"command": "bugun", "description": "Bugungi postlar: rasm, muammo, ⏩ surish"},
    {"command": "obhavo_pauza", "description": "Ob-havo postini to'xtatish"},
    {"command": "obhavo_davom", "description": "Ob-havo postini qayta yoqish"},
    {"command": "holat", "description": "Kanal holati"},
    {"command": "taklif_top", "description": "🎁 Taklif tanlovi: shu oy reytingi"},
    {"command": "sorovnoma", "description": "📊 Haftalik so'rovnomani hozir tekshirish"},
]


def env(k):
    v = os.environ.get(k, "").strip()
    if not v:
        sys.exit(f"::error::{k} yo'q — GitHub → Settings → Secrets ga qo'shing")
    return v


def http(method, url, data=None, headers=None, raw=False, _try=0):
    req = urllib.request.Request(url, data=data, method=method, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            body = r.read()
            return r.status, (body if raw else json.loads(body or b"{}"))
    except urllib.error.URLError as e:
        if isinstance(e, urllib.error.HTTPError) or _try >= 3:
            if not isinstance(e, urllib.error.HTTPError):
                raise
        else:
            import time
            print(f"↻ tarmoq uzildi ({e.reason}), qayta urinish {_try + 1}/3…")
            time.sleep(3 * (_try + 1))
            return http(method, url, data, headers, raw, _try + 1)
        body = e.read()
        try:
            return e.code, json.loads(body)
        except Exception:  # noqa
            return e.code, {"raw": body[:300].decode("utf-8", "replace")}
    except ConnectionError as e:
        if _try >= 3:
            raise
        import time
        print(f"↻ tarmoq uzildi ({e}), qayta urinish {_try + 1}/3…")
        time.sleep(3 * (_try + 1))
        return http(method, url, data, headers, raw, _try + 1)
    except urllib.error.HTTPError as e:
        body = e.read()
        try:
            return e.code, json.loads(body)
        except Exception:  # noqa
            return e.code, {"raw": body[:300].decode("utf-8", "replace")}


def cf(method, path, token, payload=None, multipart=None, soft=False):
    headers = {"Authorization": f"Bearer {token}"}
    data = None
    if multipart is not None:
        data, ctype = multipart
        headers["Content-Type"] = ctype
    elif payload is not None:
        data = json.dumps(payload).encode()
        headers["Content-Type"] = "application/json"
    code, j = http(method, CF + path, data, headers)
    if not (200 <= code < 300) or not j.get("success", True):
        if soft:
            return None
        errs = [e.get("message") for e in (j.get("errors") or [])] or j
        sys.exit(f"::error::Cloudflare {method} {path.split('/scripts/')[-1]}: {code} {errs}")
    return j.get("result")


def tg(token, method, payload):
    code, j = http("POST", f"https://api.telegram.org/bot{token}/{method}", json.dumps(payload).encode(),
                   {"Content-Type": "application/json"})
    if not j.get("ok"):
        print(f"::warning::Telegram {method}: {j.get('description')}")
    return j.get("result")


def multipart(parts):
    b = uuid.uuid4().hex
    out = b""
    for name, filename, ctype, content in parts:
        out += f"--{b}\r\nContent-Disposition: form-data; name=\"{name}\"; filename=\"{filename}\"\r\n" \
               f"Content-Type: {ctype}\r\n\r\n".encode() + content + b"\r\n"
    return out + f"--{b}--\r\n".encode(), f"multipart/form-data; boundary={b}"


def main():
    kind = sys.argv[sys.argv.index("--bot") + 1] if "--bot" in sys.argv else "doggy"
    cfg_b = BOTS[kind]
    NAME = cfg_b["name"]
    bot = env(cfg_b["token_env"])
    if "--unhook" in sys.argv:
        tg(bot, "deleteWebhook", {"drop_pending_updates": False})
        print("Webhook o'chirildi — bot getUpdates rejimida (report.py).")
        return
    tok = env("CF_WORKERS_TOKEN")
    repo = env("GITHUB_REPOSITORY")
    ghtok = env("BOT_GITHUB_TOKEN") if cfg_b["needs_github"] else ""
    secret = hmac.new(bot.encode(), f"{NAME}-webhook".encode(), hashlib.sha256).hexdigest()[:48]

    # 0b) Xavfsizlik: bot allaqachon BOSHQA xizmatga ulangan bo'lsa — buzmaymiz (FORCE_WEBHOOK=1 bilan almashtiriladi)
    info = tg(bot, "getWebhookInfo", {}) or {}
    old_updates = info.get("allowed_updates") or []
    forward = ""   # rest: eski xizmat (masalan Supabase) — bizga tegishli bo'lmagan xabarlar o'shanga uzatiladi
    if kind == "rest" and info.get("url") and NAME not in info["url"]:
        forward = info["url"]
        host = forward.split("/")[2] if "//" in forward else "?"
        print(f"↪️ Eski manzil saqlanadi: {host} — lug'atga oid bo'lmagan xabarlar unga uzatiladi")
    elif info.get("url") and NAME not in info["url"] and os.environ.get("FORCE_WEBHOOK") != "1":
        host = info["url"].split("/")[2] if "//" in info["url"] else "?"
        sys.exit(f"::error::Bot hozir boshqa manzilga ulangan ({host}). Uni buzmaslik uchun to'xtadim. "
                 f"Almashtirish kerak bo'lsa — workflow'ni force_webhook bilan ishga tushiring.")

    # 0) Kalit tekshiruvi — xato bo'lsa, sababini aniq aytadi
    c, j = http("GET", CF + "/user/tokens/verify", headers={"Authorization": f"Bearer {tok}"})
    st = (j.get("result") or {}).get("status")
    print(f"Kalit: {'faol' if st == 'active' else f'HTTP {c}, holati: {st}'} (uzunligi {len(tok)})")
    if st != "active":
        sys.exit("::error::CF_WORKERS_TOKEN haqiqiy emas — kalit to'liq nusxalanganini tekshiring (bo'sh joy, qator uzilishi)")
    # Hisob: CF_WORKERS_ACCOUNT_ID bo'lsa o'sha, aks holda kalit ko'radigan yagona hisob.
    # (CF_ACCOUNT_ID — rasm yasash uchun Workers AI hisobi, u boshqa bo'lishi mumkin.)
    acc = os.environ.get("CF_WORKERS_ACCOUNT_ID", "").strip()
    if not acc:
        c2, j2 = http("GET", CF + "/accounts", headers={"Authorization": f"Bearer {tok}"})
        accs = [a_.get("id") for a_ in (j2.get("result") or []) if a_.get("id")]
        if len(accs) != 1:
            sys.exit(f"::error::Kalit {len(accs)} ta hisobni ko'radi — CF_WORKERS_ACCOUNT_ID secretini qo'shing")
        acc = accs[0]
    print(f"Hisob: {acc[:6]}…")
    if kind == "rest" and not forward:
        # Qayta joylashda avvalgi FORWARD_URL va eski update turlarini yo'qotmaymiz
        st_ = cf("GET", f"/accounts/{acc}/workers/scripts/{NAME}/settings", tok, soft=True) or {}
        for b in st_.get("bindings") or []:
            if b.get("name") == "FORWARD_URL":
                forward = b.get("text") or ""
            if b.get("name") == "FORWARD_UPDATES":
                old_updates = json.loads(b.get("text") or "[]")
        if forward:
            print(f"↪️ Uzatish davom etadi: {forward.split('/')[2]}")

    # 1) Skript + secrets
    script = cfg_b["script"]
    bindings = [
        {"type": "secret_text", "name": "TELEGRAM_BOT_TOKEN", "text": bot},
        {"type": "secret_text", "name": "WEBHOOK_SECRET", "text": secret},
        {"type": "plain_text", "name": "REPO", "text": repo},
        {"type": "plain_text", "name": "SITE", "text": SITE},
        {"type": "plain_text", "name": "CHANNEL", "text": CHANNEL},
    ]
    updates = list(cfg_b["updates"])
    if forward:
        old_updates = old_updates or ["message", "edited_message", "callback_query", "inline_query",
                                      "chosen_inline_result", "pre_checkout_query", "my_chat_member"]
        updates = sorted(set(updates) | set(old_updates))
        bindings.append({"type": "plain_text", "name": "FORWARD_URL", "text": forward})
        bindings.append({"type": "plain_text", "name": "FORWARD_UPDATES", "text": json.dumps(old_updates)})
    if kind == "rest":
        # HSK Xotira bazasi — ruxsat tekshiruvi (faqat o'qituvchi/o'quvchi). Kalit bo'lmasa lug'at hammaga ochiq qoladi.
        sk = os.environ.get("HSKX_SERVICE_KEY", "").strip()
        sb_url = os.environ.get("HSKX_SUPABASE_URL", "").strip() or (
            "https://" + forward.split("/")[2] if "supabase.co" in forward else "")
        if sk and sb_url:
            bindings.append({"type": "plain_text", "name": "SUPABASE_URL", "text": sb_url})
            bindings.append({"type": "secret_text", "name": "HSKX_SERVICE_KEY", "text": sk})
            print(f"🔐 Ruxsat: faqat HSK Xotira a'zolari ({sb_url.split('//')[1]})")
        else:
            print("::warning::HSKX_SERVICE_KEY yo'q — lug'at hozircha hammaga ochiq")
        # 🚨 Nosozlik signali: kanal boti webhook'i va GitHub workflow'larini tekshirish uchun
        if os.environ.get("TELEGRAM_BOT_TOKEN", "").strip():
            bindings.append({"type": "secret_text", "name": "DOGGY_BOT_TOKEN", "text": os.environ["TELEGRAM_BOT_TOKEN"].strip()})
        if os.environ.get("BOT_GITHUB_TOKEN", "").strip():
            bindings.append({"type": "secret_text", "name": "GH_TOKEN", "text": os.environ["BOT_GITHUB_TOKEN"].strip()})
        fsa = os.environ.get("FB_SA", "").strip()
        if fsa:
            try:
                em = json.loads(fsa).get("client_email", "?")
                bindings.append({"type": "secret_text", "name": "FB_SA", "text": fsa})
                print(f"🧪 Testlar boshqaruvi: Firebase ({em.split('@')[1] if '@' in em else em})")
            except Exception:
                print("::warning::FB_SA JSON emas — testlar boshqaruvi o'chiq")
        else:
            print("::warning::FB_SA yo'q — /testlar hozircha ishlamaydi")
    if ghtok:
        bindings.append({"type": "secret_text", "name": "GITHUB_TOKEN", "text": ghtok})
    if kind == "doggy":   # workers.dev → workers.dev fetch bloklanadi (1042), shuning uchun service binding
        bindings.append({"type": "service", "name": "REST", "service": BOTS["rest"]["name"], "environment": "production"})
    meta = {"main_module": script, "compatibility_date": "2024-09-23", "bindings": bindings}
    code = open(os.path.join(ROOT, "worker", script), "rb").read()
    cf("PUT", f"/accounts/{acc}/workers/scripts/{NAME}", tok, multipart=multipart([
        ("metadata", "metadata.json", "application/json", json.dumps(meta).encode()),
        (script, script, "application/javascript+module", code)]))
    print("✅ Skript yuklandi")

    # 2) 21:00 Toshkent = 16:00 UTC
    if cfg_b["cron"]:
        crons = cfg_b["cron"] if isinstance(cfg_b["cron"], list) else [cfg_b["cron"]]
        cf("PUT", f"/accounts/{acc}/workers/scripts/{NAME}/schedules", tok, payload=[{"cron": c} for c in crons])
        print(f"✅ Cron: {', '.join(crons)}")

    # 3) workers.dev manzil
    cf("POST", f"/accounts/{acc}/workers/scripts/{NAME}/subdomain", tok, payload={"enabled": True, "previews_enabled": False})
    sub = (cf("GET", f"/accounts/{acc}/workers/subdomain", tok) or {}).get("subdomain")
    if not sub:
        sys.exit("::error::workers.dev subdomeni topilmadi — Cloudflare → Workers & Pages da bir marta yoqing")
    base = f"https://{NAME}.{sub}.workers.dev"
    for _ in range(20):   # yangi manzil tarqalishini kutish
        c, _r = http("GET", base, headers={"User-Agent": "deploy"}, raw=True)
        if c == 200:
            break
        time.sleep(3)
    print(f"✅ Manzil: {base}")

    # 4) Telegram webhook
    tg(bot, "setWebhook", {"url": base + "/tg", "secret_token": secret,
                           "allowed_updates": updates, "max_connections": 10})
    info = tg(bot, "getWebhookInfo", {}) or {}
    print(f"✅ Webhook: {'ulandi' if info.get('url', '').startswith(base) else 'XATO'} · navbatda {info.get('pending_update_count')} ta")

    if kind == "rest":
        # Eski botning buyruqlarini o'chirmay, faqat /lugat qo'shamiz
        cur = tg(bot, "getMyCommands", {}) or []
        names = {c["command"] for c in cur}
        tg(bot, "setMyCommands", {"commands": cur + [c for c in REST_COMMANDS if c["command"] not in names]})
        tg(bot, "setMyCommands", {"commands": REST_COMMANDS_ZH, "language_code": "zh"})   # Telegram tili xitoycha bo'lganlarga
        me = tg(bot, "getMe", {}) or {}
        print(f"✅ Tayyor — @{me.get('username')} (inline: {'yoqilgan' if me.get('supports_inline_queries') else 'BotFather /setinline kerak'})")
        return

    # 5) Admin menyusi va xabar
    cfg = json.load(open(os.path.join(ROOT, "data", "config.json"), encoding="utf-8"))
    tg(bot, "deleteMyCommands", {})   # hamma uchun menyu yo'q (taklif — @rest_osbot'da)
    me = tg(bot, "getMe", {}) or {}
    print(f"🤖 Bot: @{me.get('username')} (taklif foydalanuvchilari @rest_osbot'da)")
    chk = tg(bot, "getChatMember", {"chat_id": "@" + CHANNEL.lstrip("@"), "user_id": me.get("id")}) or {}
    print("🎁 Taklif havolasi huquqi: " + ("✅ bor" if chk.get("can_invite_users") or chk.get("status") == "creator"
          else "❌ yo'q — kanal sozlamalarida botga «Foydalanuvchilarni taklif qilish» huquqini bering"))
    for cid in cfg.get("admin_chat_ids") or []:
        tg(bot, "setMyCommands", {"commands": COMMANDS, "scope": {"type": "chat", "chat_id": int(cid)}})
        tg(bot, "sendMessage", {"chat_id": cid, "parse_mode": "HTML", "text":
            "✅ <b>Bot yangilandi</b> — endi buyruqlarga bir necha soniyada javob beradi.\n\n"
            "/ertaga · /bugun · /obhavo_pauza · /obhavo_davom · /holat\n"
            "🎁 /taklif_top · 📊 /sorovnoma (taklif havolasi: @rest_osbot → /taklif)"})
    print("✅ Tayyor")


if __name__ == "__main__":
    main()
