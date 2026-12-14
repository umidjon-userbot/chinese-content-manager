#!/usr/bin/env python3
"""🎧 Audio arxiv: kanalda chiqqan postlarning talaffuz audiolari + tafsilotlar → zip → adminga.

Har bir audio kanalga yuborilgan aynan o'sha yo'l bilan qayta yaratiladi (publish.render_audio, Edge TTS).
Zip ichida: audio/<sana>_<id>_<nom>.ogg, manifest.csv (Excel uchun), manifest.json.
Caption: #audiolar #archive. 45 MB dan katta bo'lsa — bo'laklarga bo'linadi.

  python3 scripts/audio_archive.py              # oxirgi 7 kun
  python3 scripts/audio_archive.py --all        # hammasi (birinchi marta)
  python3 scripts/audio_archive.py --days 30
"""
import argparse
import csv
import datetime as dt
import io
import json
import os
import re
import sys
import tempfile
import zipfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import publish as P  # noqa: E402
from notify import admin_ids  # noqa: E402

CHANNEL = "xiaogou_hsk"
LIMIT = 45 * 1024 * 1024
TZ = dt.timezone(dt.timedelta(hours=5))


def safe(s, n=24):
    s = re.sub(r"[\\/:*?\"<>|\s]+", "_", str(s or "")).strip("_.")
    return s[:n] or "post"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--all", action="store_true")
    ap.add_argument("--days", type=int, default=7)
    a = ap.parse_args()

    token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    ids = admin_ids()
    if not token or not ids:
        sys.exit("TELEGRAM_BOT_TOKEN yoki admin_ids yo'q")

    now = dt.datetime.now(TZ)
    since = None if a.all else now - dt.timedelta(days=a.days)
    src = {p.get("id"): p for p in (P.load_json(P.POSTS_F, {"posts": []}).get("posts") or [])}
    src.update({p.get("id"): p for p in P.load_series()})
    items = []
    for it in P.load_json(P.PUB_F, {"items": []}).get("items", []):
        p = src.get(it.get("id"))
        if not p or p.get("type") not in P.AUDIO_TYPES:
            continue
        try:
            at = dt.datetime.fromisoformat(it.get("sent_at"))
        except Exception:  # noqa
            continue
        if since and at < since:
            continue
        items.append((at, it, p))
    items.sort(key=lambda x: x[0])
    if not items:
        print("Bu davrda audioli post yo'q")
        return

    rows, files, fails = [], [], 0
    with tempfile.TemporaryDirectory() as root:
        for n, (at, it, p) in enumerate(items, 1):
            d = os.path.join(root, f"{n:04d}")
            os.makedirs(d)
            try:
                r = P.render_audio(p, d)
            except Exception as e:  # noqa
                print(f"::warning::{it['id']}: {str(e)[:120]}")
                r = None
            if not r:
                fails += 1
                continue
            ext = ".ogg" if r["mime"] == "audio/ogg" else ".mp3"
            title = P.post_title(p)
            name = f"audio/{at:%Y-%m-%d}_{safe(it['id'], 30)}_{safe(title)}{ext}"
            files.append((name, r["path"]))
            rows.append({
                "fayl": name, "sana": at.strftime("%Y-%m-%d %H:%M"), "id": it["id"], "tur": p.get("type"),
                "nom": title, "pinyin": p.get("pinyin") or "", "tarjima": p.get("translation_uz") or p.get("meaning") or p.get("uz") or "",
                "hsk": p.get("hsk_level") or "", "post": f"https://t.me/{CHANNEL}/{it['message_id']}" if it.get("message_id") else "",
                "ovoz": r["voice"], "o'qilgan_matn": r["text"], "hajm_kb": round(os.path.getsize(r["path"]) / 1024, 1),
            })
            if n % 20 == 0:
                print(f"… {n}/{len(items)}")

        # bo'laklarga ajratish (Telegram hujjat chegarasi 50 MB)
        chunks, cur, size = [], [], 0
        for f, row in zip(files, rows):
            s = os.path.getsize(f[1])
            if cur and size + s > LIMIT:
                chunks.append(cur); cur, size = [], 0
            cur.append((f, row)); size += s
        if cur:
            chunks.append(cur)

        period = "hammasi" if a.all else f"{since:%d.%m}–{now:%d.%m.%Y}"
        for k, ch in enumerate(chunks, 1):
            buf = io.BytesIO()
            with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
                for (name, path), _ in ch:
                    z.write(path, name, compress_type=zipfile.ZIP_STORED)   # audio allaqachon siqilgan
                rs = [r for _, r in ch]
                cs = io.StringIO()
                w = csv.DictWriter(cs, fieldnames=list(rs[0].keys()))
                w.writeheader(); w.writerows(rs)
                z.writestr("manifest.csv", "﻿" + cs.getvalue())
                z.writestr("manifest.json", json.dumps(rs, ensure_ascii=False, indent=1))
                z.writestr("README.txt", f"Daily Chinese with Doggy (@{CHANNEL}) — talaffuz audiolari\n"
                           f"Davr: {period}\nYaratildi: {now:%Y-%m-%d %H:%M} (Toshkent)\n"
                           "Ovoz: Microsoft Edge TTS (kanaldagi bilan bir xil sozlama). Tafsilotlar: manifest.csv\n")
            part = f" ({k}/{len(chunks)})" if len(chunks) > 1 else ""
            fname = f"doggy-audiolar_{'hammasi' if a.all else now.strftime('%Y-%m-%d')}{'_' + str(k) if len(chunks) > 1 else ''}.zip"
            types = {}
            for r in rs:
                types[r["tur"]] = types.get(r["tur"], 0) + 1
            cap = (f"#audiolar #archive\n🎧 Talaffuz audiolari — {period}{part}\n"
                   f"📦 {len(rs)} ta audio · {round(buf.tell() / 1048576, 1)} MB\n"
                   + " · ".join(f"{t} {c}" for t, c in sorted(types.items(), key=lambda x: -x[1]))
                   + (f"\n⚠️ {fails} tasi yaratilmadi" if fails and k == len(chunks) else ""))
            for chat in ids:
                P.send_with_retry(token, "sendDocument", {"chat_id": chat, "caption": cap},
                                  files={"document": (fname, buf.getvalue(), "application/zip")})
            print(f"✅ {fname}: {len(rs)} ta audio → {len(ids)} admin")


if __name__ == "__main__":
    main()
