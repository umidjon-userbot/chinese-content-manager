# Qoralamalar

## komiks_pages_draft.json — Gemini chizadigan komiks sahifalari (komiks-09 … komiks-16)
Foydalanuvchi Gemini'da butun sahifani (4 kadr = 2×2, 6 kadr = 2×3, matnsiz) chizib yuboradi.
Joylash:  python3 tools/komiks_page.py <sahifa.jpg> komiks-10 --date 2027-01-30
  — kadrlarga bo'ladi (assets/images/komiks/raw/), matnni shu qoralamadan qo'yadi,
    assets/images/komiks/<id>.jpg ni yasaydi va data/series/komiks.json ga postni qo'shadi.
  Avval --preview bilan kesilishini tekshiring (/tmp ga chiqadi).
Promptlar: foydalanuvchiga "komiks_sahifalar.txt" berilgan (komiks_pages_draft.json dagi scene'lardan).
