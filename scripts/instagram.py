#!/usr/bin/env python3
"""📸 Instagram'ga kuniga bitta Reels chiqaradi (rasmiy Instagram API, Instagram Login).
  python3 scripts/instagram.py check     — kalit va akkauntni tekshiradi, hech narsa chiqarmaydi
  python3 scripts/instagram.py publish   — data/instagram.json navbatidagi birinchi so'z (faqat enabled: true bo'lsa; --force — qo'lda)
Kalit: GitHub Secrets → IG_TOKEN. Kalit hech qachon chop etilmaydi."""
import hashlib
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

API, F = "https://graph.instagram.com/v26.0", os.path.join(ROOT, "data", "instagram.json")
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


def token_watch(d):
    """Kalit 60 kun ishlaydi: 50-kundan boshlab adminga eslatadi. Kalitning o'zi emas, faqat qisqa izi (hash) saqlanadi."""
    fp, now = hashlib.sha256(TOKEN.encode()).hexdigest()[:8], int(time.time())
    if (d.get("token") or {}).get("fp") != fp:
        d["token"] = {"fp": fp, "since": now}
        return
    left = 60 - (now - d["token"]["since"]) // 86400
    if left <= 10:
        notify(f"📸 Instagram kaliti taxminan {max(left, 0)} kundan keyin tugaydi. Meta sahifasidan yangisini olib, IG_TOKEN o'rniga qo'ying.", header="", link=False)


def publish(force=False):
    d = load()
    if not d.get("enabled") and not force:
        print("⏸ data/instagram.json: enabled — false, hech narsa chiqarilmadi"); return 0
    item = d["queue"][0] if d["queue"] else None
    if not item:
        notify("📸 Instagram navbati tugadi — yangi so'zlar qo'shish kerak."); return 0
    import make_reel as M
    with open(os.path.join(ROOT, "data", "posts.json"), encoding="utf-8") as fh:
        p = next(x for x in json.load(fh)["posts"] if x["id"] == item["id"])
    uz = item.get("uz") or M.short_uz(p["translation_uz"])
    me = call("GET", "me", fields="user_id,username")
    if me.get("username") != d["username"]:
        raise IgError(f"kalit boshqa akkauntniki: @{me.get('username')}")
    token_watch(d)
    with tempfile.TemporaryDirectory() as t:
        v = os.path.join(t, "reel.mp4"); M.build(p, v, uz=uz)
        url = host(v, f"{p['id']}.mp4")
    c = call("POST", f"{me['user_id']}/media", media_type="REELS", video_url=url, caption=caption(p, uz), share_to_feed="true",
             is_ai_generated="true")   # rasm va ovoz AI yordamida yasalgan — halol belgilaymiz
    wait_ready(c["id"])
    try:
        r = call("POST", f"{me['user_id']}/media_publish", creation_id=c["id"])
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
            me = call("GET", "me", fields="user_id,username,account_type"); q = call("GET", f"{me['user_id']}/content_publishing_limit", fields="quota_usage,config")
            print("✅ Ulandi:", me.get("username"), me.get("account_type"), "| limit:", json.dumps(q.get("data"))); return 0
        return publish("--force" in a)
    except IgError as e:
        print(f"::error::{e}"); notify(f"📸 Instagram xatosi: {e}"); return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
