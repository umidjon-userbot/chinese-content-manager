// 🐶 Doggy bot — Cloudflare Worker (Telegram webhook). Buyruqlarga bir necha soniyada javob beradi.
//
// Admin buyruqlari (botga shaxsiy xabar):
//   /ertaga        — ertangi postlar, har biri ostida ❌ bekor qilish tugmasi
//   /bugun         — bugungi qolgan postlar
//   /obhavo_pauza  — ob-havo postini to'xtatish
//   /obhavo_davom  — ob-havo postini qayta yoqish
//   /holat         — umumiy holat va seriyalar zaxirasi
// Har kuni 08:28 (Toshkent) — bugungi ro'yxat: rasmi tayyormi, muammo bormi, kechagi natija (cron).
// Har kuni 21:00 (Toshkent) — ertangi ro'yxat o'zi keladi (cron).
// Tugmalar: ❌ bekor qilish · ⏩ ertaga (bir kunga surish) · ↩️ qaytarish.
// Kanalga kim qo'shilgani / chiqqani — adminga darhol.
// 🎁 Do'stni taklif qil: har kim botga /taklif (yoki t.me/<bot>?start=taklif) yozsa — shaxsiy taklif havolasi.
//    Shu havola orqali qo'shilganlar hisoblanadi (30 kun ichida chiqib ketsa — ayriladi). 3/10/25 taklifda — Doggy sovg'asi.
//    Har oyning 1-kuni 10:28 da o'tgan oy g'oliblari kanalda e'lon qilinadi. Shaxsiy ma'lumot repoda shifrlangan
//    (data/referrals.enc — kalit faqat Worker'da). Admin: /taklif_top
// 📊 Har yakshanba 18:28 — kanalda «Qaysi seriya ko'proq yoqadi?» so'rovnomasi; o'tgan haftaniki yopilib, natija
//    bot_state.json → polls ga yoziladi va adminga keladi.
//
// Ma'lumot GitHub repodan o'qiladi va yoziladi:
//   data/config.json    — admin_chat_ids (o'qish)
//   data/upcoming.json  — ertangi postlar va zaxira (upcoming.yml yangilaydi; o'qish)
//   data/bot_state.json — weather_paused, cancelled, postponed, members (shu Worker yozadi)
// Joylash: .github/workflows/bot-worker.yml (tools/deploy_worker.py).
// Secrets: TELEGRAM_BOT_TOKEN, GITHUB_TOKEN, WEBHOOK_SECRET · o'zgaruvchi: REPO ("owner/name")

const TZ_OFFSET_MIN = 5 * 60;          // Asia/Tashkent
const STATE_PATH = 'data/bot_state.json';
const UZ_MONTH = ['yanvar', 'fevral', 'mart', 'aprel', 'may', 'iyun', 'iyul', 'avgust', 'sentabr', 'oktabr', 'noyabr', 'dekabr'];
const IN = new Set(['member', 'administrator', 'creator', 'restricted']);
const OUT = new Set(['left', 'kicked']);

// ---------- yordamchilar ----------
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const local = (d = new Date()) => new Date(d.getTime() + TZ_OFFSET_MIN * 60000);   // UTC maydonlari = Toshkent vaqti
const dayKey = (d) => d.toISOString().slice(0, 10);
const addDays = (d, n) => new Date(d.getTime() + n * 86400000);
const uzDate = (key) => { const [, m, dd] = key.split('-').map(Number); return `${dd}-${UZ_MONTH[m - 1]}`; };

function weekKey(d) {   // ISO hafta, Toshkent bo'yicha — report.py bilan bir xil ("2026-W51")
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const y0 = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  const w = Math.ceil(((t - y0) / 86400000 + 1) / 7);
  return `${t.getUTCFullYear()}-W${String(w).padStart(2, '0')}`;
}

function b64encode(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
function b64decode(b64) {
  const bin = atob(b64.replace(/\n/g, ''));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

// ---------- GitHub ----------
async function gh(env, path, init = {}) {
  return fetch(`https://api.github.com/repos/${env.REPO}/contents/${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'doggy-bot-worker',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(init.headers || {}),
    },
  });
}

async function readJSON(env, path, fallback) {
  const r = await gh(env, `${path}?ref=main`);
  if (r.status === 404) return { data: fallback, sha: null };
  if (!r.ok) throw new Error(`GitHub ${path}: ${r.status}`);
  const j = await r.json();
  return { data: JSON.parse(b64decode(j.content)), sha: j.sha };
}

/** Holatni o'zgartirish: fn(state) true qaytarsa — commit. Bir vaqtda yozilsa qayta urinadi. */
async function updateState(env, fn, message) {
  for (let i = 0; i < 4; i++) {
    const { data, sha } = await readJSON(env, STATE_PATH, {});
    const state = data || {};
    if (!fn(state)) return state;
    const body = { message: `${message} [skip ci]`, content: b64encode(JSON.stringify(state, null, 2) + '\n'), branch: 'main' };
    if (sha) body.sha = sha;
    const r = await gh(env, STATE_PATH, { method: 'PUT', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
    if (r.ok) return state;
    if (r.status !== 409 && r.status !== 422) throw new Error(`GitHub yozish: ${r.status} ${await r.text()}`);
    await new Promise((res) => setTimeout(res, 400 * (i + 1)));
  }
  throw new Error("bot_state.json yozilmadi (bir vaqtda o'zgartirildi)");
}

// ---------- Telegram ----------
async function tg(env, method, payload) {
  const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) console.log(`tg ${method}: ${j.description || r.status}`);
  return j;
}
const send = (env, chat, text, kb) => tg(env, 'sendMessage', {
  chat_id: chat, text, parse_mode: 'HTML', disable_web_page_preview: true, ...(kb ? { reply_markup: kb } : {}),
});

async function admins(env) {
  const { data } = await readJSON(env, 'data/config.json', {});
  return new Set(((data && data.admin_chat_ids) || []).map(String));
}


// ---------- 🎁 Taklif (referral): shifrlangan saqlash ----------
const REF_PATH = 'data/referrals.enc';
const GIFTS = [   // [taklif soni, rasm, sarlavha]
  [3, 'assets/gifts/doggy-bronze.jpg', "🥉 Bronza Doggy do'sti"],
  [10, 'assets/gifts/doggy-silver.jpg', "🥈 Kumush Doggy do'sti"],
  [25, 'assets/gifts/doggy-gold.jpg', "🥇 Oltin Doggy do'sti"],
];
async function refKey(env) {
  const raw = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${env.TELEGRAM_BOT_TOKEN}|referrals-v1`));
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
async function uidHash(env, id) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${env.TELEGRAM_BOT_TOKEN}|uid|${id}`));
  return [...new Uint8Array(d)].slice(0, 6).map((b) => b.toString(16).padStart(2, '0')).join('');
}
async function readRefs(env) {
  const r = await gh(env, `${REF_PATH}?ref=main`);
  if (r.status === 404) return { data: { refs: {}, joins: {}, announced: {} }, sha: null };
  if (!r.ok) throw new Error(`GitHub ${REF_PATH}: ${r.status}`);
  const j = await r.json();
  const buf = Uint8Array.from(atob(b64decode(j.content).trim()), (c) => c.charCodeAt(0));
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf.slice(0, 12) }, await refKey(env), buf.slice(12));
  return { data: JSON.parse(new TextDecoder().decode(plain)), sha: j.sha };
}
async function updateRefs(env, fn, message) {
  for (let i = 0; i < 4; i++) {
    const { data, sha } = await readRefs(env);
    data.refs = data.refs || {}; data.joins = data.joins || {}; data.announced = data.announced || {};
    const res = fn(data);
    if (res === false) return data;
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const enc = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await refKey(env), new TextEncoder().encode(JSON.stringify(data))));
    const all = new Uint8Array(12 + enc.length); all.set(iv); all.set(enc, 12);
    let bin = ''; for (let k = 0; k < all.length; k += 0x8000) bin += String.fromCharCode(...all.subarray(k, k + 0x8000));
    const body = { message: `${message} [skip ci]`, content: b64encode(btoa(bin) + '\n'), branch: 'main', ...(sha ? { sha } : {}) };
    const r = await gh(env, REF_PATH, { method: 'PUT', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
    if (r.ok) return data;
    if (r.status !== 409 && r.status !== 422) throw new Error(`GitHub yozish: ${r.status}`);
    await new Promise((res2) => setTimeout(res2, 400 * (i + 1)));
  }
  throw new Error('referrals yozilmadi');
}
const chan = (env) => (/^[@-]/.test(String(env.CHANNEL)) ? env.CHANNEL : `@${env.CHANNEL}`);
const monthKey = (d = local()) => d.toISOString().slice(0, 7);
const prevMonth = () => { const d = local(); d.setUTCDate(1); d.setUTCDate(0); return monthKey(d); };
const userName = (u) => [u.first_name, u.last_name].filter(Boolean).join(' ').trim() || (u.username ? `@${u.username}` : "Do'st");

async function onTaklif(env, m) {
  const u = m.from || {};
  const h = await uidHash(env, u.id);
  const cfg = (await readJSON(env, 'data/config.json', {})).data || {};
  if ((cfg.referral || {}).enabled === false) return send(env, m.chat.id, "🎁 Taklif tanlovi hozircha to'xtatilgan.");
  let ref = null;
  const refs = await updateRefs(env, (d) => { ref = d.refs[h]; if (ref && ref.link) { if (ref.name === userName(u)) return false; ref.name = userName(u); return true; } return false; }, 'Bot: taklif');
  ref = refs.refs[h];
  if (!ref || !ref.link) {
    const r = await tg(env, 'createChatInviteLink', { chat_id: chan(env), name: `ref:${h}`, creates_join_request: false });
    if (!r.ok) {
      for (const a of await admins(env)) await send(env, a, `⚠️ Taklif havolasi yaratilmadi: ${esc(r.description || '')}\nBot kanalda admin bo'lishi va «Foydalanuvchilarni taklif qilish» huquqi yoqilgan bo'lishi kerak.`);
      return send(env, m.chat.id, "😔 Hozir havola yaratib bo'lmadi. Birozdan keyin qayta urinib ko'ring.");
    }
    await updateRefs(env, (d) => { d.refs[h] = { ...(d.refs[h] || {}), id: u.id, name: userName(u), link: r.result.invite_link, n: 0, months: {}, gifts: [] }; }, 'Bot: yangi taklif havolasi');
    ref = { link: r.result.invite_link, n: 0, months: {} };
  }
  const mk = monthKey();
  const next = GIFTS.find(([k]) => (ref.n || 0) < k);
  const L = ["🎁 <b>Do'stingizni Daily Chinese with Doggy kanaliga taklif qiling!</b>", '',
    '👇 Sizning shaxsiy havolangiz:', ref.link, '',
    `📊 Siz taklif qilganlar: <b>${ref.n || 0}</b> ta (shu oy: ${(ref.months || {})[mk] || 0})`];
  if (next) L.push(`🐶 Yana <b>${next[0] - (ref.n || 0)}</b> ta do'st — va sizga «${next[2]}» sovg'asi!`);
  L.push('', "🏆 Har oy eng ko'p do'st taklif qilgan 3 kishining ismi kanalda e'lon qilinadi.",
    "ℹ️ Do'stingiz kanalda qolsa hisoblanadi (30 kun ichida chiqib ketsa — ayriladi).");
  const share = `https://t.me/share/url?url=${encodeURIComponent(ref.link)}&text=${encodeURIComponent("Xitoy tilini har kuni o'rganamiz — Daily Chinese with Doggy 🐶")}`;
  return send(env, m.chat.id, L.join('\n'), { inline_keyboard: [[{ text: "📤 Do'stlarga yuborish", url: share }]] });
}

async function refJoin(env, cm, joined, left) {
  const u = (cm.new_chat_member || {}).user || {};
  const jh = await uidHash(env, u.id);
  const link = (cm.invite_link || {}).name || '';
  let gift = null; let refId = null;
  await updateRefs(env, (d) => {
    const now = Date.now();
    if (joined && link.startsWith('ref:')) {
      const rh = link.slice(4);
      const r = d.refs[rh];
      if (!r || rh === jh || d.joins[jh]) return false;   // o'zini taklif qilmaydi, bir odam faqat bir marta
      const mk = monthKey();
      d.joins[jh] = { ref: rh, at: now, m: mk };
      r.n = (r.n || 0) + 1; r.months = r.months || {}; r.months[mk] = (r.months[mk] || 0) + 1;
      const g = GIFTS.find(([k]) => r.n >= k && !(r.gifts || []).includes(k));
      if (g) { (r.gifts = r.gifts || []).push(g[0]); gift = g; refId = r.id; }
      return true;
    }
    if (left && d.joins[jh] && !d.joins[jh].gone && now - d.joins[jh].at < 30 * 86400000) {
      const j = d.joins[jh]; const r = d.refs[j.ref];
      j.gone = true;
      if (r) { r.n = Math.max(0, (r.n || 0) - 1); if (r.months && r.months[j.m]) r.months[j.m] -= 1; }
      return true;
    }
    return false;
  }, 'Bot: taklif hisobi');
  if (gift && refId) {
    const url = `https://raw.githubusercontent.com/${env.REPO}/main/${gift[1]}`;
    const cap = `🎉 <b>Tabriklaymiz!</b> Siz ${gift[0]} ta do'stingizni kanalga taklif qildingiz.\n\nSizga <b>${gift[2]}</b> sovg'asi! 🐶❤️\nRahmat, birga o'rganamiz!`;
    const head = await fetch(url, { method: 'HEAD' }).catch(() => null);
    if (head && head.ok) await tg(env, 'sendPhoto', { chat_id: refId, photo: url, caption: cap, parse_mode: 'HTML' });
    else await send(env, refId, cap);
  }
  return Boolean(gift);
}

function refTop(d, mk, n = 50) {
  return Object.values(d.refs || {}).map((r) => ({ name: r.name, id: r.id, c: (r.months || {})[mk] || 0, total: r.n || 0 }))
    .filter((r) => r.c > 0).sort((a, b) => b.c - a.c || b.total - a.total).slice(0, n);
}

/** Har oyning 1-kuni: o'tgan oy g'oliblari kanalda, to'liq ro'yxat adminga */
async function refMonthly(env) {
  const mk = prevMonth();
  const cfg = (await readJSON(env, 'data/config.json', {})).data || {};
  if ((cfg.referral || {}).enabled === false || (cfg.referral || {}).announce === false) return;
  const { data } = await readRefs(env);
  if ((data.announced || {})[mk]) return;
  const top = refTop(data, mk);
  const [y, mm] = mk.split('-').map(Number);
  const medals = ['🥇', '🥈', '🥉'];
  if (top.length) {
    const L = [`🏆 <b>${UZ_MONTH[mm - 1]} oyining eng faol do'stlari!</b>`, '', "Kanalga eng ko'p do'st taklif qilganlar:", ''];
    top.slice(0, 3).forEach((r, i) => L.push(`${medals[i]} <b>${esc(r.name.split(' ')[0])}</b> — ${r.c} ta do'st`));
    L.push('', "Rahmat! 🐶❤️ Siz ham do'stlaringizni taklif qiling: botga /taklif deb yozing.");
    const me = await tg(env, 'getMe', {});
    const bot = (me.result || {}).username;
    await tg(env, 'sendMessage', { chat_id: chan(env), text: L.join('\n'), parse_mode: 'HTML',
      ...(bot ? { reply_markup: { inline_keyboard: [[{ text: "🎁 Do'stni taklif qilish", url: `https://t.me/${bot}?start=taklif` }]] } } : {}) });
  }
  for (const a of await admins(env)) {
    await send(env, a, [`🎁 <b>Taklif tanlovi — ${UZ_MONTH[mm - 1]} ${y}</b>`, '', ...(top.length ? top.map((r, i) => `${i + 1}. ${esc(r.name)} — ${r.c} ta (jami ${r.total}) · <a href="tg://user?id=${r.id}">yozish</a>`) : ["Bu oy taklif bo'lmadi."]),
      '', top.length ? "G'oliblar kanalda e'lon qilindi. Sovg'a berish uchun «yozish» havolasidan foydalaning." : ''].join('\n'));
  }
  await updateRefs(env, (d) => { d.announced[mk] = new Date().toISOString(); }, `Bot: ${mk} taklif natijasi e'lon qilindi`);
  await updateState(env, (s) => { s.ref_stats = s.ref_stats || {}; s.ref_stats[mk] = { people: top.length, invited: top.reduce((a, r) => a + r.c, 0) }; return true; }, 'Bot: taklif statistikasi');
}

// ---------- 📊 Haftalik so'rovnoma ----------
async function weeklyPoll(env) {
  const cfg = (await readJSON(env, 'data/config.json', {})).data || {};
  const pc = cfg.weekly_poll || {};
  if (pc.enabled === false) return;
  const [{ data: state0 }, { data: up }] = await Promise.all([readJSON(env, STATE_PATH, {}), readJSON(env, 'data/upcoming.json', {})]);
  const state = state0 || {};
  const wk = weekKey(local());
  let report = null;
  const open = state.poll;
  if (open && open.week === wk) return;   // bu hafta yuborilgan
  if (open && open.message_id && !open.closed) {
    const r = await tg(env, 'stopPoll', { chat_id: chan(env), message_id: open.message_id });
    if (r.ok) {
      const res = (r.result.options || []).map((o) => ({ t: o.text, v: o.voter_count || 0 }));
      report = { week: open.week, q: open.q, total: r.result.total_voter_count || 0, results: res };
    }
  }
  let opts = (pc.options && pc.options.length >= 2) ? pc.options
    : (up && up.reserve || []).filter((x) => x.left > 0).map((x) => x.name);
  opts = [...new Set(opts.map((o) => String(o).slice(0, 100)))].slice(0, 10);
  const q = String(pc.question || "📊 Qaysi seriya sizga ko'proq yoqadi? (bir nechtasini tanlash mumkin)").slice(0, 300);
  let sent = null;
  if (opts.length >= 2) {
    sent = await tg(env, 'sendPoll', { chat_id: chan(env), question: q, options: opts.map((t) => ({ text: t })), is_anonymous: true,
      allows_multiple_answers: pc.multiple !== false });
  }
  await updateState(env, (s) => {
    if (report) { s.polls = s.polls || {}; s.polls[report.week] = report; for (const k of Object.keys(s.polls).sort().slice(0, -26)) delete s.polls[k]; }
    if (sent && sent.ok) s.poll = { week: wk, message_id: sent.result.message_id, q, options: opts, at: new Date().toISOString() };
    else if (s.poll) s.poll.closed = true;
    return true;
  }, "Bot: haftalik so'rovnoma");
  if (report) {
    const L = [`📊 <b>So'rovnoma natijasi (${report.week})</b>`, `Ovoz berganlar: ${report.total}`, '',
      ...report.results.slice().sort((a, b) => b.v - a.v).map((x) => `${x.v} — ${esc(x.t)}`)];
    for (const a of await admins(env)) await send(env, a, L.join('\n'));
  }
}

// ---------- Ko'rinishlar ----------
const UZ_DOW = ['Yakshanba', 'Dushanba', 'Seshanba', 'Chorshanba', 'Payshanba', 'Juma', 'Shanba'];
const short = (label) => String(label || '').replace(/^\S+\s+/, '').replace(/^HSK so'zlari — /, '').slice(0, 26);
const plusDay = (iso) => {   // "2026-12-22T10:00:00+05:00" → bir kun keyin, xuddi shu vaqt
  const d = new Date(Date.parse(iso) + 86400000);
  const l = local(d);
  return `${dayKey(l)}T${l.toISOString().slice(11, 16)}:00+05:00`;
};

/** upcoming.json + bot_state: surilgan postlarni yangi kuniga ko'chirib, berilgan kun ro'yxati */
function dayItems(state, up, key) {
  const moved = state.postponed || {};
  const all = Object.values(up.days || {}).flat();
  const seen = new Set();
  const out = [];
  for (const it of all) {
    if (seen.has(it.id)) continue;
    seen.add(it.id);
    const at = moved[it.id] || it.at;
    const k = at ? dayKey(local(new Date(Date.parse(at)))) : null;
    const time = at ? local(new Date(Date.parse(at))).toISOString().slice(11, 16) : it.time;
    if ((k || '') !== key) continue;
    if (at && Date.parse(at) < Date.now() - 60000) continue;   // vaqti o'tgan (allaqachon chiqqan) — ko'rsatmaymiz
    out.push({ ...it, at, time, moved: Boolean(moved[it.id]) });
  }
  // upcoming.json'da yo'q, lekin surilib shu kunga kelganlar bo'lmaydi — ular ham upcoming.json'da (0–2 kun)
  return out.sort((a, b) => a.time.localeCompare(b.time) || a.id.localeCompare(b.id));
}

/** Rasm repoda bormi (raw.githubusercontent — ochiq repo, token kerak emas) */
async function imageReady(env, items) {
  const res = {};
  await Promise.all(items.filter((it) => it.image).slice(0, 30).map(async (it) => {
    try {
      const r = await fetch(`https://raw.githubusercontent.com/${env.REPO}/main/${it.image}`, { method: 'HEAD' });
      res[it.id] = r.ok;
    } catch { res[it.id] = null; }
  }));
  return res;
}

function preview(state, up, key, title, imgs = null, summary = null) {
  const cancelled = state.cancelled || {};
  const items = dayItems(state, up, key);
  const L = [`📅 <b>${title} — ${uzDate(key)}</b>`, ''];
  if (summary) L.push(summary, '');
  L.push(`07:28 · 🌤 Ob-havo${state.weather_paused ? " — ⏸ to'xtatilgan" : ''}`);
  const rows = [];
  let bad = 0;
  for (const it of items) {
    const off = Boolean(cancelled[it.id]);
    const marks = [];
    if (it.moved) marks.push('⏩ surilgan');
    if (imgs && it.image && imgs[it.id] === false) marks.push("🖼 rasm yo'q");
    for (const p of it.problems || []) marks.push(`⚠️ ${esc(p)}`);
    if (!off && marks.some((m) => !m.startsWith('⏩'))) bad++;
    const line = `${it.time} · ${esc(it.label)}${marks.length ? ` — ${marks.join(', ')}` : imgs ? ' ✅' : ''}`;
    L.push(off ? `<s>${it.time} · ${esc(it.label)}</s> ❌` : line);
    const name = `${it.time} ${short(it.label)}`;
    if (off) rows.push([{ text: `↩️ Qaytarish: ${name}`.slice(0, 60), callback_data: `u:${it.id}`.slice(0, 64) }]);
    else {
      const r = [{ text: `⏩ ${name} → ertaga`.slice(0, 60), callback_data: `p:${it.id}`.slice(0, 64) }];
      if (it.moved) r.push({ text: '↩️ joyiga', callback_data: `r:${it.id}`.slice(0, 64) });
      r.push({ text: '❌', callback_data: `c:${it.id}`.slice(0, 64) });
      rows.push(r);
    }
  }
  if (!items.length) L.push("(boshqa post yo'q)");
  if (imgs) L.push('', bad ? `⚠️ <b>${bad} ta postda muammo</b> — kerak bo'lsa ⏩ bilan ertaga suring.` : '✅ <b>Hammasi tayyor.</b>');
  L.push('', "⏩ — postni ertaga xuddi shu vaqtga surish · ❌ — bekor qilish.");
  if (up.generated_at) L.push(`<i>Ro'yxat yangilangan: ${esc(String(up.generated_at).slice(0, 16).replace('T', ' '))}</i>`);
  return { text: L.join('\n'), kb: { inline_keyboard: rows } };
}

function yesterdayLine(up) {
  const s = up.summary;
  if (!s || !s.date) return null;
  const f = s.failed || [];
  const L = [`Kecha (${uzDate(s.date)}): ✅ ${s.sent} ta chiqdi${f.length ? ` · ❌ ${f.length} ta yuborilmadi` : ' · xato yo\'q'}`];
  for (const x of f.slice(0, 5)) L.push(`  ❌ ${esc(x.id)}: ${esc(x.error)}`);
  return L.join('\n');
}

async function morning(env, state, up) {
  const key = dayKey(local());
  const items = dayItems(state, up, key);
  const imgs = await imageReady(env, items);
  const d = local();
  const p = preview(state, up, key, `Xayrli tong! Bugun, ${UZ_DOW[d.getUTCDay()]}`, imgs, yesterdayLine(up));
  return p;
}

function statusText(state, up) {
  const L = ['🎛 <b>Kanal holati</b>', '',
    `🌤 Ob-havo: ${state.weather_paused ? "⏸ to'xtatilgan" : '▶️ yoqilgan (har kuni 07:28)'}`];
  const c = Object.keys(state.cancelled || {});
  if (c.length) L.push(`❌ Bekor qilingan: ${esc(c.sort().join(', '))}`);
  if ((up.reserve || []).length) {
    L.push('', '📚 <b>Seriyalar zaxirasi:</b>');
    for (const r of up.reserve) L.push(`${r.days < 7 ? '🔴' : r.days < 21 ? '🟡' : '•'} ${esc(r.name)}: ${r.left} ta, ${esc(r.last)} gacha`);
  }
  const mv = Object.keys(state.postponed || {});
  if (mv.length) L.push(`⏩ Surilgan: ${esc(mv.sort().join(', '))}`);
  L.push('', 'Buyruqlar: /bugun · /ertaga · /obhavo_pauza · /obhavo_davom · /holat');
  return L.join('\n');
}

// ---------- Yangilanishlar ----------
async function onMessage(env, m, adm) {
  if ((m.chat || {}).type !== 'private') return;
  const text = (m.text || '').trim();
  const cmd0 = text.startsWith('/') ? text.split(/\s+/)[0].slice(1).split('@')[0].toLowerCase() : '';
  const arg0 = text.split(/\s+/)[1] || '';
  // 🎁 Hamma uchun: /taklif yoki /start taklif
  if (cmd0 === 'taklif' || (cmd0 === 'start' && arg0 === 'taklif')) return onTaklif(env, m);
  if (!adm.has(String((m.from || {}).id))) {
    if (cmd0 === 'start') return send(env, m.chat.id, "🐶 Salom! Men Daily Chinese with Doggy kanalining yordamchisiman.\n\n🎁 Do'stlaringizni kanalga taklif qilib, Doggy sovg'alarini oling: /taklif");
    return;
  }
  if (!text.startsWith('/')) return;
  const cmd = cmd0;
  const chat = m.chat.id;
  if (cmd === 'taklif_top') {
    const { data } = await readRefs(env);
    const mk = monthKey();
    const top = refTop(data, mk, 30);
    const all = Object.values(data.refs || {});
    return send(env, chat, [`🎁 <b>Taklif tanlovi — shu oy (${mk})</b>`, `Havola olganlar: ${all.length} · jami taklif: ${all.reduce((a, r) => a + (r.n || 0), 0)}`, '',
      ...(top.length ? top.map((r, i) => `${i + 1}. ${esc(r.name)} — ${r.c} ta (jami ${r.total})`) : ["Shu oy hali taklif yo'q."])].join('\n'));
  }
  if (cmd === 'sorovnoma') { await weeklyPoll(env); return send(env, chat, "📊 So'rovnoma tekshirildi (bu hafta yuborilgan bo'lsa — qayta yuborilmaydi)."); }
  if (cmd === 'obhavo_pauza' || cmd === 'obhavo_davom') {
    const pause = cmd === 'obhavo_pauza';
    await updateState(env, (s) => { if (Boolean(s.weather_paused) === pause) return false; s.weather_paused = pause; return true; },
      pause ? "Bot: ob-havo to'xtatildi" : 'Bot: ob-havo yoqildi');
    return send(env, chat, pause ? "⏸ <b>Ob-havo to'xtatildi.</b>\nQayta yoqish: /obhavo_davom"
      : '▶️ <b>Ob-havo qayta yoqildi.</b>\nHar kuni 07:28 da kanalga chiqadi.');
  }
  const [{ data: state }, { data: up }] = await Promise.all([readJSON(env, STATE_PATH, {}), readJSON(env, 'data/upcoming.json', {})]);
  const today = local();
  if (cmd === 'bugun') {
    const p = await morning(env, state || {}, up || {});
    return send(env, chat, p.text, p.kb);
  }
  if (cmd === 'ertaga') {
    const key = dayKey(addDays(today, 1));
    const items = dayItems(state || {}, up || {}, key);
    const p = preview(state || {}, up || {}, key, 'Ertaga chiqadigan postlar', await imageReady(env, items));
    return send(env, chat, p.text, p.kb);
  }
  return send(env, chat, statusText(state || {}, up || {}));
}

async function onCallback(env, q, adm) {
  if (!adm.has(String((q.from || {}).id))) {
    return tg(env, 'answerCallbackQuery', { callback_query_id: q.id, text: 'Faqat admin uchun' });
  }
  const [kind, id] = String(q.data || '').split(/:(.*)/s);
  if (!id || !['c', 'u', 'p', 'r'].includes(kind)) return tg(env, 'answerCallbackQuery', { callback_query_id: q.id });
  const { data: up0 } = await readJSON(env, 'data/upcoming.json', {});
  const up = up0 || {};
  const item = Object.values(up.days || {}).flat().find((it) => it.id === id);
  let note = '';
  const state = await updateState(env, (s) => {
    s.cancelled = s.cancelled || {};
    s.postponed = s.postponed || {};
    if (kind === 'c') { if (s.cancelled[id]) return false; s.cancelled[id] = new Date().toISOString(); note = '❌ Bekor qilindi'; }
    else if (kind === 'u') { if (!s.cancelled[id]) return false; delete s.cancelled[id]; note = '↩️ Qaytarildi'; }
    else if (kind === 'p') {
      const base = s.postponed[id] || (item && item.at);
      if (!base) { note = "Vaqti topilmadi"; return false; }
      s.postponed[id] = plusDay(base);
      note = `⏩ ${s.postponed[id].slice(0, 16).replace('T', ' ')} ga surildi`;
    } else {
      if (!s.postponed[id]) return false;
      delete s.postponed[id]; note = '↩️ Asl vaqtiga qaytdi';
    }
    // eski yozuvlarni tozalash: bekor qilingan — 3 kun, surilgan — vaqti o'tganiga 2 kun bo'lsa
    for (const [k, v] of Object.entries(s.cancelled)) if (Date.now() - Date.parse(v) > 3 * 86400000) delete s.cancelled[k];
    for (const [k, v] of Object.entries(s.postponed)) if (Date.now() - Date.parse(v) > 2 * 86400000) delete s.postponed[k];
    return true;
  }, `Bot: ${id} — ${{ c: 'bekor qilindi', u: 'qaytarildi', p: 'ertaga surildi', r: 'asl vaqtiga qaytdi' }[kind]}`);
  await tg(env, 'answerCallbackQuery', { callback_query_id: q.id, text: `${note || 'OK'}: ${id}`.slice(0, 190) });
  // xabar qaysi kun haqida edi — sarlavhadan emas, xabar matnidagi sanadan bilamiz
  const msg = q.message || {};
  const today = dayKey(local());
  const tomorrow = dayKey(addDays(local(), 1));
  const isToday = /Bugun|Xayrli tong/.test(msg.text || '');
  const key = isToday ? today : tomorrow;
  let p;
  if (isToday) p = await morning(env, state, up);
  else p = preview(state, up, key, 'Ertaga chiqadigan postlar', await imageReady(env, dayItems(state, up, key)));
  if (msg.chat && msg.message_id) {
    await tg(env, 'editMessageText', { chat_id: msg.chat.id, message_id: msg.message_id, text: p.text, parse_mode: 'HTML', reply_markup: p.kb });
  }
}

async function onChatMember(env, cm, adm) {
  const oldS = (cm.old_chat_member || {}).status;
  const newS = (cm.new_chat_member || {}).status;
  const user = (cm.new_chat_member || {}).user || {};
  if (user.is_bot) return;
  const joined = (!oldS || OUT.has(oldS)) && IN.has(newS);
  const left = IN.has(oldS) && OUT.has(newS);
  if (!joined && !left) return;
  let name = [user.first_name, user.last_name].filter(Boolean).join(' ').trim() || '—';
  if (user.username) name += ` (@${user.username})`;
  const wk = weekKey(local());
  await updateState(env, (s) => {
    s.members = s.members || {};
    const m = s.members[wk] = s.members[wk] || { joined: 0, left: 0 };
    m[joined ? 'joined' : 'left'] += 1;
    for (const k of Object.keys(s.members).sort().slice(0, -12)) delete s.members[k];
    return true;
  }, 'Bot: obunachilar soni');
  let viaRef = '';
  try {
    if ((cm.invite_link || {}).name && String(cm.invite_link.name).startsWith('ref:') && joined) viaRef = " · 🎁 taklif havolasi orqali";
    await refJoin(env, cm, joined, left);
  } catch (e) { console.log(`ref: ${e.message}`); }
  // Ismlar repoga ochiq yozilmaydi (repo ochiq) — faqat adminga xabar
  for (const a of adm) await send(env, a, `👥 ${joined ? "➕ Qo'shildi" : '➖ Chiqdi'}: ${esc(name)}${viaRef}`);
}

async function handleUpdate(env, u) {
  const adm = await admins(env);
  if (u.message) return onMessage(env, u.message, adm);
  if (u.callback_query) return onCallback(env, u.callback_query, adm);
  if (u.chat_member) return onChatMember(env, u.chat_member, adm);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === 'POST' && url.pathname === '/tg') {
      if (request.headers.get('X-Telegram-Bot-Api-Secret-Token') !== env.WEBHOOK_SECRET) return new Response('forbidden', { status: 403 });
      const u = await request.json().catch(() => null);
      if (u) {
        try { await handleUpdate(env, u); } catch (e) { console.log(`xato: ${e.message}`); }
      }
      return new Response('ok');   // Telegram qayta yubormasin — xato bo'lsa ham 200
    }
    return new Response('🐶 doggy-bot ishlayapti');
  },

  // 08:28 — bugungi ro'yxat (soatlik cron ichida), 21:00 (Toshkent) — ertangi ro'yxat adminlarga
  async scheduled(event, env, ctx) {
    if (event.cron === '28 * * * *') {
      const l = local(); const h = l.getUTCHours();
      if (l.getUTCDay() === 0 && h === 18) ctx.waitUntil(weeklyPoll(env).catch((e) => console.log(`poll: ${e.message}`)));   // yakshanba 18:28
      if (l.getUTCDate() === 1 && h === 10) ctx.waitUntil(refMonthly(env).catch((e) => console.log(`ref: ${e.message}`)));   // oyning 1-kuni 10:28
    }
    // 07:28 (Toshkent) — ob-havo workflow'ini ishga tushirish: triggers/weather.txt commit qilinadi (push → weather.yml).
    // GitHub'ning o'z jadvali ba'zan soatlab kechikadi yoki o'tkazib yuboriladi; Cloudflare cron esa aniq.
    // 🚨 Har soatda: @rest_osbot (nosozlik signalini yuboruvchi) tirikmi? U o'chsa — kanal boti orqali adminlarga xabar
    // Soatlik cron (:28). 02:28 UTC = 07:28 Toshkent — ob-havo; qolgan soatlarda — @rest_osbot tekshiruvi.
    if (event.cron === '28 * * * *' && new Date().getUTCHours() === 3) {
      // 08:28 (Toshkent) — bugungi ro'yxat adminlarga (alohida cron qo'shib bo'lmaydi: bepul rejada akkauntga 5 ta)
      ctx.waitUntil((async () => {
        const [adm, { data: state }, { data: up }] = await Promise.all([
          admins(env), readJSON(env, STATE_PATH, {}), readJSON(env, 'data/upcoming.json', {})]);
        const p = await morning(env, state || {}, up || {});
        for (const a of adm) await send(env, a, p.text, p.kb);
      })());
    }
    if (event.cron === '28 * * * *' && new Date().getUTCHours() !== 2) {
      ctx.waitUntil((async () => {
        // Bir akkauntdagi workers.dev'ga to'g'ridan-to'g'ri fetch Cloudflare'da bloklanadi (1042) — service binding orqali
        let last = '';
        const ping = async () => {
          try {
            const r = env.REST ? await env.REST.fetch('https://rest/health') : await fetch('https://rest-osbot.narzullayevumidjon976.workers.dev/health');
            last = `HTTP ${r.status}`; return r.ok;
          } catch (e) { last = String(e && e.message || e).slice(0, 80); return false; }
        };
        if (await ping()) return;
        await new Promise((r) => setTimeout(r, 20000));
        if (await ping()) return;
        for (const a of await admins(env)) await send(env, a, `🚨 Nosozlik: @rest_osbot javob bermayapti (Cloudflare Worker). Lug'at, davomat va boshqa signallar ishlamasligi mumkin.\n<i>(${last.replace(/[<>&]/g, '')})</i>`);
      })());
      return;
    }
    if (event.cron === '28 * * * *') {
      ctx.waitUntil((async () => {
        const path = 'triggers/weather.txt';
        const cur = await gh(env, `${path}?ref=main`);
        const sha = cur.ok ? (await cur.json()).sha : undefined;
        const stamp = new Date(Date.now() + 5 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');
        const r = await gh(env, path, { method: 'PUT', body: JSON.stringify({ message: `ob-havo: kunlik ishga tushirish ${stamp}`, content: b64encode(`${stamp} (Toshkent)\n`), branch: 'main', ...(sha ? { sha } : {}) }) });
        if (!r.ok) {
          console.log(`weather kick: ${r.status} ${await r.text()}`);
          for (const a of await admins(env)) await send(env, a, `⚠️ Ob-havo postini ishga tushirib bo'lmadi (GitHub ${r.status}).`);
        }
      })());
      return;
    }
    ctx.waitUntil((async () => {
      const [adm, { data: state }, { data: up }] = await Promise.all([
        admins(env), readJSON(env, STATE_PATH, {}), readJSON(env, 'data/upcoming.json', {})]);
      let p;
      {
        const key = dayKey(addDays(local(), 1));
        p = preview(state || {}, up || {}, key, 'Ertaga chiqadigan postlar', await imageReady(env, dayItems(state || {}, up || {}, key)));
      }
      for (const a of adm) await send(env, a, p.text, p.kb);
    })());
  },
};
