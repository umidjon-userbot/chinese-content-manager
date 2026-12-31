#!/usr/bin/env python3
"""📸 Instagram'ga kuniga bitta Reels chiqaradi (rasmiy Instagram API, Unified login).
  python3 scripts/instagram.py check             — kalit va akkauntni tekshiradi, hech narsa chiqarmaydi
  python3 scripts/instagram.py due               — hozir nima chiqishi kerak: reel, story yoki bo'sh (tarmoqsiz)
  python3 scripts/instagram.py auto              — vaqti kelganini chiqaradi (kuniga 1 Reels va storislar)
  python3 scripts/instagram.py reel [id]         — hozir bitta Reels;  story [n] — hozir n ta storis
  python3 scripts/instagram.py cover hsk1,uy     — Highlights sarlavha kartalari
Sozlama va holat: data/instagram.json, so'zlar: data/instagram_pool.json (js/instagram.js tartibi bilan bir xil bo'lsin).
Kalit: GitHub Secrets → IG_TOKEN. Kalit hech qachon chop etilmaydi."""
import calendar
import json
import os
import re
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
POOL_F, POSTS_F = os.path.join(ROOT, "data", "instagram_pool.json"), os.path.join(ROOT, "data", "posts.json")
MAX_TRIES = 3   # xato bo'lsa, bir kunda shuncha marta qayta uriniladi
TOKEN = os.environ.get("IG_TOKEN", "").strip()
MEDIA_BRANCH = "reels-media"   # Instagram videoni ochiq havoladan oladi; shu tarmoqda faqat oxirgi video turadi


class IgError(Exception):
    pass


class Blocked(IgError):
    """Meta ilovani chekladi («API access blocked», 200): qayta urinish foydasiz, sababi Meta panelida ko'rinadi."""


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
            if x.get("code") == 200 and "blocked" in str(x.get("message")).lower():
                more = {k: x[k] for k in ("message", "type", "error_subcode", "error_user_title", "error_user_msg", "fbtrace_id") if x.get(k)}
                raise Blocked(json.dumps(more, ensure_ascii=False).replace(TOKEN, "***")) from None
        except Blocked:
            raise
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
        except Blocked:
            raise
        except IgError as e:
            err = e
            continue
        if name == d["username"]:
            d["user_id"] = i
            return i
        seen.append(f"@{name}")
    raise IgError(f"kalit @{d['username']} akkauntini ko'rmayapti" + (f" (ko'rinadiganlari: {', '.join(seen)})" if seen else "") + (f" — {err}" if err else ""))


# ---------- Tanlash (js/instagram.js bilan bir xil) ----------
def local(ts=None):
    return time.gmtime((time.time() if ts is None else ts) + 5 * 3600)   # Toshkent


def day_of(at):
    return time.strftime("%Y-%m-%d", local(calendar.timegm(time.strptime(at, "%Y-%m-%dT%H:%M:%SZ"))))


def read(f):
    with open(f, encoding="utf-8") as fh:
        return json.load(fh)


def usable(p):
    """Tekshirilgan so'zlar tugasa — shu shartga mos boshqa HSK so'zlari o'zi davom etadi."""
    ex = (p.get("examples") or [{}])[0].get("zh", "")
    uz = short(p.get("translation_uz"))
    return (re.match(r"hsk\d-", p["id"]) and p.get("status") != "Draft" and len(p["hanzi"]) <= 4 and p["hanzi"] in ex and 4 <= len(ex) <= 16
            and 2 <= len(uz) <= 14 and len(uz.split()) <= 2 and not re.search(r"moq$|maslik$|…|\.\.\.", uz))


def short(s):
    return re.split(r"[,;/]", re.sub(r"\([^)]*\)", "", str(s or "")))[0].strip()


def has_dog(i):
    return os.path.exists(os.path.join(ROOT, "assets", "doggy", "raw", f"{i}.jpg"))


def next_reel(d, pool, posts, day):
    used = {x["id"] for x in d["posted"]} | set(d.get("skip") or [])
    free = [w for w in pool["words"] if w["id"] not in used]
    by = {w["id"]: w for w in pool["words"]}
    pin = [w for w in free if w.get("on") == day]
    if pin:
        return pin[0]
    for i in d.get("queue") or []:
        if i not in used:
            return by.get(i) or {"id": i}
    for w in free:
        if not w.get("on") or w["on"] < day:
            return w
    p = next((p for p in posts if p["id"] not in used and p["id"] not in by and p["id"] not in (pool.get("bad") or []) and usable(p) and has_dog(p["id"])), None)
    return {"id": p["id"]} if p else None


def next_stories(d, pool, n):
    """Har kuni bitta soha: navbatdagi sohadan n ta so'z. Hammasi chiqib bo'lsa, aylanma qaytadan boshlanadi."""
    skip, hist = set(d.get("skip") or []), d.get("stories") or []
    cnt = {}
    for x in hist:
        cnt[x["id"]] = cnt.get(x["id"], 0) + 1
    words = [w for w in pool["words"] if w["id"] not in skip]
    if not words:
        return []
    m = min(cnt.get(w["id"], 0) for w in words)
    keys = list(pool["topics"]); last = hist[-1].get("t") if hist else None
    k = keys.index(last) + 1 if last in keys else 0
    for t in keys[k:] + keys[:k]:
        ws = [w for w in words if w["t"] == t and cnt.get(w["id"], 0) == m]
        if ws:
            return ws[:n]
    return []


def due(d, now=None):
    n = local(now); day, hm = time.strftime("%Y-%m-%d", n), time.strftime("%H:%M", n)
    tr = d.get("tries") or {}; tr = tr if tr.get("day") == day else {}
    st = d.get("story") or {}
    out = []
    if st.get("enabled") and hm >= st.get("time", "12:00") and tr.get("story", 0) < MAX_TRIES and sum(day_of(x["at"]) == day for x in d.get("stories") or []) < int(st.get("count", 3)):
        out.append("story")
    if d.get("enabled") and hm >= d.get("time", "19:30") and tr.get("reel", 0) < MAX_TRIES and not any(day_of(x["at"]) == day for x in d["posted"]):
        out.append("reel")
    return out


def tried(d, what):
    day = time.strftime("%Y-%m-%d", local())
    if (d.get("tries") or {}).get("day") != day:
        d["tries"] = {"day": day}
    d["tries"][what] = d["tries"].get(what, 0) + 1
    save(d)


# ---------- Chiqarish ----------
def push_media(uid, **params):
    """Konteyner → tayyor bo'lishini kutish → chiqarish. media id qaytaradi (javob yo'qolgan bo'lsa — bo'sh)."""
    try:
        c = call("POST", f"{uid}/media", is_ai_generated="true", **params)   # rasm va ovoz AI yordamida yasalgan — halol belgilaymiz
    except IgError as e:
        if "is_ai_generated" not in str(e):
            raise
        c = call("POST", f"{uid}/media", **params)
    wait_ready(c["id"])
    try:
        return call("POST", f"{uid}/media_publish", creation_id=c["id"])["id"]
    except IgError:
        # javob yo'lda yo'qolgan bo'lishi mumkin: chiqib bo'lgan bo'lsa, takrorlamaymiz
        time.sleep(20)
        if call("GET", c["id"], fields="status_code").get("status_code") != "PUBLISHED":
            raise
        return ""


def now_iso():
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def do_reel(d, uid, pid=None):
    import make_reel as M
    pool, posts = read(POOL_F), read(POSTS_F)["posts"]
    w = ({"id": pid} if pid else None) or next_reel(d, pool, posts, time.strftime("%Y-%m-%d", local()))
    if not w:
        notify("📸 Instagram: chiqariladigan so'z qolmadi."); return
    w = next((x for x in pool["words"] if x["id"] == w["id"]), w)
    p = next(x for x in posts if x["id"] == w["id"]); uz = w.get("uz") or M.short_uz(p["translation_uz"])
    with tempfile.TemporaryDirectory() as t:
        v = os.path.join(t, "reel.mp4"); M.build(p, v, uz=uz); url = host(v, f"{p['id']}.mp4")
    mid = push_media(uid, media_type="REELS", video_url=url, caption=caption(p, uz), share_to_feed="true")
    d["queue"] = [i for i in d.get("queue") or [] if i != p["id"]]
    d["posted"].append({"id": p["id"], "media_id": mid, "at": now_iso()}); save(d)
    try:
        link = call("GET", mid, fields="permalink").get("permalink", "") if mid else ""
    except IgError:
        link = ""
    if link:
        d["posted"][-1]["link"] = link; save(d)
    notify(f"📸 Instagram Reels: {p['hanzi']} — {uz} chiqdi\n{link}", header="", link=False); print("✅ Reels:", p["id"], link)


def do_cover(d, uid, key, pool):
    """🗂 Highlights sarlavhasi («HSK 1», «Hayvonlar»…): har biri bir marta, o'z sohasi/darajasi birinchi chiqqan kuni."""
    import make_reel as M
    with tempfile.TemporaryDirectory() as t:
        f = os.path.join(t, "cover.jpg"); M.build_cover(key, f, pool["topics"].get(key)); url = host(f, f"cover-{key}.jpg")
    mid = push_media(uid, media_type="STORIES", image_url=url)
    d.setdefault("covers", []).append({"k": key, "media_id": mid, "at": now_iso()}); save(d); print("✅ sarlavha:", key, mid)


def do_stories(d, uid, n):
    import make_reel as M
    pool, posts = read(POOL_F), {p["id"]: p for p in read(POSTS_F)["posts"]}
    ws = next_stories(d, pool, n); done = []
    have = {x["k"] for x in d.get("covers") or []}
    lv = next((k for k in sorted({w["id"][:4] for w in ws}) if k not in have), None)   # kuniga bittadan daraja sarlavhasi
    for key in [k for k in (lv, ws[0]["t"] if ws else None) if k and k not in have]:
        try:
            do_cover(d, uid, key, pool)
        except IgError as e:
            print("ℹ️ sarlavha chiqmadi:", key, e)
    for w in ws:
        p = posts[w["id"]]; uz = w.get("uz") or M.short_uz(p["translation_uz"])
        with tempfile.TemporaryDirectory() as t:
            v = os.path.join(t, "story.mp4"); M.build_story(p, v, pool["topics"][w["t"]][1], uz=uz); url = host(v, f"story-{p['id']}.mp4")
        mid = push_media(uid, media_type="STORIES", video_url=url)
        d.setdefault("stories", []).append({"id": p["id"], "t": w["t"], "media_id": mid, "at": now_iso()}); save(d)
        done.append(f"{p['hanzi']} — {uz}"); print("✅ storis:", p["id"], mid)
    if done:
        ic, name = pool["topics"][ws[0]["t"]][:2]
        notify(f"📱 Instagram storis chiqdi · {ic} {name}\n" + "\n".join(done), header="", link=False)


def stats(d, uid):
    """Obunachilar soni va oxirgi Reels'lar natijasi (dashboard uchun). Xato bo'lsa — e'tiborsiz."""
    try:
        me = call("GET", uid, fields="followers_count,media_count"); day = time.strftime("%Y-%m-%d", local())
        s = d.setdefault("stats", {}); s["followers"], s["at"] = me.get("followers_count"), now_iso()
        h = [x for x in s.get("history") or [] if x[0] != day] + [[day, me.get("followers_count")]]; s["history"] = h[-90:]
        m = {x["id"]: x for x in call("GET", f"{uid}/media", fields="id,like_count,comments_count,permalink", limit=25).get("data", [])}
        for x in d["posted"]:
            y = m.get(x.get("media_id"))
            if y:
                x["likes"], x["comments"], x["link"] = y.get("like_count", 0), y.get("comments_count", 0), y.get("permalink", x.get("link", ""))
        save(d)
    except (IgError, KeyError) as e:
        print("ℹ️ statistika:", e)


def on_block(d, e, cmd):
    """Bugun boshqa urinilmaydi, ertaga storis vaqtida bir marta qayta tekshiriladi. Xabar: birinchi kuni, keyin haftada bir."""
    print(f"::error::Meta ilovani chekladi: {e}")
    day = time.strftime("%Y-%m-%d", local()); since = (d.get("blocked") or {}).get("since")
    if cmd == "check":
        return
    n = (calendar.timegm(time.strptime(day, "%Y-%m-%d")) - calendar.timegm(time.strptime(since, "%Y-%m-%d"))) // 86400 if since else 0
    if not since or (n and n % 7 == 0):
        notify("📸 Instagram to'xtab turibdi: Meta ilovani chekladi (API access blocked).\nSababi Meta panelida yoziladi: developers.facebook.com → My Apps → Doggy Content Publisher.\nHar kuni bir marta o'zim tekshiraman, ochilsa xabar beraman.")
    d["blocked"] = {"since": since or day, "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "error": str(e)[:300]}
    d["tries"] = {"day": day, "story": MAX_TRIES, "reel": MAX_TRIES}


def merge(run_file):
    """Ish vaqtida dashboard'dan sozlama o'zgargan bo'lsa, ikkalasi ham saqlanadi: sozlamalar — hozirgi fayldan, natijalar — shu yurishdan."""
    d, r = load(), read(run_file)
    for k in ("posted", "stories", "covers"):
        old = {x["at"]: x for x in d.get(k) or []}   # «hl» — dashboard'da qo'yilgan belgi
        new = [{**x, **{q: v for q, v in old.pop(x["at"], {}).items() if q == "hl"}} for x in r.get(k) or []]
        d[k] = sorted(new + list(old.values()), key=lambda x: x["at"])
    for k in ("stats", "tries", "user_id"):
        if k in r:
            d[k] = r[k]
    d.pop("blocked", None)
    if r.get("blocked"):
        d["blocked"] = r["blocked"]
    done = {x["id"] for x in d["posted"]}
    d["queue"] = [i for i in d.get("queue") or [] if i not in done]
    save(d)


def main(a):
    if a[:1] == ["merge"]:
        merge(a[1]); return 0
    cmd = a[0] if a else "check"; arg = a[1] if len(a) > 1 else ""
    d = load()
    if cmd == "due":
        print(" ".join(due(d))); return 0
    if not TOKEN:
        print("ℹ️ IG_TOKEN hali qo'yilmagan — Instagram ulanmagan"); return 0
    code = 0
    try:
        info = token_info(); uid = account(d, info)
        if cmd != "check" and d.pop("blocked", None):
            notify("✅ Instagram yana ishlayapti: Meta cheklovni olib tashladi, postlar o'z vaqtida chiqadi.")
        if cmd == "check":
            q = call("GET", f"{uid}/content_publishing_limit", fields="quota_usage,config")
            got = permissions(info); need = {"instagram_basic", "instagram_content_publish"} - (got or set())
            end = info.get("expires_at") if info else None
            print("✅ Ulandi: @" + d["username"], uid, "| muddat:", "noma'lum" if end is None else "cheksiz" if not end else time.strftime("%Y-%m-%d", time.gmtime(end)),
                  "| yetishmagan ruxsat:", "noma'lum" if got is None else ", ".join(sorted(need)) or "yo'q", "| limit:", json.dumps(q.get("data"))); return 0
        token_watch(info)
    except Blocked as e:
        on_block(d, e, cmd); save(d); return 1
    except IgError as e:
        print(f"::error::{e}"); notify(f"📸 Instagram xatosi: {e}")
        for w in due(d):
            tried(d, w)
        save(d); return 1
    if cmd == "cover":
        try:
            for k in arg.split(","):
                do_cover(d, uid, k, read(POOL_F))
        except IgError as e:
            code = 1; print(f"::error::cover: {e}"); notify(f"📸 Instagram (sarlavha) xatosi: {e}")
    for w in due(d) if cmd == "auto" else [cmd] if cmd in ("reel", "story") else []:
        try:
            if w == "reel":
                do_reel(d, uid, arg if cmd == "reel" and re.fullmatch(r"hsk\d-\d+", arg) else None)
            else:
                day = time.strftime("%Y-%m-%d", local()); have = sum(day_of(x["at"]) == day for x in d.get("stories") or [])
                do_stories(d, uid, int(arg) if arg.isdigit() else int((d.get("story") or {}).get("count", 3)) - (have if cmd == "auto" else 0))
        except IgError as e:
            code = 1; tried(d, w); print(f"::error::{w}: {e}"); notify(f"📸 Instagram ({'Reels' if w == 'reel' else 'storis'}) xatosi: {e}")
    stats(d, uid)
    return code


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
