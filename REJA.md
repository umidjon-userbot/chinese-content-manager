# 🗓 Kanal rejasi

Tanlangan, lekin hali boshlanmagan ishlar. Bajarilgani shu yerdan o'chiriladi.

## 📱 Telefon foni (Doggy + 5 ta so'z)
**Holati:** rejada, 2026-12-27 da tanlangan. Boshlash uchun topshiriq kutilyapti.

- Har hafta bitta vertikal rasm (1080×1920): Doggy va haftaning 5 ta so'zi (ieroglif, pinyin, o'zbekcha).
- Yuqoridagi soat va pastdagi tugmalar joyi bo'sh qoladi, so'zlar o'rtada turadi.
- Kanalga ikki xil chiqadi: ko'rish uchun rasm va sifati buzilmasligi uchun fayl.
- So'zlar o'sha haftada kanalda chiqqan HSK postlaridan olinadi.
- Doggy — tayyor rasmlardan (`assets/doggy/raw`), AI limiti sarflanmaydi. Karta usuli `tools/cards/make_duoyin.py` dagidek.
- Kamroq post sinovi (28.12–10.01) tugagandan keyin boshlanadi, aks holda sinov natijasi buziladi.

**Hal qilinadi:** qaysi kun va soatda chiqadi; och fonmi, qora fonmi yoki ikkalasi.

## 📸 Instagram g'oyalari (@learnwithdoggy)
**Holati:** rejada, 2026-12-30 da saqlangan. Hali hech biri boshlanmagan, topshiriq kutilyapti.
**Umumiy qoida:** kuniga 1 ta post saqlanadi — yangi turlar ba'zi kunlari so'z Reels'i o'rniga chiqadi (`scripts/instagram.py`, `data/instagram.json`).
**Tavsiya etilgan tartib:** avval 1, 4, 5; 2 va 3 — 1–2 haftalik natijani ko'rgach; 6 — keyinroq.

1. **🔁 «Haftaning 7 so'zi»** — yakshanba Reels'i: o'sha hafta chiqqan so'zlar rasmi ketma-ket, 3 soniya o'ylash vaqti, keyin javobi. Izohda «nechta topdingiz?».
2. **🗣 Vaziyat Reels'i** — taksida, restoranda, do'konda. Material tayyor: `data/series/vaziyat.json` (24 ta), haftada 1 ta.
3. **🤔 Varaqlanadigan post (carousel)** — `farq.json` (30 ta) va `komiks.json` (16 ta) rasmlari bor. API: `media_type=CAROUSEL`, 10 tagacha rasm, JPEG, 4:5–1.91:1.
4. **🎓 Kursga yozilish** — oyda 1–2 marta «guruhga qabul» Reels'i va sahifada ikkinchi havola (`https://darsliklar.github.io/laoshi-zhuli/ariza/`). Formada «Instagram» manbasi bor, kelganlar soni ko'rinadi. Havolani telefonda qo'shish kerak.
5. **📊 Haftalik hisobot** — bot yakshanba kuni: obunachi o'sishi (`stats.history`), eng ko'p yoqqan so'zlar; istalsa, yoqqan sohalar navbatda ko'proq chiqadi.
6. **📩 Izohga PDF** — izohda «HSK» deb yozganga so'zlar PDF'i shaxsiy xabarda. `instagram_manage_comments` va `instagram_manage_messages` ruxsatlari hamda webhook kerak (hozir ataylab berilmagan).
