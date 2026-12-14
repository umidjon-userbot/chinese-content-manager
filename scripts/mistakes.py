#!/usr/bin/env python3
"""📕 Xatolar daftari (@rest_osbot).

  collect — Laoshi Zhuli test natijalaridan (Firebase results/sessions) xato qilingan savollarni
            Supabase `mistakes` jadvaliga yig'adi (yangilarini; eski yozuvlar o'zgarmaydi).
  send    — har bir o'quvchiga (botga ulangan, pauzada emas) 5 tadan savol: variantli → Telegram quiz,
            yozma javobli → javobi yashirin kartochka. Javob Worker'da (poll_answer / rs:mk) qayd etiladi.

Secret'lar: FB_SA, HSKX_SERVICE_KEY, REST_BOT_TOKEN.
"""
import argparse
import json
import os
import random
import sys
import time
import urllib.parse
import urllib.request

FB = "https://laoshi-zhuli-default-rtdb.firebaseio.com"
SB = os.environ.get("HSKX_SUPABASE_URL", "https://tpxxsijbrgmtjjynzkqs.supabase.co")
SKIP_TYPES = {"writing", "dictation"}
PER_WEEK = 5


def http(method, url, data=None, headers=None):
    req = urllib.request.Request(url, data=data, method=method, headers=headers or {})
    for i in range(3):
        try:
            with urllib.request.urlopen(req, timeout=90) as r:
                b = r.read()
                return json.loads(b) if b else None
        except urllib.error.HTTPError as e:
            body = e.read().decode("utf-8", "replace")[:300]
            if e.code < 500 or i == 2:
                raise RuntimeError(f"{method} {url.split('?')[0]} → {e.code}: {body}")
        except (urllib.error.URLError, ConnectionError):
            if i == 2:
                raise
        time.sleep(3 * (i + 1))


_tok = {}


def fb_token():
    if _tok.get("exp", 0) > time.time() + 60:
        return _tok["t"]
    import jwt   # pyjwt[crypto]
    sa = json.loads(os.environ["FB_SA"])
    now = int(time.time())
    a = jwt.encode({"iss": sa["client_email"], "aud": "https://oauth2.googleapis.com/token", "iat": now, "exp": now + 3600,
                    "scope": "https://www.googleapis.com/auth/firebase.database https://www.googleapis.com/auth/userinfo.email"},
                   sa["private_key"], algorithm="RS256")
    r = http("POST", "https://oauth2.googleapis.com/token",
             urllib.parse.urlencode({"grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer", "assertion": a}).encode(),
             {"Content-Type": "application/x-www-form-urlencoded"})
    _tok.update(t=r["access_token"], exp=now + r.get("expires_in", 3600))
    return _tok["t"]


def fb(path):
    return http("GET", f"{FB}/{path}.json", headers={"Authorization": f"Bearer {fb_token()}"})


def sb(method, path, body=None, prefer=None):
    k = os.environ["HSKX_SERVICE_KEY"]
    h = {"apikey": k, "Authorization": f"Bearer {k}", "Content-Type": "application/json"}
    if prefer:
        h["Prefer"] = prefer
    return http(method, f"{SB}/rest/v1/{path}", json.dumps(body).encode() if body is not None else None, h)


def tg(method, payload):
    t = os.environ["REST_BOT_TOKEN"]
    r = http("POST", f"https://api.telegram.org/bot{t}/{method}", json.dumps(payload).encode(), {"Content-Type": "application/json"})
    return (r or {}).get("result")


# ---------------------------------------------------------------- collect
def answer_text(q, ans):
    ans = ans or {}
    t = q.get("type")
    if t in ("single",) and ans.get("v") is not None:
        try:
            return str((q.get("options") or [])[int(ans["v"])])
        except (IndexError, ValueError, TypeError):
            return ""
    if t == "tf" and ans.get("v") is not None:
        return "To'g'ri" if ans["v"] in (True, "true", 1) else "Noto'g'ri"
    if t == "multi":
        return ", ".join(str((q.get("options") or [])[int(i)]) for i in (ans.get("v") or []) if str(i).isdigit() and int(i) < len(q.get("options") or []))
    return str(ans.get("text") or "")[:200]


def collect(days):
    since = (time.time() - days * 86400) * 1000
    tests = fb("tests") or {}
    results = fb("results") or {}
    stu = {s["zhuli_sid"]: s["id"] for s in (sb("GET", "students?select=id,zhuli_sid&zhuli_sid=not.is.null") or [])}
    rows, n_res = [], 0
    for tid, rs in results.items():
        test = tests.get(tid)
        if not test or not isinstance(rs, dict):
            continue
        fresh = {sid: r for sid, r in rs.items() if isinstance(r, dict) and (r.get("gradedAt") or 0) >= since and r.get("verdicts")}
        if not fresh:
            continue
        ses = fb(f"sessions/{tid}") or {}
        keys = ((fb(f"testKeys/{tid}") or {}).get("answers")) or {}
        for sid, r in fresh.items():
            n_res += 1
            s = ses.get(sid) or {}
            zsid = s.get("studentId") or sid.rsplit("-", 1)[0]
            for qid, v in (r.get("verdicts") or {}).items():
                if v != "incorrect":
                    continue
                q = (test.get("questions") or {}).get(qid)
                if not q or q.get("type") in SKIP_TYPES or q.get("audio") or q.get("img"):
                    continue
                rows.append({"zsid": zsid, "student_id": stu.get(zsid), "tid": tid, "qid": qid, "test_title": str(test.get("title") or "")[:200],
                             "q": {k: q.get(k) for k in ("type", "text", "options") if q.get(k) is not None},
                             "key": keys.get(qid) or {}, "wrong": answer_text(q, (s.get("answers") or {}).get(qid))})
    added = 0
    for i in range(0, len(rows), 200):   # yangilari qo'shiladi, borlari o'zgarmaydi
        sb("POST", "mistakes?on_conflict=zsid,tid,qid", rows[i:i + 200], "resolution=ignore-duplicates,return=minimal")
        added += len(rows[i:i + 200])
    print(f"Natijalar: {n_res} · xato savollar: {len(rows)} (yangilari daftarga qo'shildi)")


# ---------------------------------------------------------------- send
def render(m):
    """Bitta daftar yozuvi → Telegram (sendPoll quiz yoki kartochka)."""
    q, key = m["q"], m.get("key") or {}
    text = str(q.get("text") or "").strip()
    head = f"📕 {text}"[:290]
    if q.get("type") == "single" and len(q.get("options") or []) >= 2 and key.get("c") is not None:
        opts = [str(o)[:100] for o in q["options"]][:10]
        c = int(key["c"])
        if c < len(opts) and len(set(opts)) == len(opts):
            return ("poll", {"question": head, "options": opts, "type": "quiz", "correct_option_id": c, "is_anonymous": False,
                             "explanation": (f"Testda siz: {m['wrong']}" if m.get("wrong") else "")[:190]})
    if q.get("type") == "tf" and key.get("c") is not None:
        return ("poll", {"question": head, "options": ["To'g'ri", "Noto'g'ri"], "type": "quiz", "is_anonymous": False,
                         "correct_option_id": 0 if key["c"] in (True, "true", 1) else 1})
    right = ", ".join(str(x) for x in (key.get("accepted") or [])[:3])
    if q.get("type") == "multi":
        right = ", ".join(str((q.get("options") or [])[int(i)]) for i in (key.get("c") or []) if int(i) < len(q.get("options") or []))
    if not right:
        return None
    esc = lambda s: str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")  # noqa: E731
    body = f"📕 <b>{esc(text)}</b>" + (f"\n\n❌ Testda siz: {esc(m['wrong'])}" if m.get("wrong") else "") + f"\n\n✅ To'g'ri javob: <tg-spoiler>{esc(right)}</tg-spoiler>"
    return ("card", {"text": body[:4000], "parse_mode": "HTML", "reply_markup": {"inline_keyboard": [[
        {"text": "✅ Endi bilaman", "callback_data": f"rs:mk:{m['id']}:y"}, {"text": "🔁 Yana so'rang", "callback_data": f"rs:mk:{m['id']}:n"}]]}})


def send():
    links = sb("GET", "student_tg?chat_id=not.is.null&select=student_id,chat_id") or []
    zs = {x["id"]: x["zhuli_sid"] for x in (sb("GET", "students?select=id,zhuli_sid&zhuli_sid=not.is.null") or [])}
    paused = {p["zsid"] for p in (sb("GET", "att_pause?status=eq.paused&select=zsid") or [])}
    week_ago = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() - 6 * 86400))
    sent_users = 0
    for l in links:
        z = zs.get(l["student_id"])
        if not z:
            continue
        ms = sb("GET", f"mistakes?zsid=eq.{urllib.parse.quote(z)}&done=is.false"
                       f"&or=(asked_at.is.null,asked_at.lt.{week_ago})&select=*&order=created_at.asc&limit=20") or []
        ms = [m for m in ms if m["zsid"] not in paused]
        if not ms:
            continue
        total = len(sb("GET", f"mistakes?zsid=eq.{urllib.parse.quote(z)}&done=is.false&select=id") or [])
        pick = ms[:PER_WEEK]
        try:
            tg("sendMessage", {"chat_id": l["chat_id"], "parse_mode": "HTML",
                               "text": f"📕 <b>Xatolar daftari</b> — shu hafta {len(pick)} ta savol\n\nBular testlarda xato qilgan savollaringiz. "
                                       f"To'g'ri javob bergan savol daftardan o'chadi. Daftarda jami: {total} ta.\n\nIstalgan payt: /xatolar"})
        except RuntimeError as e:
            print(f"::warning::{l['chat_id']}: {str(e)[:120]}")
            continue
        for m in pick:
            r = render(m)
            if not r:
                sb("PATCH", f"mistakes?id=eq.{m['id']}", {"done": True}, "return=minimal")
                continue
            kind, payload = r
            try:
                res = tg("sendPoll" if kind == "poll" else "sendMessage", {"chat_id": l["chat_id"], **payload})
            except RuntimeError as e:
                print(f"::warning::{m['id']}: {str(e)[:120]}")
                continue
            upd = {"asked_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
            if kind == "poll" and res and res.get("poll"):
                upd["poll_id"] = res["poll"]["id"]
            sb("PATCH", f"mistakes?id=eq.{m['id']}", upd, "return=minimal")
            time.sleep(0.4)
        sent_users += 1
    print(f"Yuborildi: {sent_users} o'quvchiga")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("mode", choices=["collect", "send"])
    ap.add_argument("--days", type=int, default=2)
    a = ap.parse_args()
    collect(a.days) if a.mode == "collect" else send()
