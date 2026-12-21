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
  if ((m.chat || {}).type !== 'private' || !adm.has(String((m.from || {}).id))) return;
  const text = (m.text || '').trim();
  if (!text.startsWith('/')) return;
  const cmd = text.split(/\s+/)[0].slice(1).split('@')[0].toLowerCase();
  const chat = m.chat.id;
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
  // Ismlar repoga yozilmaydi (repo ochiq) — faqat adminga xabar
  for (const a of adm) await send(env, a, `👥 ${joined ? "➕ Qo'shildi" : '➖ Chiqdi'}: ${esc(name)}`);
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
