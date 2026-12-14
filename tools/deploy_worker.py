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
NAME = "doggy-bot"
CF = "https://api.cloudflare.com/client/v4"
COMMANDS = [
    {"command": "ertaga", "description": "Ertangi postlar (bekor qilish tugmasi bilan)"},
    {"command": "bugun", "description": "Bugungi qolgan postlar"},
    {"command": "obhavo_pauza", "description": "Ob-havo postini to'xtatish"},
    {"command": "obhavo_davom", "description": "Ob-havo postini qayta yoqish"},
    {"command": "holat", "description": "Kanal holati"},
]


def env(k):
    v = os.environ.get(k, "").strip()
    if not v:
        sys.exit(f"::error::{k} yo'q — GitHub → Settings → Secrets ga qo'shing")
    return v


def http(method, url, data=None, headers=None, raw=False):
    req = urllib.request.Request(url, data=data, method=method, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            body = r.read()
            return r.status, (body if raw else json.loads(body or b"{}"))
    except urllib.error.HTTPError as e:
        body = e.read()
        try:
            return e.code, json.loads(body)
        except Exception:  # noqa
            return e.code, {"raw": body[:300].decode("utf-8", "replace")}


def cf(method, path, token, payload=None, multipart=None):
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
    bot = env("TELEGRAM_BOT_TOKEN")
    if "--unhook" in sys.argv:
        tg(bot, "deleteWebhook", {"drop_pending_updates": False})
        print("Webhook o'chirildi — bot getUpdates rejimida (report.py).")
        return
    tok = env("CF_WORKERS_TOKEN")
    ghtok, repo = env("BOT_GITHUB_TOKEN"), env("GITHUB_REPOSITORY")
    secret = hmac.new(bot.encode(), b"doggy-bot-webhook", hashlib.sha256).hexdigest()[:48]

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

    # 1) Skript + secrets
    meta = {"main_module": "bot.js", "compatibility_date": "2024-09-23", "bindings": [
        {"type": "secret_text", "name": "TELEGRAM_BOT_TOKEN", "text": bot},
        {"type": "secret_text", "name": "GITHUB_TOKEN", "text": ghtok},
        {"type": "secret_text", "name": "WEBHOOK_SECRET", "text": secret},
        {"type": "plain_text", "name": "REPO", "text": repo},
    ]}
    code = open(os.path.join(ROOT, "worker", "bot.js"), "rb").read()
    cf("PUT", f"/accounts/{acc}/workers/scripts/{NAME}", tok, multipart=multipart([
        ("metadata", "metadata.json", "application/json", json.dumps(meta).encode()),
        ("bot.js", "bot.js", "application/javascript+module", code)]))
    print("✅ Skript yuklandi")

    # 2) 21:00 Toshkent = 16:00 UTC
    cf("PUT", f"/accounts/{acc}/workers/scripts/{NAME}/schedules", tok, payload=[{"cron": "0 16 * * *"}])
    print("✅ Cron: har kuni 21:00 (Toshkent)")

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
    info = tg(bot, "getWebhookInfo", {}) or {}
    if info.get("url") and NAME not in info["url"]:
        print(f"::warning::Bot oldin boshqa webhook'ga ulangan edi — almashtirildi")
    tg(bot, "setWebhook", {"url": base + "/tg", "secret_token": secret,
                           "allowed_updates": ["message", "callback_query", "chat_member"], "max_connections": 5})
    info = tg(bot, "getWebhookInfo", {}) or {}
    print(f"✅ Webhook: {'ulandi' if info.get('url', '').startswith(base) else 'XATO'} · navbatda {info.get('pending_update_count')} ta")

    # 5) Admin menyusi va xabar
    cfg = json.load(open(os.path.join(ROOT, "data", "config.json"), encoding="utf-8"))
    for cid in cfg.get("admin_chat_ids") or []:
        tg(bot, "setMyCommands", {"commands": COMMANDS, "scope": {"type": "chat", "chat_id": int(cid)}})
        tg(bot, "sendMessage", {"chat_id": cid, "parse_mode": "HTML", "text":
            "✅ <b>Bot yangilandi</b> — endi buyruqlarga bir necha soniyada javob beradi.\n\n"
            "/ertaga · /bugun · /obhavo_pauza · /obhavo_davom · /holat"})
    print("✅ Tayyor")


if __name__ == "__main__":
    main()
