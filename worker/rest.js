// 📖 @rest_osbot — xitoycha lug'at va inline rejim (Cloudflare Worker, Telegram webhook).
//
//   Istalgan chatda:  @rest_osbot 你好   → pinyin, tarjima, misol kartochkasi (do'stga yuborish mumkin)
//   Botga shaxsiy:    你好 / 我喜欢喝茶   → so'z(lar) kartochkasi
// Tugmalar: ✍️ Yozilishi (sayt sahifasida animatsiya) · 📢 kanaldagi post yoki kanal.
//
// Ma'lumot: data/dict/NN.json (64 bo'lak, build_dict.py) va data/dict/chars.json — GitHub'dan (ochiq repo).
// Joylash: bot-worker.yml → tools/deploy_worker.py --bot rest
// Secrets: TELEGRAM_BOT_TOKEN, WEBHOOK_SECRET · o'zgaruvchilar: REPO, SITE, CHANNEL

const N = 64;
const CJK = /[一-鿿]/;
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function getJSON(env, path) {
  const r = await fetch(`https://raw.githubusercontent.com/${env.REPO}/main/${path}`, { cf: { cacheTtl: 600, cacheEverything: true } });
  return r.ok ? r.json() : {};
}

/** Matndagi so'zlarni topish: avval butun matn, keyin eng uzun moslik (4 → 1 belgi) */
async function lookup(env, text) {
  const hz = [...text].filter((c) => CJK.test(c)).join('').slice(0, 24);
  if (!hz) return { hz: '', found: [] };
  const need = [...new Set([...hz].map((c) => c.codePointAt(0) % N))];
  const shards = {};
  await Promise.all(need.map(async (i) => { shards[i] = await getJSON(env, `data/dict/${String(i).padStart(2, '0')}.json`); }));
  const get = (w) => (shards[w.codePointAt(0) % N] || {})[w];
  if (get(hz)) return { hz, found: [get(hz)] };
  const found = [];
  for (let i = 0; i < hz.length;) {
    let hit = null;
    for (let L = Math.min(4, hz.length - i); L >= 1; L--) {
      const e = get(hz.slice(i, i + L));
      if (e) { hit = e; break; }
    }
    if (hit) { if (!found.some((f) => f.h === hit.h)) found.push(hit); i += hit.h.length; } else i += 1;
  }
  return { hz, found };
}

async function pinyinOf(env, hz) {
  const map = await getJSON(env, 'data/dict/chars.json');
  return [...hz].map((c) => map[c] || '?').join(' ');
}

function card(env, e) {
  const L = [`<b>${esc(e.h)}</b>  <i>${esc(e.p)}</i>${e.l ? ` · HSK ${e.l}` : ''}`, `🇺🇿 ${esc(e.u)}`];
  if (e.x) L.push('', `💡 ${esc(e.x)}`);
  if (e.e && e.e[0]) L.push('', `✏️ ${esc(e.e[0])}`, `<i>${esc(e.e[1] || '')}</i>`, `🇺🇿 ${esc(e.e[2] || '')}`);
  L.push('', `📚 Xitoy tilini Doggy bilan o'rganing: @${env.CHANNEL}`);
  return L.join('\n');
}

function buttons(env, word, post) {
  return { inline_keyboard: [[
    { text: '✍️ Yozilishi', url: `${env.SITE}/stroke.html?c=${encodeURIComponent(word)}` },
    post ? { text: '📢 Kanaldagi post', url: post } : { text: '📢 Kanal', url: `https://t.me/${env.CHANNEL}` },
  ]] };
}

async function unknownCard(env, hz) {
  const py = await pinyinOf(env, hz);
  const none = !py.replace(/[?\s]/g, '');
  return `<b>${esc(hz)}</b>${none ? '' : `  <i>${esc(py)}</i>`}\n\n🔎 Bu ${none ? "ieroglif juda kam uchraydi — u lug'atda ham, pinyin jadvalida ham yo'q" : "so'z lug'atda hali yo'q (pinyin har bir ieroglif bo'yicha berildi, ohang o'zgarishlarisiz)"}.\n\n📚 @${env.CHANNEL}`;
}

async function tg(env, method, payload) {
  const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) console.log(`tg ${method}: ${j.description || r.status}`);
  return j;
}


// ---------- Ruxsat: faqat HSK Xotira o'qituvchi va o'quvchilari ----------
// O'qituvchi: tg_links.chat_id; o'quvchi: student_tg.chat_id (yoki blocked_chat).
// Ulanmagan o'quvchi Laoshi Zhuli shaxsiy kodini yuboradi (katta-kichik harf farqsiz) —
// kod student-auth dagi kabi Firebase'da tekshiriladi, keyin student_tg ga yoziladi.
const FB_DB = 'https://laoshi-zhuli-default-rtdb.firebaseio.com';
const CODE_RE = /^[A-Za-z0-9]{4,12}$/;
const sha = async (t) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)))].map((b) => b.toString(16).padStart(2, '0')).join('');

async function sbq(env, path, opt = {}) {
  const r = await fetch(`${env.SUPABASE_URL}/rest/v1/${path}`, { ...opt, headers: {
    apikey: env.HSKX_SERVICE_KEY, Authorization: `Bearer ${env.HSKX_SERVICE_KEY}`, 'Content-Type': 'application/json', ...(opt.headers || {}) } });
  if (!r.ok) throw new Error(`supabase ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return r.status === 204 ? null : r.json().catch(() => null);
}

const cacheKey = (k) => new Request(`https://acl.cache/${k}`);
async function cget(k) { const r = await caches.default.match(cacheKey(k)); return r ? r.text() : null; }
async function cput(k, v, ttl) { await caches.default.put(cacheKey(k), new Response(String(v), { headers: { 'Cache-Control': `max-age=${ttl}` } })); }
async function cdel(k) { await caches.default.delete(cacheKey(k)); }

/** 'teacher' | 'student' | null */
async function role(env, chat) {
  if (!env.HSKX_SERVICE_KEY) return 'open';   // kalit qo'yilmagan bo'lsa — eski holat
  const hit = await cget(`role-${chat}`);
  if (hit !== null) return hit || null;
  let r = '';
  const t = await sbq(env, `tg_links?chat_id=eq.${chat}&select=teacher_id&limit=1`);
  if (t && t.length) r = 'teacher';
  else {
    const st = await sbq(env, `student_tg?or=(chat_id.eq.${chat},blocked_chat.eq.${chat})&select=student_id&limit=1`);
    if (st && st.length) {
      const s = await sbq(env, `students?id=eq.${encodeURIComponent(st[0].student_id)}&select=frozen_at&limit=1`);
      if (s && s.length && !s[0].frozen_at) r = 'student';
    }
  }
  await cput(`role-${chat}`, r, r ? 3600 : 60);
  return r || null;
}

async function tryCode(env, chat, raw) {
  const tries = +(await cget(`tries-${chat}`) || 0);
  if (tries >= 5) return { ok: false, msg: "⏳ Juda ko'p noto'g'ri urinish. 30 daqiqadan keyin qayta urinib ko'ring." };
  const fail = async (msg) => { await cput(`tries-${chat}`, tries + 1, 1800); return { ok: false, msg }; };
  const code = raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const c = await (await fetch(`${FB_DB}/codes/${await sha('code:' + code)}.json`)).json().catch(() => null);
  const gid = c && typeof c.g === 'string' ? c.g : '';
  if (!gid || !/^[A-Za-z0-9_-]{3,40}$/.test(gid)) return fail("❌ Kod noto'g'ri. Laoshi Zhuli'dagi shaxsiy kodingizni tekshirib, qayta yuboring.");
  const ro = await (await fetch(`${FB_DB}/roster/${gid}/${await sha(gid + ':' + code)}.json`)).json().catch(() => null);
  if (!ro || typeof ro.s !== 'string') return fail("❌ Kod noto'g'ri. Laoshi Zhuli'dagi shaxsiy kodingizni tekshirib, qayta yuboring.");
  // O'quvchi HSK Xotira bazasida bo'lishi shart
  let list = await sbq(env, `students?zhuli_sid=eq.${encodeURIComponent(ro.s)}&select=id,name,group_code,frozen_at`) || [];
  if (list.length > 1) {
    const g = await sbq(env, `groups?zhuli_gid=eq.${encodeURIComponent(gid)}&select=code`) || [];
    const codes = new Set(g.map((x) => x.code));
    list = list.filter((x) => codes.has(x.group_code)).concat(list.filter((x) => !codes.has(x.group_code)));
  }
  const s = list.find((x) => !x.frozen_at);
  if (!s) return { ok: false, msg: "ℹ️ Kod to'g'ri, lekin siz hali HSK Xotira ilovasiga kirmagansiz. Avval ilovaga shu kod bilan bir marta kiring, keyin kodni bu yerga qayta yuboring." };
  const ex = await sbq(env, `student_tg?student_id=eq.${encodeURIComponent(s.id)}&select=chat_id`) || [];
  if (ex.length && ex[0].chat_id && +ex[0].chat_id !== +chat) return { ok: false, msg: "🔒 Bu kod boshqa Telegram akkauntga ulangan. Ustozingizga murojaat qiling." };
  const now = new Date().toISOString();
  const row = { chat_id: chat, link_code: null, linked_at: now, blocked_chat: null, blocked_at: null, last_ok: now };
  if (ex.length) await sbq(env, `student_tg?student_id=eq.${encodeURIComponent(s.id)}`, { method: 'PATCH', body: JSON.stringify(row) });
  else await sbq(env, 'student_tg', { method: 'POST', body: JSON.stringify({ student_id: s.id, ...row }) });
  await cdel(`role-${chat}`); await cdel(`tries-${chat}`);
  return { ok: true, name: s.name };
}

const ASK_CODE = "🔐 Lug'at faqat HSK Xotira o'quvchi va o'qituvchilari uchun.\n\n👤 <b>O'quvchi bo'lsangiz</b> — Laoshi Zhuli'dagi shaxsiy kodingizni shu yerga yuboring (masalan <code>AB12CD</code>, katta-kichik harf farqi yo'q).\n👩‍🏫 <b>O'qituvchi bo'lsangiz</b> — HSK Xotira panelida «Telegramni ulash» orqali ulaning.";

// ---------- Inline rejim ----------
async function onInline(env, q) {
  const text = (q.query || '').trim();
  if (!(await role(env, q.from.id))) {
    return tg(env, 'answerInlineQuery', { inline_query_id: q.id, cache_time: 0, is_personal: true, results: [], button: { text: "🔐 Kirish: botga kodingizni yuboring", start_parameter: 'lugat' } });
  }
  if (!text || !CJK.test(text)) {
    return tg(env, 'answerInlineQuery', { inline_query_id: q.id, cache_time: 300, results: [], button: { text: "📖 Xitoycha so'z yozing — masalan 你好", start_parameter: 'help' } });
  }
  const { hz, found } = await lookup(env, text);
  const results = [];
  if (found.length > 1 || !found.length) {   // butun gap — pinyin bilan
    const py = await pinyinOf(env, hz);
    const body = found.length
      ? `<b>${esc(hz)}</b>\n<i>${esc(py)}</i>\n\n${found.map((e) => `▫️ <b>${esc(e.h)}</b> <i>${esc(e.p)}</i> — ${esc(e.u)}`).join('\n')}\n\n📚 @${env.CHANNEL}`
      : await unknownCard(env, hz);
    results.push({ type: 'article', id: `s-${hz}`.slice(0, 64), title: hz, description: py,
      input_message_content: { message_text: body, parse_mode: 'HTML', link_preview_options: { is_disabled: true } },
      reply_markup: buttons(env, hz) });
  }
  for (const e of found.slice(0, 9)) {
    results.push({ type: 'article', id: `w-${e.h}`.slice(0, 64), title: `${e.h}  ${e.p}`, description: e.u,
      input_message_content: { message_text: card(env, e), parse_mode: 'HTML', link_preview_options: { is_disabled: true } },
      reply_markup: buttons(env, e.h, e.m) });
  }
  return tg(env, 'answerInlineQuery', { inline_query_id: q.id, results, cache_time: 3600, is_personal: true });
}

// ---------- Shaxsiy xabar ----------
async function onMessage(env, m) {
  if ((m.chat || {}).type !== 'private') return;
  const text = (m.text || '').trim();
  const reply = (t, kb) => tg(env, 'sendMessage', { chat_id: m.chat.id, text: t, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...(kb ? { reply_markup: kb } : {}) });
  if (!(await role(env, m.chat.id))) {
    if (CODE_RE.test(text)) {
      const r = await tryCode(env, m.chat.id, text);
      if (!r.ok) return reply(r.msg);
      return reply(`✅ Xush kelibsiz${r.name ? ', <b>' + esc(r.name) + '</b>' : ''}! Lug'at ochildi.\n\n✍️ Xitoycha so'z yuboring — masalan <b>你好</b>.\n💬 Istalgan chatda: <code>@${esc((await botName(env)) || 'rest_osbot')} 你好</code>\n\nTelegram akkauntingiz HSK Xotira'ga ham ulandi — ustoz xabarlari endi shu yerga keladi. O'chirish: /stop`);
    }
    return reply(ASK_CODE);
  }
  if (!text || /^\/(lugat|start (help|lugat))\b/.test(text) || !CJK.test(text)) {
    return reply(`👋 Salom! Men xitoycha lug'atman.\n\n✍️ Xitoycha so'z yoki gap yuboring — masalan <b>你好</b> yoki <b>我喜欢喝茶</b>.\n\n💬 Istalgan chatda ham ishlayman: <code>@${esc((await botName(env)) || 'rest_osbot')} 你好</code> deb yozing va kartochkani do'stingizga yuboring.\n\n📚 Kanal: @${env.CHANNEL}`);
  }
  const { hz, found } = await lookup(env, text);
  if (!found.length) return reply(await unknownCard(env, hz), buttons(env, hz));
  if (found.length === 1) return reply(card(env, found[0]), buttons(env, found[0].h, found[0].m));
  const py = await pinyinOf(env, hz);
  return reply(`<b>${esc(hz)}</b>\n<i>${esc(py)}</i>\n\n${found.map((e) => `▫️ <b>${esc(e.h)}</b> <i>${esc(e.p)}</i> — ${esc(e.u)}`).join('\n')}\n\nAlohida so'z uchun uni yuboring.`, buttons(env, hz));
}

// ---------- Eski xizmat bilan birga ishlash ----------
// Bot ilgari boshqa joyga (FORWARD_URL) ulangan bo'lsa: lug'atga oid narsalarni o'zimiz,
// qolgan hammasini (buyruqlar, tugmalar, oddiy matn) o'sha joyga o'zgarishsiz uzatamiz.
function isOurs(env, u) {
  if (!env.FORWARD_URL) return true;
  const old = JSON.parse(env.FORWARD_UPDATES || '[]');
  if (u.inline_query) return true;
  if (u.message) {
    const m = u.message, t = (m.text || '').trim();
    if ((m.chat || {}).type !== 'private') return false;
    if (/^\/(lugat|start (help|lugat))\b/.test(t)) return true;
    if (CODE_RE.test(t)) return true;   // ulanmagan o'quvchining kodi (tg-notify oddiy matnga javob bermaydi)
    return !t.startsWith('/') && CJK.test(t);
  }
  return !old.length; // eski xizmat bu turdagi xabarni olmasdi
}

// HSK Xotira tg-notify webhookni shu kalit bilan tekshiradi: sha256('hskx-hook:' + token)[:48]
async function forwardSecret(env) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('hskx-hook:' + env.TELEGRAM_BOT_TOKEN));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 48);
}

async function forward(env, raw) {
  try {
    const r = await fetch(env.FORWARD_URL, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': await forwardSecret(env) }, body: raw });
    if (!r.ok) console.log(`uzatish: HTTP ${r.status}`);
    // Eski xizmat javobni webhook javobi orqali qaytarsa (method:...), uni Telegram'ga o'tkazamiz
    const body = await r.text();
    const ct = r.headers.get('Content-Type') || '';
    if (r.ok && ct.includes('json') && body.includes('"method"')) return new Response(body, { headers: { 'Content-Type': 'application/json' } });
  } catch (e) { console.log(`uzatish xatosi: ${e.message}`); }
  return new Response('ok');
}

let NAME = null;
async function botName(env) {
  if (NAME) return NAME;
  const j = await tg(env, 'getMe', {});
  NAME = j.result && j.result.username;
  return NAME;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === 'POST' && url.pathname === '/tg') {
      if (request.headers.get('X-Telegram-Bot-Api-Secret-Token') !== env.WEBHOOK_SECRET) return new Response('forbidden', { status: 403 });
      const raw = await request.text();
      let u = null; try { u = JSON.parse(raw); } catch (e) { /* */ }
      if (u && !isOurs(env, u)) return forward(env, raw);
      try {
        if (u && u.inline_query) await onInline(env, u.inline_query);
        else if (u && u.message) await onMessage(env, u.message);
      } catch (e) { console.log(`xato: ${e.message}`); }
      return new Response('ok');
    }
    return new Response('📖 rest-osbot ishlayapti');
  },
};
