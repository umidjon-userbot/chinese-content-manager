#!/usr/bin/env python3
"""Doggy illyustratsiyalarini yasaydi: Cloudflare Workers AI yoki Pollinations.ai (ikkalasi ham FLUX).

python3 scripts/gen_doggy.py --ids hsk1-005,hsk1-006   yoki   --range 5-14   yoki   --range hsk2:301-400
python3 scripts/gen_doggy.py --missing   — rasmi yo'q barcha HSK postlari (eng yaqin chiqadiganidan boshlab)
Natija: assets/doggy/raw/<id>.jpg  (mavjud bo'lsa o'tkazib yuboriladi, --force bilan qayta yasaydi)
Secrets: CF_ACCOUNT_ID, CF_API_TOKEN, POLLINATIONS_API_KEY

--provider auto (standart): avval Pollinations; uning bepul balansi tugasa yoki rasm chiqmasa — Cloudflare.
                            Ikkalasining ham bepul limiti tugasa, xatosiz to'xtaydi (ertaga davom etadi).
--provider pollinations / cloudflare: faqat bittasi.
"""
import argparse, base64, json, os, re, sys, time, urllib.parse, urllib.request, urllib.error

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ACC = os.environ.get("CF_ACCOUNT_ID", "").strip()
TOK = os.environ.get("CF_API_TOKEN", "").strip()
MODEL = "@cf/black-forest-labs/flux-1-schnell"
POLL_KEY = os.environ.get("POLLINATIONS_API_KEY", "").strip()
POLL_URL = "https://gen.pollinations.ai/image/"

STYLE = ("Cute cartoon white Shiba Inu puppy mascot with a curled fluffy tail, small triangle ears and rosy red cheeks. "
         "Simple hand-drawn black ink doodle line art, thick clean confident outlines, flat white fill, "
         "only a few small bright red accents (red cheeks, red details), no orange, no pink, no yellow, minimal, no shading, no gradients. "
         "Exactly one puppy, drawn whole and well-formed: one head, four paws, one tail, "
         "no extra paws, no duplicated parts, no second dog unless the scene asks for it. "
         "Centered single character with props, lots of empty space, plain pure white background. "
         "Absolutely no text, no letters, no numbers written as text, no Chinese characters, no signature, no watermark, no frame. "
         "Any sign, board, paper, book page, calendar or screen is completely blank. "
         "Scene: the puppy is {scene}.")
# Filtr rad etsa ishlatiladigan qisqa uslub
SAFE_STYLE = ("Cute cartoon white Shiba Inu puppy mascot, rosy red cheeks, curled fluffy tail. "
              "Simple black ink doodle line art, flat white fill, a few small red accents, plain white background, "
              "one puppy only, no text, no letters, blank signs. Scene: the puppy is {scene}.")


# Cloudflare akkauntlari: 1-asosiy (CF_ACCOUNT_ID/CF_API_TOKEN), 2-zaxira (CF_AI2_TOKEN — 2-akkaunt kaliti).
# Birining kunlik bepul limiti (10 000 neuron) tugasa — avtomatik keyingisiga o'tiladi.
_ACCOUNTS = None
_CUR = 0


def accounts():
    global _ACCOUNTS
    if _ACCOUNTS is None:
        _ACCOUNTS = [(ACC, TOK, "1")] if ACC and TOK else []
        tok2 = os.environ.get("CF_AI2_TOKEN", "").strip()
        acc2 = os.environ.get("CF_AI2_ACCOUNT", "").strip()
        if tok2 and not acc2:
            try:
                req = urllib.request.Request("https://api.cloudflare.com/client/v4/accounts",
                                             headers={"Authorization": f"Bearer {tok2}"})
                with urllib.request.urlopen(req, timeout=30) as r:
                    ids = [x.get("id") for x in (json.load(r).get("result") or [])]
                acc2 = ids[0] if len(ids) == 1 else ""
            except Exception as e:  # noqa
                print(f"::warning::2-akkaunt aniqlanmadi: {e}")
        if tok2 and acc2 and acc2 != ACC:
            _ACCOUNTS.append((acc2, tok2, "2"))
    return _ACCOUNTS


# 🤝 Halol foydalanish: har akkaunt oxirgi 24 soatda ko'pi bilan CF_BUDGET ta rasm (~85 neyron/rasm → ≈8.5k < 10k bepul limit).
# Hisob data/cf_usage.json da saqlanadi (komiks va doggy ishlari birga ishlatadi), shuning uchun limitdan oshib ketmaydi.
CF_BUDGET = int(os.environ.get("CF_BUDGET", "100"))
USAGE_F = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "cf_usage.json")
_USAGE = None


def _usage():
    global _USAGE
    if _USAGE is None:
        try:
            _USAGE = json.load(open(USAGE_F, encoding="utf-8"))
        except Exception:  # noqa
            _USAGE = {}
        cut = time.time() - 86400
        _USAGE = {k: [t for t in v if t > cut] for k, v in _USAGE.items() if isinstance(v, list)}
    return _USAGE


def _note_use(name):
    u = _usage()
    u.setdefault(name, []).append(int(time.time()))
    try:
        open(USAGE_F, "w", encoding="utf-8").write(json.dumps(u) + "\n")
    except Exception:  # noqa
        pass


def left_today():
    """Har akkauntda 24 soat ichida yana nechta rasm yasash mumkin."""
    u = _usage()
    return {name: max(0, CF_BUDGET - len(u.get(name, []))) for _, _, name in accounts()}


def _daily_limit(msg):
    return "daily free allocation" in msg or "4006" in msg


def run(prompt, seed):
    global _CUR
    body = json.dumps({"prompt": prompt, "steps": 4}).encode()
    while True:
        accs = accounts()
        if _CUR >= len(accs):
            raise RuntimeError("HTTP 429: daily free allocation — barcha Cloudflare akkauntlarida kunlik limit tugadi")
        acc, tok, name = accs[_CUR]
        if len(_usage().get(name, [])) >= CF_BUDGET:
            print(f"ℹ️ Cloudflare {name}-akkaunt: 24 soatlik halol ulush ({CF_BUDGET} ta rasm) tugadi — keyingisiga o'tilmoqda")
            _CUR += 1
            continue
        url = f"https://api.cloudflare.com/client/v4/accounts/{acc}/ai/run/{MODEL}"
        req = urllib.request.Request(url, data=body, headers={"Authorization": f"Bearer {tok}", "Content-Type": "application/json"})
        for attempt in range(4):
            try:
                with urllib.request.urlopen(req, timeout=120) as r:
                    res = json.load(r)
                _note_use(name)   # muvaffaqiyatli so'rov neyron sarflaydi
                img = (res.get("result") or {}).get("image")
                if not img:
                    raise RuntimeError(f"rasm yo'q: {str(res)[:200]}")
                return base64.b64decode(img)
            except urllib.error.HTTPError as e:
                msg = e.read().decode(errors="ignore")[:300]
                if "nsfw" in msg.lower():
                    _note_use(name)   # filtr rad etgan so'rov ham hisoblanadi
                if e.code == 429 and _daily_limit(msg):
                    print(f"ℹ️ Cloudflare {name}-akkaunt: kunlik limit tugadi — keyingisiga o'tilmoqda")
                    _CUR += 1
                    break
                if e.code == 403 and name != "1":
                    print(f"::warning::Cloudflare {name}-akkaunt kalitida Workers AI ruxsati yo'q")
                    _CUR += 1
                    break
                if e.code in (429, 500, 502, 503) and attempt < 3:
                    time.sleep(10 * (attempt + 1)); continue
                raise RuntimeError(f"HTTP {e.code}: {msg}")


def run_pollinations(prompt, seed):
    """Pollinations.ai (FLUX) — rasm baytlarini qaytaradi."""
    q = urllib.parse.urlencode({"model": "flux", "width": 1024, "height": 1024, "seed": seed, "nologo": "true"})
    url = POLL_URL + urllib.parse.quote(prompt, safe="") + "?" + q
    req = urllib.request.Request(url, headers={"Authorization": f"Bearer {POLL_KEY}", "User-Agent": "doggy-cards/1.0"})
    for attempt in range(4):
        try:
            with urllib.request.urlopen(req, timeout=180) as r:
                ctype = r.headers.get("Content-Type", "")
                data = r.read()
            if not ctype.startswith("image/") or len(data) < 5000:
                raise RuntimeError(f"rasm emas ({ctype}): {data[:200]!r}")
            return data
        except urllib.error.HTTPError as e:
            msg = e.read().decode(errors="ignore")[:300]
            if e.code in (429, 500, 502, 503, 504) and attempt < 3:
                time.sleep(15 * (attempt + 1)); continue
            raise RuntimeError(f"Pollinations HTTP {e.code}: {msg}")
        except (urllib.error.URLError, TimeoutError) as e:
            if attempt < 3:
                time.sleep(15 * (attempt + 1)); continue
            raise RuntimeError(f"Pollinations tarmoq xatosi: {e}")


def is_limit(e):
    s = str(e).lower()
    return ("10000" in s or "10,000" in s or "neuron" in s or "4006" in s
            or "daily free allocation" in s or "kunlik limit" in s)


def is_poll_quota(e):
    """Pollinations bepul balansi tugagan (402) — bu xato emas, ertaga davom etadi."""
    s = str(e).lower()
    return "http 402" in s or "balance" in s


REDO_F = os.path.join(ROOT, "data", "redo_images.json")


def load_redo():
    """data/redo_images.json: {"ids": [qayta yasaladigan rasmlar], "cards": [rasmi yangilangan, kartasi qayta chiziladiganlar]}"""
    try:
        r = json.load(open(REDO_F, encoding="utf-8"))
    except Exception:  # noqa
        r = {}
    return {"ids": list(r.get("ids", [])), "cards": list(r.get("cards", []))}


def missing_ids():
    """posts.json dagi rasmi (assets/doggy/raw/<id>.jpg) yo'q HSK postlari, eng yaqin sanadan boshlab."""
    data = json.load(open(os.path.join(ROOT, "data", "posts.json"), encoding="utf-8"))
    raw = os.path.join(ROOT, "assets", "doggy", "raw")
    have = set(os.listdir(raw)) if os.path.isdir(raw) else set()
    ps = [p for p in data["posts"] if re.fullmatch(r"hsk\d-\d+", p.get("id", "")) and f"{p['id']}.jpg" not in have
          and p.get("status") not in ("Published", "Failed", "Paused")]
    ps.sort(key=lambda p: p.get("scheduled_at") or "9999")
    return [p["id"] for p in ps]


def is_nsfw(e):
    return "nsfw" in str(e).lower()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ids", default="")
    ap.add_argument("--range", default="")
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--missing", action="store_true", help="rasmi yo'q barcha HSK postlari")
    ap.add_argument("--max", type=int, default=0, help="bir ishga tushishda ko'pi bilan (0 = cloudflare'da 150, pollinations bo'lsa 400)")
    ap.add_argument("--provider", default="auto", choices=["auto", "cloudflare", "pollinations"])
    a = ap.parse_args()
    use_cf = a.provider in ("auto", "cloudflare") and ACC and TOK
    use_poll = a.provider in ("auto", "pollinations") and POLL_KEY
    if not use_cf and not use_poll:
        print("::error::Kalitlar yo'q (CF_ACCOUNT_ID/CF_API_TOKEN yoki POLLINATIONS_API_KEY)"); sys.exit(1)
    if not a.max:
        a.max = 400 if use_poll else 150
    ids = [i.strip() for i in a.ids.split(",") if i.strip()]
    if a.range:
        pre, rng = a.range.split(":", 1) if ":" in a.range else ("hsk1", a.range)
        lo, hi = (int(x) for x in rng.split("-"))
        ids += [f"{pre.strip()}-{n:03d}" for n in range(lo, hi + 1)]
    redo = load_redo()
    redo_set = set()
    if a.missing:
        miss = missing_ids()
        # sifatsiz deb belgilangan rasmlar ham (eng yaqin sanadan boshlab) qayta yasaladi
        dates = {p["id"]: p.get("scheduled_at") or "9999" for p in json.load(open(os.path.join(ROOT, "data", "posts.json"), encoding="utf-8"))["posts"]}
        redo_set = set(redo["ids"])
        allq = sorted(set(miss) | redo_set, key=lambda i: dates.get(i, "9999"))
        ids += [i for i in allq if i not in ids]
        print(f"Rasmi yo'q postlar: {len(miss)} ta, qayta yasash ro'yxatida: {len(redo_set)} ta")
    cards_path = os.path.join(ROOT, "data", "cards.json")
    cards = json.load(open(cards_path, encoding="utf-8")) if os.path.exists(cards_path) else []
    cards = cards.get("cards", cards) if isinstance(cards, dict) else cards
    posts = {c["id"]: c for c in cards}
    # HSK 2–6 lug'atlari (data/src/hskN_vocabulary.json) — inglizcha ma'no sahna bo'lmasa ishlatiladi
    import glob
    for vf in glob.glob(os.path.join(ROOT, "data", "src", "hsk*_vocabulary.json")):
        try:
            vd = json.load(open(vf, encoding="utf-8"))
            import re as _re
            lvl = (_re.search(r"\d", str(vd.get("level") or "")) or _re.search(r"\d", os.path.basename(vf))).group(0)
            for w in vd.get("vocabulary", []):
                posts.setdefault(f"hsk{lvl}-{int(w['id']):03d}", {"en": w.get("english", "")})
        except Exception:  # noqa
            pass
    scenes_path = os.path.join(ROOT, "data", "doggy_scenes.json")
    scenes = json.load(open(scenes_path, encoding="utf-8")) if os.path.exists(scenes_path) else {}
    out = os.path.join(ROOT, "assets", "doggy", "raw"); os.makedirs(out, exist_ok=True)
    done = fail = 0
    bad = []
    limit_hit = False
    poll_out = False
    by = {"cloudflare": 0, "pollinations": 0}
    for pid in ids:
        if done >= a.max:
            print("Limit yetdi, qolganlari keyingi safar"); break
        path = os.path.join(out, f"{pid}.jpg")
        if os.path.exists(path) and not a.force and pid not in redo_set:
            continue
        p = posts.get(pid, {})
        scene = scenes.get(pid) or f"happily acting out the meaning of the word '{(p.get('en') or pid).split(';')[0]}'"
        seed = int(pid.split("-")[-1]) * 7919 % 100000 if pid.split("-")[-1].isdigit() else 42
        prompt = STYLE.format(scene=scene)
        data, who, err = None, None, None
        # Avval Pollinations (rasmlari chiroyliroq); uning bepul balansi tugasa yoki rad etsa — Cloudflare.
        if use_poll and not poll_out:
            try:
                data, who = run_pollinations(prompt, seed), "pollinations"
                time.sleep(2)
            except Exception as e:  # noqa
                err = e
                if is_poll_quota(e):
                    poll_out = True
                    print("Pollinations bepul balansi tugadi" + (" — Cloudflare bilan davom etaman" if use_cf and not limit_hit else ""))
        if data is None and use_cf and not limit_hit:
            try:
                data, who = run(prompt, seed), "cloudflare"
            except Exception as e:  # noqa
                err = e
                if is_limit(e):
                    limit_hit = True
                    print("Cloudflare kunlik limiti tugadi")
                elif is_nsfw(e):
                    # Cloudflare filtri ba'zan begunoh sahnani ham rad etadi — qisqa, xavfsiz uslub bilan yana bir urinish
                    try:
                        data, who = run(SAFE_STYLE.format(scene=scene), seed + 1), "cloudflare"
                    except Exception as e2:  # noqa
                        err = e2
        if data is None and (limit_hit or not use_cf) and (poll_out or not use_poll):
            break   # ikkala bepul limit ham tugadi — bu xato emas
        if data is None:
            fail += 1; bad.append(pid); print(f"::warning::{pid}: {err}")
            continue
        open(path, "wb").write(data); done += 1; by[who] += 1
        print(f"✅ {pid} [{who}]: {scene[:60]}")
        if pid in redo_set:   # yangi rasm tayyor — endi kartasini qayta chizish kerak
            redo["ids"].remove(pid); redo_set.discard(pid)
            if pid not in redo["cards"]:
                redo["cards"].append(pid)
            json.dump(redo, open(REDO_F, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print(f"Tayyor: {done} (Cloudflare {by['cloudflare']}, Pollinations {by['pollinations']}), xato: {fail}")
    if fail:
        try:
            sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
            from notify import notify
            why = f"{fail} ta rasmda xato ({', '.join(bad[:5])}{' …' if fail > 5 else ''})"
            notify(f"Doggy rasmlari: {done} ta tayyor, {why}. Qolganlari keyingi safar.")
        except Exception:  # noqa
            pass
    sys.exit(1 if fail and not done else 0)


if __name__ == "__main__":
    main()
