#!/usr/bin/env python3
"""Panel parolini almashtirish: python3 scripts/set_password.py "YANGI_PAROL" """
import hashlib, re, secrets, sys, pathlib
if len(sys.argv) != 2 or len(sys.argv[1]) < 6:
    sys.exit('Foydalanish: python3 scripts/set_password.py "YANGI_PAROL"  (kamida 6 belgi)')
pw = sys.argv[1]
salt = secrets.token_hex(16)
it = 210000
h = hashlib.pbkdf2_hmac("sha256", pw.encode(), bytes.fromhex(salt), it).hex()
p = pathlib.Path(__file__).resolve().parent.parent / "js" / "auth.js"
s = p.read_text(encoding="utf-8")
s = re.sub(r"const SALT = '[0-9a-f]+';", f"const SALT = '{salt}';", s)
s = re.sub(r"const ITER = \d+;", f"const ITER = {it};", s)
s = re.sub(r"const HASH = '[0-9a-f]+';", f"const HASH = '{h}';", s)
p.write_text(s, encoding="utf-8")
print("Parol yangilandi: js/auth.js (commit + push qiling)")
