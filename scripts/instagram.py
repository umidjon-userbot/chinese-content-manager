#!/usr/bin/env python3
"""📸 Instagram'ga kuniga bitta Reels chiqaradi (rasmiy Instagram API, Unified login).
  python3 scripts/instagram.py check     — kalit va akkauntni tekshiradi, hech narsa chiqarmaydi
  python3 scripts/instagram.py publish   — data/instagram.json navbatidagi birinchi so'z (faqat enabled: true bo'lsa; --force — qo'lda)
Kalit: GitHub Secrets → IG_TOKEN. Kalit hech qachon chop etilmaydi."""
import calendar
import json
import os
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path[:0] = [os.path.join(ROOT, "scripts"), os.path.join(ROOT, "tools", "reels")]
from notify import notify  # noqa: E402

API, F = "https://graph.facebook.com/v26.0", os.path.join(ROOT, "data", "instagram.json")
TOKEN = os.environ.get("IG_TOKEN", "").strip()
MEDIA_BRANCH = "reels-media"   # Instagram videoni ochiq havoladan oladi; shu tarmoqda faqat oxirgi video turadi


class IgError(Exception):
    pass


def call(method, path, **params):
    data = urllib.parse.urlencode(params).encode()
    url = f"{API}/{path}" + ("?" + data.decode() if method == "GET" and params else "")
    req = urllib.request.Request(url, data=data if method == "POST" else None, method=method, headers={"Authorization": f"Bearer {TOKEN}"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        try:
            x = json.load(e).get("error", {})
            msg = f"{x.get('code')} {x.get('error_user_msg') or x.get('message')}"
        except Exception:  # noqa
            msg = f"HTTP {e.code}"
        raise IgError(msg.replace(TOKEN, "***")) from None
    except (urllib.error.URLError, TimeoutError) as e:
        raise IgError(f"tarmoq: {e}".replace(TOKEN, "***")) from None


def load():
    with open(F, encoding="utf-8") as fh:
        return json.load(fh)


def save(d):
    with open(F, "w", encoding="utf-8") as fh:
        json.dump(d, fh, ensure_ascii=False, indent=1)


def git(*a, **k):
    return subprocess.run(["git", "-c", "user.name=github-actions[bot]", "-c", "user.email=41898282+github-actions[bot]@users.noreply.github.com", *a],
                          check=True, capture_output=True, text=True, **k).stdout.strip()


def host(video, name):
    """Videoni alohida tarmoqqa bitta commit qilib qo'yadi (tarix to'planmaydi) va ochiq havolasini qaytaradi."""
    repo = os.environ["GITHUB_REPOSITORY"]
    blob = git("hash-object", "-w", video, cwd=ROOT)
    tree = git("mktree", input=f"100644 blob {blob}\t{name}\n", cwd=ROOT)
    sha = git("commit-tree", tree, "-m", f"{name} [skip ci]", cwd=ROOT)
    git("push", "-f", "origin", f"{sha}:refs/heads/{MEDIA_BRANCH}", cwd=ROOT)
    return f"https://raw.githubusercontent.com/{repo}/{sha}/{name}"


def caption(p, uz):
    x = p["examples"][0]
    return (f"🐶 «{uz[:1].upper() + uz[1:]}» xitoychada — {p['hanzi']} ({p['pinyin']})\n\n📝 {x['zh']}\n{x['pinyin']}\n{x['uz']}\n\n"
            f"💬 Shu so'z bilan bitta gap tuzib, izohda yozing!\n📌 Har kuni yangi so'z. Havola sahifamizda.\n\n"
            f"#xitoytili #xitoycha #hsk #hsk{p.get('hsk_level') or ''} #chinese #learnchinese #doggy")


def wait_ready(cid):
    for _ in range(30):   # odatda 1 daqiqa ichida tayyor bo'ladi
        s = call("GET", cid, fields="status_code,status")
        if s.get("status_code") == "FINISHED":
            return
        if s.get("status_code") in ("ERROR", "EXPIRED"):
            raise IgError(f"Instagram videoni qabul qilmadi: {s.get('status')}")
        time.sleep(20)
    raise IgError("Instagram 10 daqiqada videoni tayyorlamadi")


def token_info():
    try:
        return call("GET", "debug_token", input_token=TOKEN).get("data") or {}
    except IgError as e:
        print("ℹ️ debug_token:", e)
        return {}


def permissions(info):
    """Berilgan ruxsatlar; bilib bo'lmasa — None."""
    if info.get("scopes"):
        return set(info["scopes"])
    try:
        return {x["permission"] for x in call("GET", "me/permissions").get("data", []) if x.get("status") == "granted"} or None
    except IgError as e:
        print("ℹ️ me/permissions:", e)
        return None


def token_watch(info):
    """Odatda bu kalit muddatsiz (expires_at = 0). Muddatli bo'lsa, oxirgi 10 kunda adminga eslatadi."""
    end = info.get("expires_at") or 0
    left = (end - time.time()) / 86400
    if end and left <= 10:
        notify(f"📸 Instagram kaliti taxminan {max(int(left), 0)} kundan keyin tugaydi. Meta sahifasidan yangisini olib, IG_TOKEN o'rniga qo'ying.", header="", link=False)


def account(d, info):
    """Kalit ulashgan akkauntlar ichidan data/instagram.json → username ni topadi (/me bu yerda Instagram emas, tizim foydalanuvchisi)."""
    ids = [d["user_id"]] if d.get("user_id") else []
    for s in info.get("granular_scopes") or []:
        if s.get("scope", "").startswith("instagram"):
            ids += s.get("target_ids") or []
    try:
        ids += [x["id"] for x in call("GET", "me/assigned_instagram_accounts", fields="id").get("data", [])]
    except IgError:
        pass
    seen, err = [], None
    for i in dict.fromkeys(ids):
        try:
            name = call("GET", i, fields="username").get("username")
        except IgError as e:
            err = e
            continue
        if name == d["username"]:
            d["user_id"] = i
            return i
        seen.append(f"@{name}")
    raise IgError(f"kalit @{d['username']} akkauntini ko'rmayapti" + (f" (ko'rinadiganlari: {', '.join(seen)})" if seen else "") + (f" — {err}" if err else ""))


def publish(force=False):
    d = load()
    if not d.get("enabled") and not force:
        print("⏸ data/instagram.json: enabled — false, hech narsa chiqarilmadi"); return 0
    day = lambda s: time.strftime("%Y-%m-%d", time.gmtime(s + 5 * 3600))  # noqa: E731 — Toshkent kuni
    if not force and d["posted"] and day(calendar.timegm(time.strptime(d["posted"][-1]["at"], "%Y-%m-%dT%H:%M:%SZ"))) == day(time.time()):
        print("⏸ bugun bitta Reels chiqqan, navbat ertaga"); return 0
    item = d["queue"][0] if d["queue"] else None
    if not item:
        notify("📸 Instagram navbati tugadi — yangi so'zlar qo'shish kerak."); return 0
    import make_reel as M
    with open(os.path.join(ROOT, "data", "posts.json"), encoding="utf-8") as fh:
        p = next(x for x in json.load(fh)["posts"] if x["id"] == item["id"])
    uz = item.get("uz") or M.short_uz(p["translation_uz"])
    info = token_info(); uid = account(d, info); token_watch(info)
    with tempfile.TemporaryDirectory() as t:
        v = os.path.join(t, "reel.mp4"); M.build(p, v, uz=uz)
        url = host(v, f"{p['id']}.mp4")
    c = call("POST", f"{uid}/media", media_type="REELS", video_url=url, caption=caption(p, uz), share_to_feed="true",
             is_ai_generated="true")   # rasm va ovoz AI yordamida yasalgan — halol belgilaymiz
    wait_ready(c["id"])
    try:
        r = call("POST", f"{uid}/media_publish", creation_id=c["id"])
    except IgError:
        # javob yo'lda yo'qolgan bo'lishi mumkin: chiqib bo'lgan bo'lsa, ertaga takrorlamaymiz
        time.sleep(20)
        if call("GET", c["id"], fields="status_code").get("status_code") != "PUBLISHED":
            raise
        r = {"id": ""}
    d["queue"].pop(0); d["posted"].append({"id": p["id"], "media_id": r["id"], "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}); save(d)
    try:
        link = call("GET", r["id"], fields="permalink").get("permalink", "") if r["id"] else ""
    except IgError:
        link = ""
    notify(f"📸 Instagram: {p['hanzi']} — {uz} chiqdi\n{link}", header="", link=False)
    print("✅ chiqdi:", p["id"], link)
    if len(d["queue"]) == 5:
        notify("📸 Instagram navbatida 5 ta so'z qoldi.", header="", link=False)
    return 0


def main(a):
    if not TOKEN:
        print("ℹ️ IG_TOKEN hali qo'yilmagan — Instagram ulanmagan"); return 0
    try:
        if "check" in a:
            info = token_info(); uid = account(load(), info); q = call("GET", f"{uid}/content_publishing_limit", fields="quota_usage,config")
            got = permissions(info); need = {"instagram_basic", "instagram_content_publish"} - (got or set())
            end = info.get("expires_at") if info else None
            print("✅ Ulandi: @" + load()["username"], uid, "| muddat:", "noma'lum" if end is None else "cheksiz" if not end else time.strftime("%Y-%m-%d", time.gmtime(end)),
                  "| yetishmagan ruxsat:", "noma'lum" if got is None else ", ".join(sorted(need)) or "yo'q", "| limit:", json.dumps(q.get("data"))); return 0
        return publish("--force" in a)
    except IgError as e:
        print(f"::error::{e}"); notify(f"📸 Instagram xatosi: {e}"); return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
