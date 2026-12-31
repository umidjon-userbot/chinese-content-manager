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

// ---------- Til: o'zbekcha (asl) yoki xitoycha (xitoylik laoshilar uchun) ----------
// /til → dict_events (kind='lang'); tanlanmagan bo'lsa Telegram tili (zh*) bo'yicha. Chiquvchi matn, tugmalar va buyruqlar
// data/dict/bot_zh.json lug'ati bo'yicha (asl o'zbekcha bo'laklar → xitoycha) almashtiriladi.
const CBQ = new Map(), LCODE = new Map();
let ZH_DICT = null, ZH_AT = 0;
async function zhDict(env) {
  if (ZH_DICT && Date.now() - ZH_AT < 600e3) return ZH_DICT;
  const j = await getJSON(env, 'data/dict/bot_zh.json').catch(() => ({}));
  const pairs = Object.entries(j || {}).filter(([a, b]) => a.length >= 3 && b).sort((x, y) => y[0].length - x[0].length);
  ZH_DICT = pairs; ZH_AT = Date.now();
  return pairs;
}
async function langOf(env, chat) {
  if (!chat || chat < 0) return 'uz';
  const k = `lang-${chat}`, hit = await cget(k);
  if (hit !== null) return hit || (/^zh/.test(LCODE.get(+chat) || '') ? 'zh' : 'uz');
  let l = '';
  if (env.HSKX_SERVICE_KEY) { const r = (await sbq(env, `dict_events?kind=eq.lang&chat_id=eq.${chat}&select=info&order=id.desc&limit=1`) || [])[0]; l = r ? r.info : ''; }
  await cput(k, l, 3600);
  return l || (/^zh/.test(LCODE.get(+chat) || '') ? 'zh' : 'uz');
}
function trZh(pairs, t) {
  if (typeof t !== 'string' || !t) return t;
  for (const [a, b] of pairs) if (t.includes(a)) t = t.split(a).join(b);
  return t;
}
async function localize(env, method, p) {
  if (!p || typeof p !== 'object') return p;
  if (p.__raw) { const q = { ...p }; delete q.__raw; return q; }   // matn allaqachon kerakli tilda
  const chat = p.chat_id || (p.scope && p.scope.chat_id) || CBQ.get(p.callback_query_id);
  if (!chat || (await langOf(env, chat)) !== 'zh') return p;
  const D = await zhDict(env);
  if (!D.length) return p;
  const q = { ...p };
  for (const f of ['text', 'caption']) if (q[f]) q[f] = trZh(D, q[f]);
  if (q.reply_markup) {
    const rm = JSON.parse(JSON.stringify(q.reply_markup));
    for (const k of ['inline_keyboard', 'keyboard']) if (rm[k]) rm[k] = rm[k].map((row) => row.map((b) => ({ ...b, text: trZh(D, b.text) })));
    q.reply_markup = rm;
  }
  if (q.commands) q.commands = q.commands.map((c) => ({ ...c, description: trZh(D, c.description) }));
  return q;
}
async function langCmd(env, chat, cur) {
  return tg(env, 'sendMessage', { chat_id: chat, text: cur === 'zh' ? '🌐 界面语言 / Interfeys tili' : '🌐 Interfeys tili / 界面语言',
    reply_markup: { inline_keyboard: [[{ text: (cur === 'uz' ? '✅ ' : '') + "🇺🇿 O'zbekcha", callback_data: 'rs:lg:uz' }, { text: (cur === 'zh' ? '✅ ' : '') + '🇨🇳 中文', callback_data: 'rs:lg:zh' }]] } });
}
async function setLang(env, cq, l) {
  const chat = cq.from.id;
  if (env.HSKX_SERVICE_KEY) await logEv(env, { chat_id: chat, username: cq.from.username || null, kind: 'lang', info: l });
  await cput(`lang-${chat}`, l, 3600);
  await cdel(`tm9-${chat}`);
  await tg(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: l === 'zh' ? '✅ 已切换为中文' : "✅ O'zbek tiliga o'tildi" });
  if (cq.message) await tg(env, 'editMessageText', { chat_id: chat, message_id: cq.message.message_id, text: l === 'zh' ? '🌐 界面语言：中文\n\n/about — 机器人功能说明' : "🌐 Interfeys tili: o'zbekcha\n\n/about — bot imkoniyatlari" });
  if ((await role(env, chat)) === 'teacher') await teacherMenu(env, chat);
}

async function tg(env, method, payload) {
  payload = await localize(env, method, payload);
  const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) console.log(`tg ${method}: ${j.description || r.status}`);
  // 💬 Suhbatlar: botning shu xabarga bergan javobi ham ko'rinsin (kodlar va kalitlar bazada yashiriladi)
  else if (env._re && method === 'sendMessage' && +payload.chat_id === env._re.chat) { const w = sbq(env, 'rpc/_bot_auto', { method: 'POST', body: JSON.stringify({ p_chat: env._re.chat, p_msg: j.result.message_id, p_text: payload.protect_content ? '🔒 (maxfiy xabar)' : payload.text }) }).catch(() => null); if (env._re.ctx) env._re.ctx.waitUntil(w); else await w; }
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
  if (t && t.length) { r = 'teacher'; await teacherMenu(env, chat); }
  else {
    const st = await sbq(env, `student_tg?or=(chat_id.eq.${chat},blocked_chat.eq.${chat})&select=student_id&limit=1`);
    if (st && st.length) {
      const s = await sbq(env, `students?id=eq.${encodeURIComponent(st[0].student_id)}&select=frozen_at&limit=1`);
      if (s && s.length && !s[0].frozen_at) r = 'student';
    }
  }
  if (!r) {
    const tr = (await sbq(env, `trials?chat_id=eq.${chat}&status=eq.active&expires_at=gt.${new Date().toISOString()}&select=id&limit=1`) || [])[0];
    if (tr) r = 'trial';
  }
  await cput(`role-${chat}`, r, r ? 300 : 60);
  return r || null;
}

// O'qituvchining shaxsiy menyusiga /sessiyalar qo'shiladi (boshqalar ko'rmaydi)
async function teacherMenu(env, chat) {
  if (await cget(`tm9-${chat}`)) return;
  const cur = (await tg(env, 'getMyCommands', {})).result || [];
  const t = await teacherOf(env, chat);
  const extra = [{ command: 'davomat', description: 'Davomat: bugungi dars' }, { command: 'reja', description: 'HSK dars rejasi' },
    { command: 'til', description: 'Til: oʻzbekcha / 中文' }, { command: 'sinov', description: 'Sinov kirishi berish' }, { command: 'sinovlar', description: 'Sinovlar: uzaytirish/yopish' },
    { command: 'hisobot', description: "Yangi kelgan / ketgan o'quvchilar" },
    { command: 'sessiyalar', description: "Sessiyalarim va o'quvchilar ulanishi" }];
  if (t && t.role === 'admin') extra.push({ command: 'testlar', description: 'Testlar: blokdan ochish, vaqt, sozlamalar' }, { command: 'arizalar', description: 'Ochiq arizalar' }, { command: 'guruhlar', description: 'Guruhlar: botga ulanish va admin' },
    { command: 'elon', description: "E'lon yuborish" }, { command: 'soatlar', description: 'Oylik dars soni (ustozlar)' });
  const cmds = cur.filter((c) => !['sessiyalar', 'testlar', 'davomat', 'reja', 'hisobot', 'arizalar', 'elon', 'soatlar', 'sinov', 'sinovlar', 'til'].includes(c.command)).concat(extra);
  const r = await tg(env, 'setMyCommands', { commands: cmds, scope: { type: 'chat', chat_id: chat } });
  if (r.ok) await cput(`tm9-${chat}`, 1, 86400 * 7);
}

async function tryCode(env, chat, raw, from = {}) {
  // 🔐 Hisob Supabase'da (soatiga 6 xato, /join va /start bilan umumiy). Kesh har bir data-markazda alohida — limit uchun yaramaydi.
  const busy = { ok: false, msg: "⚠️ Server band. Birozdan keyin qayta urinib ko'ring." };
  let may;
  try { may = await sbq(env, 'rpc/_tg_try', { method: 'POST', body: JSON.stringify({ p_chat: chat }) }); } catch (e) { return busy; }
  if (may !== true) return { ok: false, msg: "⏳ Juda ko'p noto'g'ri urinish. 1 soatdan keyin qayta urinib ko'ring." };
  const release = () => sbq(env, 'rpc/_tg_ok', { method: 'POST', body: JSON.stringify({ p_chat: chat }) }).catch(() => null);
  const code = raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const fail = async (msg) => {
    await logEv(env, { chat_id: chat, username: from.username || null, kind: 'bad_code', info: `${code.length} belgi` });   // kodning o'zi yozilmaydi
    return { ok: false, msg };
  };
  if (!env.FB_SA) { await release(); return busy; }
  let c, ro;
  try { c = await fb(env, `codes/${await sha('code:' + code)}`); } catch (e) { await release(); return busy; }
  const gid = c && typeof c.g === 'string' ? c.g : '';
  if (!gid || !/^[A-Za-z0-9_-]{3,40}$/.test(gid)) return fail("❌ Kod noto'g'ri. Laoshi Zhuli'dagi shaxsiy kodingizni tekshirib, qayta yuboring.");
  try { ro = await fb(env, `roster/${gid}/${await sha(gid + ':' + code)}`); } catch (e) { await release(); return busy; }
  if (!ro || typeof ro.s !== 'string') return fail("❌ Kod noto'g'ri. Laoshi Zhuli'dagi shaxsiy kodingizni tekshirib, qayta yuboring.");
  await release();   // kod to'g'ri — urinish hisobdan chiqadi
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
  if (ex.length && ex[0].chat_id && +ex[0].chat_id !== +chat) return askTransfer(env, s, +ex[0].chat_id, chat, from);
  const now = new Date().toISOString();
  const row = { chat_id: chat, link_code: null, linked_at: now, blocked_chat: null, blocked_at: null, last_ok: now };
  if (ex.length) await sbq(env, `student_tg?student_id=eq.${encodeURIComponent(s.id)}`, { method: 'PATCH', body: JSON.stringify(row) });
  else await sbq(env, 'student_tg', { method: 'POST', body: JSON.stringify({ student_id: s.id, ...row }) });
  await cdel(`role-${chat}`);
  await logEv(env, { chat_id: chat, username: from.username || null, student_id: s.id, kind: 'link' });
  return { ok: true, name: s.name };
}

// Jurnal (dict_events) — saytdagi "Lug'at foydalanuvchilari" bo'limi uchun
async function logEv(env, ev) {
  if (!env.HSKX_SERVICE_KEY) return;
  try { await sbq(env, 'dict_events', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(ev) }); }
  catch (e) { console.log(`jurnal: ${e.message}`); }
}
async function markUse(env, from) {
  if (await cget(`use-${from.id}`)) return;
  await cput(`use-${from.id}`, 1, 3600);
  await logEv(env, { chat_id: from.id, username: from.username || null, kind: 'use' });
}
const nm = (x) => esc(String(x || '').trim() || '—');


// ---------- /about — bot nimalar qila oladi (rolga qarab "siz" belgisi) ----------
function aboutText(r, isAdmin, bot, CH) {
  const me = (x) => (x ? ' 👈 <i>siz</i>' : '');
  return `🐶 <b>@${esc(bot)} — HSK Xotira va Xitoycha lug'at boti</b>

👩‍🏫 <b>O'qituvchi uchun</b>${me(r === 'teacher' && !isAdmin)}
• 🔔 O'quvchi uyga vazifani to'liq bajarganda xabar
• 🎤 Talaffuz chempionatiga yuborilgan ovozlar
• 📋 Har kuni kechqurun: 3 kundan beri mashq qilmaganlar ro'yxati
• 📚 Darsdan keyin dars xulosasini shu botda tasdiqlash — so'ng guruh chatiga boradi
• 👥 Guruh chatini ulash: guruhda <code>/ulash KOD</code>, uzish: <code>/uzish</code>
• 📋 /davomat — bugungi dars davomati tugmalar bilan (botda yoki guruh chatida), Laoshi Zhuli'ga yoziladi
• 📝 /reja — HSK dars rejasi: takrorlash, yangi so'zlar, dialog, mashqlar (javoblari yashirin), uyga vazifa
• 📊 /hisobot — guruhlaringizga kim yangi keldi, kim ketdi, yangilar nechta darsga keldi, kim ketib qolyapti (har dushanba o'zi ham keladi)
• 🔌 /sessiyalar — guruhlaringizdagi o'quvchilardan kim botga ulangan, keraksizini uzish
• 📖 Lug'at va inline rejim (pastda)
<i>Ulanish: Laoshi Zhuli → yuqoridagi ⋯ menyu → «📲 Telegram bot»</i>

👤 <b>O'quvchi uchun</b>${me(r === 'student')}
• 🔔 Kechqurun eslatma — o'sha kuni mashq qilmagan bo'lsangiz
• 🎁 Ustozdan sovg'a, 🎙 yangi diktant va 📝 uyga vazifa
• 📚 Darsdan keyin: bugun nima o'tildi
• 🏆 Kunlik chellenj natijangiz
• 📖 Lug'at: xitoycha so'z yoki gap yuboring — pinyin, tarjima, HSK darajasi, misol, yozilishi
• 💬 Istalgan chatda: <code>@${esc(bot)} 你好</code> — kartochkani do'stingizga yuboring
• 📣 /kanal — kanalga obuna bo'lganlarga <b>+200 XP</b> (bir marta)
• 📕 /xatolar — testlarda xato qilgan savollaringiz daftari; har shanba 5 tasi quiz bo'lib keladi, to'g'ri javob bergani o'chadi
• 🗂 /mavzu — kanaldagi postlarni mavzu bo'yicha topish (ovqat, oila, sayohat…) yoki <code>/mavzu choy</code>
<i>Ulanish: Laoshi Zhuli'dagi shaxsiy kodingizni shu botga yuboring (katta-kichik harf farqsiz). Kodingiz bilan boshqa akkaunt kirmoqchi bo'lsa, sizdan tasdiq so'raladi.</i>

📝 <b>Ariza qoldirganlar uchun</b>
• Ariza: ${LZ}ariza/ — keyin botga «/start ariza_123» (123 o‘rniga ariza raqamingiz) yozib, telefon raqamingizni ulashing: qaror, birinchi dars sanasi va guruh havolasi shu yerga keladi

👨‍👩‍👧 <b>Ota-ona uchun</b>
• 📊 Har yakshanba kechqurun farzandingizning haftalik hisoboti
<i>Ulanish: hisobot sahifasidagi «Telegramda ulash» tugmasi</i>

🛡 <b>Admin uchun</b>${me(isAdmin)}
• 🔌 /sessiyalar — barcha guruhlar, istalgan o'quvchini uzish
• 🎟 /sinov — kurs o'quvchisi bo'lmaganga sinov kirishi (lug'at + Laoshi Zhuli + HSK Xotira), muddatni o'zingiz tanlaysiz; /sinovlar — uzaytirish yoki muddatidan oldin yopish; tugaganda sizdan so'raladi. Laoshilarga ruxsatni admin beradi
• 📣 /elon — e'lon: hamma, darajalar (HSK 1/2/3/4+) yoki aniq guruhlarga, guruh chatlariga ham; yuborishdan oldin ko'rib chiqish
• ⏱ /soatlar — har bir ustoz oyda nechta dars o'tgani (o'rinbosarlik ham), Excel jadvali bilan; har oyning 1-sanasida o'zi keladi
• 📝 /arizalar — yangi arizalar: qo'ng'iroq qilindi / yangi guruh (sana) / mavjud guruhga qo'shish / rad; arizachiga javob, birinchi dars sanasi va 1 kishilik guruh havolasi avtomatik boradi
• 🧪 /testlar — Laoshi Zhuli testlari: bloklangan o'quvchini ochish (bittasini yoki hammasini), vaqt qo'shish, qayta topshirishga ruxsat, yakunlash; test sozlamalari (vaqt limiti, chiqib ketsa nima bo'lishi, ochish/yopish)
• 🗓 «Davom etasizmi?» javoblari kechki hisobotda
• 📢 @xiaogou_hsk kanaliga: kunlik chellenj, 🎧 tinglash mashqi, a'lochilar va e'lonlar
• 💻 Saytda «Lug'at foydalanuvchilari»: kim ulangan, oxirgi faollik, noto'g'ri kodlar, begona urinishlar

⚙️ <b>Buyruqlar</b>
/about — shu ma'lumot
/lugat — lug'atdan foydalanish
/mavzu — postlarni mavzu bo'yicha qidirish
/xatolar — xatolar daftari (o'quvchi)
/kanal — obuna sovg'asi: +200 XP (o'quvchi)
/sessiyalar — mening sessiyalarim (qurilma, IP), keraksizini chiqarish; o'qituvchi uchun o'quvchilar ulanishi ham
/secret_code — maxfiy kodim: ko'rish va yangilash (o'quvchi)
/davomat — davomat (o'qituvchi)
/reja — dars rejasi (o'qituvchi)
/hisobot — yangi/ketgan o'quvchilar (o'qituvchi, admin — hammasi)
/testlar — testlarni boshqarish (admin)
/stop — xabarnomalarni o'chirish va uzilish
/til — interfeys tili: o'zbekcha / xitoycha

📚 Kanal: @${esc(CH)}`;
}

const ASK_CODE = "🔐 Lug'at faqat HSK Xotira o'quvchi va o'qituvchilari uchun.\n\n👤 <b>O'quvchi bo'lsangiz</b> — Laoshi Zhuli'dagi shaxsiy kodingizni shu yerga yuboring (masalan <code>AB12CD</code>, katta-kichik harf farqi yo'q).\n👩‍🏫 <b>O'qituvchi bo'lsangiz</b> — Laoshi Zhuli → ⋯ menyu → «📲 Telegram bot» orqali ulaning.";

// ---------- Inline rejim ----------
async function onInline(env, q) {
  const text = (q.query || '').trim();
  if (!(await role(env, q.from.id))) {
    await tg(env, 'answerInlineQuery', { inline_query_id: q.id, cache_time: 0, is_personal: true, results: [], button: { text: "🔐 Kirish: botga kodingizni yuboring", start_parameter: 'lugat' } });
    return;
  }
  await markUse(env, q.from);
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
  const text = (m.text || '').trim();
  if (/^\/davomat(@\w+)?\b/.test(text)) return attCmd(env, m);   // guruh chatida ham
  if (DG_RE.test(text)) return dgameCmd(env, m);   // 🏹 guruhda ham
  if ((m.chat || {}).type !== 'private') return;
  if (/^\/taklif_top\b/.test(text)) return taklifTopCmd(env, m);
  if (/^\/taklif(@\w+)?\b/.test(text) || /^\/start(@\w+)?\s+taklif\b/.test(text)) return taklifCmd(env, m);
  if (/^\/kanal(@\w+)?$/.test(text) || /^\/start(@\w+)?\s+kanal$/.test(text)) return kanalCheck(env, m.chat.id, m.from || {});
  if (/^\/xatolar\b/.test(text)) return mistakesCmd(env, m);
  const hm = text.match(/^\/hisobot(?:@\w+)?\s*(\d*)/);
  if (hm) return reportCmd(env, m, hm[1]);
  const rj = text.match(/^\/reja(?:@\w+)?\s*(.*)$/);
  if (rj) return rejaCmd(env, m, rj[1]);
  const reply = (t, kb) => tg(env, 'sendMessage', { chat_id: m.chat.id, text: t, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...(kb ? { reply_markup: kb } : {}) });
  if (m.contact) return appContact(env, m);
  if (/^\/start(@\w+)?\s+ariza/.test(text)) return appStart(env, m);
  if (/^\/(til|lang)\b/.test(text)) return langCmd(env, m.chat.id, await langOf(env, m.chat.id));
  if (/^\/chat\b/.test(text)) return chatCmd(env, m);
  if (/^\/arizalar\b/.test(text)) return appsCmd(env, m);
  if (/^\/guruhlar\b/.test(text)) return groupsCmd(env, m);   // 🤖
  if (/^\/elon\b/.test(text)) return elonCmd(env, m);
  if (/^\/bekor\b/.test(text)) { await cdel(elonKey(m.chat.id)); await cdel(trKey(m.chat.id)); return tg(env, 'sendMessage', { chat_id: m.chat.id, text: 'Bekor qilindi.' }); }
  const trm = text.match(/^\/start(?:@\w+)?\s+tr_([a-z0-9]{8,20})$/);
  if (trm) return trialOpen(env, m, trm[1]);
  if (/^\/sinovlar\b/.test(text)) return trialCmd(env, m, true);
  if (/^\/sinov\b/.test(text)) return trialCmd(env, m, false);
  { const ts = await cget(trKey(m.chat.id)); if (ts && !text.startsWith('/')) return trialText(env, m, JSON.parse(ts), text); }
  { const es = await elonGet(env, m.chat.id); if (es && es.stage === 'text' && !text.startsWith('/')) return elonText(env, m, es); }
  const sm = text.match(/^\/soatlar(?:@\w+)?\s*(\S*)/);
  if (sm) return hoursCmd(env, m, sm[1]);
  if (/^\/sessiyalar\b/.test(text)) return sessionsCmd(env, m);
  if (/^\/secret_code\b/.test(text)) return secretCmd(env, m);
  const tm = text.match(/^\/testlar(?:@\w+)?\s*(.*)$/);
  if (tm) return testsCmd(env, m, tm[1].trim());
  if (/^\/(about|start about)\b/.test(text)) {
    const r = env.HSKX_SERVICE_KEY ? await role(env, m.chat.id) : null;
    const t = r === 'teacher' ? await teacherOf(env, m.chat.id) : null;
    return reply(aboutText(r, !!(t && t.role === 'admin'), (await botName(env)) || 'rest_osbot', env.CHANNEL || 'xiaogou_hsk'));
  }
  if (!(await role(env, m.chat.id))) {
    if (CODE_RE.test(text)) {
      const r = await tryCode(env, m.chat.id, text, m.from || {});
      if (!r.ok) return reply(r.msg);
      return reply(`✅ Xush kelibsiz${r.name ? ', <b>' + esc(r.name) + '</b>' : ''}! Lug'at ochildi.\n\n✍️ Xitoycha so'z yuboring — masalan <b>你好</b>.\n💬 Istalgan chatda: <code>@${esc((await botName(env)) || 'rest_osbot')} 你好</code>\n\nTelegram akkauntingiz HSK Xotira'ga ham ulandi — ustoz xabarlari endi shu yerga keladi. O'chirish: /stop`);
    }
    return reply(ASK_CODE);
  }
  if (looksCode(text) && env.HSKX_SERVICE_KEY && !/^HSK/i.test(text)) { const r = await role(env, m.chat.id); if (r === 'student' || r === 'teacher') return reply(await linkedText(env, m.chat.id, r)); }
  if (CJK.test(text)) await markUse(env, m.from || { id: m.chat.id });
  const mz = text.match(/^\/mavzu(?:@\w+)?\s*(.*)$/);
  if (mz) return topicCmd(env, m, mz[1].trim());
  if (!text || /^\/(lugat|start (help|lugat))\b/.test(text) || !CJK.test(text)) {
    return reply(`👋 Salom! Men xitoycha lug'atman.\n\n✍️ Xitoycha so'z yoki gap yuboring — masalan <b>你好</b> yoki <b>我喜欢喝茶</b>.\n\n💬 Istalgan chatda ham ishlayman: <code>@${esc((await botName(env)) || 'rest_osbot')} 你好</code> deb yozing va kartochkani do'stingizga yuboring.\n\n📚 Kanal: @${env.CHANNEL}`);
  }
  const { hz, found } = await lookup(env, text);
  if (!found.length) return reply(await unknownCard(env, hz), buttons(env, hz));
  if (found.length === 1) return reply(card(env, found[0]), buttons(env, found[0].h, found[0].m));
  const py = await pinyinOf(env, hz);
  return reply(`<b>${esc(hz)}</b>\n<i>${esc(py)}</i>\n\n${found.map((e) => `▫️ <b>${esc(e.h)}</b> <i>${esc(e.p)}</i> — ${esc(e.u)}`).join('\n')}\n\nAlohida so'z uchun uni yuboring.`, buttons(env, hz));
}


// ---------- 🎁 Do'stni taklif qil (kanal @xiaogou_hsk) ----------
// Foydalanuvchi shu botda /taklif yozadi → kanal boti (BotPapa, DOGGY_BOT_TOKEN) nomidan shaxsiy taklif havolasi.
// Qo'shilishlarni BotPapa (doggy-bot) kuzatadi va sovg'ani /internal/ref-send orqali shu bot nomidan yuboradi.
// Ma'lumot: data/referrals.enc — AES-GCM, kalit kanal boti tokenidan (repo ochiq, ismlar ko'rinmaydi).
const REF_PATH = 'data/referrals.enc';
const REF_CHANNEL = '@xiaogou_hsk';
const REF_GIFTS = [3, 10, 25];
const refTok = (env) => env.DOGGY_BOT_TOKEN || '';
async function refKey(env) {
  const raw = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${refTok(env)}|referrals-v1`));
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
async function refUid(env, id) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${refTok(env)}|uid|${id}`));
  return [...new Uint8Array(d)].slice(0, 6).map((b) => b.toString(16).padStart(2, '0')).join('');
}
const refB64e = (str) => { const by = new TextEncoder().encode(str); let b = ''; for (let i = 0; i < by.length; i += 0x8000) b += String.fromCharCode(...by.subarray(i, i + 0x8000)); return btoa(b); };
const refB64d = (b) => new TextDecoder().decode(Uint8Array.from(atob(String(b).replace(/\n/g, '')), (c) => c.charCodeAt(0)));
const refGh = (env, path, init = {}) => fetch(`https://api.github.com/repos/${GH_REPO}/contents/${path}`, { ...init,
  headers: { Authorization: `Bearer ${env.GH_TOKEN}`, Accept: 'application/vnd.github+json', 'User-Agent': 'rest-osbot', ...(init.headers || {}) } });
async function refRead(env) {
  const r = await refGh(env, `${REF_PATH}?ref=main`);
  if (r.status === 404) return { data: { refs: {}, joins: {}, announced: {} }, sha: null };
  if (!r.ok) throw new Error(`GitHub ${REF_PATH}: ${r.status}`);
  const j = await r.json();
  const buf = Uint8Array.from(atob(refB64d(j.content).trim()), (c) => c.charCodeAt(0));
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf.slice(0, 12) }, await refKey(env), buf.slice(12));
  return { data: JSON.parse(new TextDecoder().decode(plain)), sha: j.sha };
}
async function refUpdate(env, fn, message) {
  for (let i = 0; i < 4; i++) {
    const { data, sha } = await refRead(env);
    data.refs = data.refs || {}; data.joins = data.joins || {}; data.announced = data.announced || {};
    if (fn(data) === false) return data;
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const enc = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await refKey(env), new TextEncoder().encode(JSON.stringify(data))));
    const all = new Uint8Array(12 + enc.length); all.set(iv); all.set(enc, 12);
    let bin = ''; for (let k = 0; k < all.length; k += 0x8000) bin += String.fromCharCode(...all.subarray(k, k + 0x8000));
    const r = await refGh(env, REF_PATH, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: `${message} [skip ci]`, content: refB64e(btoa(bin) + '\n'), branch: 'main', ...(sha ? { sha } : {}) }) });
    if (r.ok) return data;
    if (r.status !== 409 && r.status !== 422) throw new Error(`GitHub yozish: ${r.status}`);
    await new Promise((ok) => setTimeout(ok, 400 * (i + 1)));
  }
  throw new Error('referrals yozilmadi');
}
const refMonth = () => new Date(Date.now() + 5 * 3600e3).toISOString().slice(0, 7);
const refName = (u) => [u.first_name, u.last_name].filter(Boolean).join(' ').trim() || (u.username ? `@${u.username}` : "Do'st");
async function refConfig(env) {
  try { const r = await fetch(`https://raw.githubusercontent.com/${GH_REPO}/main/data/config.json`, { cf: { cacheTtl: 120 } }); return r.ok ? await r.json() : {}; } catch { return {}; }
}

async function taklifCmd(env, m) {
  const u = m.from || {};
  const say = (t, kb) => tg(env, 'sendMessage', { chat_id: m.chat.id, text: t, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...(kb ? { reply_markup: kb } : {}) });
  if (!refTok(env) || !env.GH_TOKEN) return say("🎁 Taklif tanlovi hozircha sozlanmagan.");
  if (((await refConfig(env)).referral || {}).enabled === false) return say("🎁 Taklif tanlovi hozircha to'xtatilgan.");
  const h = await refUid(env, u.id);
  let d = await refUpdate(env, (x) => { const r = x.refs[h]; if (!r || !r.link || r.name === refName(u)) return false; r.name = refName(u); return true; }, 'Bot: taklif');
  let ref = d.refs[h];
  if (!ref || !ref.link) {
    const r = await fetch(`https://api.telegram.org/bot${refTok(env)}/createChatInviteLink`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: REF_CHANNEL, name: `ref:${h}` }) }).then((x) => x.json()).catch(() => ({}));
    if (!r.ok) { console.log(`ref link: ${r.description}`); return say("😔 Hozir havola yaratib bo'lmadi. Birozdan keyin qayta urinib ko'ring."); }
    d = await refUpdate(env, (x) => { x.refs[h] = { ...(x.refs[h] || {}), id: u.id, name: refName(u), link: r.result.invite_link, n: (x.refs[h] || {}).n || 0, months: (x.refs[h] || {}).months || {}, gifts: (x.refs[h] || {}).gifts || [] }; }, 'Bot: yangi taklif havolasi');
    ref = d.refs[h];
  }
  const mk = refMonth(); const n = ref.n || 0;
  const next = REF_GIFTS.find((k) => n < k);
  const names = { 3: "🥉 Bronza Doggy do'sti", 10: "🥈 Kumush Doggy do'sti", 25: "🥇 Oltin Doggy do'sti" };
  const L = ["🎁 <b>Do'stingizni Daily Chinese with Doggy kanaliga taklif qiling!</b>", '', '👇 Sizning shaxsiy havolangiz (bosib nusxalang):', `<code>${esc(String(ref.link).replace(/^https:\/\/t\.me\/\+/, 'https://t.me/joinchat/'))}</code>`, '',
    `📊 Siz taklif qilganlar: <b>${n}</b> ta (shu oy: ${(ref.months || {})[mk] || 0})`];
  if (next) L.push(`🐶 Yana <b>${next - n}</b> ta do'st — va sizga «${names[next]}» sovg'asi!`);
  L.push('', "🏆 Har oy eng ko'p do'st taklif qilgan 3 kishining ismi kanalda e'lon qilinadi.", "ℹ️ Do'stingiz kanalda qolsa hisoblanadi (30 kun ichida chiqib ketsa — ayriladi).");
  // «+» ulashish havolasida bo'sh joyga aylanib qoladi — teng kuchli joinchat ko'rinishi ishlatiladi
  const joinLink = String(ref.link).replace(/^https:\/\/t\.me\/\+/, 'https://t.me/joinchat/');
  const share = `https://t.me/share/url?url=${encodeURIComponent(joinLink)}&text=${encodeURIComponent("🐶 Xitoy tilini har kuni birga o'rganamiz — Daily Chinese with Doggy kanaliga qo'shiling!")}`;
  return say(L.join('\n'), { inline_keyboard: [[{ text: "📤 Do'stlarga yuborish", url: share }]] });
}

async function taklifTopCmd(env, m) {
  if (!(await isAdminChat(env, m.from.id))) return;
  const { data } = await refRead(env);
  const mk = refMonth();
  const top = Object.values(data.refs || {}).map((r) => ({ name: r.name, c: (r.months || {})[mk] || 0, t: r.n || 0 })).filter((r) => r.c > 0).sort((a, b) => b.c - a.c || b.t - a.t).slice(0, 30);
  const all = Object.values(data.refs || {});
  return tg(env, 'sendMessage', { chat_id: m.chat.id, parse_mode: 'HTML', text: [`🎁 <b>Taklif tanlovi — shu oy (${mk})</b>`, `Havola olganlar: ${all.length} · jami taklif: ${all.reduce((a, r) => a + (r.n || 0), 0)}`, '',
    ...(top.length ? top.map((r, i) => `${i + 1}. ${esc(r.name)} — ${r.c} ta (jami ${r.t})`) : ["Shu oy hali taklif yo'q."])].join('\n') });
}

// ---------- 📣 Kanalga obuna uchun XP (bir martalik) ----------
// /kanal yoki /start kanal (HSK Xotira'dagi kartadan). A'zolikni kanal boti (DOGGY_BOT_TOKEN, kanal admini) tekshiradi,
// mukofotni server beradi: Supabase _channel_reward (o'quvchi va Telegram hisobi uchun faqat bir marta).
const KANAL_IN = new Set(['member', 'administrator', 'creator']);
async function kanalMember(env, uid) {
  try {
    const j = await fetch(`https://api.telegram.org/bot${refTok(env)}/getChatMember`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: REF_CHANNEL, user_id: uid }) }).then((x) => x.json());
    if (!j.ok) return /not found|invalid|PARTICIPANT/i.test(String(j.description || '')) ? false : null;
    const c = j.result || {};
    return KANAL_IN.has(c.status) || (c.status === 'restricted' && c.is_member === true);
  } catch { return null; }   // null — tekshirib bo'lmadi (Telegram javob bermadi)
}
async function kanalCheck(env, chat, from, cq = null) {
  const say = (t, kb) => tg(env, 'sendMessage', { chat_id: chat, text: t, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...(kb ? { reply_markup: { inline_keyboard: kb } } : {}) });
  const ans = (t) => (cq ? tg(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: t, show_alert: true }) : say(t));
  if (!refTok(env) || !env.HSKX_SERVICE_KEY) return ans("Bu bo'lim hozircha sozlanmagan.");
  const open = [{ text: '📣 Kanalni ochish', url: `https://t.me/${REF_CHANNEL.slice(1)}` }]; const chk = [{ text: '✅ Obuna bo\'ldim — tekshirish', callback_data: 'rs:kn' }];
  let st = null;
  try { st = (await sbq(env, `student_tg?chat_id=eq.${chat}&select=student_id&limit=1`) || [])[0]; } catch { return ans("⚠️ Server band. Birozdan keyin qayta urinib ko'ring."); }
  if (!st) {
    const teacher = await teacherOf(env, chat).catch(() => null);
    return teacher ? ans("🎁 Bu sovg'a o'quvchilar uchun. O'quvchilaringizga ayting: kanalga obuna — +200 XP!")
      : (cq ? tg(env, 'answerCallbackQuery', { callback_query_id: cq.id }) : null, say("Avval botni hisobingizga ulang: Laoshi Zhuli'dagi <b>shaxsiy kodingizni</b> shu yerga yuboring yoki HSK Xotira → Profil → «Telegram bot» → «Ulash» ni bosing. Keyin yana /kanal yozing.",
        [[{ text: '🎮 HSK Xotira', url: `${LZ}hsk-xotira/#profile` }]]));
  }
  const mem = await kanalMember(env, from.id || chat);
  if (mem === null) return ans("⚠️ Telegram hozir javob bermadi. Birozdan keyin qayta bosing.");
  if (!mem) {
    if (cq) return ans('Hali obuna bo\'lmagansiz. «Kanalni ochish» → «Obuna bo\'lish» (Подписаться) ni bosing, keyin qayta tekshiring.');
    return say(`📣 <b>Daily Chinese with Doggy</b> kanaliga obuna bo'ling — sizga <b>+200 XP</b> va «Kanal do'sti» nishoni!\n\n1️⃣ Kanalni oching va obuna bo'ling\n2️⃣ Shu yerga qaytib, «Tekshirish» ni bosing`, [open, chk]);
  }
  let r;
  try { r = await sbq(env, 'rpc/_channel_reward', { method: 'POST', body: JSON.stringify({ p_chat: chat }) }); } catch (e) { console.log(`kanal: ${String(e.message).slice(0, 60)}`); return ans("⚠️ Server band. Birozdan keyin qayta urinib ko'ring."); }
  const s = (r || {}).st;
  if (s === 'granted') {
    if (cq) { await tg(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: '🎉 +200 XP!' });
      await tg(env, 'editMessageReplyMarkup', { chat_id: chat, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [open] } }); }
    return say(`🎉 Rahmat${r.name ? `, <b>${esc(String(r.name).split(' ')[0])}</b>` : ''}! Sizga <b>+200 XP</b> va «📣 Kanal do'sti» nishoni yuborildi.\n\nHSK Xotira'ni oching — sovg'a qutisi sizni kutyapti 🎁`, [[{ text: "🎁 Sovg'ani ochish", url: `${LZ}hsk-xotira/#gifts` }]]);
  }
  return ans(s === 'already' ? "✅ Siz bu sovg'ani olgansiz. Obuna bo'lganingiz uchun rahmat!" : s === 'chat_used' ? "Bu Telegram hisobi bilan sovg'a avval olingan." : s === 'frozen' ? "Hisobingiz hozir muzlatilgan — ustozingizga murojaat qiling." : "Bot hisobingizga ulanmagan. Shaxsiy kodingizni yuboring.");
}

/** doggy-bot (service binding) → shu bot nomidan foydalanuvchiga sovg'a/xabar yuborish */
async function refInternal(env, req) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`ref-internal|${refTok(env)}`));
  const key = [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 40);
  if (!refTok(env) || req.headers.get('X-Ref-Key') !== key) return new Response('forbidden', { status: 403 });
  const b = await req.json().catch(() => ({}));
  if (!b.chat_id) return new Response('bad', { status: 400 });
  const j = b.photo ? await tg(env, 'sendPhoto', { chat_id: b.chat_id, photo: b.photo, caption: b.text, parse_mode: 'HTML' })
    : await tg(env, 'sendMessage', { chat_id: b.chat_id, text: b.text, parse_mode: 'HTML' });
  return new Response(JSON.stringify({ ok: !!j.ok }), { headers: { 'Content-Type': 'application/json' } });
}


// ---------- 🔐 Laoshi Zhuli: yangi qurilmadan kirishni tasdiqlash ----------
// Sayt (shared/app.js) kirgandan keyin POST /auth/device qiladi. Qurilma tanish bo'lsa — darhol ruxsat.
// Notanish bo'lsa — egasiga (Telegram ulanmagan bo'lsa — adminlarga) «Siz kiryapsizmi? ✅/❌», sayt kutib turadi.
// ❌ yoki 15 daqiqa javob bo'lmasa — hamma sessiyalar yopiladi (staffCutoff) va admin ogohlantiriladi.
// Kuzatuvchi (har daqiqa): Firebase Auth'dagi kirish vaqtini tekshiradi — saytdan o'tmagan (to'g'ridan-to'g'ri API) kirish ham ushlanadi.
// Rejim: Firebase secCfg/deviceCheck = 'enforce' (standart) | 'notify' (faqat xabar) | 'off'.
const SEC_ORIGINS = ['https://darsliklar.github.io', 'https://umidjon-userbot.github.io'];
const secCors = (req) => { const o = req.headers.get('Origin') || ''; return { 'Access-Control-Allow-Origin': SEC_ORIGINS.includes(o) ? o : SEC_ORIGINS[0], 'Access-Control-Allow-Headers': 'authorization, content-type', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Vary': 'Origin' }; };
const secJson = (req, o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { 'Content-Type': 'application/json', ...secCors(req) } });
let SEC_JWK = null;
async function fbVerify(idToken) {
  const [h, b, sg] = String(idToken || '').split('.');
  if (!h || !b || !sg) throw new Error('token');
  const dec = (x) => JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(x.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((x.length + 3) % 4)), (c) => c.charCodeAt(0))));
  const head = dec(h), pl = dec(b);
  if (!SEC_JWK || SEC_JWK.exp < Date.now()) {
    const r = await fetch('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com');
    SEC_JWK = { keys: (await r.json()).keys || [], exp: Date.now() + 3600e3 };
  }
  const jwk = SEC_JWK.keys.find((k) => k.kid === head.kid);
  if (!jwk || head.alg !== 'RS256') throw new Error('kid');
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const sig = Uint8Array.from(atob(sg.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((sg.length + 3) % 4)), (c) => c.charCodeAt(0));
  if (!(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, sig, new TextEncoder().encode(`${h}.${b}`)))) throw new Error('sig');
  const now = Date.now() / 1000;
  if (pl.aud !== 'laoshi-zhuli' || pl.iss !== 'https://securetoken.google.com/laoshi-zhuli' || !(pl.exp > now) || !pl.sub) throw new Error('claims');
  return { uid: pl.sub, authTime: Number(pl.auth_time) || 0 };
}
const secMode = async (env) => { try { const v = await fb(env, 'secCfg/deviceCheck'); return ['off', 'notify', 'enforce'].includes(v) ? v : 'enforce'; } catch { return 'enforce'; } };
async function secPeople(env, uid) {   // kimga so'raladi: o'zi (Telegram ulangan bo'lsa), aks holda adminlar
  const t = (await sbq(env, `teachers?fb_uid=eq.${encodeURIComponent(uid)}&select=id&limit=1`) || [])[0];
  const l = t ? ((await sbq(env, `tg_links?teacher_id=eq.${t.id}&chat_id=not.is.null&select=chat_id&limit=1`) || [])[0]) : null;
  return { own: l ? Number(l.chat_id) : null, tid: t ? t.id : null };
}
// Til: laoshi tanish qurilmadan yuborgan Kabinet tili (secLang/<uid>) yoki botdagi aniq tanlovi; noma'lum — o'zbekcha + xitoycha
const SEC_T = {
  title: { uz: "Laoshi Zhuli'ga yangi qurilmadan kirish", ru: 'Вход в Laoshi Zhuli с нового устройства', en: 'New device sign-in to Laoshi Zhuli', zh: 'Laoshi Zhuli 新设备登录', bi: 'Yangi qurilmadan kirish · 新设备登录' },
  ask: { uz: 'Bu sizmisiz?', ru: 'Это вы?', en: 'Is this you?', zh: '是您本人吗？' },
  askAdm: { uz: '{n} yangi qurilmadan kirmoqda (uning Telegrami ulanmagan). Ruxsat berasizmi?', ru: '{n} входит с нового устройства (Telegram не подключён). Разрешить?', en: '{n} is signing in from a new device (their Telegram is not linked). Allow?', zh: '{n} 正在从新设备登录（未绑定 Telegram）。是否允许？' },
  yes: { uz: '✅ Ha, menman', ru: '✅ Да, это я', en: "✅ Yes, it's me", zh: '✅ 是我' },
  no: { uz: '❌ Men emas', ru: '❌ Это не я', en: '❌ Not me', zh: '❌ 不是我' },
  yesA: { uz: '✅ Ruxsat', ru: '✅ Разрешить', en: '✅ Allow', zh: '✅ 允许' },
  noA: { uz: '❌ Rad etish', ru: '❌ Отклонить', en: '❌ Reject', zh: '❌ 拒绝' },
  ok: { uz: '✅ Tasdiqlangan', ru: '✅ Подтверждено', en: '✅ Approved', zh: '✅ 已确认' },
  okT: { uz: '✅ Tasdiqlandi — saytda davom eting', ru: '✅ Подтверждено — можно продолжать', en: '✅ Approved — you can continue', zh: '✅ 已确认——可以继续使用' },
  undo: { uz: '↩️ Bekor qilish — men emas edim', ru: '↩️ Отменить — это был не я', en: "↩️ Undo — it wasn't me", zh: '↩️ 撤销——不是我' },
  sure: { uz: "Ishonchingiz komilmi? Shu qurilmadagi kirish yopiladi", ru: 'Вы уверены? Вход на этом устройстве будет закрыт', en: 'Are you sure? This device will be signed out', zh: '确定吗？该设备将被退出' },
  sureY: { uz: 'Ha, yopish', ru: 'Да, закрыть', en: 'Yes, sign out', zh: '确定' },
  sureN: { uz: "Yo'q", ru: 'Нет', en: 'No', zh: '取消' },
  undone: { uz: '↩️ Bekor qilindi, qurilmadan chiqarildi', ru: '↩️ Отменено, устройство отключено', en: '↩️ Undone, device signed out', zh: '↩️ 已撤销' },
  rej: { uz: '❌ Rad etildi, sessiyalar yopildi', ru: '❌ Отклонено, все сеансы закрыты', en: '❌ Rejected, all sessions closed', zh: '❌ 已拒绝，已退出所有会话' },
  tout: { uz: '⌛ Javob bo\'lmadi, kirish bekor qilindi', ru: '⌛ Нет ответа, вход отменён', en: '⌛ No answer, sign-in cancelled', zh: '⌛ 未回复，登录已取消' },
  exp: { uz: "Muddati o'tgan", ru: 'Срок истёк', en: 'Expired', zh: '已过期' },
  stale: { uz: "Bu so'rov eskirgan yoki sizga tegishli emas", ru: 'Запрос устарел или не ваш', en: 'This request is outdated or not yours', zh: '该请求已过期或不属于您' },
  done: { uz: 'Allaqachon hal qilingan', ru: 'Уже решено', en: 'Already handled', zh: '已处理' },
  kill: { uz: "🚨 <b>Xavfsizlik:</b> {n} hisobidagi barcha sessiyalar yopildi.\nSabab: {w}{d}\n\nAgar bu siz bo'lmasangiz — parolni darhol almashtiring.", ru: '🚨 <b>Безопасность:</b> все сеансы аккаунта {n} закрыты.\nПричина: {w}{d}\n\nЕсли это были не вы — сразу смените пароль.', en: '🚨 <b>Security:</b> all sessions of {n} were closed.\nReason: {w}{d}\n\nIf this was not you, change the password now.', zh: '🚨 <b>安全提醒：</b>{n} 账户的所有会话已退出。\n原因：{w}{d}\n\n如果不是您本人操作，请立即修改密码。' },
  dev: { uz: 'Qurilma', ru: 'Устройство', en: 'Device', zh: '设备' },
  wRej: { uz: 'yangi qurilmadan kirish rad etildi', ru: 'вход с нового устройства отклонён', en: 'new device sign-in rejected', zh: '新设备登录被拒绝' },
  wTout: { uz: '15 daqiqa ichida tasdiqlanmadi', ru: 'не подтверждено за 15 минут', en: 'not approved within 15 minutes', zh: '15分钟内未确认' },
  wUndo: { uz: 'tasdiq bekor qilindi (men emas edim)', ru: 'подтверждение отменено («это был не я»)', en: "approval undone (it wasn't me)", zh: '已撤销确认（不是本人）' },
};
const SEC_LANGS = ['uz', 'ru', 'en', 'zh'];
// lang: uz|ru|en|zh yoki null → «o'zbekcha · xitoycha»; sep — ikki til orasidagi ajratgich
const st = (k, lang, v = {}, sep = ' · ') => {
  const e = SEC_T[k], f = (x) => String(x).replace(/\{(\w)\}/g, (_, q) => v[q] ?? '');
  if (SEC_LANGS.includes(lang)) return f(e[lang] || e.uz);
  if (e.bi) return f(e.bi);
  const u = f(e.uz), z = f(e.zh), m = /^(\p{Extended_Pictographic}\uFE0F?|⌛)\s*/u.exec(u);
  return u + sep + (m && z.startsWith(m[1]) ? z.slice(m[0].length).trim() || z : z);   // «✅ Ha, menman · 是我»
};
const SEC_UNDO_MS = 24 * 3600e3;
async function secLangOf(env, uid, chat) {
  const l = await fb(env, `secLang/${uid}`).catch(() => null);
  if (SEC_LANGS.includes(l)) return l;
  if (chat && env.HSKX_SERVICE_KEY) {   // botda aniq tanlangan til (dict_events kind=lang)
    const r = (await sbq(env, `dict_events?kind=eq.lang&chat_id=eq.${chat}&select=info&order=id.desc&limit=1`).catch(() => []) || [])[0];
    if (r && SEC_LANGS.includes(r.info)) return r.info;
  }
  return null;
}
async function secKill(env, uid, whyKey, label) {
  await fb(env, '', 'PATCH', { [`staffCutoff/${uid}`]: { '.sv': 'timestamp' }, [`staffOnline/${uid}`]: null, [`secOk/${uid}`]: null });
  const p = await secPeople(env, uid).catch(() => ({}));
  try { if (p.tid) await sbq(env, `teacher_sessions?teacher_id=eq.${p.tid}`, { method: 'DELETE' }); } catch (e) { console.log(`sec sessions: ${e.message}`); }
  const prof = await fb(env, `teachers/${uid}`).catch(() => null) || {};
  try { await fb(env, 'logs', 'POST', { at: { '.sv': 'timestamp' }, action: 'staff.signout', byUid: uid, note: `🔐 ${SEC_T[whyKey].uz}` }); } catch { /* */ }
  const name = esc(prof.name || uid);
  const msg = (l) => st('kill', l, { n: name, w: SEC_LANGS.includes(l) ? SEC_T[whyKey][l] : `${SEC_T[whyKey].uz} · ${SEC_T[whyKey].zh}`, d: label ? `\n${st('dev', l)}: ${esc(label)}` : '' }, '\n\n');
  const ownLang = p.own ? await secLangOf(env, uid, p.own) : null;
  const sent = new Set();
  if (p.own) { sent.add(Number(p.own)); await tg(env, 'sendMessage', { chat_id: p.own, text: msg(ownLang), parse_mode: 'HTML', __raw: 1 }); }
  for (const c of (await adminChats(env)).map(Number)) if (!sent.has(c)) { sent.add(c); await tg(env, 'sendMessage', { chat_id: c, text: msg(null), parse_mode: 'HTML', __raw: 1 }); }
}
const secKb = (pid, own, lang) => ({ inline_keyboard: [[
  { text: st(own ? 'yes' : 'yesA', lang), callback_data: `rs:zd:${pid}y` }, { text: st(own ? 'no' : 'noA', lang), callback_data: `rs:zd:${pid}n` }]] });
// 🔐 B-2: tasdiqlangan kirish belgisi. Firebase qoidalari va serverlar secCfg/gate === true bo'lganda shuni talab qiladi.
const okMark = (uid, at, dh) => ({ [`secOk/${uid}/${Number(at) || 0}`]: { dh, at: { '.sv': 'timestamp' } } });
// Bitta hisobga soatiga 5 ta yangi tasdiq so'rovi (B-14). ETag bilan: parallel so'rovlar ham limitdan o'tolmaydi.
const SEC_ASK = 5;
async function secAsk(env, uid) {
  const u = `${FB}/secLim/${uid}.json`, h = { Authorization: `Bearer ${await fbToken(env)}`, 'Content-Type': 'application/json' };
  for (let i = 0; i < 6; i++) {
    const r = await fetch(u, { headers: { ...h, 'X-Firebase-ETag': 'true' } });
    if (!r.ok) return { ok: false, wait: 60 };
    const v = await r.json(), now = Date.now(), fresh = !v || now - v.t >= 3600e3, n = fresh ? 1 : v.n + 1, t = fresh ? now : v.t;
    if (n > SEC_ASK + 1) return { ok: false, wait: Math.ceil((t + 3600e3 - now) / 1000) };
    const w = await fetch(u, { method: 'PUT', headers: { ...h, 'if-match': r.headers.get('ETag') || '' }, body: JSON.stringify({ t, n }) });
    if (w.ok) return { ok: n <= SEC_ASK, first: n === SEC_ASK + 1, wait: Math.ceil((t + 3600e3 - now) / 1000) };
    if (w.status !== 412) return { ok: false, wait: 60 };
  }
  return { ok: false, wait: 5 };
}
async function secDevice(env, req, url) {
  if (req.method === 'OPTIONS') return new Response(null, { headers: secCors(req) });
  if (!env.FB_SA) return secJson(req, { ok: true, off: true });
  let who;
  try { who = await fbVerify(req.method === 'GET' ? (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '') : (await req.clone().json().catch(() => ({}))).idToken); }
  catch { return secJson(req, { ok: false, error: 'auth' }, 401); }
  const uid = who.uid;
  if (!/^[\w-]{1,128}$/.test(uid)) return secJson(req, { ok: false }, 400);
  if (req.method === 'GET') {   // kutish holati
    const pid = url.searchParams.get('pid') || '';
    if (!/^[a-z0-9]{8,20}$/.test(pid)) return secJson(req, { ok: false }, 400);
    const pd = await fb(env, `secPending/${uid}/${pid}`).catch(() => null);
    return secJson(req, { ok: !!pd && pd.st === 'ok', st: pd ? pd.st : 'gone' });
  }
  const mode = await secMode(env);
  const prof = await fb(env, `teachers/${uid}`).catch(() => null);
  if (!prof) return secJson(req, { ok: true, mode });   // o'quvchi va boshqalar — tekshirilmaydi
  const body = await req.json().catch(() => ({}));
  const dev = String(body.dev || ''); const label = String(body.label || 'Noma\'lum qurilma').replace(/[<>]/g, '').slice(0, 60);
  if (!/^[a-f0-9]{32}$/.test(dev)) return secJson(req, { ok: false }, 400);
  // localStorage yopiq brauzer '000…' yuboradi — buni hamma biladi, shuning uchun u faqat shu kirish uchun amal qiladi
  const dh = (await sha(/^0+$/.test(dev) ? `dev|${uid}|0|${who.authTime}` : `dev|${uid}|${dev}`)).slice(0, 24);
  const ip = String(req.headers.get('cf-connecting-ip') || '').slice(0, 45);
  await fb(env, `secLogins/${uid}`, 'PATCH', { rep: who.authTime, repAt: { '.sv': 'timestamp' } });
  const kick = await fb(env, `secKick/${uid}/${dh}`).catch(() => null);
  if (kick) {   // /sessiyalar orqali chiqarilgan qurilma: eski kirish — chiqariladi, yangi kirish — yangi qurilma sifatida so'raladi
    if (who.authTime * 1000 <= Number(kick)) return secJson(req, { ok: false, kicked: true });
    await fb(env, `secKick/${uid}/${dh}`, 'DELETE').catch(() => {});
  }
  if (mode === 'off') { await fb(env, '', 'PATCH', okMark(uid, who.authTime, dh)); return secJson(req, { ok: true, mode }); }
  const known = await fb(env, `secDevices/${uid}/${dh}`).catch(() => null);
  if (known) {
    const up = { [`secDevices/${uid}/${dh}/last`]: { '.sv': 'timestamp' }, [`secDevices/${uid}/${dh}/ip`]: ip || null, ...okMark(uid, who.authTime, dh) };
    if (SEC_LANGS.includes(body.lang)) up[`secLang/${uid}`] = body.lang;   // faqat tanish qurilmadan kelgan til saqlanadi
    await fb(env, '', 'PATCH', up);
    return secJson(req, { ok: true });
  }
  if (body.check) return secJson(req, { ok: false, unknown: true });   // davriy tekshiruv yangi so'rov yubormaydi
  // shu kirish uchun allaqachon so'ralganmi
  const pend = await fb(env, `secPending/${uid}`).catch(() => null) || {};
  const same = Object.entries(pend).find(([, x]) => x && x.dh === dh && x.st === 'wait' && Date.now() - x.at < 15 * 60e3);
  if (same) return secJson(req, { ok: false, pending: same[0], mode });
  const ppl = await secPeople(env, uid);
  // 📲 Botga ulanmagan laoshi: adminga so'rov yuborilmaydi, kiradi va botga ulanish taklif qilinadi. Administrator uchun bu istisno yo'q.
  if (!ppl.own && prof.role !== 'admin') { await fb(env, '', 'PATCH', okMark(uid, who.authTime, dh)); return secJson(req, { ok: true, unlinked: true }); }
  const lim = await secAsk(env, uid);
  if (!lim.ok) {
    if (lim.first) for (const c of ppl.own ? [ppl.own] : await adminChats(env)) await tg(env, 'sendMessage', { chat_id: c, parse_mode: 'HTML', text: `🚨 <b>${esc(prof.name || uid)}</b>: 1 soatda ${SEC_ASK} martadan ko'p yangi qurilmadan kirishga urinildi. Yangi so'rovlar to'xtatildi. Bu siz bo'lmasangiz, parolni almashtiring.` });
    return secJson(req, { ok: false, limited: true, wait: lim.wait }, 429);
  }
  const pid = [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const to = ppl.own ? [ppl.own] : (await adminChats(env)).map(Number);
  const cf = req.cf || {};
  const where = [cf.city, cf.country].filter(Boolean).join(', ').slice(0, 60);
  await fb(env, '', 'PATCH', { [`secPending/${uid}/${pid}`]: { dh, label, at: Date.now(), st: 'wait', to, where, ip: ip || null, auth: who.authTime, own: !!ppl.own }, [`secPid/${pid}`]: uid });
  if (!to.length) {   // so'raydigan odam yo'q — qulflab qo'ymaymiz
    await fb(env, '', 'PATCH', { [`secPending/${uid}/${pid}/st`]: 'ok', [`secDevices/${uid}/${dh}`]: { label, ip: ip || null, first: { '.sv': 'timestamp' }, by: 'auto' }, ...okMark(uid, who.authTime, dh) });
    return secJson(req, { ok: true, note: 'no-telegram' });
  }
  const own = !!ppl.own, lang = own ? await secLangOf(env, uid, ppl.own) : null;
  const info = `📱 ${esc(label)}${where ? `\n📍 ${esc(where)}` : ''}${ip ? `\n🌐 ${esc(ip)}` : ''}\n🕐 ${new Date(Date.now() + 5 * 3600e3).toISOString().slice(11, 16)}`;
  const text = own ? `🔐 <b>${st('title', lang)}</b>\n\n${info}\n\n<b>${st('ask', lang)}</b>`
    : `🔐 <b>${st('title', null)}</b>\n\n${st('askAdm', null, { n: `<b>${esc(prof.name || uid)}</b>` }, '\n')}\n\n${info}`;
  const msgs = {};
  for (const c of to) {
    const r = await tg(env, 'sendMessage', { chat_id: c, text, parse_mode: 'HTML', reply_markup: secKb(pid, own, lang), __raw: 1 });
    if (r && r.ok && r.result) msgs[c] = r.result.message_id;
  }
  await fb(env, `secPending/${uid}/${pid}`, 'PATCH', { msgs, lang: lang || '' });
  if (mode === 'notify') await fb(env, '', 'PATCH', okMark(uid, who.authTime, dh));
  return secJson(req, { ok: mode === 'notify', pending: pid, mode });
}
// Admin: xodimlar qurilmalari va oxirgi IP (Kabinet → Xodimlar → Sessiyalar). Faqat admin ID tokeni bilan.
async function secIps(env, req) {
  if (req.method === 'OPTIONS') return new Response(null, { headers: secCors(req) });
  let who;
  try { who = await fbVerify((req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '')); } catch { return secJson(req, { ok: false, error: 'auth' }, 401); }
  const me = await fb(env, `teachers/${who.uid}`).catch(() => null);
  if (!me || me.role !== 'admin' || me.active === false) return secJson(req, { ok: false, error: 'admin' }, 403);
  const all = await fb(env, 'secDevices').catch(() => null) || {};
  const out = {};
  for (const [uid, ds] of Object.entries(all)) out[uid] = Object.values(ds || {}).filter(Boolean)
    .map((d) => ({ label: d.label || '', ip: d.ip || '', last: d.last || d.first || 0, first: d.first || 0 })).sort((a, b) => b.last - a.last).slice(0, 10);
  return secJson(req, { ok: true, devices: out });
}
// callback: rs:dv:<pid><amal>  (y — ha, n — yo'q, u — bekor qilishni so'rash, k — bekor qilishni tasdiqlash, c — bekor qilishdan qaytish)
async function onSecCb(env, cq, a, b) {
  let pid, op, uid;
  if (b !== undefined) { uid = a; pid = String(b).slice(0, -1); op = String(b).slice(-1); }   // eski xabarlar: rs:dv:<uid>:<pid><amal>
  else { pid = String(a || '').slice(0, -1); op = String(a || '').slice(-1); }
  if (!/^[a-z0-9]{8,20}$/.test(pid) || !'ynukc'.includes(op)) return tg(env, 'answerCallbackQuery', { callback_query_id: cq.id });
  if (!uid) uid = await fb(env, `secPid/${pid}`).catch(() => null);
  const pd = uid && /^[\w-]{1,128}$/.test(uid) ? await fb(env, `secPending/${uid}/${pid}`).catch(() => null) : null;
  const lang = pd && SEC_LANGS.includes(pd.lang) ? pd.lang : null;
  const answer = (k, alert = true) => tg(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: st(k, lang), show_alert: alert, __raw: 1 });
  const by = Number(cq.from.id), chat = cq.message ? Number(cq.message.chat.id) : 0, mid = cq.message ? cq.message.message_id : 0;
  // faqat xabar yuborilgan Telegram hisobi va aynan o'sha xabar
  const msgs = (pd && pd.msgs) || {};
  if (!pd || !Object.values(pd.to || {}).map(Number).includes(by) || chat !== by || (Object.keys(msgs).length && Number(msgs[by]) !== Number(mid))) return answer('stale');
  const own = pd.own !== false;
  const L0 = String(cq.message.text || '').split('\n').filter((x) => x.trim());   // sarlavha + qurilma ma'lumoti, oxirgi savol qatorisiz
  const body = L0.length > 2 ? `<b>${esc(L0[0])}</b>\n\n${L0.slice(1, own ? -1 : undefined).map(esc).join('\n')}` : L0.map(esc).join('\n');
  const edit = (head, kb) => tg(env, 'editMessageText', { chat_id: chat, message_id: mid, parse_mode: 'HTML', text: `${body}\n\n<b>${head}</b>`, reply_markup: kb || { inline_keyboard: [] }, __raw: 1 });
  if (op === 'y' || op === 'n') {
    if (pd.st !== 'wait') return answer('done');
    if (op === 'y') {
      await fb(env, '', 'PATCH', { [`secPending/${uid}/${pid}/st`]: 'ok', [`secPending/${uid}/${pid}/okAt`]: Date.now(), [`secDevices/${uid}/${pd.dh}`]: { label: pd.label, ip: pd.ip || null, first: { '.sv': 'timestamp' }, by }, ...okMark(uid, pd.auth, pd.dh) });
      await answer('okT', false);
      return edit(st('ok', lang), { inline_keyboard: [[{ text: st('undo', lang), callback_data: `rs:zd:${pid}u` }]] });
    }
    await fb(env, `secPending/${uid}/${pid}/st`, 'PUT', 'no');   // ❌ ni bekor qilib bo'lmaydi
    await answer('rej', false);
    await edit(st('rej', lang));
    return secKill(env, uid, 'wRej', pd.label);
  }
  // ↩️ bekor qilish (faqat ✅ dan keyin, 24 soat)
  if (pd.st !== 'ok' || !pd.okAt) return answer('done');
  if (Date.now() - pd.okAt > SEC_UNDO_MS) { await answer('exp'); return edit(st('ok', lang)); }
  if (op === 'u') return edit(`${st('ok', lang)}\n\n${st('sure', lang, {}, '\n')}`, { inline_keyboard: [[{ text: st('sureY', lang), callback_data: `rs:zd:${pid}k` }, { text: st('sureN', lang), callback_data: `rs:zd:${pid}c` }]] });
  if (op === 'c') return edit(st('ok', lang), { inline_keyboard: [[{ text: st('undo', lang), callback_data: `rs:zd:${pid}u` }]] });
  await fb(env, '', 'PATCH', { [`secPending/${uid}/${pid}/st`]: 'undone', [`secDevices/${uid}/${pd.dh}`]: null });
  await answer('undone', false);
  await edit(st('undone', lang));
  return secKill(env, uid, 'wUndo', pd.label);
}

// ---------- 🚨 Shubhali ommaviy o'zgarishlar: adminga darhol xabar ----------
// Har 2 daqiqada Firebase holati oldingisi bilan solishtiriladi (faqat qisqa xesh saqlanadi, secSnap/ — mijozlarga yopiq).
// 10 daqiqalik oynada: ≥5 o'quvchi o'chsa, ≥10 kod yangilansa, ≥5 to'lov o'zgarsa/o'chsa — xabar (har tur uchun 30 daqiqada bir marta).
// Supabase audit_log (o'zgartirib bo'lmaydigan jurnal): guruh/xodim o'chirilishi va rol o'zgarishi — har biri darhol.
const SEC_LIM = { sd: [5, "ta o'quvchi o'chirildi"], cc: [10, "ta o'quvchi kodi yangilandi"], pc: [5, "ta to'lov yozuvi o'zgartirildi yoki o'chirildi"] };
const h8 = async (v) => (await sha(JSON.stringify(v ?? null))).slice(0, 8);
async function secWatch(env) {
  const now = Date.now(), d = new Date(now + 5 * 3600e3);
  const m0 = d.toISOString().slice(0, 7), m1 = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
  const [gs, p0, p1, snap] = await Promise.all([fb(env, 'groupStudents'), fb(env, `payments/${m0}`), fb(env, `payments/${m1}`), fb(env, 'secSnap')].map((x) => x.catch(() => undefined)));
  if (gs === undefined || p0 === undefined || p1 === undefined || snap === undefined) return;
  const S = snap || {};
  const cur = { gs: {}, pay: {} }, cnt = { sd: 0, cc: 0, pc: 0 }, where = { sd: new Set(), cc: new Set(), pc: new Set() };
  for (const [gid, st] of Object.entries(gs || {})) for (const [sid, x] of Object.entries(st || {})) if (x && typeof x === 'object') cur.gs[`${gid}|${sid}`] = await h8(x.code || '');
  for (const [m, P] of [[m0, p0], [m1, p1]]) for (const [gid, rows] of Object.entries(P || {})) for (const [sid, v] of Object.entries(rows || {})) cur.pay[`${m}|${gid}|${sid}`] = await h8(v);
  if (S.gs && S.pay) {
    for (const [k, v] of Object.entries(S.gs)) { const g = k.split('|')[0];
      if (!(k in cur.gs)) { cnt.sd++; where.sd.add(g); } else if (cur.gs[k] !== v) { cnt.cc++; where.cc.add(g); } }
    for (const [k, v] of Object.entries(S.pay)) { const [m, g] = k.split('|');
      if (m !== m0 && m !== m1) continue;
      if (!(k in cur.pay) || cur.pay[k] !== v) { cnt.pc++; where.pc.add(g); } }
  }
  const win = Object.values(S.win || {}).filter((w) => w && now - w.at < 10 * 60e3);
  if (cnt.sd || cnt.cc || cnt.pc) win.push({ at: now, ...cnt, g: Object.fromEntries(Object.entries(where).map(([k, v]) => [k, [...v].slice(0, 8)])) });
  const up = { 'secSnap/gs': cur.gs, 'secSnap/pay': cur.pay, 'secSnap/win': win.length ? win : null };
  const lines = [];
  for (const [k, [lim, txt]] of Object.entries(SEC_LIM)) {
    const n = win.reduce((a, w) => a + (w[k] || 0), 0);
    if (n < lim || now - ((S.al || {})[k] || 0) < 30 * 60e3) continue;
    const gids = [...new Set(win.flatMap((w) => Object.values((w.g || {})[k] || {})))];
    lines.push({ k, n, txt, gids }); up[`secSnap/al/${k}`] = now;
  }
  // Supabase audit_log
  const AUD = ['db.group.delete', 'db.teacher.delete', 'db.teacher.role'];
  try {
    const last = Number(S.aid || 0);
    const rows = await sbq(env, `audit_log?select=id,at,teacher_name,action,target&id=gt.${last}&order=id.asc&limit=300`) || [];
    if (rows.length) up['secSnap/aid'] = rows[rows.length - 1].id;
    if (last) for (const r of rows.filter((x) => AUD.includes(x.action)))
      lines.push({ txt: `${r.action === 'db.group.delete' ? "🗑 Guruh o'chirildi" : r.action === 'db.teacher.delete' ? "🗑 Xodim o'chirildi" : '🛡 Xodim roli o\'zgardi'}: <b>${esc(r.target || '')}</b>${r.teacher_name ? ` — ${esc(r.teacher_name)}` : ''}` });
  } catch (e) { console.log(`secWatch audit: ${e.message}`); }
  await fb(env, '', 'PATCH', up);
  if (!lines.length) return;
  const groups = lines.some((l) => l.gids) ? (await fb(env, 'groups').catch(() => null) || {}) : {};
  const gname = (g) => esc((groups[g] || {}).name || g);
  const text = `🚨 <b>Shubhali o'zgarish (so'nggi 10 daqiqa)</b>\n\n` + lines.map((l) => l.n != null ? `• ${l.n} ${l.txt}${l.gids.length ? `\n   ↳ ${l.gids.slice(0, 5).map(gname).join(', ')}` : ''}` : `• ${l.txt}`).join('\n')
    + `\n\nKim qilgani: Hisobotlar → Admin → «📜 Amallar tarixi». Siz qilmagan bo'lsangiz — Kabinet → Xodimlar → «Barcha qurilmalardan chiqarish» va zaxiradan tiklang.`;
  for (const c of await adminChats(env)) await tg(env, 'sendMessage', { chat_id: c, text, parse_mode: 'HTML' });
}

// ---------- 🔐 O'quvchi kodini server tekshiradi: tarmoqda 30, qurilmada (dev kelsa) 10 xato → 15/30/60 daqiqa blok ----------
// Hisob Supabase'da (_auth_try/_auth_done) — HSK Xotira (student-auth) bilan umumiy. Urinish kod tekshirilishidan OLDIN band qilinadi:
// parallel so'rovlar limitdan o'tolmaydi. Himoya javob bermasa kod ham tekshirilmaydi (503). Server xatosi o'quvchi xatosi hisoblanmaydi.
// Javob: {ok, g, s, n, h} yoki {ok:false, left} / 429 {blocked, wait}.
async function codeCheck(env, req) {
  if (req.method === 'OPTIONS') return new Response(null, { headers: secCors(req) });
  if (req.method !== 'POST') return secJson(req, { ok: false }, 405);
  const body = await req.json().catch(() => ({}));
  const code = String(body.code || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const gid0 = body.gid ? String(body.gid) : '';
  if (gid0 && !/^[A-Za-z0-9_-]{3,40}$/.test(gid0)) return secJson(req, { ok: false }, 400);
  const ip = String(req.headers.get('cf-connecting-ip') || '').slice(0, 45);
  const rpc = (fn, args) => sbq(env, `rpc/${fn}`, { method: 'POST', body: JSON.stringify(args) });
  const dev = /^[A-Za-z0-9_-]{6,40}$/.test(String(body.dev || '')) ? String(body.dev) : null;
  const down = () => secJson(req, { ok: false, blocked: true, wait: 60, error: 'server' }, 503);   // sayt «1 daqiqadan keyin» deb ko'rsatadi
  let gate;
  try { gate = await rpc('_auth_try', { p_scope: 'code', p_ip: ip, p_key: dev }); } catch (e) { console.log(`code gate: ${String(e.message).slice(0, 13)}`); }
  if (!gate || (!gate.blocked && !gate.id)) return down();
  if (gate.blocked) return secJson(req, { ok: false, blocked: true, wait: gate.wait }, 429);
  const done = (ok) => rpc('_auth_done', { p_id: gate.id, p_ok: ok }).catch(() => null);   // yozilmasa ham 30 soniyadan keyin xato hisoblanadi
  const bad = async () => {
    const r = await done(false);
    return r && r.blocked ? secJson(req, { ok: false, blocked: true, wait: r.wait }, 429) : secJson(req, { ok: false, left: r && r.left != null ? r.left : null });
  };
  if (code.length < 4 || code.length > 12) return bad();
  let g = gid0, h, r;
  try {
    if (!g) { const c = await fb(env, `codes/${await sha('code:' + code)}`); g = c && typeof c.g === 'string' ? c.g : ''; }
    if (!g || !/^[A-Za-z0-9_-]{3,40}$/.test(g)) return bad();
    h = await sha(g + ':' + code);
    r = await fb(env, `roster/${g}/${h}`);
  } catch (e) { await done(true); console.log(`code fb: ${String(e.message).slice(0, 13)}`); return down(); }
  if (!r || typeof r.s !== 'string') return bad();
  await done(true);
  return secJson(req, { ok: true, g, s: r.s, n: r.n || '', h });
}
async function secTick(env) {
  if (!env.FB_SA) return;
  if (new Date().getUTCMinutes() % 2 === 1) await secWatch(env).catch((e) => console.log(`secWatch: ${e.message}`));
  const mode = await secMode(env);
  if (mode === 'off') return;
  const now = Date.now();
  // 1) Javobsiz qolgan so'rovlar (15 daqiqa)
  const all = await fb(env, 'secPending').catch(() => null) || {};
  for (const [uid, ps] of Object.entries(all)) for (const [pid, pd] of Object.entries(ps || {})) {
    if (!pd) continue;
    if (now - (pd.at || 0) > 3 * 86400e3) { await fb(env, '', 'PATCH', { [`secPending/${uid}/${pid}`]: null, [`secPid/${pid}`]: null }).catch(() => {}); continue; }
    const lg = SEC_LANGS.includes(pd.lang) ? pd.lang : null;
    const strip = async (head) => { for (const [c, m] of Object.entries(pd.msgs || {})) await tg(env, 'editMessageReplyMarkup', { chat_id: Number(c), message_id: m, reply_markup: { inline_keyboard: head ? [[{ text: head, callback_data: 'rs:noop' }]] : [] }, __raw: 1 }); };
    if (pd.st === 'wait' && now - pd.at > 15 * 60e3) {
      await fb(env, `secPending/${uid}/${pid}/st`, 'PUT', 'timeout');
      await strip(st('tout', lg));
      if (mode === 'enforce') await secKill(env, uid, 'wTout', pd.label);
    }
    if (pd.st === 'ok' && pd.okAt && !pd.undoGone && now - pd.okAt > SEC_UNDO_MS) {   // 24 soatdan keyin «↩️ Bekor qilish» olib tashlanadi
      await fb(env, `secPending/${uid}/${pid}/undoGone`, 'PUT', true);
      await strip('');
    }
  }
  // 2) Saytdan o'tmagan kirish (har 2 daqiqada): Firebase Auth lastLoginAt ↔ sayt xabari
  if (new Date().getUTCMinutes() % 2) return;
  const staff = await fb(env, 'teachers', 'GET').catch(() => null) || {};
  const uids = Object.entries(staff).filter(([, t]) => t && t.active !== false).map(([u]) => u).slice(0, 90);
  if (!uids.length) return;
  const r = await fetch('https://identitytoolkit.googleapis.com/v1/projects/laoshi-zhuli/accounts:lookup', { method: 'POST',
    headers: { Authorization: `Bearer ${await fbToken(env)}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ localId: uids }) });
  if (!r.ok) { console.log(`sec lookup: ${r.status}`); return; }
  const users = (await r.json()).users || [];
  const seen = await fb(env, 'secLogins').catch(() => null) || {};
  const up = {};
  for (const u of users) {
    const last = Math.floor(Number(u.lastLoginAt || 0) / 1000), s0 = seen[u.localId] || {};
    if (!last) continue;
    if (!s0.seen) { up[`secLogins/${u.localId}/seen`] = last; continue; }   // birinchi marta — boshlang'ich nuqta
    if (last <= s0.seen) continue;
    // yangi kirish: sayt 3 daqiqa ichida xabar bermasa — shubhali
    if ((s0.rep || 0) >= last - 5) { up[`secLogins/${u.localId}/seen`] = last; continue; }
    if (now / 1000 - last < 180) continue;
    up[`secLogins/${u.localId}/seen`] = last;
    // Faqat ogohlantirish: Mini App va boshqa kirish yo'llari adashib yopilmasin
    for (const c of await adminChats(env)) await tg(env, 'sendMessage', { chat_id: c, parse_mode: 'HTML', text: `⚠️ <b>${esc((staff[u.localId] || {}).name || u.localId)}</b>: sayt sahifasi tekshiruvidan o'tmagan kirish (${new Date((last + 5 * 3600) * 1000).toISOString().slice(11, 16)}). Siz yoki u bo'lmasa — Kabinet → Xodimlar → «Barcha qurilmalardan chiqarish».` });
  }
  if (Object.keys(up).length) await fb(env, '', 'PATCH', up);
}

// ---------- 💬 Suhbatlar (laoshi-zhuli/chat): kelgan xabarlar nusxasi ----------
// Fonda, bitta so'rov (_bot_tap). Xato bersa — bot odatdagidek ishlayveradi. Kodlar, havola kalitlari va telefon raqami yozilmaydi.
export function tapMsg(m) {
  if (!m || !m.chat || !['private', 'group', 'supergroup'].includes(m.chat.type)) return null;
  const pv = m.chat.type === 'private', f = m.from || {}, fn = (x) => [x.first_name, x.last_name].filter(Boolean).join(' ').slice(0, 80);
  if (f.is_bot && !m.sender_chat && !m.new_chat_members) return null;
  const o = { chat: m.chat.id, msg: m.message_id, at: m.date, type: m.chat.type, title: pv ? fn(m.chat) : m.chat.title, user: m.chat.username || null,
    from: m.sender_chat ? null : f.id || null, name: m.sender_chat ? m.sender_chat.title : fn(f), kind: 'text', svc: false, reply: (m.reply_to_message || {}).message_id || null };
  const file = (x, kind, extra) => { o.kind = kind; o.file = { id: x.file_id, size: x.file_size || 0, mime: x.mime_type || null, name: x.file_name || null, dur: x.duration || null, ...extra }; };
  if (m.new_chat_members) { o.kind = 'join'; o.text = m.new_chat_members.filter((x) => !x.is_bot).map(fn).join(', '); return o.text ? o : null; }
  if (m.left_chat_member) { o.kind = 'left'; o.text = fn(m.left_chat_member); return m.left_chat_member.is_bot ? null : o; }
  if (m.photo) file(m.photo[m.photo.length - 1], 'photo', { mime: 'image/jpeg' });
  else if (m.voice) file(m.voice, 'voice'); else if (m.audio) file(m.audio, 'audio'); else if (m.video_note) file(m.video_note, 'video', { mime: 'video/mp4' }); else if (m.video) file(m.video, 'video');
  else if (m.animation) file(m.animation, 'video'); else if (m.document) file(m.document, 'document'); else if (m.sticker) { o.kind = 'sticker'; o.text = m.sticker.emoji || '🙂'; }
  else if (m.contact) { o.kind = 'contact'; o.svc = true; return o; } else if (m.location) o.kind = 'location'; else if (m.poll) { o.kind = 'poll'; o.text = m.poll.question; }
  let t = String(m.text || m.caption || '').trim();
  if (t) o.text = t;
  if (o.kind === 'text') {
    if (!t) return null;
    const c = t.match(/^\/([a-z_]+)(?:@\w+)?(?:\s+([\s\S]*))?$/i);
    if (!c && t.startsWith('/')) { o.svc = true; o.text = /^\/start/i.test(t) ? '/start …' : '/…'; }   // «/startKOD» kabi qo'shib yozilgan kod ham yashirilsin
    else if (c) { if (/^(savol|sababli)$/i.test(c[1]) && c[2]) o.text = c[2]; else { o.svc = true; o.text = '/' + c[1] + (c[2] ? ' …' : ''); } }
    else if (pv && /^[A-Za-z0-9]{4,12}$/.test(t.replace(/[\s-]/g, ''))) {
      const k = t.replace(/[\s-]/g, '');
      if (/\d/.test(k) && /[A-Za-z]/.test(k) || (k === k.toUpperCase() && /[A-Z]/.test(k))) { o.svc = true; o.text = '•••••• (kod)'; } else if (k.length === 6) o.code = true;   // bazada: ulanmagan odam yozgan bo'lsa yashiriladi
    } else if (pv && /^[㐀-鿿]{1,6}$/.test(t) && !/老师|谢谢|你好|再见/.test(t)) o.svc = true;   // lug'at so'rovi
  }
  return o;
}
async function tap(env, u) {
  if (!env.HSKX_SERVICE_KEY || !u || !u.message) return;
  const p = tapMsg(u.message);
  if (p) await sbq(env, 'rpc/_bot_tap', { method: 'POST', body: JSON.stringify({ p }) });
}
// Admin ilovadan javob yozgan bo'lsa (24 soat), oddiy matnga lug'at salomi yoki «kod xato» chiqmasin — xabar suhbatga tushadi, xolos
async function inTalk(env, u) {
  const m = u && u.message, t = m ? String(m.text || '').trim() : '';
  if (!env.HSKX_SERVICE_KEY || !t || t.startsWith('/') || m.chat.type !== 'private' || m.reply_to_message) return false;
  const p = tapMsg(m); if (!p || p.svc) return false;
  try {
    if (await sbq(env, 'rpc/_bot_open', { method: 'POST', body: JSON.stringify({ p_chat: m.chat.id }) }) !== true) return false;
    if (p.code && !(await role(env, m.chat.id))) return false;
    return !(await elonGet(env, m.chat.id)) && !(await cget(trKey(m.chat.id))) && !(await tgWaits(env, m.chat.id));
  } catch (e) { return false; }
}
// ---------- /start: ulangan-ulanmaganini aytadi, /start bilan (yoki qo'shib) yozilgan kodni ham qabul qiladi ----------
const START_ASK = "👋 Salom! Bu — <b>HSK Xotira</b> boti 🐶\n\n<b>O'quvchi bo'lsangiz</b>: Laoshi Zhuli'dagi shaxsiy kodingizni shu yerga yozing. Faqat kodning o'zi yetarli, masalan: <code>AB12CD</code>\n\nKodingizni bilmasangiz, ustozingizdan so'rang.";
const looksCode = (t) => /^[A-Za-z0-9]{6}$/.test(t) && (/\d/.test(t) && /[A-Za-z]/.test(t) || /^[A-Z]{6}$/.test(t));
async function linkedText(env, chat, r) {
  if (r === 'teacher') return "✅ Siz botga laoshi sifatida ulangansiz.\n\n/laoshi — guruhlarim";
  const st = (await sbq(env, `student_tg?chat_id=eq.${chat}&select=student_id&limit=1`) || [])[0], s = st && (await sbq(env, `students?id=eq.${encodeURIComponent(st.student_id)}&select=name&limit=1`) || [])[0];
  return `✅ ${s ? '<b>' + nm(s.name) + '</b>, siz' : 'Siz'} botga allaqachon ulangansiz. Kodni qayta yozish shart emas.\n\n✍️ Xitoycha so'z yozsangiz, ma'nosini ko'rsataman — masalan <b>你好</b>.`;
}
const STARTED = new Map();   // ketma-ket /start: 20 soniyada bitta javob
// true — javob berildi; matn — tg-notify'ga uzatiladigan yangi so'rov; null — odatdagi yo'l
async function startIn(env, u) {
  const m = u && u.message; if (!m || !m.chat || m.chat.type !== 'private' || !env.HSKX_SERVICE_KEY) return null;
  const t = String(m.text || '').trim(), chat = m.chat.id, say = (x, kb) => tg(env, 'sendMessage', { chat_id: chat, text: x, parse_mode: 'HTML', ...(kb ? { reply_markup: kb } : {}) });
  if (/^\/start(@\w+)?(\s+kod)?$/i.test(t)) {
    const now = Date.now(); if (now - (STARTED.get(chat) || 0) < 20e3) return true;
    const r = await role(env, chat); if (r === 'trial') return null;
    STARTED.set(chat, now); if (STARTED.size > 500) STARTED.delete(STARTED.keys().next().value);
    await say(r ? await linkedText(env, chat, r) : START_ASK, r ? dgBtn() : null); return true;
  }
  const c = t.match(/^\/start(?:@\w+\s+|\s*)([A-Za-z0-9]{4,12})$/i);
  if (!c || /^(taklif|kanal|help|lugat|about|ariza|doggy)$/i.test(c[1])) return null;
  const code = c[1].toUpperCase(), q = (fn) => sbq(env, 'rpc/' + fn, { method: 'POST', body: JSON.stringify({ p_chat: chat }) });
  // Laoshi panelidagi bir martalik kod bo'lishi mumkin: tekshirish ham soatiga 6 urinish hisobiga kiradi
  if (await q('_tg_try') !== true) { await say("⏳ Juda ko'p noto'g'ri urinish. 1 soatdan keyin qayta urinib ko'ring."); return true; }
  const l = await sbq(env, `tg_links?link_code=eq.${code}&select=teacher_id&limit=1`) || [];
  if (l.length) { await q('_tg_ok'); m.text = '/start ' + code; return JSON.stringify(u); }
  const r = await role(env, chat);
  if (r && r !== 'trial') { await say(await linkedText(env, chat, r)); return true; }
  await q('_tg_ok');   // tryCode urinishni o'zi hisoblaydi
  await onMessage(env, { ...m, text: code }); return true;
}
// ---------- 🏹 Doggy sarguzashtlari (umidjon-userbot.github.io/DoggyGames) ----------
// O'yin bot ichida Mini App bo'lib ochiladi, odamni Telegram imzosi (initData) tanitadi — kod kerak emas. Baza: laoshi-zhuli tools/dgame.sql.
// HSK Xotira va Kabinetdan ochilsa — bir martalik chipta. Natijani o'yinning o'zi yuboradi: faqat o'yin reytingi, XP va baholarga tegmaydi.
const DGAME = 'https://umidjon-userbot.github.io/DoggyGames/', DG_LINK = 'https://t.me/rest_osbot?start=doggy';
const DG_RE = /^\/(?:oyin|doggy)(?:@rest_osbot)?$|^\/start(?:@rest_osbot)?\s+doggy$/i;
const dgBtn = () => ({ inline_keyboard: [[{ text: "🏹 O'yinni ochish", web_app: { url: DGAME } }]] });
const DG_AT = new Map();   // guruhda ketma-ket /oyin: daqiqada bitta javob
async function dgameCmd(env, m) {
  if (m.chat.type !== 'private') {   // guruhda Mini App tugmasi ishlamaydi, shuning uchun botga havola
    const now = Date.now(); if (!/group$/.test(m.chat.type || '') || now - (DG_AT.get(m.chat.id) || 0) < 60e3) return;
    DG_AT.set(m.chat.id, now); if (DG_AT.size > 300) DG_AT.delete(DG_AT.keys().next().value);
    const topic = m.is_topic_message && m.message_thread_id ? { message_thread_id: m.message_thread_id } : {};
    const g = await tg(env, 'sendGame', { chat_id: m.chat.id, game_short_name: DG_GAME, disable_notification: true, ...topic }); if (g.ok) return g;   // BotFather'da o'yin ochilmagan bo'lsa — oddiy havola
    return tg(env, 'sendMessage', { chat_id: m.chat.id, parse_mode: 'HTML', disable_notification: true, ...topic,
      text: "🏹 <b>Doggy sarguzashtlari · 神犬奇遇记</b>\n\nTugmani bosing, botda «Start» va «O'yinni ochish» ni bosing. Kod kerak emas.\n🏆 O'quvchilarning ballari guruh reytingiga tushadi.", reply_markup: { inline_keyboard: [[{ text: "🏹 O'ynash", url: DG_LINK }]] } });
  }
  return tg(env, 'sendMessage', { chat_id: m.chat.id, parse_mode: 'HTML', reply_markup: dgBtn(),
    text: "🏹 <b>Doggy sarguzashtlari · 神犬奇遇记</b>\n\nXitoy afsonalari bo'yicha 10 ta o'yin, HSK so'zlari bilan. HSK 1 va 2 hammaga ochiq, keyingilarini ball yig'ib ochasiz. Suyakchalarga Doggy uchun libos va aksessuarlar olasiz.\n\nKod kerak emas 👇" });
}
/** Mini App imzosini tekshiradi → foydalanuvchi yoki null */
async function tgInit(env, raw) {
  const q = new URLSearchParams(String(raw || '').slice(0, 4096)), hash = q.get('hash') || ''; q.delete('hash');
  if (!/^[0-9a-f]{64}$/.test(hash)) return null;
  const age = Date.now() / 1000 - Number(q.get('auth_date')); if (!(age > -60 && age < 3600)) return null;
  const te = new TextEncoder(), key = (k) => crypto.subtle.importKey('raw', k, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
  const sec = await crypto.subtle.sign('HMAC', await key(te.encode('WebAppData')), te.encode(env.TELEGRAM_BOT_TOKEN));
  const data = [...q].map(([k, v]) => `${k}=${v}`).sort().join('\n');
  if (!(await crypto.subtle.verify('HMAC', await key(sec), Uint8Array.from(hash.match(/../g), (x) => parseInt(x, 16)), te.encode(data)))) return null;
  try { const u = JSON.parse(q.get('user')); return Number.isSafeInteger(u.id) && u.id > 0 && !u.is_bot ? u : null; } catch { return null; }
}
// 🎮 Guruhda — Telegram O'yini (BotFather /newgame, qisqa nomi DG_GAME). Tugma o'yinni guruhdan to'g'ridan-to'g'ri ochadi, yangi rekordni
// Telegram'ning o'zi bir qator qilib yozadi («… 4500 ball to'pladi») va o'yin xabaridagi jadvalni yangilaydi (setGameScore).
// Manzildagi ?g= — shifrlangan (AES-GCM, kaliti bot tokenidan), 15 daqiqalik: unda kim va qaysi xabar ekani yotadi.
const DG_GAME = 'doggy';
const b64 = (u8) => btoa(String.fromCharCode(...u8)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const dgKey = async (env) => crypto.subtle.importKey('raw', await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${env.TELEGRAM_BOT_TOKEN}|dgame-v1`)), 'AES-GCM', false, ['encrypt', 'decrypt']);
async function dgSeal(env, o, ttl) {
  const iv = crypto.getRandomValues(new Uint8Array(12)), c = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await dgKey(env), new TextEncoder().encode(JSON.stringify({ ...o, e: Date.now() + ttl })));
  return b64(new Uint8Array([...iv, ...new Uint8Array(c)]));
}
async function dgOpen(env, t, kind) {
  try {
    if (!/^[\w-]{40,600}$/.test(String(t || ''))) return null;
    const u = Uint8Array.from(atob(t.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
    const o = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: u.slice(0, 12) }, await dgKey(env), u.slice(12))));
    return o.k === kind && o.e > Date.now() ? o : null;
  } catch { return null; }
}
async function dgPlay(env, cq) {
  const m = cq.message, f = cq.from || {};
  if (cq.game_short_name !== DG_GAME || !f.id) return tg(env, 'answerCallbackQuery', { callback_query_id: cq.id });
  const o = { k: 'in', u: f.id, n: [f.first_name, f.last_name].filter(Boolean).join(' ').slice(0, 40), ...(m && m.chat ? { c: m.chat.id, m: m.message_id } : { i: cq.inline_message_id }) };
  return tg(env, 'answerCallbackQuery', { callback_query_id: cq.id, url: `${DGAME}?g=${await dgSeal(env, o, 900e3)}` });
}
/** Rekord. Kechasi, bot pauzasida yoki «Doggy chempionlari» o'chiq bo'lsa — guruhga hech narsa yozilmaydi */
async function dgScore(env, gs, score) {
  if (!Number.isInteger(score) || score < 1 || score > 40000) return;
  const o = await dgOpen(env, gs, 'sc'); if (!o) return;
  const h = new Date(Date.now() + 5 * 3600e3).getUTCHours(); if (h < 8 || h >= 22) return;
  const rpc = (fn, args) => sbq(env, `rpc/${fn}`, { method: 'POST', body: JSON.stringify(args) });
  if (await rpc('zl_auto_open', {}) !== true || await rpc('_auto_on', { k: 'dgame' }) !== true) return;
  await tg(env, 'setGameScore', { user_id: o.u, score, ...(o.i ? { inline_message_id: o.i } : { chat_id: o.c, message_id: o.m }) });   // rekord oshmagan bo'lsa Telegram rad etadi — shunisi kerak
}
async function dgameApi(env, req, ctx) {
  if (req.method === 'OPTIONS') return new Response(null, { headers: secCors(req) });
  if (req.method !== 'POST') return secJson(req, { ok: false }, 405);
  const raw = await req.text(); if (raw.length > 12000) return secJson(req, { ok: false }, 413);
  let b; try { b = JSON.parse(raw) || {}; } catch { return secJson(req, { ok: false }, 400); }
  const rpc = (fn, args) => sbq(env, `rpc/${fn}`, { method: 'POST', body: JSON.stringify(args) });
  const int = (x) => (Number.isInteger(x) && Math.abs(x) < 1e6 ? x : null), str = (x, n) => (typeof x === 'string' ? x.slice(0, n) : null);
  const tok = () => [...crypto.getRandomValues(new Uint8Array(32))].map((x) => x.toString(16).padStart(2, '0')).join('');
  const init = b.init && typeof b.init === 'object' ? { bones: int(b.init.bones) || 0, owned: Array.isArray(b.init.owned) ? b.init.owned.slice(0, 6).map(String) : [] } : null;
  const t = str(b.tok, 64);
  try {
    if (b.a === 'tg' || b.a === 'game') {
      const g = b.a === 'game' ? await dgOpen(env, b.g, 'in') : null;
      const u = g ? { id: g.u, first_name: g.n } : b.a === 'tg' ? await tgInit(env, b.data) : null; if (!u) return secJson(req, { ok: false, need: 'login' }, 401);
      const k = tok(), name = [u.first_name, u.last_name].filter(Boolean).join(' ').slice(0, 60), go = (mem) => rpc('dgame_tg', { p_chat: u.id, p_name: name, p_member: mem, p_tok: k, p_init: init });
      let r = await go(null);
      if (r && r.need === 'check') { const mem = refTok(env) ? await kanalMember(env, u.id) : null; if (mem === null) return secJson(req, { ok: false, err: 'server' }, 503); r = await go(mem); }
      if (r && r.need === 'sub') r.url = `https://t.me/${REF_CHANNEL.slice(1)}`;
      const gs = g && r && r.ok ? { gs: await dgSeal(env, { k: 'sc', u: g.u, c: g.c, m: g.m, i: g.i }, 12 * 3600e3) } : {};
      return secJson(req, r && r.ok ? { ...r, ...gs, tok: k } : r || { ok: false });
    }
    if (b.a === 'ticket') {
      if (!/^[0-9a-f]{64}$/.test(String(b.k || ''))) return secJson(req, { ok: false, need: 'login' }, 401);
      const k = tok(), r = await rpc('dgame_ticket_use', { p_ticket: b.k, p_tok: k, p_init: init });
      return secJson(req, r && r.ok ? { ...r, tok: k } : r || { ok: false });
    }
    if (!t || !/^[0-9a-f]{64}$/.test(t)) return secJson(req, { ok: false, need: 'login' }, 401);
    const R = { state: ['dgame_state', {}], round: ['dgame_round', { p_level: int(b.level), p_lesson: int(b.lesson), p_game: int(b.game), p_grade: int(b.grade), p_hits: int(b.hits), p_tries: int(b.tries), p_won: b.won === true }],
      buy: ['dgame_buy', { p_item: str(b.item, 20) }], wear: ['dgame_wear', { p_items: Array.isArray(b.items) ? b.items.slice(0, 12).map((x) => String(x).slice(0, 20)) : [] }],
      top: ['dgame_top', { p_days: b.days === 7 ? 7 : 1 }], groups: ['dgame_groups', {}],
      gift: ['dgame_gift', { p_group: str(b.group, 20), p_sid: str(b.sid, 60), p_bones: int(b.bones), p_item: str(b.item, 20), p_msg: str(b.msg, 200) }] }[b.a];
    if (!R || !Object.hasOwn({ state: 1, round: 1, buy: 1, wear: 1, top: 1, groups: 1, gift: 1 }, b.a)) return secJson(req, { ok: false }, 400);
    const res = await rpc(R[0], { p_tok: t, ...R[1] });
    if (b.a === 'round' && res && res.ok && b.gs) { const w = dgScore(env, b.gs, b.score).catch((e) => console.log(`dgScore: ${String(e.message).slice(0, 13)}`)); if (ctx) ctx.waitUntil(w); }
    return secJson(req, res);
  } catch (e) {
    const m = String(e.message);
    if (/bad_session/.test(m)) return secJson(req, { ok: false, need: 'login' }, 401);
    if (/cap_blocked|no_access/.test(m)) return secJson(req, { ok: false, err: 'no_access' }, 403);
    if (/bad_(item|round)/.test(m)) return secJson(req, { ok: false, err: 'bad' }, 400);
    console.log(`dgame ${b.a}: ${m.slice(0, 13)}`); return secJson(req, { ok: false, err: 'server' }, 503);
  }
}
/** 🏆 Guruhga kuniga bitta xabar: birinchi natijada jim yuboriladi, keyin shu xabarning o'zi tahrirlanadi */
async function dgameBoard(env) {
  const rpc = (fn, args) => sbq(env, `rpc/${fn}`, { method: 'POST', body: JSON.stringify(args) });
  for (const x of (await rpc('dgame_board_due', {})) || []) {
    const old = x.day !== new Date(Date.now() + 5 * 3600e3).toISOString().slice(0, 10);
    const text = `🏆 <b>${old ? 'Kechagi' : 'Bugungi'} Doggy chempionlari</b>\n\n` + x.top.map((p, i) => `${['🥇', '🥈', '🥉'][i] || `${i + 1}.`} ${nm(p.n)} — <b>${p.p}</b> ball`).join('\n')
      + (x.n > x.top.length ? `\n… va yana ${x.n - x.top.length} kishi` : '') + (old ? '' : "\n\n<i>Ro'yxat o'zi yangilanib turadi.</i>");
    const p = { chat_id: x.chat, text, parse_mode: 'HTML', reply_markup: { inline_keyboard: [[{ text: "🏹 Men ham o'ynayman", url: DG_LINK }]] } };
    const j = await tg(env, x.msg ? 'editMessageText' : 'sendMessage', x.msg ? { ...p, message_id: x.msg } : { ...p, disable_notification: true });
    // Xabar o'chirilgan bo'lsa ham o'sha kuni qayta yuborilmaydi
    await rpc('dgame_board_sent', { p_code: x.code, p_day: x.day, p_chat: x.chat, p_msg: x.msg || (j && j.ok && j.result && j.result.message_id) || null, p_h: x.h });
  }
}
async function chatCmd(env, m) {
  const t = await teacherOf(env, m.chat.id);
  if (!t || t.role !== 'admin') return tg(env, 'sendMessage', { chat_id: m.chat.id, text: 'Bu buyruq faqat admin uchun.' });
  return tg(env, 'sendMessage', { chat_id: m.chat.id, text: '💬 Botga kelgan xabarlar va guruhlar holati', reply_markup: { inline_keyboard: [[{ text: '💬 Suhbatlarni ochish', web_app: { url: 'https://darsliklar.github.io/laoshi-zhuli/chat/' } }]] } });
}

// ---------- Eski xizmat bilan birga ishlash ----------
// Bot ilgari boshqa joyga (FORWARD_URL) ulangan bo'lsa: lug'atga oid narsalarni o'zimiz,
// qolgan hammasini (buyruqlar, tugmalar, oddiy matn) o'sha joyga o'zgarishsiz uzatamiz.
// Boshqa xizmat (tg-laoshi) javob kutyaptimi: /sababli sababi, /savol matni, ism almashtirish… — holat tg_state jadvalida, 10–15 daqiqa
async function tgWaits(env, chat) {
  if (!env.HSKX_SERVICE_KEY) return false;
  try { return !!((await sbq(env, `tg_state?k=eq.${encodeURIComponent('st:' + chat)}&expires_at=gt.${new Date().toISOString()}&select=k&limit=1`)) || []).length; }
  catch (e) { console.log(`tg_state: ${String(e.message).slice(0, 13)}`); return false; }
}
async function isOurs(env, u) {
  if (!env.FORWARD_URL) return true;
  const old = JSON.parse(env.FORWARD_UPDATES || '[]');
  if (u.inline_query) return true;
  if (u.callback_query && u.callback_query.game_short_name) return true;   // 🎮
  if (u.callback_query) return /^rs:/.test(String(u.callback_query.data || ''));
  if (u.poll_answer) return true;
  if (u.message) {
    const m = u.message, t = (m.text || '').trim();
    if (/^\/davomat(@\w+)?\b/.test(t)) return true;   // guruh chatida ham bizniki
    if (DG_RE.test(t)) return true;   // 🏹 guruhda ham
    if ((m.chat || {}).type === 'private' && /^\/(taklif|taklif_top|kanal)(@\w+)?\b|^\/start(@\w+)?\s+(taklif|kanal)\b/.test(t)) return true;   // 🎁
    // Kutilayotgan javob lug'atga ham, «kod» tekshiruviga ham tushmasin; /bekor ham o'sha xizmatni bekor qilsin (bizda ochiq e'lon/sinov bo'lmasa)
    if ((m.chat || {}).type === 'private' && t && (!t.startsWith('/') || /^\/bekor\b/.test(t))
      && !(await elonGet(env, m.chat.id)) && !(await cget(trKey(m.chat.id))) && await tgWaits(env, m.chat.id)) return false;
    if ((m.chat || {}).type === 'private' && (m.contact || /^\/start(@\w+)?\s+(ariza|tr_)/.test(t) || /^\/(arizalar|guruhlar|elon|bekor|soatlar|sinov|sinovlar|til|lang|chat)\b/.test(t))) return true;
    if ((m.chat || {}).type === 'private' && !t.startsWith('/') && ((await elonGet(env, m.chat.id)) || (await cget(trKey(m.chat.id))))) return true;   // e'lon / sinov matni
    if ((m.chat || {}).type !== 'private') return false;
    if (/^\/(lugat|sessiyalar|secret_code|testlar|mavzu|reja|hisobot|xatolar|about|start (help|lugat|about))\b/.test(t)) return true;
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
    if (!r.ok) { console.log(`uzatish: HTTP ${r.status}`); if (r.status >= 500) await cput('fwd-fail', +(await cget('fwd-fail') || 0) + 1, 1800); }
    // Eski xizmat javobni webhook javobi orqali qaytarsa (method:...), uni Telegram'ga o'tkazamiz
    const body = await r.text();
    const ct = r.headers.get('Content-Type') || '';
    if (r.ok && ct.includes('json') && body.includes('"method"')) return new Response(body, { headers: { 'Content-Type': 'application/json' } });
  } catch (e) { console.log(`uzatish xatosi: ${e.message}`); await cput('fwd-fail', +(await cget('fwd-fail') || 0) + 1, 1800); }
  return new Response('ok');
}


// ---------- Sessiyalar: o'tkazish so'rovi, o'qituvchi /sessiyalar, uzish ----------
async function askTransfer(env, s, oldChat, newChat, from) {
  const who = from.username ? '@' + from.username : (from.first_name || 'nomaʼlum');
  await logEv(env, { chat_id: newChat, username: from.username || null, student_id: s.id, kind: 'foreign', info: `egasi: ${oldChat}` });
  if (await cget(`pend-${s.id}`)) return { ok: false, msg: "⏳ Kod egasiga so'rov allaqachon yuborilgan. U tasdiqlashini kuting (10 daqiqa)." };
  const r = await tg(env, 'sendMessage', { chat_id: oldChat, parse_mode: 'HTML', text:
    `⚠️ <b>Kodingiz bilan boshqa Telegram akkauntdan kirishga urinishdi</b>\n\n👤 ${esc(who)}\n\nBu sizmisiz (masalan, yangi telefon)? Tasdiqlasangiz, lug'at va HSK Xotira xabarlari o'sha akkauntga o'tadi, bu akkauntdan esa uziladi.\n\nSiz bo'lmasangiz — «Men emas» ni bosing va kodingizni hech kimga bermang.`,
    reply_markup: { inline_keyboard: [[{ text: "✅ Bu men, o'tkazish", callback_data: `rs:t:${s.id}:${newChat}` }, { text: '🚫 Men emas', callback_data: `rs:n:${s.id}:${newChat}` }]] } });
  if (!r.ok) return { ok: false, msg: "🔒 Bu kod boshqa Telegram akkauntga ulangan, unga xabar ham yetib bormadi. Ustozingizga murojaat qiling — u ulanishni uzib beradi." };
  await cput(`pend-${s.id}`, newChat, 600);
  return { ok: false, msg: "🔒 Bu kod boshqa Telegram akkauntga ulangan.\n\n📨 Kod egasiga tasdiq so'rovi yuborildi. U «Bu men» ni bossa, lug'at shu yerda ochiladi." };
}

async function unlinkStudent(env, sid, by) {
  const ex = await sbq(env, `student_tg?student_id=eq.${encodeURIComponent(sid)}&select=chat_id`) || [];
  const old = ex.length ? ex[0].chat_id : null;
  if (!old) return { ok: false, msg: 'Bu o\'quvchi allaqachon uzilgan' };
  await sbq(env, `student_tg?student_id=eq.${encodeURIComponent(sid)}`, { method: 'PATCH', body: JSON.stringify({ chat_id: null, blocked_chat: null }) });
  await cdel(`role-${old}`);
  await logEv(env, { chat_id: old, student_id: sid, kind: by === 'admin' ? 'unlink_admin' : 'unlink_teacher' });
  await tg(env, 'sendMessage', { chat_id: old, text: "🔌 Ustozingiz bu Telegram akkauntni HSK Xotira'dan uzdi. Qayta ulanish uchun Laoshi Zhuli'dagi shaxsiy kodingizni shu yerga yuboring." });
  return { ok: true };
}

async function teacherOf(env, chat) {
  const l = await sbq(env, `tg_links?chat_id=eq.${chat}&select=teacher_id&limit=1`) || [];
  if (!l.length) return null;
  const t = await sbq(env, `teachers?id=eq.${l[0].teacher_id}&select=id,name,role&limit=1`) || [];
  return t[0] || null;
}

async function groupView(env, t, code) {
  const g = (await sbq(env, `groups?code=eq.${encodeURIComponent(code)}&select=code,name,teacher_id&limit=1`) || [])[0];
  if (!g || (t.role !== 'admin' && g.teacher_id !== t.id)) return null;
  const st = (await sbq(env, `students?group_code=eq.${encodeURIComponent(code)}&frozen_at=is.null&select=id,name&order=name`) || []);
  const ids = st.map((x) => x.id);
  const tgs = ids.length ? (await sbq(env, `student_tg?student_id=in.(${ids.map(encodeURIComponent).join(',')})&chat_id=not.is.null&select=student_id`) || []) : [];
  const on = new Set(tgs.map((x) => x.student_id));
  const lines = st.map((x) => `${on.has(x.id) ? '✅' : '⚪️'} ${nm(x.name)}`);
  const kb = st.filter((x) => on.has(x.id)).slice(0, 90).map((x) => [{ text: `🔌 Uzish: ${String(x.name || x.id).slice(0, 40)}`, callback_data: `rs:u:${x.id}` }]);
  return { text: `👥 <b>${nm(g.name)}</b> · ulangan: ${on.size} / ${st.length}\n\n${lines.join('\n') || "O'quvchi yo'q"}\n\n✅ Telegram ulangan · ⚪️ ulanmagan`, kb };
}

async function sessions(env, m) {
  const t = await teacherOf(env, m.chat.id);
  if (!t) return tg(env, 'sendMessage', { chat_id: m.chat.id, text: "Bu buyruq faqat HSK Xotira o'qituvchilari uchun." });
  const gs = await liveSb(env, await sbq(env, `groups?teacher_id=eq.${t.id}&select=code,name,zhuli_gid&order=name`) || []);
  if (!gs.length) await tg(env, 'sendMessage', { chat_id: m.chat.id, text: "Sizga biriktirilgan guruh topilmadi." });
  for (const g of gs) await sendGroup(env, t, m.chat.id, g.code);
  if (t.role === 'admin') await sendOtherGroups(env, t, m.chat.id);
}

async function sendGroup(env, t, chat, code) {
  const v = await groupView(env, t, code);
  if (v) await tg(env, 'sendMessage', { chat_id: chat, text: v.text, parse_mode: 'HTML', ...(v.kb.length ? { reply_markup: { inline_keyboard: v.kb } } : {}) });
}

// Admin: boshqa laoshilarning guruhlari — alohida tugmalar bilan (bosilganda ochiladi)
async function sendOtherGroups(env, t, chat) {
  const gs = await liveSb(env, await sbq(env, `groups?teacher_id=neq.${t.id}&select=code,name,teacher_id,zhuli_gid&order=name`) || []);
  if (!gs.length) return;
  const ts = await sbq(env, 'teachers?select=id,name') || [];
  const tn = Object.fromEntries(ts.map((x) => [x.id, x.name]));
  const kb = gs.slice(0, 60).map((g) => [{ text: `👥 ${String(g.name || g.code).slice(0, 28)} · ${String(tn[g.teacher_id] || '—').slice(0, 18)}`, callback_data: `rs:gv:${g.code}`.slice(0, 64) }]);
  await tg(env, 'sendMessage', { chat_id: chat, text: `🛡 <b>Boshqa laoshilarning guruhlari</b> (${gs.length})\n\nKo'rish uchun guruhni tanlang.`, parse_mode: 'HTML', reply_markup: { inline_keyboard: kb } });
}

// ---------- 📱 /sessiyalar (o'z sessiyalari) va 🔑 /secret_code ----------
// O'quvchi: HSK Xotira kirishlari (student_sessions) — IP/qurilma login_ips dan. Laoshi/admin: Laoshi Zhuli qurilmalari (secDevices)
// va HSK Xotira kirishlari (teacher_sessions). Har tugma serverda shu chat egasiga tegishliligini qayta tekshiradi.
// Laoshi qurilmasi o'chirilsa — secKick/<uid>/<dh>: sayt 3 daqiqada tekshiradi va shu qurilmani chiqaradi.
async function whoAmI(env, chat) {
  const l = (await sbq(env, `tg_links?chat_id=eq.${chat}&select=teacher_id&limit=1`) || [])[0];
  if (l) { const t = (await sbq(env, `teachers?id=eq.${l.teacher_id}&select=id,name,role,fb_uid&limit=1`) || [])[0]; if (t) return { kind: 'teacher', t }; }
  const st = (await sbq(env, `student_tg?chat_id=eq.${chat}&select=student_id&limit=1`) || [])[0];
  if (st) { const x = (await sbq(env, `students?id=eq.${encodeURIComponent(st.student_id)}&select=id,name,group_code,zhuli_sid,frozen_at&limit=1`) || [])[0]; if (x && !x.frozen_at) return { kind: 'student', s: x }; }
  return null;
}
const tshk = (d) => { const x = new Date(new Date(d).getTime() + 5 * 3600e3).toISOString(); return `${x.slice(8, 10)}.${x.slice(5, 7)} ${x.slice(11, 16)}`; };
const uaShort = (ua) => { ua = String(ua || ''); const os = /iPhone|iPad|Android|Windows|Macintosh|Linux/.exec(ua)?.[0] || ''; const b = /Edg/.test(ua) ? 'Edge' : /YaBrowser/.test(ua) ? 'Yandex' : /Chrome|CriOS/.test(ua) ? 'Chrome' : /Firefox/.test(ua) ? 'Firefox' : /Safari/.test(ua) ? 'Safari' : ''; return [os, b].filter(Boolean).join(' · ') || 'Noma\'lum qurilma'; };
async function mySessions(env, who) {
  const out = [];   // {k, id, title, sub, at}
  const ipFor = async (kind, idv, rows) => {
    const L = await sbq(env, `login_ips?kind=eq.${kind}&who=eq.${encodeURIComponent(idv)}&select=at,ip,ua,src&order=at.desc&limit=60`).catch(() => []) || [];
    return rows.map((r) => { const t0 = Date.parse(r.created_at); const m = L.find((x) => Math.abs(Date.parse(x.at) - t0) < 20e3); return { ...r, ip: m && m.ip, ua: m && m.ua, src: m && m.src }; });
  };
  if (who.kind === 'student') {
    const rows = await ipFor('student', who.s.id, await sbq(env, `student_sessions?student_id=eq.${encodeURIComponent(who.s.id)}&expires_at=gt.${new Date().toISOString()}&select=token_hash,created_at&order=created_at.desc&limit=12`) || []);
    for (const r of rows) out.push({ k: 's', id: r.token_hash.slice(0, 16), title: `🧠 HSK Xotira · ${r.src === 'server' || !r.ua ? 'qurilma' : uaShort(r.ua)}`, sub: `${r.ip ? `🌐 ${r.ip} · ` : ''}🕐 ${tshk(r.created_at)}`, at: Date.parse(r.created_at) });
  } else {
    const uid = who.t.fb_uid;
    if (uid && env.FB_SA) {
      const ds = await fb(env, `secDevices/${uid}`).catch(() => null) || {};
      for (const [dh, d] of Object.entries(ds)) if (d) out.push({ k: 'd', id: dh.slice(0, 16), title: `💻 Laoshi Zhuli · ${d.label || 'qurilma'}`, sub: `${d.ip ? `🌐 ${d.ip} · ` : ''}🕐 ${tshk(d.last || d.first || Date.now())}`, at: d.last || d.first || 0 });
    }
    const rows = await ipFor('staff', who.t.id, await sbq(env, `teacher_sessions?teacher_id=eq.${who.t.id}&expires_at=gt.${new Date().toISOString()}&select=token_hash,created_at&order=created_at.desc&limit=12`) || []);
    for (const r of rows) out.push({ k: 't', id: r.token_hash.slice(0, 16), title: `🧠 HSK Xotira · ${r.ua && r.src !== 'server' ? uaShort(r.ua) : 'qurilma'}`, sub: `${r.ip ? `🌐 ${r.ip} · ` : ''}🕐 ${tshk(r.created_at)}`, at: Date.parse(r.created_at) });
  }
  return out.sort((a, b) => b.at - a.at).slice(0, 20);
}
async function sessView(env, who) {
  const list = await mySessions(env, who);
  const name = who.kind === 'student' ? who.s.name : who.t.name;
  const text = `📱 <b>Mening sessiyalarim</b> · ${esc(name)}\n\n` + (list.length ? list.map((x, i) => `${i + 1}. ${esc(x.title)}\n    ${esc(x.sub)}`).join('\n')
    : "Hozir ochiq sessiya yo'q.") + `\n\n<i>Tanimagan qurilmangizni chiqaring. Chiqarilgan qurilmada qayta kirish kerak bo'ladi${who.kind === 'teacher' ? ' (yangi qurilma sifatida tasdiqlanadi)' : ''}.</i>`;
  const kb = list.map((x, i) => [{ text: `🗑 ${i + 1}. ${x.title.replace(/^\S+\s/, '').slice(0, 34)}`, callback_data: `rs:sx:${x.k}:${x.id}` }]);
  if (list.length > 1) kb.push([{ text: '🚪 Hammasidan chiqish', callback_data: 'rs:sx:A:ask' }]);
  kb.push([{ text: '🔄 Yangilash', callback_data: 'rs:sx:R:0' }]);
  return { text, kb };
}
async function kickOne(env, who, k, id) {
  if (!/^[a-f0-9]{16}$/.test(id)) return false;
  if (k === 's' && who.kind === 'student') {
    const r = (await sbq(env, `student_sessions?student_id=eq.${encodeURIComponent(who.s.id)}&token_hash=like.${id}*&select=token_hash`) || [])[0];
    if (!r) return false; await sbq(env, `student_sessions?token_hash=eq.${r.token_hash}&student_id=eq.${encodeURIComponent(who.s.id)}`, { method: 'DELETE' }); return true;
  }
  if (k === 't' && who.kind === 'teacher') {
    const r = (await sbq(env, `teacher_sessions?teacher_id=eq.${who.t.id}&token_hash=like.${id}*&select=token_hash`) || [])[0];
    if (!r) return false; await sbq(env, `teacher_sessions?token_hash=eq.${r.token_hash}&teacher_id=eq.${who.t.id}`, { method: 'DELETE' }); return true;
  }
  if (k === 'd' && who.kind === 'teacher' && who.t.fb_uid && env.FB_SA) {
    const uid = who.t.fb_uid, ds = await fb(env, `secDevices/${uid}`).catch(() => null) || {};
    const dh = Object.keys(ds).find((x) => x.startsWith(id)); if (!dh) return false;
    const marks = await fb(env, `secOk/${uid}`).catch(() => null) || {}, off = {};
    for (const [at, m] of Object.entries(marks)) if (m && m.dh === dh) off[`secOk/${uid}/${at}`] = null;   // chiqarilgan qurilma darhol ma'lumotdan uziladi
    await fb(env, '', 'PATCH', { [`secDevices/${uid}/${dh}`]: null, [`secKick/${uid}/${dh}`]: { '.sv': 'timestamp' }, ...off });
    return true;
  }
  return false;
}
async function sessionsCmd(env, m) {
  const who = await whoAmI(env, m.chat.id);
  if (!who) return tg(env, 'sendMessage', { chat_id: m.chat.id, text: "Avval Laoshi Zhuli kodingizni yuboring — shundan keyin sessiyalaringizni ko'ra olasiz." });
  const v = await sessView(env, who);
  await tg(env, 'sendMessage', { chat_id: m.chat.id, text: v.text, parse_mode: 'HTML', reply_markup: { inline_keyboard: v.kb } });
  if (who.kind === 'teacher') return sessions(env, m);   // o'quvchilar ulanishi (avvalgi bo'lim)
}
async function onSessCb(env, cq, k, id) {
  const chat = cq.from.id, msg = cq.message;
  const ans = (t, alert) => tg(env, 'answerCallbackQuery', { callback_query_id: cq.id, ...(t ? { text: t, show_alert: !!alert } : {}) });
  if (!msg || Number(msg.chat.id) !== Number(chat)) return ans('Faqat shaxsiy chatda', true);
  const who = await whoAmI(env, chat);
  if (!who) return ans('Hisob topilmadi', true);
  const show = async (head) => { const v = await sessView(env, who); return tg(env, 'editMessageText', { chat_id: chat, message_id: msg.message_id, text: (head ? `<b>${head}</b>\n\n` : '') + v.text, parse_mode: 'HTML', reply_markup: { inline_keyboard: v.kb } }); };
  if (k === 'R') { await ans(); return show(); }
  if (k === 'A' && id === 'ask') { await ans(); return tg(env, 'editMessageReplyMarkup', { chat_id: chat, message_id: msg.message_id, reply_markup: { inline_keyboard: [[{ text: '✅ Ha, hammasidan chiqish', callback_data: 'rs:sx:A:yes' }, { text: "❌ Yo'q", callback_data: 'rs:sx:R:0' }]] } }); }
  if (k === 'A' && id === 'yes') {
    const list = await mySessions(env, who); let n = 0;
    for (const x of list) if (await kickOne(env, who, x.k, x.id)) n++;
    if (who.kind === 'teacher' && who.t.fb_uid && env.FB_SA) await fb(env, '', 'PATCH', { [`staffCutoff/${who.t.fb_uid}`]: { '.sv': 'timestamp' } });   // Laoshi Zhuli'dagi hamma sessiya
    await ans(`✅ ${n} ta sessiya yopildi`);
    return show(`🚪 ${n} ta sessiya yopildi`);
  }
  if (!/^[sdt]$/.test(k)) return ans();
  const ok = await kickOne(env, who, k, id);
  await ans(ok ? '✅ Chiqarildi' : 'Bu sessiya allaqachon yopilgan', !ok);
  return show(ok ? '🗑 Sessiya yopildi' : '');
}

// 🔑 /secret_code — o'quvchi kodini ko'rish va yangilash (kuniga 3 marta). Yangilansa eski kod va barcha HSK Xotira sessiyalari bekor bo'ladi.
const CODE_ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
async function stuCode(env, who) {
  const g = (await sbq(env, `groups?code=eq.${encodeURIComponent(who.s.group_code)}&select=zhuli_gid,name&limit=1`) || [])[0];
  if (!g || !g.zhuli_gid || !who.s.zhuli_sid || !env.FB_SA) return null;
  const st = await fb(env, `groupStudents/${g.zhuli_gid}/${who.s.zhuli_sid}`).catch(() => null);
  return st && st.code ? { gid: g.zhuli_gid, gname: g.name, sid: who.s.zhuli_sid, code: st.code, name: st.name || who.s.name } : null;
}
async function secretCmd(env, m) {
  const who = await whoAmI(env, m.chat.id);
  if (!who) return tg(env, 'sendMessage', { chat_id: m.chat.id, text: "Avval Laoshi Zhuli kodingizni yuboring — shundan keyin bu buyruq ishlaydi." });
  if (who.kind === 'teacher') return tg(env, 'sendMessage', { chat_id: m.chat.id, parse_mode: 'HTML', text: "🔑 Laoshi va admin uchun kirish — email/parol yoki <b>Laoshi ID + PIN</b>.\nLaoshi ID ni admin Kabinet → Xodimlar bo'limida beradi, parolni esa «⚙ Mening sozlamalarim → Parolni o'zgartirish» dan almashtirasiz." });
  const c = await stuCode(env, who);
  if (!c) return tg(env, 'sendMessage', { chat_id: m.chat.id, text: "Kodingiz topilmadi. Laoshingizga murojaat qiling." });
  return tg(env, 'sendMessage', { chat_id: m.chat.id, parse_mode: 'HTML', protect_content: true,
    text: `🔑 <b>Sizning maxfiy kodingiz</b>\n\n<tg-spoiler><code>${esc(c.code)}</code></tg-spoiler>\n\n👤 ${esc(c.name)} · 👥 ${esc(c.gname || '')}\n\nKodni hech kimga bermang. Agar begona bilib qolgan bo'lsa — «🔄 Yangi kod olish» ni bosing: tizim boshqa kodlarga o'xshamagan yangi kod beradi, eski kod ishlamay qoladi va barcha qurilmalardan chiqasiz.`,
    reply_markup: { inline_keyboard: [[{ text: '🔄 Yangi kod olish', callback_data: 'rs:sk:ask' }]] } });
}
async function onSecretCb(env, cq, op) {
  const chat = cq.from.id, msg = cq.message;
  const ans = (t, alert) => tg(env, 'answerCallbackQuery', { callback_query_id: cq.id, ...(t ? { text: t, show_alert: !!alert } : {}) });
  if (!msg || Number(msg.chat.id) !== Number(chat)) return ans('Faqat shaxsiy chatda', true);
  const who = await whoAmI(env, chat);
  if (!who || who.kind !== 'student') return ans('Faqat o\'quvchi uchun', true);
  if (op === 'ask') { await ans(); return tg(env, 'editMessageReplyMarkup', { chat_id: chat, message_id: msg.message_id, reply_markup: { inline_keyboard: [[{ text: '✅ Ha, yangi kod', callback_data: 'rs:sk:yes' }, { text: "❌ Yo'q", callback_data: 'rs:sk:no' }]] } }); }
  if (op === 'no') { await ans(); return tg(env, 'editMessageReplyMarkup', { chat_id: chat, message_id: msg.message_id, reply_markup: { inline_keyboard: [[{ text: '🔄 Yangi kod olish', callback_data: 'rs:sk:ask' }]] } }); }
  if (op !== 'yes') return ans();
  const day = new Date(Date.now() + 5 * 3600e3).toISOString().slice(0, 10), rk = `secCodeRate/${who.s.id.replace(/[^\w-]/g, '_')}`;
  const rate = await fb(env, rk).catch(() => null) || {}, n = rate.d === day ? Number(rate.n || 0) : 0;
  if (n >= 3) return ans("Bugun kod 3 marta yangilandi. Ertaga urinib ko'ring yoki laoshingizga yozing.", true);
  const c = await stuCode(env, who);
  if (!c) return ans('Kod topilmadi', true);
  // Kodni o'quvchi tanlamaydi — tizim beradi. Yangi kod tizimdagi har bir koddan kamida 3 belgida, eskisidan kamida 4 belgida farq qiladi
  // (bir xil o'rindagi belgilar solishtiriladi), 3 xil belgidan kam yoki ketma-ket 3 ta bir xil belgi bo'lmaydi.
  const gsAll = await fb(env, 'groupStudents').catch(() => null);
  if (!gsAll) return ans("Xatolik, keyinroq urinib ko'ring", true);
  const others = [];
  for (const st of Object.values(gsAll)) for (const x of Object.values(st || {})) if (x && x.code) others.push(String(x.code).toUpperCase());
  const diff = (a, b) => { let d = Math.abs(a.length - b.length); for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) d++; return d; };
  const oldU = String(c.code).toUpperCase();
  let code = '';
  for (let i = 0; i < 200 && !code; i++) {
    const x = Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => CODE_ALPHA[b % CODE_ALPHA.length]).join('');
    if (new Set(x).size < 3 || /(.)\1\1/.test(x)) continue;
    if (diff(x, oldU) < 4 || others.some((o) => o !== oldU && diff(x, o) < 3)) continue;
    if (!(await fb(env, `codes/${await sha('code:' + x)}`).catch(() => 1))) code = x;
  }
  if (!code) return ans('Xatolik, keyinroq urinib ko\'ring', true);
  const old = c.code.trim().toUpperCase();
  await fb(env, '', 'PATCH', {
    [`groupStudents/${c.gid}/${c.sid}/code`]: code,
    [`roster/${c.gid}/${await sha(c.gid + ':' + old)}`]: null,
    [`roster/${c.gid}/${await sha(c.gid + ':' + code)}`]: { s: c.sid, n: c.name },
    [`codes/${await sha('code:' + old)}`]: null,
    [`codes/${await sha('code:' + code)}`]: { g: c.gid },
  });
  await fb(env, rk, 'PUT', { d: day, n: n + 1 });
  await sbq(env, `student_sessions?student_id=eq.${encodeURIComponent(who.s.id)}`, { method: 'DELETE' }).catch(() => {});
  try { await fb(env, 'logs', 'POST', { at: { '.sv': 'timestamp' }, action: 'group.newCode', byUid: 'telegram-bot', groupId: c.gid, targetName: c.name, note: "o'quvchi o'zi (/secret_code)" }); } catch { /* */ }
  await ans('✅ Yangi kod tayyor');
  return tg(env, 'editMessageText', { chat_id: chat, message_id: msg.message_id, parse_mode: 'HTML',
    text: `🔑 <b>Tizim sizga yangi maxfiy kod berdi</b>\n\n<tg-spoiler><code>${esc(code)}</code></tg-spoiler>\n\n✅ Eski kod endi ishlamaydi, barcha qurilmalardan chiqdingiz. HSK Xotira va Laoshi Zhuli'ga yangi kod bilan qayta kiring.`,
    reply_markup: { inline_keyboard: [] } });
}

const TEST_ACTS = new Set(['tg', 'tu', 'tO', 'tT', 'tl', 'lk', 'tv', 'sv', 'ts', 'ua', 'u1', 'a5', 'aX', 'ta', 'ff', 'rq', 'rr', 'st', 'so', 'sw', 'su', 'sc', 'sO']);
async function onCallback(env, cq) {
  if (cq.game_short_name) return dgPlay(env, cq);
  const [, act, sid, extra] = String(cq.data || '').split(':');
  if (act === 'ug') return onGroupAsk(env, cq, sid);   // 🤖 /guruhlar
  if (act === 'bg') return onBugCb(env, cq, sid, extra);   // 🐞 muammo hal qilindi
  if (act === 'gt') return onGtCb(env, cq, sid, extra);   // 🔁 guruhni o'tkazish
  if (act === 'lg') return setLang(env, cq, sid === 'zh' ? 'zh' : 'uz');
  if (act === 'kn') return kanalCheck(env, cq.message.chat.id, cq.from, cq);   // 📣 obuna sovg'asi
  if (act === 'zd') return onSecCb(env, cq, sid);
  // 16:47 dagi eski xavfsizlik xabarlari (rs:dv:<uid>:<pid>y|n). Davomatning «dv» tugmasi bu shaklga mos kelmaydi.
  if (act === 'dv' && String(cq.data).split(':').length === 4 && /^[a-z0-9]{8,20}[yn]$/.test(extra || '')) return onSecCb(env, cq, sid, extra);
  if (act === 'noop') return tg(env, 'answerCallbackQuery', { callback_query_id: cq.id });
  if (act === 'sx') return onSessCb(env, cq, sid, extra);
  if (act === 'sk') return onSecretCb(env, cq, sid);
  if (TEST_ACTS.has(act)) return onTestCb(env, cq, act, sid, extra);
  if (act === 'mt' || act === 'mq') return onTopicCb(env, cq, act, sid, extra);
  if (/^d[MOgvaAFR]$/.test(act)) { const p = String(cq.data).split(':'); return onAttCb(env, cq, act, p[2], p[3], p.slice(4).join(':')); }
  if (act === 'rL' || act === 'rP') return onRejaCb(env, cq, act, sid, extra);
  if (act === 'hA' || act === 'hT') return onReportCb(env, cq, act, sid, extra);
  if (act === 'mk') return onMkCb(env, cq, sid, extra === 'y');
  if (/^a[kvcwWeEdDR]$/.test(act)) return onAppCb(env, cq, act, sid, extra);
  if (/^e[XALGSCPYB]$/.test(act)) return onElonCb(env, cq, act, sid);
  if (/^y[nclPpvxez]$/.test(act)) return onTrialCb(env, cq, act, sid, extra);
  if (act === 'hs') { if (!(await isAdminChat(env, cq.from.id))) return tg(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: 'Faqat admin uchun', show_alert: true }); await tg(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: '⏳' }); return hoursSend(env, cq.from.id, sid); }
  if (act === 'rA' || act === 'rT') { if (!(await teacherOf(env, cq.from.id))) return tg(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: "Faqat o'qituvchilar uchun", show_alert: true }); return onReja2Cb(env, cq, act, sid, extra); }
  if (act === 'gv') {   // admin: boshqa guruhni ochish
    const t = await teacherOf(env, cq.from.id);
    if (!t || t.role !== 'admin') return tg(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: 'Faqat admin uchun', show_alert: true });
    await tg(env, 'answerCallbackQuery', { callback_query_id: cq.id });
    return sendGroup(env, t, cq.from.id, sid);
  }
  const ans = (text, alert = false) => tg(env, 'answerCallbackQuery', { callback_query_id: cq.id, ...(text ? { text, show_alert: alert } : {}) });
  const msg = cq.message || {};
  if (act === 'u') {   // o'qituvchi uzadi
    const t = await teacherOf(env, cq.from.id);
    if (!t) return ans("Faqat o'qituvchilar uchun", true);
    const s = (await sbq(env, `students?id=eq.${encodeURIComponent(sid)}&select=group_code,name&limit=1`) || [])[0];
    if (!s) return ans("O'quvchi topilmadi", true);
    const code = s.group_code;
    if (!(await groupView(env, t, code))) return ans("Bu guruh sizga tegishli emas", true);
    const r = await unlinkStudent(env, sid, 'teacher');
    await ans(r.ok ? `🔌 ${s.name} uzildi` : r.msg);
    const v = await groupView(env, t, code);
    if (v && msg.chat) await tg(env, 'editMessageText', { chat_id: msg.chat.id, message_id: msg.message_id, text: v.text, parse_mode: 'HTML', reply_markup: { inline_keyboard: v.kb } });
    return;
  }
  if (act === 't' || act === 'n') {   // kod egasi javobi
    const newChat = +extra;
    const ex = await sbq(env, `student_tg?student_id=eq.${encodeURIComponent(sid)}&select=chat_id`) || [];
    if (!ex.length || +ex[0].chat_id !== +cq.from.id) return ans("Bu so'rov eskirgan", true);
    await cdel(`pend-${sid}`);
    if (act === 'n') {
      await logEv(env, { chat_id: newChat, student_id: sid, kind: 'transfer_no' });
      await tg(env, 'sendMessage', { chat_id: newChat, text: "❌ Kod egasi bu so'rovni rad etdi." });
      await ans('Rad etildi');
      if (msg.chat) await tg(env, 'editMessageText', { chat_id: msg.chat.id, message_id: msg.message_id, text: "🚫 Rad etildi. Kodingizni hech kimga bermang — kerak bo'lsa ustozingizdan yangisini so'rang." });
      return;
    }
    const now = new Date().toISOString();
    await sbq(env, `student_tg?student_id=eq.${encodeURIComponent(sid)}`, { method: 'PATCH', body: JSON.stringify({ chat_id: newChat, linked_at: now, blocked_chat: null, blocked_at: null, last_ok: now }) });
    await cdel(`role-${cq.from.id}`); await cdel(`role-${newChat}`);
    await logEv(env, { chat_id: newChat, student_id: sid, kind: 'transfer_ok', info: `oldingi: ${cq.from.id}` });
    await tg(env, 'sendMessage', { chat_id: newChat, text: "✅ Kod egasi tasdiqladi — lug'at ochildi! Xitoycha so'z yuboring, masalan 你好." });
    await ans("O'tkazildi");
    if (msg.chat) await tg(env, 'editMessageText', { chat_id: msg.chat.id, message_id: msg.message_id, text: "✅ O'tkazildi. Bu akkaunt HSK Xotira'dan uzildi." });
    return;
  }
  return ans();
}

// ---------- Sayt uchun admin API (GitHub token bilan: repo'ga push huquqi bo'lsa — admin) ----------
const CORS = (env) => ({ 'Access-Control-Allow-Origin': env.SITE_ORIGIN || 'https://umidjon-userbot.github.io', 'Access-Control-Allow-Headers': 'authorization, content-type', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Max-Age': '600' });
const ajson = (env, o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { 'Content-Type': 'application/json', ...CORS(env) } });

async function isAdmin(env, req) {
  const tok = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!tok) return false;
  const k = `adm-${(await sha('gh:' + tok)).slice(0, 32)}`;
  if (await cget(k)) return true;
  const r = await fetch(`https://api.github.com/repos/${env.REPO}`, { headers: { Authorization: `Bearer ${tok}`, 'User-Agent': 'rest-osbot', Accept: 'application/vnd.github+json' } });
  const j = await r.json().catch(() => ({}));
  const ok = r.ok && j.permissions && j.permissions.push === true;
  if (ok) await cput(k, 1, 600);
  return ok;
}

async function adminUsers(env) {
  const tg_ = await sbq(env, 'student_tg?chat_id=not.is.null&select=student_id,chat_id,linked_at') || [];
  const ids = tg_.map((x) => x.student_id);
  const st = ids.length ? (await sbq(env, `students?id=in.(${ids.map(encodeURIComponent).join(',')})&select=id,name,group_code,frozen_at`) || []) : [];
  const groups = await sbq(env, 'groups?select=code,name') || [];
  const gname = Object.fromEntries(groups.map((g) => [g.code, g.name]));
  const since = new Date(Date.now() - 30 * 864e5).toISOString();
  const ev = await sbq(env, `dict_events?at=gte.${since}&select=at,chat_id,username,student_id,kind,info&order=at.desc&limit=2000`) || [];
  const last = {}, uname = {};
  for (const e of ev) {
    if (e.kind === 'use' && !last[e.chat_id]) last[e.chat_id] = e.at;
    if (e.username && !uname[e.chat_id]) uname[e.chat_id] = e.username;
  }
  const smap = Object.fromEntries(st.map((x) => [x.id, x]));
  const students = tg_.map((x) => { const s = smap[x.student_id] || {}; return {
    id: x.student_id, name: s.name || x.student_id, group: gname[s.group_code] || s.group_code || '', frozen: !!s.frozen_at,
    linked_at: x.linked_at, last_use: last[x.chat_id] || null, username: uname[x.chat_id] || null }; })
    .sort((a, b) => String(b.last_use || '').localeCompare(String(a.last_use || '')));
  const tl = await sbq(env, 'tg_links?chat_id=not.is.null&select=teacher_id,chat_id,linked_at') || [];
  const tt = tl.length ? (await sbq(env, `teachers?id=in.(${tl.map((x) => x.teacher_id).join(',')})&select=id,name,role`) || []) : [];
  const tmap = Object.fromEntries(tt.map((x) => [x.id, x]));
  const teachers = tl.map((x) => ({ name: (tmap[x.teacher_id] || {}).name || '—', role: (tmap[x.teacher_id] || {}).role || '', linked_at: x.linked_at, last_use: last[x.chat_id] || null }));
  const extra = [...new Set(ev.map((e) => e.student_id).filter((x) => x && !smap[x]))].slice(0, 200);
  if (extra.length) for (const x of (await sbq(env, `students?id=in.(${extra.map(encodeURIComponent).join(',')})&select=id,name,group_code,frozen_at`) || [])) smap[x.id] = x;
  const alerts = ev.filter((e) => ['bad_code', 'foreign', 'transfer_ok', 'transfer_no', 'unlink_teacher', 'unlink_admin', 'link'].includes(e.kind)).slice(0, 150)
    .map((e) => ({ ...e, name: e.student_id && smap[e.student_id] ? smap[e.student_id].name : null }));
  const uses7 = new Set(ev.filter((e) => e.kind === 'use' && e.at >= new Date(Date.now() - 7 * 864e5).toISOString()).map((e) => e.chat_id)).size;
  return { students, teachers, alerts, stats: { linked: students.length, teachers: teachers.length, active7: uses7 } };
}

async function adminApi(env, req, url) {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS(env) });
  if (!env.HSKX_SERVICE_KEY) return ajson(env, { error: 'Bot bazaga ulanmagan (HSKX_SERVICE_KEY)' }, 503);
  if (!(await isAdmin(env, req))) return ajson(env, { error: "Ruxsat yo'q — GitHub token'da repo'ga yozish huquqi bo'lishi kerak" }, 401);
  try {
    if (url.pathname === '/admin/users' && req.method === 'GET') return ajson(env, await adminUsers(env));
    if (url.pathname === '/admin/unlink' && req.method === 'POST') {
      const b = await req.json().catch(() => ({}));
      if (!b.student_id) return ajson(env, { error: 'student_id kerak' }, 400);
      return ajson(env, await unlinkStudent(env, String(b.student_id), 'admin'));
    }
  } catch (e) { return ajson(env, { error: e.message }, 500); }
  return ajson(env, { error: 'not found' }, 404);
}

// ---------- 🧪 Laoshi Zhuli testlari: bloklanganni ochish, vaqt, qayta topshirish, sozlamalar (admin) ----------
// Firebase RTDB ga service account (FB_SA secret) bilan yoziladi — saytdagi live.js bilan bir xil amallar.
const FB = 'https://laoshi-zhuli-default-rtdb.firebaseio.com';
let FBTOK = null;
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64uStr = (s) => b64u(new TextEncoder().encode(s));
async function fbToken(env) {
  if (FBTOK && FBTOK.exp > Date.now() + 60e3) return FBTOK.t;
  const sa = JSON.parse(env.FB_SA);
  const now = Math.floor(Date.now() / 1000);
  const head = b64uStr(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const body = b64uStr(JSON.stringify({ iss: sa.client_email, aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600,
    scope: 'https://www.googleapis.com/auth/firebase.database https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/identitytoolkit' }));
  const pem = sa.private_key.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = b64u(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(`${head}.${body}`)));
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `grant_type=${encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')}&assertion=${head}.${body}.${sig}` });
  const j = await r.json();
  if (!j.access_token) throw new Error('Firebase token: ' + (j.error_description || j.error || r.status));
  FBTOK = { t: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
  return FBTOK.t;
}
async function fb(env, path, method = 'GET', body) {
  const r = await fetch(`${FB}/${path}.json`, { method, headers: { Authorization: `Bearer ${await fbToken(env)}`, 'Content-Type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const t = await r.text();
  if (!r.ok) throw new Error(`Firebase ${r.status}: ${t.slice(0, 160)}`);
  return t ? JSON.parse(t) : null;
}

async function testAdmin(env, chat) {
  if (!env.FB_SA || !env.HSKX_SERVICE_KEY) return null;
  const t = await teacherOf(env, chat);
  if (!t || t.role !== 'admin') return null;
  const x = (await sbq(env, `teachers?id=eq.${t.id}&select=fb_uid&limit=1`) || [])[0] || {};
  return { ...t, fb_uid: x.fb_uid || null };
}

// Testlar ro'yxati (yengil, 5 daqiqa keshda): id, nom, holat, vaqt
async function testList(env) {
  const hit = await cget('tests-list2');
  if (hit) return JSON.parse(hit);
  const all = await (await fetch(`${FB}/tests.json`)).json() || {};   // tests ochiq o'qiladi
  const list = Object.entries(all).map(([id, x]) => ({ id, t: String(x.title || id).slice(0, 60), s: x.status || 'draft',
    u: x.updatedAt || x.createdAt || 0, o: x.ownerUid || '', n: x.ownerName || '', g: x.groupId || '' })).sort((a, b) => b.u - a.u);
  await cput('tests-list2', JSON.stringify(list), 300);
  return list;
}

const SES_IC = { active: '🟢', locked: '🔒', done: '✅' };
const ON_LEAVE = { off: "o'chiq", warn: 'ogohlantirish', block: 'bloklash' };
const left = (dl) => { if (!dl) return '∞'; const m = Math.round((dl - Date.now()) / 60000); return m > 0 ? `${m} daq qoldi` : 'vaqt tugagan'; };

async function testView(env, tid) {
  const [test, ses, keys] = await Promise.all([fb(env, `tests/${tid}`), fb(env, `sessions/${tid}`), fb(env, `testKeys/${tid}/pin`)]);
  if (!test) return { text: 'Test topilmadi', kb: [[{ text: '⬅️ Testlar', callback_data: 'rs:tl' }]] };
  const st = test.settings || {};
  const all = Object.entries(ses || {}).sort((a, b) => String(a[1].name || '').localeCompare(String(b[1].name || '')));
  const cnt = (k) => all.filter(([, s]) => s.status === k).length;
  const qn = (test.order || []).length;
  const lines = all.slice(0, 40).map(([, s]) => `${SES_IC[s.status] || '▫️'} ${nm(s.name)} · ${Object.keys(s.answers || {}).length}/${qn}${s.status === 'active' ? ' · ' + left(s.deadline) : ''}${s.violations ? ` · ⚠️${s.violations}` : ''}`);
  const text = `🧪 <b>${nm(test.title)}</b> ${test.status === 'open' ? '● ochiq' : test.status === 'closed' ? '🔒 yopiq' : '📝 qoralama'}
⏱ ${st.timeLimit ? st.timeLimit + ' daq' : 'cheksiz'} · 🚪 chiqsa: ${ON_LEAVE[st.onLeave] || '—'}${st.onLeave === 'warn' ? ` (${st.maxWarn || '∞'} marta)` : ''}${st.unlockCode && keys ? `\n🔑 Blokdan chiqarish kodi: <code>${esc(keys)}</code>` : ''}

Jami ${all.length} · 🟢 ${cnt('active')} · 🔒 ${cnt('locked')} · ✅ ${cnt('done')}

${lines.join('\n') || "Hali hech kim boshlamagan"}${all.length > 40 ? `\n… yana ${all.length - 40} ta` : ''}`;
  const kb = [];
  if (cnt('locked')) kb.push([{ text: `🔓 Hammasini ochish (${cnt('locked')})`, callback_data: `rs:ua:${tid}` }]);
  const stu = all.filter(([, s]) => s.status !== 'done' || true).slice(0, 30);
  for (let i = 0; i < stu.length; i += 2) kb.push(stu.slice(i, i + 2).map(([sid, s]) => ({ text: `${SES_IC[s.status] || '▫️'} ${String(s.name || sid).slice(0, 22)}`, callback_data: `rs:sv:${tid}:${sid}`.slice(0, 64) })));
  kb.push([{ text: '⏱ Ishlayotganlarga +5 daq', callback_data: `rs:ta:${tid}` }, { text: '⚙️ Sozlamalar', callback_data: `rs:ts:${tid}` }]);
  kb.push([{ text: '🔄 Yangilash', callback_data: `rs:tv:${tid}` }, { text: '⬅️ Testlar', callback_data: 'rs:tl' }]);
  return { text, kb };
}

async function studentView(env, tid, sid) {
  const [test, s] = await Promise.all([fb(env, `tests/${tid}/title`), fb(env, `sessions/${tid}/${sid}`)]);
  if (!s) return { text: "Sessiya topilmadi (o'chirilgan yoki qayta topshirishga ruxsat berilgan).", kb: [[{ text: '⬅️ Testga', callback_data: `rs:tv:${tid}` }]] };
  const st = { active: '🟢 ishlamoqda', locked: '🔒 bloklangan', done: '✅ tugatgan' }[s.status] || s.status;
  const text = `👤 <b>${nm(s.name)}</b>\n🧪 ${nm(test)}\n\nHolat: ${st}\n⏱ ${left(s.deadline)}\n✍️ Javoblar: ${Object.keys(s.answers || {}).length}${s.violations ? `\n⚠️ Chiqishlar: ${s.violations}` : ''}${s.attempt ? `\n🔁 Urinish: ${s.attempt}` : ''}`;
  const kb = [];
  if (s.status === 'locked') kb.push([{ text: '🔓 Blokdan chiqarish', callback_data: `rs:u1:${tid}:${sid}`.slice(0, 64) }]);
  kb.push([{ text: '⏱ +5 daq', callback_data: `rs:a5:${tid}:${sid}`.slice(0, 64) }, { text: '⏱ +10 daq', callback_data: `rs:aX:${tid}:${sid}`.slice(0, 64) }]);
  if (s.status !== 'done') kb.push([{ text: '⏹ Yakunlash', callback_data: `rs:ff:${tid}:${sid}`.slice(0, 64) }]);
  kb.push([{ text: '↺ Qayta topshirishga ruxsat', callback_data: `rs:rq:${tid}:${sid}`.slice(0, 64) }]);
  kb.push([{ text: '⬅️ Testga', callback_data: `rs:tv:${tid}` }]);
  return { text, kb };
}

async function settingsView(env, tid) {
  const test = await fb(env, `tests/${tid}`);
  const s = test.settings || {};
  const text = `⚙️ <b>${nm(test.title)}</b> — sozlamalar\n\n⏱ Vaqt limiti: <b>${s.timeLimit ? s.timeLimit + ' daq' : 'cheksiz'}</b> <i>(yangi boshlaganlarga)</i>\n🚪 Testdan chiqsa: <b>${ON_LEAVE[s.onLeave] || '—'}</b>${s.onLeave === 'warn' ? `\n⚠️ Ogohlantirishlar soni: <b>${s.maxWarn || '∞'}</b>` : ''}\n🔑 Blokdan chiqarish kodi: <b>${s.unlockCode ? 'yoqilgan' : "o'chiq"}</b>\n📌 Holat: <b>${test.status === 'open' ? 'ochiq' : test.status === 'closed' ? 'yopiq' : 'qoralama'}</b>`;
  const kb = [
    [{ text: '⏱ −5 daq', callback_data: `rs:st:${tid}:-5` }, { text: '⏱ +5 daq', callback_data: `rs:st:${tid}:5` }, { text: '♾ Cheksiz', callback_data: `rs:st:${tid}:0` }],
    ['off', 'warn', 'block'].map((k) => ({ text: `${s.onLeave === k ? '● ' : ''}${ON_LEAVE[k]}`, callback_data: `rs:so:${tid}:${k}` })),
    ...(s.onLeave === 'warn' ? [[{ text: '⚠️ −1', callback_data: `rs:sw:${tid}:-1` }, { text: '⚠️ +1', callback_data: `rs:sw:${tid}:1` }]] : []),
    [{ text: `🔑 Kod: ${s.unlockCode ? "o'chirish" : 'yoqish'}`, callback_data: `rs:su:${tid}` },
      test.status === 'open' ? { text: '🔒 Testni yopish', callback_data: `rs:sc:${tid}` } : { text: '▶️ Testni ochish', callback_data: `rs:sO:${tid}` }],
    [{ text: '⬅️ Testga', callback_data: `rs:tv:${tid}` }],
  ];
  return { text, kb };
}

// Laoshi Zhuli guruhlari (Firebase, 5 daqiqa kesh): gid -> {n: nom, o: egasi, m: [a'zo uid]}
async function fbGroups(env) {
  const hit = await cget('fb-groups');
  if (hit) return JSON.parse(hit);
  const all = await fb(env, 'groups') || {};
  const out = {};
  for (const [gid, g] of Object.entries(all)) if (!g.archived) out[gid] = { n: String(g.name || gid).slice(0, 40), o: g.ownerUid || '', m: Object.keys(g.members || {}) };
  await cput('fb-groups', JSON.stringify(out), 300);
  return out;
}
// HSK Xotira (Supabase) guruhlari ichidan Laoshi Zhuli'da arxivlanganlarini olib tashlash (arxivdan chiqarilsa — yana ko'rinadi)
async function liveSb(env, gs) {
  if (!env.FB_SA || !gs || !gs.length) return gs || [];
  const fg = await fbGroups(env).catch(() => null);
  return fg ? gs.filter((g) => !g.zhuli_gid || fg[g.zhuli_gid]) : gs;
}

// Laoshining menyusi: avval unga biriktirilgan guruhlar (har birida ochiq testlar soni),
// keyin «Guruhga biriktirilmagan testlar». uid — o'zi (admin) yoki tanlangan boshqa laoshi.
async function ownerMenu(env, uid, who, isMe) {
  const [list, gs] = await Promise.all([testList(env), fbGroups(env)]);
  const open = list.filter((x) => x.s === 'open');
  const myG = new Set(Object.entries(gs).filter(([, g]) => g.o === uid || g.m.includes(uid)).map(([gid]) => gid));
  for (const x of open) if (x.o === uid && x.g && gs[x.g]) myG.add(x.g);   // o'z testi boshqa guruhda bo'lsa ham
  const cnt = (gid) => open.filter((x) => x.g === gid).length;
  const gl = [...myG].map((gid) => ({ gid, n: gs[gid].n, c: cnt(gid) })).filter((g) => g.c).sort((p, r) => p.n.localeCompare(r.n));
  const free = open.filter((x) => x.o === uid && (!x.g || !gs[x.g]));
  const kb = [];
  if (isMe) kb.push([{ text: '🔍 Bloklanganlarni topish', callback_data: 'rs:lk' }]);
  kb.push(...gl.map((g) => [{ text: `👥 ${g.n} (${g.c})`, callback_data: `rs:tg:${g.gid}`.slice(0, 64) }]));
  if (free.length) kb.push([{ text: `📄 Guruhga biriktirilmagan testlar (${free.length})`, callback_data: `rs:tu:${uid}`.slice(0, 64) }]);
  if (isMe) kb.push([{ text: '📂 Boshqa laoshilar', callback_data: 'rs:tO' }]);
  else kb.push([{ text: '⬅️ Boshqa laoshilar', callback_data: 'rs:tO' }, { text: '🏠 Mening testlarim', callback_data: 'rs:tl' }]);
  const empty = !gl.length && !free.length ? "\n\nOchiq test yo'q." : '';
  return { text: `🧪 <b>${isMe ? 'Sizning testlaringiz' : nm(who) + ' — testlar'}</b>\n👥 Guruhlar: ${gl.length} · 📄 biriktirilmagan: ${free.length}${empty}\n\nGuruhni tanlang. Qidirish: <code>/testlar hsk 1</code>`, kb };
}

async function groupTests(env, gid) {
  const [list, gs] = await Promise.all([testList(env), fbGroups(env)]);
  const t = list.filter((x) => x.s === 'open' && x.g === gid);
  const kb = t.slice(0, 25).map((x) => [{ text: `🧪 ${x.t}`, callback_data: `rs:tv:${x.id}` }]);
  kb.push([{ text: '🏠 Mening testlarim', callback_data: 'rs:tl' }]);
  return { text: `👥 <b>${nm(gs[gid] ? gs[gid].n : gid)}</b> — ochiq testlar (${t.length})`, kb };
}

async function freeTests(env, uid) {
  const [list, gs] = await Promise.all([testList(env), fbGroups(env)]);
  const t = list.filter((x) => x.s === 'open' && x.o === uid && (!x.g || !gs[x.g]));
  const kb = t.slice(0, 25).map((x) => [{ text: `🧪 ${x.t}`, callback_data: `rs:tv:${x.id}` }]);
  kb.push([{ text: '🏠 Mening testlarim', callback_data: 'rs:tl' }]);
  return { text: `📄 <b>Guruhga biriktirilmagan testlar</b>${t[0] && t[0].n ? ' — ' + nm(t[0].n) : ''} (${t.length})`, kb };
}

async function testsMenu(env, a, q = '') {
  if (!q) return ownerMenu(env, a.fb_uid || '-', a.name, true);
  const open = (await testList(env)).filter((x) => x.s === 'open' && x.t.toLowerCase().includes(q.toLowerCase()));
  const mine = open.filter((x) => x.o === a.fb_uid), others = open.filter((x) => x.o !== a.fb_uid);
  const kb = mine.concat(others).slice(0, 15).map((x) => [{ text: `🧪 ${x.t}${x.o !== a.fb_uid ? ' · ' + String(x.n || '').slice(0, 14) : ''}`, callback_data: `rs:tv:${x.id}` }]);
  kb.push([{ text: '🏠 Mening testlarim', callback_data: 'rs:tl' }]);
  return { text: `🧪 <b>Qidiruv: «${esc(q)}»</b> — ${open.length} ta`, kb };
}

async function otherTeachers(env, a) {
  const open = (await testList(env)).filter((x) => x.s === 'open' && x.o !== a.fb_uid);
  const by = {};
  for (const x of open) { by[x.o] = by[x.o] || { n: x.n || '—', c: 0 }; by[x.o].c++; }
  const kb = Object.entries(by).sort((p, r) => String(p[1].n).localeCompare(String(r[1].n)))
    .map(([uid, v]) => [{ text: `👩‍🏫 ${String(v.n).slice(0, 30)} (${v.c})`, callback_data: `rs:tT:${uid}`.slice(0, 64) }]);
  kb.push([{ text: '⬅️ Mening testlarim', callback_data: 'rs:tl' }]);
  return { text: `📂 <b>Boshqa laoshilar</b>\n\nLaoshini tanlang — avval uning guruhlari, keyin biriktirilmagan testlari chiqadi.`, kb };
}

async function teacherTests(env, uid) {
  const n = ((await testList(env)).find((x) => x.o === uid) || {}).n || '—';
  return ownerMenu(env, uid, n, false);
}

async function lockedScan(env, a) {
  const open = (await testList(env)).filter((x) => x.s === 'open');
  const own = (x) => a.fb_uid && x.o === a.fb_uid;
  const list = open.filter(own).concat(open.filter((x) => !own(x))).slice(0, 25);
  const found = [];
  await Promise.all(list.map(async (x) => {
    const ses = await fb(env, `sessions/${x.id}`).catch(() => null) || {};
    for (const [sid, s] of Object.entries(ses)) if (s.status === 'locked') found.push({ tid: x.id, t: x.t, sid, n: s.name, mine: own(x), tn: x.n });
  }));
  found.sort((p, r) => (r.mine - p.mine) || p.t.localeCompare(r.t));
  const kb = [];
  if (found.length) {
    const tids = [...new Set(found.map((f) => f.tid))];
    for (const tid of tids) kb.push([{ text: `🔓 Ochish: ${found.find((f) => f.tid === tid).t.slice(0, 30)} (${found.filter((f) => f.tid === tid).length})`, callback_data: `rs:ua:${tid}` }]);
    for (const f of found.slice(0, 20)) kb.push([{ text: `🔒 ${String(f.n || f.sid).slice(0, 20)} — ${f.t.slice(0, 20)}`, callback_data: `rs:sv:${f.tid}:${f.sid}`.slice(0, 64) }]);
  }
  kb.push([{ text: '🔄 Qayta tekshirish', callback_data: 'rs:lk' }, { text: '⬅️ Testlar', callback_data: 'rs:tl' }]);
  const sec = (arr, h) => (arr.length ? `<b>${h}</b>\n${arr.slice(0, 20).map((f) => `• ${nm(f.n)} — ${nm(f.t)}${f.mine ? '' : ` <i>(${nm(f.tn)})</i>`}`).join('\n')}\n\n` : '');
  return { text: found.length ? `🔒 <b>Bloklangan o'quvchilar: ${found.length}</b>\n\n${sec(found.filter((f) => f.mine), '👤 Sizning testlaringiz')}${sec(found.filter((f) => !f.mine), '📂 Boshqa laoshilar')}`.trim() : "✅ Ochiq testlarda bloklangan o'quvchi yo'q (sizniki birinchi, jami 25 ta test tekshirildi).", kb };
}

async function tlog(env, a, action, info) {
  try { await fb(env, 'logs', 'POST', { at: { '.sv': 'timestamp' }, action, byUid: a.fb_uid || 'telegram-bot', byName: `${a.name} (Telegram)`, byEmail: '', ...info }); }
  catch (e) { console.log(`log: ${e.message}`); }
}

async function onTestCb(env, cq, act, p1, p2) {
  const a = await testAdmin(env, cq.from.id);
  const ans = (text, alert = false) => tg(env, 'answerCallbackQuery', { callback_query_id: cq.id, ...(text ? { text, show_alert: alert } : {}) });
  if (!a) return ans('Faqat admin uchun', true);
  const show = async (v) => { if (cq.message) await tg(env, 'editMessageText', { chat_id: cq.message.chat.id, message_id: cq.message.message_id, text: v.text, parse_mode: 'HTML', reply_markup: { inline_keyboard: v.kb } }); };
  const title = async (tid) => (await fb(env, `tests/${tid}/title`)) || tid;
  try {
    if (act === 'tl') { await ans(); return show(await testsMenu(env, a)); }
    if (act === 'tO') { await ans(); return show(await otherTeachers(env, a)); }
    if (act === 'tT') { await ans(); return show(await teacherTests(env, p1)); }
    if (act === 'tg') { await ans(); return show(await groupTests(env, p1)); }
    if (act === 'tu') { await ans(); return show(await freeTests(env, p1)); }
    if (act === 'lk') { await ans('Tekshirilmoqda…'); return show(await lockedScan(env, a)); }
    if (act === 'tv') { await ans(); return show(await testView(env, p1)); }
    if (act === 'sv') { await ans(); return show(await studentView(env, p1, p2)); }
    if (act === 'ts') { await ans(); return show(await settingsView(env, p1)); }
    if (act === 'ua') {
      const ses = await fb(env, `sessions/${p1}`) || {};
      const up = {}; for (const [sid, s] of Object.entries(ses)) if (s.status === 'locked') up[`${sid}/status`] = 'active';
      if (Object.keys(up).length) await fb(env, `sessions/${p1}`, 'PATCH', up);
      await tlog(env, a, 'test.unlock', { targetName: `${Object.keys(up).length} o'quvchi`, testId: p1, note: await title(p1) });
      await ans(`🔓 ${Object.keys(up).length} ta o'quvchi ochildi`);
      return show(await testView(env, p1));
    }
    if (act === 'u1') {
      const s = await fb(env, `sessions/${p1}/${p2}`);
      if (s) await fb(env, `sessions/${p1}/${p2}`, 'PATCH', { status: 'active' });
      await tlog(env, a, 'test.unlock', { targetName: s ? s.name : p2, testId: p1, note: await title(p1) });
      await ans('🔓 Ochildi'); return show(await studentView(env, p1, p2));
    }
    if (act === 'a5' || act === 'aX') {
      const m = act === 'a5' ? 5 : 10;
      const s = await fb(env, `sessions/${p1}/${p2}`);
      if (!s) return ans('Sessiya topilmadi', true);
      await fb(env, `sessions/${p1}/${p2}`, 'PATCH', { deadline: Math.max(s.deadline || Date.now(), Date.now()) + m * 60000, status: s.status === 'done' ? 'done' : 'active' });
      await tlog(env, a, 'test.addTime', { targetName: s.name, testId: p1, note: `+${m} daq` });
      await ans(`⏱ +${m} daqiqa`); return show(await studentView(env, p1, p2));
    }
    if (act === 'ta') {
      const ses = await fb(env, `sessions/${p1}`) || {};
      const up = {}; for (const [sid, s] of Object.entries(ses)) if (s.status === 'active' && s.deadline) up[`${sid}/deadline`] = Math.max(s.deadline, Date.now()) + 5 * 60000;
      if (Object.keys(up).length) await fb(env, `sessions/${p1}`, 'PATCH', up);
      await tlog(env, a, 'test.addTime', { targetName: `${Object.keys(up).length} o'quvchi`, testId: p1, note: '+5 daq (hammaga)' });
      await ans(`⏱ ${Object.keys(up).length} ta o'quvchiga +5 daqiqa`); return show(await testView(env, p1));
    }
    if (act === 'ff') {
      const s = await fb(env, `sessions/${p1}/${p2}`);
      if (s) await fb(env, `sessions/${p1}/${p2}`, 'PATCH', { status: 'done', finishedAt: { '.sv': 'timestamp' } });
      await tlog(env, a, 'test.forceFinish', { targetName: s ? s.name : p2, testId: p1 });
      await ans('⏹ Yakunlandi'); return show(await studentView(env, p1, p2));
    }
    if (act === 'rq') {   // tasdiq so'rash
      const s = await fb(env, `sessions/${p1}/${p2}`);
      await ans();
      return show({ text: `↺ <b>${nm(s && s.name)}</b> — qayta topshirishga ruxsat berilsinmi?\n\nJoriy urinish va natija o'chiriladi (nusxasi korzinkaga tushadi), o'quvchi testni boshidan boshlaydi.`,
        kb: [[{ text: '✅ Ha, ruxsat berish', callback_data: `rs:rr:${p1}:${p2}`.slice(0, 64) }, { text: '❌ Bekor', callback_data: `rs:sv:${p1}:${p2}`.slice(0, 64) }]] });
    }
    if (act === 'rr') {
      const [s, res, test] = await Promise.all([fb(env, `sessions/${p1}/${p2}`), fb(env, `results/${p1}/${p2}`), fb(env, `tests/${p1}`)]);
      if (!s) return ans('Sessiya topilmadi', true);
      const tr = Math.random().toString(36).slice(2, 14);
      await fb(env, `trash/${test.ownerUid || a.fb_uid}/${tr}`, 'PUT', { kind: 'session', title: `${s.name} — ${test.title}`, payload: JSON.stringify({ tid: p1, sid: p2, session: s, result: res || null }),
        deletedAt: Date.now(), deletedBy: a.fb_uid || 'telegram-bot', deletedByName: `${a.name} (Telegram)` });
      await fb(env, '', 'PATCH', { [`sessions/${p1}/${p2}`]: null, [`results/${p1}/${p2}`]: null });
      await tlog(env, a, 'test.retake', { targetName: s.name, testId: p1, note: test.title });
      await ans('↺ Ruxsat berildi');
      return show(await testView(env, p1));
    }
    // sozlamalar
    const test = await fb(env, `tests/${p1}`);
    if (!test) return ans('Test topilmadi', true);
    const s = test.settings || {};
    const up = {}; let note = '';
    if (act === 'st') { const v = +p2; const n = v === 0 ? 0 : Math.max(1, Math.min(600, (s.timeLimit || 0) + v)); up['settings/timeLimit'] = n; note = `vaqt: ${n || 'cheksiz'}`; }
    if (act === 'so' && ['off', 'warn', 'block'].includes(p2)) { up['settings/onLeave'] = p2; note = `chiqsa: ${p2}`; }
    if (act === 'sw') { const n = Math.max(0, Math.min(50, (s.maxWarn || 0) + +p2)); up['settings/maxWarn'] = n; note = `maxWarn: ${n}`; }
    if (act === 'su') { up['settings/unlockCode'] = !s.unlockCode; note = `kod: ${!s.unlockCode}`; }
    if (act === 'sc' || act === 'sO') { up.status = act === 'sc' ? 'closed' : 'open'; note = up.status; }
    if (!Object.keys(up).length) return ans();
    up.updatedAt = Date.now(); up.updatedBy = `${a.name} (Telegram)`;
    await fb(env, `tests/${p1}`, 'PATCH', up);
    await cdel('tests-list2');
    await tlog(env, a, 'test.edit', { targetName: test.title, testId: p1, note });
    await ans('✅ Saqlandi');
    return show(await settingsView(env, p1));
  } catch (e) {
    console.log(`test cb: ${e.message}`);
    return ans('Xato: ' + e.message.slice(0, 150), true);
  }
}

async function testsCmd(env, m, q) {
  const a = await testAdmin(env, m.chat.id);
  if (!a) return tg(env, 'sendMessage', { chat_id: m.chat.id, text: env.FB_SA ? 'Bu buyruq faqat admin uchun.' : "Testlarni boshqarish hali sozlanmagan (FB_SA kaliti yo'q)." });
  const v = await testsMenu(env, a, q);
  return tg(env, 'sendMessage', { chat_id: m.chat.id, text: v.text, parse_mode: 'HTML', reply_markup: { inline_keyboard: v.kb } });
}

// ---------- 🗂 Mavzu bo'yicha qidiruv: kanalda chiqqan postlar (data/dict/topics.json) ----------
const TOPICS = {
  ovqat: ['🍜 Ovqat va ichimlik', "ovqat taom yemoq yeyish ichmoq ichimlik non choy kofe sut suv go'sht guruch baliq tuxum meva olma sabzavot shirin muzqaymoq restoran oshxona nonushta tushlik qand shakar tuz pishir to'y och"],
  oila: ['👨‍👩‍👧 Oila va odamlar', "oila ota ona aka uka opa singil buva buvi bola farzand o'g'il qiz er xotin turmush do'st qarindosh odam kishi"],
  sayohat: ['✈️ Sayohat va transport', "sayohat mehmonxona aeroport samolyot poyezd avtobus taksi mashina velosiped yo'l bilet chipta xarita metro bekat vokzal safar chet"],
  vaqt: ['⏰ Vaqt va sana', "vaqt soat daqiqa kun hafta oy yil ertaga kecha bugun ertalab kechqurun payt sana dushanba seshanba chorshanba payshanba juma shanba yakshanba hozir oldin keyin"],
  pul: ["💰 Pul va xarid", "pul narx qimmat arzon sotib sotmoq do'kon bozor xarid yuan to'la karta chegirma"],
  maktab: ["🎓 Maktab va o'qish", "maktab dars o'qi o'quvchi talaba o'qituvchi sinf imtihon test kitob daftar universitet o'rgan savol javob vazifa til"],
  ish: ['💼 Ish va kasb', 'ish kasb kompaniya idora ofis xodim shifokor haydovchi ishchi rahbar maosh majlis'],
  soglik: ["🏥 Sog'liq va tana", "kasal shifokor kasalxona dori og'ri sog'liq sog'lom tana bosh ko'z qo'l oyoq tish isitma"],
  havo: ['🌤 Ob-havo va tabiat', "havo yomg'ir qor shamol issiq sovuq quyosh bulut fasl bahor yoz kuz qish daraxt gul tog' daryo dengiz osmon"],
  rang: ['🎨 Ranglar va kiyim', "rang qizil oq qora yashil ko'k sariq kiyim kiymoq ko'ylak shim poyabzal shapka"],
  hayvon: ['🐼 Hayvonlar', "hayvon mushuk qush panda sigir qo'y tovuq ilon yo'lbars kuchuk it"],
  uy: ['🏠 Uy va joylar', "uy xona eshik deraza stol stul karavot hojatxona shahar qishloq ko'cha bino joy"],
  his: ["😊 His-tuyg'ular", "xursand quvon xafa g'amgin sevmoq yoqtir qo'rq jahl charcha hayajon tinch baxt"],
  sport: ['⚽ Sport va dam olish', "sport futbol basketbol yugur suzmoq o'yin o'yna musiqa qo'shiq kino film rasm sayr dam"],
  madaniyat: ["🏮 Madaniyat va iboralar", '#chengyu #culture #slang #tarix #komiks #facts #internet madaniyat bayram an\'ana afsona maqol ibora'],
};
let TOPICS_CACHE = null;
async function topicsData(env) {
  if (TOPICS_CACHE && TOPICS_CACHE.at > Date.now() - 600e3) return TOPICS_CACHE.d;
  const r = await fetch(`https://raw.githubusercontent.com/${env.REPO}/main/data/dict/topics.json`, { cf: { cacheTtl: 600 } });
  const d = r.ok ? await r.json() : [];
  TOPICS_CACHE = { at: Date.now(), d };
  return d;
}
const normUz = (s) => String(s || '').toLowerCase().replace(/[ʼ‘’`ʻ]/g, "'").trim();
function kwMatch(text, kw) {
  if (kw.startsWith('#')) return false;
  const i = text.indexOf(kw);
  if (i < 0) return false;
  let j = i;
  while (j >= 0) {   // so'z boshidan: "it" → "itoat" emas, lekin "ichmoq" → "ich…" bo'ladi
    const before = j === 0 ? ' ' : text[j - 1];
    const after = text[j + kw.length] || ' ';
    if (!/[a-z'ʻ]/.test(before) && (kw.length >= 4 || !/[a-z']/.test(after))) return true;
    j = text.indexOf(kw, j + 1);
  }
  return false;
}
async function topicFind(env, key, q) {
  const d = await topicsData(env);
  if (key) {
    const kws = TOPICS[key][1].split(/\s+/);
    const types = kws.filter((k) => k.startsWith('#')).map((k) => k.slice(1));
    const sc = (x) => (types.includes(x.k) ? 3 : kws.some((k) => kwMatch(normUz(x.u), k)) ? 2 : kws.some((k) => kwMatch(x.s, k)) ? 1 : 0);
    return d.map((x) => [sc(x), x]).filter(([n]) => n).sort((p, r) => r[0] - p[0]).map(([, x]) => x);   // tarjimada uchraganlar birinchi
  }
  const nq = normUz(q);
  if (CJK.test(nq)) return d.filter((x) => x.s.includes(nq) || x.t.includes(nq));
  const sc = (x) => (kwMatch(normUz(x.u), nq) ? 2 : kwMatch(x.s, nq) ? 1 : 0);
  return d.map((x) => [sc(x), x]).filter(([n]) => n).sort((p, r) => r[0] - p[0]).map(([, x]) => x);
}
function topicsKb() {
  const ks = Object.keys(TOPICS);
  const kb = [];
  for (let i = 0; i < ks.length; i += 2) kb.push(ks.slice(i, i + 2).map((k) => ({ text: TOPICS[k][0], callback_data: `rs:mt:${k}:0` })));
  return kb;
}
function topicPage(env, title, found, off, cbBase) {
  const per = 12, page = found.slice(off, off + per);
  const ch = env.CHANNEL || 'xiaogou_hsk';
  const lines = page.map((x) => `• <a href="https://t.me/${ch}/${x.m}">${esc(x.t)}</a>${x.p ? ' <i>' + esc(x.p) + '</i>' : ''}${x.u ? ' — ' + esc(x.u) : ''}`);
  const nav = [];
  if (off > 0) nav.push({ text: '◀️ Oldingi', callback_data: `${cbBase}:${Math.max(0, off - per)}`.slice(0, 64) });
  if (off + per < found.length) nav.push({ text: `Keyingi ▶️ (${found.length - off - per})`, callback_data: `${cbBase}:${off + per}`.slice(0, 64) });
  const kb = []; if (nav.length) kb.push(nav);
  kb.push([{ text: '🗂 Mavzular', callback_data: 'rs:mt:_:0' }]);
  return { text: found.length ? `${title} — <b>${found.length}</b> ta post\n\n${lines.join('\n')}` : `${title}\n\nHozircha bu mavzuda post yo'q 🙈 Boshqa so'z bilan urinib ko'ring.`, kb };
}
async function topicCmd(env, m, q) {
  if (!q) return tg(env, 'sendMessage', { chat_id: m.chat.id, parse_mode: 'HTML', text: "🗂 <b>Kanaldagi postlar — mavzu bo'yicha</b>\n\nMavzuni tanlang yoki so'z bilan qidiring: <code>/mavzu choy</code>", reply_markup: { inline_keyboard: topicsKb() } });
  const found = await topicFind(env, null, q);
  const v = topicPage(env, `🔎 «${esc(q)}»`, found, 0, `rs:mq:${normUz(q).slice(0, 30)}`);
  return tg(env, 'sendMessage', { chat_id: m.chat.id, text: v.text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: { inline_keyboard: v.kb } });
}
async function onTopicCb(env, cq, act, a1, a2) {
  if (!(await role(env, cq.from.id))) return tg(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: "Avval botga kodingizni yuboring", show_alert: true });
  await tg(env, 'answerCallbackQuery', { callback_query_id: cq.id });
  let v;
  if (act === 'mt' && a1 === '_') v = { text: "🗂 <b>Kanaldagi postlar — mavzu bo'yicha</b>\n\nMavzuni tanlang yoki so'z bilan qidiring: <code>/mavzu choy</code>", kb: topicsKb() };
  else if (act === 'mt' && TOPICS[a1]) v = topicPage(env, TOPICS[a1][0], await topicFind(env, a1), +a2 || 0, `rs:mt:${a1}`);
  else if (act === 'mq') v = topicPage(env, `🔎 «${esc(a1)}»`, await topicFind(env, null, a1), +a2 || 0, `rs:mq:${a1}`);
  else return;
  if (cq.message) await tg(env, 'editMessageText', { chat_id: cq.message.chat.id, message_id: cq.message.message_id, text: v.text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: { inline_keyboard: v.kb } });
}

// ---------- 🔔 Testda bloklangan o'quvchi — adminlarga darhol xabar (cron har daqiqada) ----------
// Faol testlar (oxirgi tekshiruvda ishlayotgan/bloklangan bor) har daqiqada, qolganlari 12 tadan navbat bilan.
// 6 soatdan eski bloklar e'lon qilinmaydi. Takrorlanmasligi uchun dict_events (kind=lock_alert) ga yoziladi.
async function adminChats(env) {
  const hit = await cget('admin-chats');
  if (hit) return JSON.parse(hit);
  const ad = await sbq(env, 'teachers?role=eq.admin&select=id') || [];
  const ls = ad.length ? (await sbq(env, `tg_links?teacher_id=in.(${ad.map((x) => x.id).join(',')})&chat_id=not.is.null&select=chat_id`) || []) : [];
  const out = [...new Set(ls.map((x) => x.chat_id))];
  await cput('admin-chats', JSON.stringify(out), 600);
  return out;
}

async function lockWatch(env) {
  if (!env.FB_SA || !env.HSKX_SERVICE_KEY) return;
  const open = (await testList(env)).filter((x) => x.s === 'open');
  if (!open.length) return;
  const B = 12, nb = Math.ceil(open.length / B), idx = Math.floor(Date.now() / 60000) % nb;
  const hot = JSON.parse((await cget('hot-tests')) || '[]');
  const byId = Object.fromEntries(open.map((x) => [x.id, x]));
  const ids = [...new Set(hot.filter((id) => byId[id]).concat(open.slice(idx * B, idx * B + B).map((x) => x.id)))].slice(0, 30);
  const newHot = new Set(hot.filter((id) => byId[id] && !ids.includes(id)));
  const fresh = Date.now() - 6 * 3600e3;
  const alerts = [];
  await Promise.all(ids.map(async (tid) => {
    const ses = await fb(env, `sessions/${tid}`).catch(() => null) || {};
    for (const [sid, s] of Object.entries(ses)) {
      if ((s.status === 'active' || s.status === 'locked') && (s.startedAt || 0) > fresh) newHot.add(tid);
      if (s.status === 'locked' && (s.startedAt || 0) > fresh) alerts.push({ tid, sid, s, key: `${tid}/${sid}/${s.violations || 0}` });
    }
  }));
  await cput('hot-tests', JSON.stringify([...newHot].slice(0, 20)), 900);
  if (!alerts.length) return;
  const chats = await adminChats(env);
  if (!chats.length) return;
  for (const a of alerts) {
    if (await cget(`la-${a.key}`)) continue;
    const seen = await sbq(env, `dict_events?kind=eq.lock_alert&info=eq.${encodeURIComponent(a.key)}&select=id&limit=1`) || [];
    await cput(`la-${a.key}`, 1, 86400);
    if (seen.length) continue;
    await logEv(env, { kind: 'lock_alert', info: a.key });
    const t = byId[a.tid] || {};
    const text = `🔒 <b>${nm(a.s.name)}</b> testda bloklandi\n🧪 ${nm(t.t)}${t.n ? ` · <i>${nm(t.n)}</i>` : ''}${a.s.violations ? `\n⚠️ Testdan chiqishlar: ${a.s.violations}` : ''}\n✍️ Javoblar: ${Object.keys(a.s.answers || {}).length}`;
    const kb = [[{ text: '🔓 Blokdan chiqarish', callback_data: `rs:u1:${a.tid}:${a.sid}`.slice(0, 64) }, { text: '👁 Test', callback_data: `rs:tv:${a.tid}` }]];
    for (const c of chats) await tg(env, 'sendMessage', { chat_id: c, text, parse_mode: 'HTML', reply_markup: { inline_keyboard: kb } });
  }
}

// ---------- 📋 /davomat — Laoshi Zhuli davomati botdan (attendance/{gid}/{k}) ----------
// k = "YYYY-MM-DD" yoki "YYYY-MM-DD_2". Tugma bosilganda holat aylanadi: — → ✅ keldi → ⏰ kechikdi → ❌ kelmadi → —
async function teacherFb(env, chat) {
  const t = await teacherOf(env, chat);
  if (!t) return null;
  const x = (await sbq(env, `teachers?id=eq.${t.id}&select=fb_uid&limit=1`) || [])[0] || {};
  return { ...t, fb_uid: x.fb_uid || null };
}
const todayKey = () => new Date(Date.now() + 5 * 3600e3).toISOString().slice(0, 10);
const ATT_IC = { p: '✅', l: '⏰', a: '❌', e: '🟦' };
const ATT_NEXT = { '': 'p', p: 'l', l: 'a', a: '', e: 'p' };
const canGroup = (t, g) => t.role === 'admin' || (t.fb_uid && (g.o === t.fb_uid || g.m.includes(t.fb_uid)));

async function attGroupsMenu(env, t) {
  const gs = await fbGroups(env);
  const mine = Object.entries(gs).filter(([, g]) => t.fb_uid && (g.o === t.fb_uid || g.m.includes(t.fb_uid))).sort((p, r) => p[1].n.localeCompare(r[1].n));
  const kb = mine.map(([gid, g]) => [{ text: `👥 ${g.n}`, callback_data: `rs:dg:${gid}` }]);
  if (t.role === 'admin') kb.push([{ text: '📂 Boshqa guruhlar', callback_data: 'rs:dO' }]);
  return { text: `📋 <b>Davomat</b> — ${todayKey().split('-').reverse().join('.')}\n\nGuruhni tanlang.${mine.length ? '' : "\n\nSizga biriktirilgan guruh topilmadi."}`, kb };
}

async function attView(env, gid, k) {
  const [gs, studs, day] = await Promise.all([fbGroups(env), fb(env, `groupStudents/${gid}`), fb(env, `attendance/${gid}/${k}`)]);
  const g = gs[gid] || { n: gid };
  const rec = (day && day.rec) || {}, meta = (day && day.meta) || {};
  const list = Object.entries(studs || {}).filter(([, s]) => !s.frozen).sort((p, r) => String(p[1].name).localeCompare(String(r[1].name)));
  const cnt = { p: 0, l: 0, a: 0, e: 0, n: 0 };
  for (const [sid] of list) { const st = (rec[sid] || {}).st; if (st) cnt[st]++; else cnt.n++; }
  const [d, n] = k.split('_');
  const closed = meta.open === false && meta.closedAt;
  const text = `📋 <b>${nm(g.n)}</b> · ${d.split('-').reverse().join('.')}${n ? ` · ${n}-dars` : ''}${closed ? ' · 🔒 yakunlangan' : ''}
✅ ${cnt.p} · ⏰ ${cnt.l} · ❌ ${cnt.a}${cnt.e ? ` · 🟦 ${cnt.e}` : ''} · ▫️ ${cnt.n} belgilanmagan

<i>Bosganda: ▫️ → ✅ keldi → ⏰ kechikdi → ❌ kelmadi</i>`;
  const kb = [];
  for (let i = 0; i < list.length && i < 80; i += 2) kb.push(list.slice(i, i + 2).map(([sid, s]) => ({
    text: `${ATT_IC[(rec[sid] || {}).st] || '▫️'} ${String(s.name || sid).slice(0, 20)}`, callback_data: `rs:da:${gid}:${k}:${sid}`.slice(0, 64) })));
  if (cnt.n) kb.push([{ text: `✅ Qolgan ${cnt.n} kishi — keldi`, callback_data: `rs:dA:${gid}:${k}` }]);
  kb.push([{ text: closed ? '🔓 Qayta ochish' : '⏹ Yakunlash', callback_data: `rs:${closed ? 'dR' : 'dF'}:${gid}:${k}` }, { text: '🔄', callback_data: `rs:dv:${gid}:${k}` },
    { text: n ? '1-dars' : '2-dars', callback_data: `rs:dv:${gid}:${n ? d : d + '_2'}` }]);
  return { text, kb, g, list, rec, meta };
}

async function attMeta(env, gid, k, t, meta) {
  const gs = await fbGroups(env);
  const [d, n] = k.split('_');
  const up = { ownerUid: meta.ownerUid || (gs[gid] || {}).o || t.fb_uid, date: d, lesson: +(n || 1), lateMin: meta.lateMin != null ? meta.lateMin : 10 };
  if (!meta.startedAt) up.startedAt = Date.now();
  await fb(env, `attendance/${gid}/${k}/meta`, 'PATCH', up);
}

async function attCmd(env, m) {
  const t = await teacherFb(env, m.from ? m.from.id : m.chat.id);
  const priv = m.chat.type === 'private';
  if (!t) return priv ? tg(env, 'sendMessage', { chat_id: m.chat.id, text: "Bu buyruq faqat HSK Xotira o'qituvchilari uchun." }) : null;
  if (!env.FB_SA) return tg(env, 'sendMessage', { chat_id: m.chat.id, text: "Davomat hali sozlanmagan (Firebase kaliti yo'q)." });
  let v;
  if (!priv) {   // guruh chati: HSK Xotira'da shu chatga ulangan guruh
    const gc = (await sbq(env, `group_chats?chat_id=eq.${m.chat.id}&select=group_code&limit=1`) || [])[0];
    const sg = gc ? (await sbq(env, `groups?code=eq.${encodeURIComponent(gc.group_code)}&select=zhuli_gid&limit=1`) || [])[0] : null;
    const gs = await fbGroups(env);
    if (!sg || !sg.zhuli_gid || !gs[sg.zhuli_gid]) return tg(env, 'sendMessage', { chat_id: m.chat.id, text: "Bu chat Laoshi Zhuli guruhiga ulanmagan. Botda /davomat yozib, guruhni tanlang." });
    if (!canGroup(t, gs[sg.zhuli_gid])) return tg(env, 'sendMessage', { chat_id: m.chat.id, text: 'Bu guruh sizga biriktirilmagan.' });
    v = await attView(env, sg.zhuli_gid, todayKey());
  } else v = await attGroupsMenu(env, t);
  return tg(env, 'sendMessage', { chat_id: m.chat.id, text: v.text, parse_mode: 'HTML', reply_markup: { inline_keyboard: v.kb } });
}

async function onAttCb(env, cq, act, gid, k, sid) {
  const ans = (text, alert = false) => tg(env, 'answerCallbackQuery', { callback_query_id: cq.id, ...(text ? { text, show_alert: alert } : {}) });
  const t = await teacherFb(env, cq.from.id);
  if (!t) return ans("Faqat o'qituvchilar uchun", true);
  const show = (v) => cq.message && tg(env, 'editMessageText', { chat_id: cq.message.chat.id, message_id: cq.message.message_id, text: v.text, parse_mode: 'HTML', reply_markup: { inline_keyboard: v.kb } });
  try {
    if (act === 'dM') { await ans(); return show(await attGroupsMenu(env, t)); }
    if (act === 'dO') {
      if (t.role !== 'admin') return ans('Faqat admin uchun', true);
      const gs = await fbGroups(env);
      const kb = Object.entries(gs).filter(([, g]) => !(t.fb_uid && (g.o === t.fb_uid || g.m.includes(t.fb_uid)))).sort((p, r) => p[1].n.localeCompare(r[1].n))
        .slice(0, 60).map(([id, g]) => [{ text: `👥 ${g.n}`, callback_data: `rs:dg:${id}` }]);
      kb.push([{ text: '⬅️ Mening guruhlarim', callback_data: 'rs:dM' }]);
      await ans(); return show({ text: '📂 <b>Boshqa guruhlar</b>', kb });
    }
    const gs = await fbGroups(env);
    if (!gs[gid]) return ans('Guruh topilmadi', true);
    if (!canGroup(t, gs[gid])) return ans('Bu guruh sizga biriktirilmagan', true);
    if (act === 'dg') { await ans(); return show(await attView(env, gid, todayKey())); }
    if (act === 'dv') { await ans(); return show(await attView(env, gid, k)); }
    const cur = await attView(env, gid, k);
    const by = t.fb_uid || 'telegram-bot';
    if (act === 'da') {
      const s = (cur.list.find(([id]) => id === sid) || [])[1];
      if (!s) return ans("O'quvchi topilmadi", true);
      const nx = ATT_NEXT[(cur.rec[sid] || {}).st || ''];
      if (nx) { await attMeta(env, gid, k, t, cur.meta); await fb(env, `attendance/${gid}/${k}/rec/${sid}`, 'PATCH', { st: nx, at: { '.sv': 'timestamp' }, via: 'hand', n: s.name, by }); }
      else await fb(env, `attendance/${gid}/${k}/rec/${sid}`, 'DELETE');
      await ans(`${s.name}: ${nx ? { p: '✅ keldi', l: '⏰ kechikdi', a: '❌ kelmadi' }[nx] : '▫️ belgisiz'}`);
    } else if (act === 'dA') {
      const up = {};
      for (const [id, s] of cur.list) if (!cur.rec[id]) up[`${id}`] = { st: 'p', at: { '.sv': 'timestamp' }, via: 'hand', n: s.name, by };
      await attMeta(env, gid, k, t, cur.meta);
      if (Object.keys(up).length) await fb(env, `attendance/${gid}/${k}/rec`, 'PATCH', up);
      await ans(`✅ ${Object.keys(up).length} kishi — keldi`);
    } else if (act === 'dF') {
      const up = { [`attendance/${gid}/${k}/meta/open`]: false, [`attendance/${gid}/${k}/meta/closedAt`]: Date.now(), [`attTokens/${gid}/${k}`]: null, [`attTickets/${gid}/${k}`]: null };
      let n = 0;
      for (const [id, s] of cur.list) if (!cur.rec[id]) { up[`attendance/${gid}/${k}/rec/${id}`] = { st: 'a', at: Date.now(), via: 'hand', n: s.name, by }; n++; }
      await attMeta(env, gid, k, t, cur.meta);
      await fb(env, '', 'PATCH', up);
      await fb(env, 'logs', 'POST', { at: { '.sv': 'timestamp' }, action: 'att.finish', byUid: by, byName: `${t.name} (Telegram)`, byEmail: '', targetName: gs[gid].n, groupId: gid, note: k });
      await ans(`⏹ Yakunlandi${n ? ` · ${n} kishi ❌ deb belgilandi` : ''}`);
    } else if (act === 'dR') {
      await fb(env, `attendance/${gid}/${k}/meta`, 'PATCH', { closedAt: null });
      await ans('🔓 Qayta ochildi');
    }
    return show(await attView(env, gid, k));
  } catch (e) {
    console.log(`att: ${e.message}`);
    return ans('Xato: ' + e.message.slice(0, 150), true);
  }
}

// ---------- 📝 /reja — HSK dars rejasi (Laoshi Zhuli ma'lumotlari: tools/lesson-words.json, ppt/dialogs/hskN.json) ----------
const LZ_RAW = 'https://raw.githubusercontent.com/darsliklar/laoshi-zhuli/main';
const RJ = {};
async function lzJson(path) {
  if (RJ[path] && RJ[path].at > Date.now() - 6 * 3600e3) return RJ[path].d;
  const r = await fetch(`${LZ_RAW}/${path}`, { cf: { cacheTtl: 21600 } });
  const d = r.ok ? await r.json() : null;
  RJ[path] = { at: Date.now(), d };
  return d;
}
async function lessonData(lv, ls) {
  const words = await lzJson('tools/lesson-words.json') || [];
  const first = {};   // so'z birinchi marta qaysi darsda chiqqan
  for (const [l, s, h] of words) if (l === lv && (!first[h] || s < first[h])) first[h] = s;
  const inLs = words.filter((w) => w[0] === lv && w[1] === ls);
  const seen = new Set(), fresh = [], again = [];
  for (const w of inLs) { if (seen.has(w[2])) continue; seen.add(w[2]); (first[w[2]] === ls ? fresh : again).push({ h: w[2], p: w[3], u: w[4] }); }
  const prev = []; const ps = new Set();
  for (const w of words) if (w[0] === lv && w[1] === ls - 1 && !ps.has(w[2])) { ps.add(w[2]); prev.push({ h: w[2], p: w[3], u: w[4] }); }
  const lessons = new Set(words.filter((w) => w[0] === lv).map((w) => w[1]));
  const dl = lv <= 3 ? (await lzJson(`ppt/dialogs/hsk${lv}.json`) || []).find((x) => x.lesson === ls) : null;
  return { fresh, again, prev, dl, max: Math.max(0, ...lessons) };
}
function rejaLevels() {
  return { text: "📝 <b>Dars rejasi</b>\n\nHSK darajasini tanlang. Yoki to'g'ridan-to'g'ri: <code>/reja HSK1 9</code>",
    kb: [[1, 2, 3].map((l) => ({ text: `HSK ${l}`, callback_data: `rs:rL:${l}` })), [4, 5, 6].map((l) => ({ text: `HSK ${l}`, callback_data: `rs:rL:${l}` }))] };
}
async function rejaLessons(lv) {
  const words = await lzJson('tools/lesson-words.json') || [];
  const ls = [...new Set(words.filter((w) => w[0] === lv).map((w) => w[1]))].sort((a, b) => a - b);
  const dls = lv <= 3 ? (await lzJson(`ppt/dialogs/hsk${lv}.json`) || []) : [];
  const kb = [];
  for (let i = 0; i < ls.length; i += 4) kb.push(ls.slice(i, i + 4).map((n) => ({ text: `${n}-dars`, callback_data: `rs:rP:${lv}:${n}` })));
  kb.push([{ text: '⬅️ Darajalar', callback_data: 'rs:rL:0' }]);
  const titles = dls.slice(0, 20).map((d) => `${d.lesson}. ${esc(d.title)}`).join('\n');   // ro'yxatda qisqa; rejaning o'zida pinyin bor
  return { text: `📝 <b>HSK ${lv}</b> — darsni tanlang${titles ? `\n\n${titles}` : ''}`, kb };
}
const shuffle = (a, seed) => { const r = a.slice(); let s = seed; for (let i = r.length - 1; i > 0; i--) { s = (s * 9301 + 49297) % 233280; const j = Math.floor((s / 233280) * (i + 1)); [r[i], r[j]] = [r[j], r[i]]; } return r; };
const wline = (w) => `• <b>${esc(w.h)}</b> <i>${esc(w.p)}</i> — ${esc(w.u)}`;

/** Grammatika: har bir mavzu o'z so'zi birinchi chiqqan darsda (data/dict/grammar.json) */
async function rejaGrammar(env, lv, ls) {
  const g = await getJSON(env, 'data/dict/grammar.json').catch(() => []);
  const words = await lzJson('tools/lesson-words.json') || [];
  if (!Array.isArray(g) || !g.length) return [];
  const out = [];
  for (const x of g) {
    let best = null;
    for (const w of words) if (x.w.includes(w[2]) && (!best || w[0] < best[0] || (w[0] === best[0] && w[1] < best[1]))) best = w;
    if (best && best[0] === lv && best[1] === ls) out.push(x);
  }
  return out;
}
const gline = (x) => `▫️ <b>${esc(x.t)}</b>\n<code>${esc(x.f)}</code>\n${esc(x.e)}\n${x.ex.map((e) => `  ${esc(e[0])}\n  <i>${esc(e[1])}</i> — ${esc(e[2])}`).join('\n')}`;

/** Reja matni: bir nechta xabar (Telegram 4096 belgi chegarasi) */
async function rejaPlan(env, lv, ls) {
  const { fresh, again, prev, dl, max } = await lessonData(lv, ls);
  if (!fresh.length && !again.length && !dl) return [{ text: `HSK ${lv} · ${ls}-dars topilmadi.`, kb: [[{ text: '⬅️ Darslar', callback_data: `rs:rL:${lv}` }]] }];
  const all = fresh.concat(again);
  const title = dl ? `${esc(dl.title)}\n<i>${esc(await pinyinOf(env, dl.title))}</i>` : '';
  const msgs = [];
  // 1-xabar: sarlavha, vaqt, takrorlash, yangi so'zlar
  let a = `📝 <b>Dars rejasi · HSK ${lv} · ${ls}-dars</b>${title ? `\n${title}` : ''}\n
⏱ <b>Vaqt taqsimoti (80 daq)</b>
1️⃣ Takrorlash — 10 daq
2️⃣ Yangi so'zlar — 20 daq
3️⃣ Matn (dialog) — 20 daq
4️⃣ Mashqlar — 20 daq
5️⃣ Xulosa va uyga vazifa — 10 daq\n`;
  if (prev.length) a += `\n🔁 <b>1. Takrorlash</b> (${ls - 1}-dars so'zlaridan)\n${shuffle(prev, ls * 7).slice(0, 6).map(wline).join('\n')}\n<i>Ustoz o'zbekchasini aytadi — o'quvchilar xitoychasini aytadi/yozadi.</i>\n`;
  a += `\n🆕 <b>2. Yangi so'zlar</b> (${fresh.length} ta)\n${fresh.map(wline).join('\n')}`;
  if (again.length) a += `\n\n♻️ <b>Qayta uchraydigan so'zlar</b> (${again.length})\n${again.map((w) => `${esc(w.h)} <i>${esc(w.p)}</i>`).join(' · ')}`;
  msgs.push(a);
  // Grammatika
  const gr = await rejaGrammar(env, lv, ls);
  if (gr.length) msgs.push(`📐 <b>Grammatika</b> (${gr.length} ta mavzu)\n\n${gr.map(gline).join('\n\n')}\n\n<i>Ustoz qolipni doskaga yozadi → misollarni o'qiydi → o'quvchilar shu qolipda 2 tadan gap tuzadi.</i>`);
  // 2-xabar: dialoglar
  if (dl && dl.texts && dl.texts.length) {
    let b = `💬 <b>3. Matn</b>\n`;
    for (const tx of dl.texts) {
      b += `\n<b>课文 ${tx.text_number}</b>${tx.context ? `\n<i>${esc(tx.context)}</i>${tx.context_pinyin ? `\n<i>${esc(tx.context_pinyin)}</i>` : ''}` : ''}\n`;
      b += tx.lines.map((l) => `${esc(l.speaker)}: ${esc(l.text)}\n      <i>${esc(l.pinyin || '')}</i>`).join('\n') + '\n';
    }
    b += `\n<i>Ish tartibi: 1) ustoz o'qiydi → 2) xor bo'lib takrorlash → 3) juftlikda rollarda o'qish → 4) savol-javob.</i>`;
    msgs.push(b);
  }
  // 3-xabar: mashqlar va uyga vazifa
  const pick = shuffle(fresh.length ? fresh : all, ls * 13 + lv);
  const m6 = pick.slice(0, 6);
  const letters = 'ABCDEF';
  const uz6 = shuffle(m6, ls * 31);
  let c = `✍️ <b>4. Mashqlar</b>\n\n<b>A) Moslashtiring</b> (so'z — ma'no)\n${m6.map((w, i) => `${i + 1}. ${esc(w.h)} <i>${esc(w.p)}</i>`).join('\n')}\n${uz6.map((w, i) => `${letters[i]}) ${esc(w.u)}`).join('\n')}\n<tg-spoiler>Javob: ${m6.map((w, i) => `${i + 1}–${letters[uz6.indexOf(w)]}`).join(', ')}</tg-spoiler>\n`;
  // Bo'sh joy: dialog gaplaridan yangi so'z qatnashganlari
  const lines = dl ? dl.texts.flatMap((t) => t.lines) : [];
  const gaps = [];
  for (const l of lines) {
    const w = fresh.filter((x) => x.h.length >= 2 && l.text.includes(x.h)).sort((p, q) => q.h.length - p.h.length)[0];
    if (w && !gaps.some((g) => g.w.h === w.h)) gaps.push({ l, w });
    if (gaps.length >= 4) break;
  }
  if (gaps.length) {
    c += `\n<b>B) Bo'sh joyni to'ldiring</b>\n${gaps.map((g, i) => `${i + 1}. ${esc(g.l.text.replace(g.w.h, '＿＿'))}`).join('\n')}\n<i>So'zlar: ${shuffle(gaps.map((g) => g.w.h), ls).map(esc).join(' · ')}</i>\n<tg-spoiler>Javob: ${gaps.map((g, i) => `${i + 1}) ${esc(g.w.h)}`).join(', ')}</tg-spoiler>\n`;
  }
  c += `\n<b>C) Tarjima qiling</b> (o'zbekchadan)\n${pick.slice(6, 10).map((w, i) => `${i + 1}. ${esc(w.u)}`).join('\n')}\n<tg-spoiler>${pick.slice(6, 10).map((w, i) => `${i + 1}) ${esc(w.h)} ${esc(w.p)}`).join(', ')}</tg-spoiler>\n`;
  if (lines.length) c += `\n<b>D) Rolli o'yin</b>\nJuftlikda dialogni o'z ismlaringiz va ma'lumotlaringiz bilan qayta tuzing (2–3 daq).\n`;
  c += `\n🏠 <b>5. Uyga vazifa</b>
• Yangi so'zlarni har birini 3 martadan yozing (ieroglif + pinyin)
• Shu so'zlardan 3 ta gap tuzing: ${pick.slice(0, 3).map((w) => esc(w.h)).join(', ')}
• Dialogni ovoz chiqarib 3 marta o'qing va ovozli xabar qilib yuboring
• HSK Xotira'da ${ls}-dars so'zlarini mashq qiling`;
  if (ls < max) c += `\n\n➡️ Keyingi dars: ${ls + 1}-dars`;
  msgs.push(c);
  const nav = [[{ text: '🧪 Test yaratish', callback_data: `rs:rT:${lv}:${ls}` }, ...(lv <= 3 ? [{ text: '🔊 Dialog audiosi', callback_data: `rs:rA:${lv}:${ls}` }] : [])], [...(ls > 1 ? [{ text: `◀️ ${ls - 1}-dars`, callback_data: `rs:rP:${lv}:${ls - 1}` }] : []), ...(ls < max ? [{ text: `${ls + 1}-dars ▶️`, callback_data: `rs:rP:${lv}:${ls + 1}` }] : [])],
    [{ text: '📚 Darslar', callback_data: `rs:rL:${lv}` }]].filter((r) => r.length);
  return msgs.map((t, i) => ({ text: t, kb: i === msgs.length - 1 ? nav : null }));
}
async function rejaSend(env, chat, parts) {
  for (const p of parts) {
    let t = p.text;
    while (t.length > 4000) {   // juda uzun bo'lsa — qatordan bo'lamiz
      const cut = t.lastIndexOf('\n', 3900);
      await tg(env, 'sendMessage', { chat_id: chat, text: t.slice(0, cut), parse_mode: 'HTML' });
      t = t.slice(cut + 1);
    }
    await tg(env, 'sendMessage', { chat_id: chat, text: t, parse_mode: 'HTML', ...(p.kb ? { reply_markup: { inline_keyboard: p.kb } } : {}) });
  }
}
async function rejaCmd(env, m, arg) {
  if (!(await teacherOf(env, m.chat.id))) return tg(env, 'sendMessage', { chat_id: m.chat.id, text: "Bu buyruq faqat HSK Xotira o'qituvchilari uchun." });
  const mm = String(arg || '').match(/(\d)\D+(\d{1,2})/);
  if (!mm) { const v = rejaLevels(); return tg(env, 'sendMessage', { chat_id: m.chat.id, text: v.text, parse_mode: 'HTML', reply_markup: { inline_keyboard: v.kb } }); }
  return rejaSend(env, m.chat.id, await rejaPlan(env, +mm[1], +mm[2]));
}
async function onRejaCb(env, cq, act, a1, a2) {
  if (!(await teacherOf(env, cq.from.id))) return tg(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: "Faqat o'qituvchilar uchun", show_alert: true });
  await tg(env, 'answerCallbackQuery', { callback_query_id: cq.id });
  const edit = (v) => cq.message && tg(env, 'editMessageText', { chat_id: cq.message.chat.id, message_id: cq.message.message_id, text: v.text, parse_mode: 'HTML', reply_markup: { inline_keyboard: v.kb } });
  if (act === 'rL') return edit(+a1 ? await rejaLessons(+a1) : rejaLevels());
  if (act === 'rP') return rejaSend(env, cq.from.id, await rejaPlan(env, +a1, +a2));
}

// /reja → 🧪 test (Laoshi Zhuli qoralama) va 🔊 dialog audiosi
const rid = (n) => Array.from({ length: n }, () => 'abcdefghjkmnpqrstuvwxyz23456789'[Math.floor(Math.random() * 31)]).join('');
async function rejaTest(env, t, lv, ls) {
  const words = await lzJson('tools/lesson-words.json') || [];
  const { fresh, again } = await lessonData(lv, ls);
  const pool = fresh.length >= 4 ? fresh : fresh.concat(again);
  if (pool.length < 4) return { ok: false, msg: "Bu darsda test uchun so'z yetarli emas (kamida 4 ta kerak)." };
  const lvAll = []; const seen = new Set();
  for (const w of words) if (w[0] === lv && !seen.has(w[2])) { seen.add(w[2]); lvAll.push({ h: w[2], p: w[3], u: w[4] }); }
  const others = (w, k) => { const u = new Set([w[k]]); return shuffle(lvAll.filter((x) => x.h !== w.h), w.h.charCodeAt(0) + ls).filter((x) => !u.has(x[k]) && u.add(x[k])).slice(0, 3); };
  const pick = shuffle(pool, lv * 100 + ls);
  const qs = {}, keys = {}, order = [];
  const add = (q, key) => { let id; do { id = 'q' + rid(6); } while (qs[id]); qs[id] = q; keys[id] = key; order.push(id); };
  const mk = (w, k, label) => { const opts = shuffle([w, ...others(w, k)], Math.floor(Math.random() * 233280)); return { opts: opts.map((x) => x[k]), c: opts.indexOf(w), label }; };
  pick.slice(0, 4).forEach((w) => { const m = mk(w, 'u'); add({ type: 'single', text: `${w.h} (${w.p}) — ma'nosi qaysi?`, options: m.opts }, { c: m.c }); });
  pick.slice(4, 7).forEach((w) => { const m = mk(w, 'h'); add({ type: 'single', text: `«${w.u}» xitoychasi qaysi?`, options: m.opts }, { c: m.c }); });
  pick.slice(7, 10).forEach((w) => add({ type: 'pinyin', text: `${w.h} — pinyinini yozing (ohang bilan)` }, { accepted: [w.p] }));
  const tid = rid(10), now = Date.now();
  const title = `HSK ${lv} / ${ls}-DARS — so'zlar`;
  const settings = { timeLimit: 15, attempts: 1, shuffleQ: true, shuffleOpt: true, oneByOne: false, allowBack: true, onLeave: 'warn', maxWarn: 3,
    unlockCode: true, fullscreen: false, noCopy: true, showScore: 'now', showAnswers: 'end', maxScore: 100, partial: false, requireTones: true,
    tolerance: 3, grid: 'tian', hintAfter: 3, criteria: [{ min: 86, grade: '5' }, { min: 71, grade: '4' }, { min: 56, grade: '3' }, { min: 0, grade: '2' }] };
  const doc = { title, desc: `${ls}-dars yangi so'zlari bo'yicha ${order.length} ta savol. @rest_osbot /reja orqali yaratildi.`, groupId: null, status: 'draft',
    startAt: null, endAt: null, settings, order, questions: qs, ownerUid: t.fb_uid, ownerName: t.name, createdAt: now, updatedAt: now, updatedBy: null, shared: null, sourceId: null };
  const pin = String(Math.floor(1000 + Math.random() * 9000));
  await fb(env, '', 'PATCH', { [`tests/${tid}`]: doc, [`testKeys/${tid}`]: { answers: keys, pin } });
  await fb(env, 'logs', 'POST', { at: { '.sv': 'timestamp' }, action: 'test.create', byUid: t.fb_uid, byName: `${t.name} (Telegram)`, byEmail: '', targetName: title, testId: tid, note: `${order.length} savol (bot)` });
  await cdel('tests-list2');
  return { ok: true, tid, title, n: order.length };
}

async function onReja2Cb(env, cq, act, lv, ls) {
  const ans = (text, alert = false) => tg(env, 'answerCallbackQuery', { callback_query_id: cq.id, ...(text ? { text, show_alert: alert } : {}) });
  if (act === 'rA') {
    const idx = await getJSON(env, 'data/dict/reja_audio.json');
    const a = idx[`${lv}-${ls}`];
    if (!a) return ans(lv > 3 ? "HSK 4–6 darslari uchun dialog matni yo'q" : 'Audio hali tayyorlanmagan — birozdan keyin urinib ko\'ring', true);
    await ans('🔊 Yuborilmoqda…');
    const r = await tg(env, 'sendVoice', { chat_id: cq.from.id, voice: `${env.SITE}/${a.f}`, caption: `🔊 HSK ${lv} · ${ls}-dars — dialoglar\n${a.t || ''}${a.s ? ` · ${Math.floor(a.s / 60)}:${String(a.s % 60).padStart(2, '0')}` : ''}\n\nGuruhga uyga tinglash vazifasi qilib forward qiling.` });
    if (!r.ok) await tg(env, 'sendAudio', { chat_id: cq.from.id, audio: `${env.SITE}/${a.f}`, title: `HSK ${lv} · ${ls}-dars`, performer: 'Laoshi Zhuli' });
    return;
  }
  if (act === 'rT') {
    if (!env.FB_SA) return ans("Firebase kaliti yo'q", true);
    const t = await teacherFb(env, cq.from.id);
    if (!t || !t.fb_uid) return ans("Laoshi Zhuli hisobingiz HSK Xotira'ga bog'lanmagan", true);
    await ans('🧪 Test tuzilmoqda…');
    const r = await rejaTest(env, t, +lv, +ls);
    if (!r.ok) return tg(env, 'sendMessage', { chat_id: cq.from.id, text: r.msg });
    return tg(env, 'sendMessage', { chat_id: cq.from.id, parse_mode: 'HTML', text: `🧪 <b>${esc(r.title)}</b> — qoralama tayyor (${r.n} ta savol: 4 ta ma'no, 3 ta ieroglif, 3 ta pinyin)\n\nLaoshi Zhuli → Topshiriqlar ro'yxatida turibdi. Ko'rib chiqing, guruhni tanlang va «Ochish» ni bosing. Botdagi /testlar orqali ham boshqarish mumkin.`,
      reply_markup: { inline_keyboard: [[{ text: "📚 Laoshi Zhuli'da ochish", url: 'https://darsliklar.github.io/laoshi-zhuli/laoshi/#tests' }]] } });
  }
}

// ---------- 📊 /hisobot — laoshilar: yangi kelgan, ketgan, yangilarning darsi, ketib qolayotganlar ----------
const DAY = 864e5;
const dkey = (ms) => new Date(ms + 5 * 3600e3).toISOString().slice(0, 10);
const ddm = (k) => k.slice(8, 10) + '.' + k.slice(5, 7);
async function fbLogsSince(env, since) {
  const r = await fbq(env, 'logs', `orderBy=%22at%22&startAt=${since}`).catch(() => null) || {};
  return Object.values(r);
}
// fb() yo'lga .json qo'shadi — so'rov parametrlari uchun alohida
async function fbq(env, path, query) {
  const res = await fetch(`${FB}/${path}.json?${query}`, { headers: { Authorization: `Bearer ${await fbToken(env)}` } });
  if (!res.ok) throw new Error(`Firebase ${res.status}`);
  return res.json();
}

async function groupReport(env, gid, g, since, logs) {
  const from = dkey(Math.min(since, Date.now() - 60 * DAY));
  const [studs, att] = await Promise.all([fb(env, `groupStudents/${gid}`), fbq(env, `attendance/${gid}`, `orderBy=%22$key%22&startAt=%22${from}%22`).catch(() => ({}))]);
  const S = studs || {}, A = att || {};
  const lessons = Object.keys(A).filter((k) => A[k] && (A[k].rec || A[k].meta)).sort();
  const sinceK = dkey(since);
  const came = (sid, fromK) => { let held = 0, c = 0; for (const k of lessons) { if (k.slice(0, 10) < fromK) continue; held++; const st = ((A[k].rec || {})[sid] || {}).st; if (st === 'p' || st === 'l') c++; } return { held, c }; };
  const streak = (sid) => { let n = 0; for (const k of lessons.slice().reverse()) { const st = ((A[k].rec || {})[sid] || {}).st; if (!st) continue; if (st === 'a') n++; else break; } return n; };
  const active = Object.entries(S).filter(([, s]) => !s.frozen);
  const fresh = Object.entries(S).filter(([, s]) => (s.addedAt || 0) >= since)
    .map(([sid, s]) => ({ sid, n: s.name, at: s.addedAt, ...came(sid, dkey(s.addedAt)), frozen: !!s.frozen }));
  const left = [];
  for (const [sid, s] of Object.entries(S)) if (s.frozen && (s.frozen.at || 0) >= since) left.push({ n: s.name, at: s.frozen.at, how: 'muzlatildi' });
  const merges = logs.filter((l) => l.action === 'group.studentMerge' && l.groupId === gid);
  for (const l of logs) {
    if (l.action === 'group.studentRemove' && l.groupId === gid && !merges.some((m) => Math.abs((m.at || 0) - (l.at || 0)) < 10e3)) left.push({ n: l.targetName, at: l.at, how: "o'chirildi" });
    if (l.action === 'group.studentMove' && String(l.note || '').startsWith(g.n + ' → ')) left.push({ n: l.targetName, at: l.at, how: 'boshqa guruhga: ' + String(l.note).split(' → ')[1] });
  }
  const risk = [];
  for (const [sid, s] of active) {
    const k = streak(sid);
    const isNew = (s.addedAt || 0) >= since;
    const c = isNew ? came(sid, dkey(s.addedAt)) : null;
    if (k >= 2) risk.push({ n: s.name, why: `${k} dars ketma-ket kelmadi` });
    else if (isNew && c.held >= 2 && c.c / c.held < 0.5) risk.push({ n: s.name, why: `yangi, ${c.c}/${c.held} darsga keldi` });
  }
  return { gid, name: g.n, active: active.length, lessons: lessons.filter((k) => k >= sinceK).length, fresh, left, risk };
}

function fmtGroup(r) {
  const L = [`👥 <b>${nm(r.name)}</b> · ${r.active} faol · ${r.lessons} dars`];
  if (r.fresh.length) L.push(`🆕 Yangi: <b>${r.fresh.length}</b>\n${r.fresh.map((x) => `   • ${nm(x.n)} (${ddm(dkey(x.at))}) — ${x.held ? `${x.c}/${x.held} darsga keldi` : "hali dars bo'lmadi"}${x.frozen ? ' · 🧊' : ''}`).join('\n')}`);
  if (r.left.length) L.push(`🚪 Ketdi: <b>${r.left.length}</b>\n${r.left.map((x) => `   • ${nm(x.n)} — ${x.how} (${ddm(dkey(x.at))})`).join('\n')}`);
  if (r.risk.length) L.push(`⚠️ Ketib qolyapti: <b>${r.risk.length}</b>\n${r.risk.map((x) => `   • ${nm(x.n)} — ${x.why}`).join('\n')}`);
  if (L.length === 1) L.push('   O\'zgarish yo\'q ✅');
  return L.join('\n');
}

async function teacherReports(env, uid, days) {
  const since = Date.now() - days * DAY;
  const [gs, logs] = await Promise.all([fbGroups(env), fbLogsSince(env, since)]);
  const mine = Object.entries(gs).filter(([, g]) => g.o === uid).sort((p, r) => p[1].n.localeCompare(r[1].n));
  const reps = await Promise.all(mine.map(([gid, g]) => groupReport(env, gid, g, since, logs)));
  return reps.filter((r) => r.active || r.left.length || r.fresh.length);   // bo'sh guruhlarsiz
}

async function adminSummary(env, days) {
  const since = Date.now() - days * DAY;
  const [gs, logs, tch] = await Promise.all([fbGroups(env), fbLogsSince(env, since), fb(env, 'teachers')]);
  const ids = Object.entries(gs).filter(([, g]) => !/arxiv|archive/i.test(g.n));
  const reps = await Promise.all(ids.map(([gid, g]) => groupReport(env, gid, g, since, logs).then((r) => ({ ...r, o: g.o }))));
  const by = {};
  for (const r of reps) { const t = by[r.o] = by[r.o] || { n: ((tch || {})[r.o] || {}).name || '—', g: 0, a: 0, f: 0, l: 0, k: 0 }; t.g++; t.a += r.active; t.f += r.fresh.length; t.l += r.left.length; t.k += r.risk.length; }
  const rows = Object.entries(by).sort((p, r) => r[1].a - p[1].a);
  const tot = rows.reduce((s, [, t]) => ({ a: s.a + t.a, f: s.f + t.f, l: s.l + t.l, k: s.k + t.k }), { a: 0, f: 0, l: 0, k: 0 });
  const text = `📊 <b>Laoshilar hisoboti</b> · oxirgi ${days} kun\n\nJami: ${tot.a} faol · 🆕 +${tot.f} · 🚪 −${tot.l} · ⚠️ ${tot.k}\n\n${rows.map(([, t]) => `👩‍🏫 <b>${nm(t.n)}</b> — ${t.g} guruh · ${t.a} o'quvchi\n   🆕 +${t.f} · 🚪 −${t.l} · ⚠️ ${t.k}`).join('\n\n')}\n\n<i>🆕 yangi qo'shilgan · 🚪 muzlatilgan/o'chirilgan/boshqa guruhga o'tgan · ⚠️ 2+ dars ketma-ket kelmagan yoki yangi bo'lib yarmidan kamiga kelgan</i>`;
  const kb = rows.slice(0, 20).map(([uid, t]) => [{ text: `👩‍🏫 ${String(t.n).slice(0, 26)} — batafsil`, callback_data: `rs:hT:${uid}:${days}`.slice(0, 64) }]);
  kb.push([7, 30, 90].map((d) => ({ text: `${d === days ? '● ' : ''}${d} kun`, callback_data: `rs:hA:${d}` })));
  return { text, kb };
}

async function sendGroupReports(env, chat, reps, head) {
  let buf = head;
  for (const r of reps) {
    const part = fmtGroup(r);
    if (buf.length + part.length > 3800) { await tg(env, 'sendMessage', { chat_id: chat, text: buf, parse_mode: 'HTML' }); buf = ''; }
    buf += (buf ? '\n\n' : '') + part;
  }
  if (buf) await tg(env, 'sendMessage', { chat_id: chat, text: buf || "Guruh yo'q", parse_mode: 'HTML' });
}

async function reportCmd(env, m, arg) {
  const t = await teacherFb(env, m.chat.id);
  if (!t) return tg(env, 'sendMessage', { chat_id: m.chat.id, text: "Bu buyruq faqat HSK Xotira o'qituvchilari uchun." });
  if (!env.FB_SA) return tg(env, 'sendMessage', { chat_id: m.chat.id, text: "Firebase kaliti yo'q." });
  const days = [7, 30, 90].includes(+arg) ? +arg : 30;
  await tg(env, 'sendChatAction', { chat_id: m.chat.id, action: 'typing' });
  if (t.role === 'admin') {
    const v = await adminSummary(env, days);
    await tg(env, 'sendMessage', { chat_id: m.chat.id, text: v.text, parse_mode: 'HTML', reply_markup: { inline_keyboard: v.kb } });
  }
  if (t.fb_uid) {
    const reps = await teacherReports(env, t.fb_uid, days);
    if (reps.length) await sendGroupReports(env, m.chat.id, reps, `📋 <b>Sizning guruhlaringiz</b> · oxirgi ${days} kun`);
    else if (t.role !== 'admin') await tg(env, 'sendMessage', { chat_id: m.chat.id, text: "Sizga tegishli guruh topilmadi." });
  }
}

async function onReportCb(env, cq, act, a1, a2) {
  const t = await teacherFb(env, cq.from.id);
  const ans = (text, alert = false) => tg(env, 'answerCallbackQuery', { callback_query_id: cq.id, ...(text ? { text, show_alert: alert } : {}) });
  if (!t || t.role !== 'admin') return ans('Faqat admin uchun', true);
  await ans('⏳');
  if (act === 'hA') {
    const v = await adminSummary(env, +a1 || 30);
    return cq.message && tg(env, 'editMessageText', { chat_id: cq.message.chat.id, message_id: cq.message.message_id, text: v.text, parse_mode: 'HTML', reply_markup: { inline_keyboard: v.kb } });
  }
  if (act === 'hT') {
    const tch = await fb(env, `teachers/${a1}/name`);
    const reps = await teacherReports(env, a1, +a2 || 30);
    return sendGroupReports(env, cq.from.id, reps, `👩‍🏫 <b>${nm(tch)}</b> · oxirgi ${+a2 || 30} kun`);
  }
}

// Har dushanba 09:00 (Toshkent): adminlarga umumiy hisobot, har bir laoshiga — o'z guruhlari (7 kun)
async function weeklyReport(env) {
  const wk = dkey(Date.now());
  if (await cget(`wr-${wk}`)) return;
  await cput(`wr-${wk}`, 1, 86400);
  const seen = await sbq(env, `dict_events?kind=eq.weekly_report&info=eq.${wk}&select=id&limit=1`) || [];
  if (seen.length) return;
  await logEv(env, { kind: 'weekly_report', info: wk });
  const links = await sbq(env, 'tg_links?chat_id=not.is.null&select=teacher_id,chat_id') || [];
  const ts = links.length ? (await sbq(env, `teachers?id=in.(${links.map((l) => l.teacher_id).join(',')})&select=id,name,role,fb_uid`) || []) : [];
  const v = await adminSummary(env, 7);
  for (const l of links) {
    const t = ts.find((x) => x.id === l.teacher_id);
    if (!t) continue;
    if (t.role === 'admin') await tg(env, 'sendMessage', { chat_id: l.chat_id, text: v.text, parse_mode: 'HTML', reply_markup: { inline_keyboard: v.kb } });
    else if (t.fb_uid) {
      const reps = await teacherReports(env, t.fb_uid, 7);
      if (reps.length) await sendGroupReports(env, l.chat_id, reps, `📋 <b>Haftalik hisobot</b> — guruhlaringiz (7 kun)`);
    }
  }
}

// ---------- 📕 Xatolar daftari: /xatolar, quiz javobi (poll_answer), kartochka tugmalari (rs:mk) ----------
function mkRender(m) {
  const q = m.q || {}, key = m.key || {};
  const text = String(q.text || '').trim();
  const head = `📕 ${text}`.slice(0, 290);
  if (q.type === 'single' && (q.options || []).length >= 2 && key.c != null) {
    const opts = q.options.map((o) => String(o).slice(0, 100)).slice(0, 10);
    if (+key.c < opts.length && new Set(opts).size === opts.length)
      return ['poll', { question: head, options: opts, type: 'quiz', correct_option_id: +key.c, is_anonymous: false, explanation: (m.wrong ? `Testda siz: ${m.wrong}` : '').slice(0, 190) }];
  }
  if (q.type === 'tf' && key.c != null) return ['poll', { question: head, options: ["To'g'ri", "Noto'g'ri"], type: 'quiz', is_anonymous: false, correct_option_id: [true, 'true', 1].includes(key.c) ? 0 : 1 }];
  let right = (key.accepted || []).slice(0, 3).join(', ');
  if (q.type === 'multi') right = (key.c || []).map((i) => (q.options || [])[+i]).filter(Boolean).join(', ');
  if (!right) return null;
  return ['card', { text: `📕 <b>${esc(text)}</b>${m.wrong ? `\n\n❌ Testda siz: ${esc(m.wrong)}` : ''}\n\n✅ To'g'ri javob: <tg-spoiler>${esc(right)}</tg-spoiler>`, parse_mode: 'HTML',
    reply_markup: { inline_keyboard: [[{ text: '✅ Endi bilaman', callback_data: `rs:mk:${m.id}:y` }, { text: "🔁 Yana so'rang", callback_data: `rs:mk:${m.id}:n` }]] } }];
}

async function mistakesCmd(env, m) {
  const st = (await sbq(env, `student_tg?chat_id=eq.${m.chat.id}&select=student_id&limit=1`) || [])[0];
  if (!st) return tg(env, 'sendMessage', { chat_id: m.chat.id, text: "📕 Xatolar daftari o'quvchilar uchun. Testlarda xato qilgan savollaringiz shu yerga yig'iladi." });
  const zs = ((await sbq(env, `students?id=eq.${encodeURIComponent(st.student_id)}&select=zhuli_sid&limit=1`) || [])[0] || {}).zhuli_sid;
  if (!zs) return tg(env, 'sendMessage', { chat_id: m.chat.id, text: "📕 Daftaringiz hali bo'sh." });
  const all = await sbq(env, `mistakes?zsid=eq.${encodeURIComponent(zs)}&done=is.false&select=*&order=asked_at.asc.nullsfirst,created_at.asc&limit=40`) || [];
  if (!all.length) return tg(env, 'sendMessage', { chat_id: m.chat.id, text: "📕 Daftaringiz bo'sh — testlarda xato qilgan savollar yo'q yoki hammasini to'g'riladingiz 🎉" });
  await tg(env, 'sendMessage', { chat_id: m.chat.id, parse_mode: 'HTML', text: `📕 <b>Xatolar daftari</b> — ${all.length} ta savol\nHozir ${Math.min(5, all.length)} tasi. To'g'ri javob bergan savol daftardan o'chadi.` });
  for (const x of all.slice(0, 5)) {
    const r = mkRender(x);
    if (!r) { await sbq(env, `mistakes?id=eq.${x.id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ done: true }) }); continue; }
    const res = await tg(env, r[0] === 'poll' ? 'sendPoll' : 'sendMessage', { chat_id: m.chat.id, ...r[1] });
    const up = { asked_at: new Date().toISOString() };
    if (r[0] === 'poll' && res.result && res.result.poll) up.poll_id = res.result.poll.id;
    await sbq(env, `mistakes?id=eq.${x.id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(up) });
  }
}

async function onPollAnswer(env, pa) {
  const m = (await sbq(env, `mistakes?poll_id=eq.${encodeURIComponent(pa.poll_id)}&select=id,q,key,right_count,wrong_count&limit=1`) || [])[0];
  if (!m) return;
  const r = mkRender({ ...m, wrong: '' });
  const ok = r && r[0] === 'poll' && (pa.option_ids || [])[0] === r[1].correct_option_id;
  await sbq(env, `mistakes?id=eq.${m.id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' },
    body: JSON.stringify(ok ? { right_count: m.right_count + 1, done: true } : { wrong_count: m.wrong_count + 1 }) });
}

async function onMkCb(env, cq, id, yes) {
  const st = (await sbq(env, `student_tg?chat_id=eq.${cq.from.id}&select=student_id&limit=1`) || [])[0];
  const m = (await sbq(env, `mistakes?id=eq.${+id}&select=id,zsid,right_count,wrong_count&limit=1`) || [])[0];
  const zs = st ? ((await sbq(env, `students?id=eq.${encodeURIComponent(st.student_id)}&select=zhuli_sid&limit=1`) || [])[0] || {}).zhuli_sid : null;
  if (!st || !m || !zs || m.zsid !== zs) return tg(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: 'Eskirgan', show_alert: true });
  await sbq(env, `mistakes?id=eq.${m.id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' },
    body: JSON.stringify(yes ? { right_count: m.right_count + 1, done: true } : { wrong_count: m.wrong_count + 1 }) });
  await tg(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: yes ? "✅ Daftardan o'chirildi" : '🔁 Keyingi hafta yana so\'raladi' });
  if (cq.message) await tg(env, 'editMessageReplyMarkup', { chat_id: cq.message.chat.id, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [] } });
}

// ---------- 📝 Arizalar: ariza egasi botga ulanadi, admin tugmalar bilan hal qiladi, javob avtomatik ----------
// Ariza sahifasi: https://darsliklar.github.io/laoshi-zhuli/ariza/ → applications (HSK Xotira).
// Holatlar Laoshi Zhuli bilan bir xil: new · called · waiting · enrolled · declined.
const LZ = 'https://darsliklar.github.io/laoshi-zhuli/';
const INST = { uz: 'Samarqand Konfutsiy instituti', ru: 'Институт Конфуция в Самарканде' };
const ph9 = (s) => String(s || '').replace(/\D/g, '').slice(-9);
const WD = ['Ya', 'Du', 'Se', 'Ch', 'Pa', 'Ju', 'Sh'];
const fmtD = (d) => `${String(d.getUTCDate()).padStart(2, '0')}.${String(d.getUTCMonth() + 1).padStart(2, '0')}.${d.getUTCFullYear()}`;
const AST = { new: '🆕 yangi', called: "📞 qo'ng'iroq qilindi", waiting: '⏳ yangi guruhni kutmoqda', enrolled: '✅ guruhga qabul qilindi', declined: '✗ rad etildi' };

async function isAdminChat(env, chat) { const t = await teacherFb(env, chat); return t && t.role === 'admin' ? t : null; }
const appGet = async (env, id) => (await sbq(env, `applications?id=eq.${+id}&select=id,name,phone,lang,status,admin_note,test_level,level,course,target,created_at&limit=1`) || [])[0];

// Guruhning keyingi darsi (HSK Xotira groups.sched: {days:[1..7], time:"16:00", room})
async function nextLesson(env, gid) {
  const g = (await sbq(env, `groups?zhuli_gid=eq.${encodeURIComponent(gid)}&select=code,name,sched&limit=1`) || [])[0];
  if (!g || !g.sched || !g.sched.time || !(g.sched.days || []).length) return { g };
  const now = new Date(Date.now() + 5 * 3600e3);
  for (let i = 0; i < 14; i++) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + i));
    const iso = d.getUTCDay() === 0 ? 7 : d.getUTCDay();
    const [h, mi] = String(g.sched.time).split(':').map(Number);
    if (!g.sched.days.includes(iso)) continue;
    if (i === 0 && now.getUTCHours() * 60 + now.getUTCMinutes() > h * 60 + mi - 60) continue;
    return { g, date: d, time: g.sched.time, room: g.sched.room };
  }
  return { g };
}

async function inviteLink(env, groupCode, appId) {
  const gc = (await sbq(env, `group_chats?group_code=eq.${encodeURIComponent(groupCode)}&chat_id=not.is.null&select=chat_id&limit=1`) || [])[0];
  if (!gc) return null;
  const r = await tg(env, 'createChatInviteLink', { chat_id: gc.chat_id, member_limit: 1, expire_date: Math.floor(Date.now() / 1000) + 14 * 86400, name: `Ariza #${appId}` });
  return r.ok ? r.result.invite_link : null;
}

// Ariza egasiga holatiga mos xabar (bir marta; app_links.last_status/last_note bilan)
async function notifyApplicant(env, a, force = false) {
  const l = (await sbq(env, `app_links?app_id=eq.${a.id}&select=*&limit=1`) || [])[0];
  if (!l) return false;
  const st = a.status || 'new';
  if (!force && l.last_status === st && (l.last_note || '') === (a.admin_note || '')) return false;
  const ru = a.lang === 'ru';
  const up = { last_status: st, last_note: a.admin_note || '' };
  let text = null, kb = null;
  if (st === 'waiting') {
    const m = String(a.admin_note || '').match(/(\d{2}\.\d{2}\.\d{4})/);
    if (m) up.start_date = m[1].split('.').reverse().join('-');
    text = ru ? `⏳ <b>Ваша заявка #${a.id} рассмотрена.</b>\n\nМы набираем новую группу.${m ? `\n📅 Занятия начнутся <b>${m[1]}</b> — точное время сообщим здесь.` : ' Как только группа будет готова, сообщим здесь.'}`
      : `⏳ <b>Arizangiz #${a.id} ko'rib chiqildi.</b>\n\nYangi guruh yig'ilyapti.${m ? `\n📅 Darslar <b>${m[1]}</b> da boshlanadi — aniq vaqtini shu yerda xabar qilamiz.` : " Guruh tayyor bo'lishi bilan shu yerda xabar beramiz."}`;
  } else if (st === 'enrolled') {
    const code = (String(a.admin_note || '').match(/([A-HJ-NP-Z2-9]{6})\s*$/) || [])[1];
    const c = code ? await fb(env, `codes/${await sha('code:' + code)}`).catch(() => null) : null;
    const gid = c && c.g;
    const gs = gid ? await fbGroups(env) : {};
    const nl = gid ? await nextLesson(env, gid) : {};
    const gname = (gs[gid] || {}).n || (nl.g || {}).name || String(a.admin_note || '').split(' · ').slice(-2, -1)[0] || '';
    if (nl.date) up.start_date = nl.date.toISOString().slice(0, 10);
    const inv = nl.g && nl.g.code ? (l.invite_link || await inviteLink(env, nl.g.code, a.id)) : null;
    if (inv) up.invite_link = inv;
    const when = nl.date ? `${WD[nl.date.getUTCDay()]}, ${fmtD(nl.date)} · ${nl.time}${nl.room ? (ru ? ` · каб. ${nl.room}` : ` · ${nl.room}-xona`) : ''}` : '';
    text = ru ? `🎉 <b>Здравствуйте, ${esc(a.name)}!</b>\nВы зачислены в группу «${esc(gname)}» — ${INST.ru}.\n${when ? `\n📅 Первое занятие: <b>${when}</b>` : ''}${code ? `\n🔑 Ваш личный код: <code>${code}</code>` : ''}\n📚 Тесты и результаты: ${LZ}laoshi/?portal=${gid || ''}\n🎮 HSK Xotira: ${LZ}hsk-xotira/\n\nНикому не сообщайте код. До встречи на уроке! 再见！`
      : `🎉 <b>Assalomu alaykum, ${esc(a.name)}!</b>\nSiz ${INST.uz}ning «${esc(gname)}» guruhiga qabul qilindingiz.\n${when ? `\n📅 Birinchi dars: <b>${when}</b>` : ''}${code ? `\n🔑 Shaxsiy kodingiz: <code>${code}</code>` : ''}\n📚 Testlar va natijalar: ${LZ}laoshi/?portal=${gid || ''}\n🎮 HSK Xotira (so'z o'yinlari): ${LZ}hsk-xotira/\n\nKodni hech kimga bermang. Darsda ko'rishguncha! 再见！`;
    kb = [];
    if (inv) kb.push([{ text: ru ? '👥 Вступить в группу (ссылка на 1 человека)' : "👥 Guruh chatiga qo'shilish (1 kishilik havola)", url: inv }]);
    if (code) kb.push([{ text: ru ? '📖 Открыть словарь в боте' : "📖 Lug'atni botda ochish", callback_data: `rs:ak:${a.id}` }]);
  } else if (st === 'declined') {
    text = ru ? `Спасибо за заявку #${a.id}. К сожалению, сейчас подходящей группы нет — мы свяжемся с вами, когда она появится.` : `Arizangiz #${a.id} uchun rahmat. Afsuski, hozircha mos guruh yo'q — mos guruh ochilganda siz bilan bog'lanamiz.`;
  }
  if (text && !(await tg(env, 'sendMessage', { chat_id: l.chat_id, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...(kb && kb.length ? { reply_markup: { inline_keyboard: kb } } : {}) })).ok) return false;
  await sbq(env, `app_links?app_id=eq.${a.id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(up) });
  return !!text;
}

// Bind exactly the application selected in the private deep link.
async function appBind(env,m,target,phone) {
  if(m.chat.type!=='private'||m.chat.id!==m.from.id)return;
  const chat=m.chat.id;
  const say=(text,reply_markup={remove_keyboard:true})=>tg(env,'sendMessage',{chat_id:chat,text,reply_markup});
  const res=await sbq(env,'rpc/bot_app_contact',{method:'POST',body:JSON.stringify({p_chat:chat,p_target:target,p_phone:phone})});
  if(res.state==='ask')return say(`📝 Ariza #${target}\nArizada ko‘rsatilgan o‘z telefon raqamingizni 10 daqiqa ichida ulashing.\nОтправьте свой номер из заявки.`,
    {keyboard:[[{text:'📱 Raqamni ulashish · Отправить номер',request_contact:true}]],resize_keyboard:true,one_time_keyboard:true});
  if(res.state==='wrong')return say(`Ariza #${res.id} dagi raqam mos kelmadi. Boshqa ariza ulanmagan. Arizadagi raqam bilan kiring yoki adminga murojaat qiling.`);
  if(res.state==='conflict')return say('Ariza boshqa akkauntga ulangan. Admin bilan bog‘laning.');
  if(!['known','linked'].includes(res.state))return say('Ariza sahifasidagi «Javobni Telegram’da olish» tugmasini qayta bosing yoki /start ariza_123 shaklida o‘z ariza raqamingizni yozing.');
  const a=await appGet(env,res.id);
  if(!a)return say('Ariza topilmadi.');
  const status=a.status||'new';
  const waiting=['new','called'].includes(status);
  await say(`✅ Ariza #${a.id} ${res.state==='linked'?'ulandi':'avval ulangan'}.\nHolati · ${AST[status]||status}${waiting?'\nQaror chiqqanda xabar beramiz.':''}`);
  if(!waiting)await notifyApplicant(env,a);
  if(res.state==='linked')for(const ch of await adminChats(env))if(String(ch)!==String(chat))
    await tg(env,'sendMessage',{chat_id:ch,text:`🔗 Ariza #${a.id} egasi botga ulandi.`});
}
async function appStart(env,m){
  const id=String(m.text||'').trim().match(/^\/start(?:@\w+)?\s+ariza_(\d{1,12})$/);
  return appBind(env,m,id?Number(id[1]):null,null);
}
async function appContact(env,m){
  if(m.chat.type!=='private')return;
  if(!m.contact?.phone_number||m.contact.user_id!==m.from.id)
    return tg(env,'sendMessage',{chat_id:m.chat.id,text:'Faqat o‘z raqamingizni tugma orqali ulashing.'});
  return appBind(env,m,null,m.contact.phone_number);
}



// Admin: ariza kartochkasi va tugmalar
function appCard(a) {
  const lv = a.test_level != null ? (a.test_level ? `HSK ${a.test_level} (test)` : "boshlang'ich (test)") : (a.level || a.target || '');
  return `📝 <b>Ariza #${a.id}</b> · ${esc(a.name)}\n${lv ? '📊 ' + esc(lv) + '\n' : ''}Holati: <b>${AST[a.status || 'new']}</b>${a.admin_note ? `\n🗒 ${esc(a.admin_note).replace(/\b([A-HJ-NP-Z2-9]{6})\b/g, '<code>$1</code>')}` : ''}`;
}
function appKb(a) {
  if (a.status === 'enrolled' || a.status === 'declined') return [[{ text: '🔄 Holatni qayta ochish', callback_data: `rs:aR:${a.id}` }]];
  return [[{ text: "📞 Qo'ng'iroq qilindi", callback_data: `rs:ac:${a.id}` }, { text: '⏳ Yangi guruh', callback_data: `rs:aw:${a.id}` }],
    [{ text: "✅ Mavjud guruhga qo'shish", callback_data: `rs:ae:${a.id}:0` }], [{ text: '❌ Rad etish', callback_data: `rs:ad:${a.id}` }]];
}
async function appSet(env, t, a, status, note) {
  await sbq(env, `applications?id=eq.${a.id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({ status, ...(note != null ? { admin_note: note.slice(0, 500) } : {}), handled_by: `${t.name} (Telegram)`, handled_at: new Date().toISOString() }) });
  return appGet(env, a.id);
}
async function appEnroll(env, t, a, gid) {
  const gs = await fbGroups(env);
  if (!gs[gid]) throw new Error('Guruh topilmadi');
  const r = await addStudentFb(env, t, gid, a.name, `+1 (ariza #${a.id})`);
  await cdel('fb-groups');
  return { code: r.code, gname: gs[gid].n };
}

async function onAppCb(env, cq, act, id, x) {
  const ans = (text, alert = false) => tg(env, 'answerCallbackQuery', { callback_query_id: cq.id, ...(text ? { text, show_alert: alert } : {}) });
  if (act === 'ak') {   // arizachi: lug'atni ochish → kod yuborish taklifi
    await ans();
    return tg(env, 'sendMessage', { chat_id: cq.from.id, text: "📖 Lug'atni ochish uchun yuqoridagi shaxsiy kodingizni shu yerga yuboring (avval HSK Xotira'ga bir marta kiring)." });
  }
  const t = await isAdminChat(env, cq.from.id);
  if (!t) return ans('Faqat admin uchun', true);
  let a = await appGet(env, id);
  if (!a) return ans('Ariza topilmadi', true);
  const show = (text, kb) => cq.message && tg(env, 'editMessageText', { chat_id: cq.message.chat.id, message_id: cq.message.message_id, text, parse_mode: 'HTML', reply_markup: { inline_keyboard: kb } });
  const linked = async () => !!((await sbq(env, `app_links?app_id=eq.${a.id}&select=app_id&limit=1`) || [])[0]);
  try {
    if (act === 'av') { await ans(); return show(appCard(a), appKb(a)); }
    if (act === 'ac') { a = await appSet(env, t, a, 'called'); await ans("📞 Qo'ng'iroq qilindi"); return show(appCard(a), appKb(a)); }
    if (act === 'aw') {   // yangi guruh: boshlanish sanasi
      await ans();
      const now = new Date(Date.now() + 5 * 3600e3), kb = [];
      const days = []; for (let i = 1; i <= 21 && days.length < 12; i++) { const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + i)); if (d.getUTCDay() !== 0) days.push(d); }
      for (let i = 0; i < days.length; i += 3) kb.push(days.slice(i, i + 3).map((d) => ({ text: `${WD[d.getUTCDay()]} ${fmtD(d).slice(0, 5)}`, callback_data: `rs:aW:${a.id}:${d.toISOString().slice(0, 10).replace(/-/g, '')}` })));
      kb.push([{ text: "📅 Sana hali aniq emas", callback_data: `rs:aW:${a.id}:0` }], [{ text: '⬅️ Orqaga', callback_data: `rs:av:${a.id}` }]);
      return show(`${appCard(a)}\n\n⏳ <b>Yangi guruh darslari qachon boshlanadi?</b>`, kb);
    }
    if (act === 'aW') {
      const d = x && x !== '0' ? `${x.slice(6, 8)}.${x.slice(4, 6)}.${x.slice(0, 4)}` : '';
      const note = d ? `Yangi guruh: ${d}` : 'Yangi guruh: sana keyinroq';
      a = await appSet(env, t, a, 'waiting', a.admin_note && !/^Yangi guruh:/.test(a.admin_note) ? `${a.admin_note} · ${note}` : note);
      const sent = await notifyApplicant(env, a);
      await ans(sent ? '✅ Arizachiga xabar yuborildi' : '⏳ Saqlandi');
      return show(appCard(a) + (await linked() ? '' : "\n\n<i>Arizachi hali botga ulanmagan — ulanishi bilan xabar boradi.</i>"), appKb(a));
    }
    if (act === 'ae') {   // mavjud guruh tanlash
      await ans();
      const gs = await fbGroups(env);
      const want = a.test_level != null ? String(Math.max(1, a.test_level)) : (String(a.level || a.target || '').match(/hsk\s*([1-6])/i) || [])[1];
      const list = Object.entries(gs).filter(([, g]) => !/arxiv|archive/i.test(g.n))
        .sort((p, r) => (want ? (new RegExp('hsk\\s*-?\\s*' + want, 'i').test(r[1].n) - new RegExp('hsk\\s*-?\\s*' + want, 'i').test(p[1].n)) : 0) || p[1].n.localeCompare(r[1].n));
      const off = +x || 0, page = list.slice(off, off + 12);
      const kb = page.map(([gid, g]) => [{ text: `👥 ${g.n}`, callback_data: `rs:aE:${a.id}:${gid}` }]);
      const nav = []; if (off) nav.push({ text: '◀️', callback_data: `rs:ae:${a.id}:${Math.max(0, off - 12)}` }); if (off + 12 < list.length) nav.push({ text: '▶️', callback_data: `rs:ae:${a.id}:${off + 12}` });
      if (nav.length) kb.push(nav);
      kb.push([{ text: '⬅️ Orqaga', callback_data: `rs:av:${a.id}` }]);
      return show(`${appCard(a)}\n\n✅ <b>Qaysi guruhga qo'shamiz?</b>${want ? `\n<i>HSK ${want} guruhlari yuqorida</i>` : ''}`, kb);
    }
    if (act === 'aE') {
      if (a.status === 'enrolled') return ans('Allaqachon qabul qilingan', true);
      await ans("⏳ Qo'shilmoqda…");
      const r = await appEnroll(env, t, a, x);
      a = await appSet(env, t, a, 'enrolled', ((a.admin_note ? a.admin_note + ' · ' : '') + r.gname + ' · ' + r.code));
      const sent = await notifyApplicant(env, a);
      return show(`${appCard(a)}\n\n✅ «${esc(r.gname)}» guruhiga qo'shildi\n🔑 O'quvchi kodi (bosing — nusxa olinadi): <code>${r.code}</code>\n${sent ? '📨 Arizachiga xabar, birinchi dars sanasi va guruh havolasi yuborildi.' : (await linked()) ? 'Arizachi ulangan. Yangi xabar yuborilgani tasdiqlanmadi.' : "<i>Arizachi botga ulanmagan — ulanishi bilan hammasi boradi. Hozircha kodni o'zingiz yuboring.</i>"}`, appKb(a));
    }
    if (act === 'ad') { await ans(); return show(`${appCard(a)}\n\n❌ <b>Rad etilsinmi?</b> Arizachiga muloyim xabar boradi.`, [[{ text: '❌ Ha, rad etish', callback_data: `rs:aD:${a.id}` }, { text: '⬅️ Yo\'q', callback_data: `rs:av:${a.id}` }]]); }
    if (act === 'aD') { a = await appSet(env, t, a, 'declined'); await notifyApplicant(env, a); await ans('Rad etildi'); return show(appCard(a), appKb(a)); }
    if (act === 'aR') { a = await appSet(env, t, a, 'called'); await ans('Qayta ochildi'); return show(appCard(a), appKb(a)); }
  } catch (e) { console.log(`app: ${e.message}`); return ans('Xato: ' + e.message.slice(0, 150), true); }
}

// ---------- 🤖 /guruhlar (admin, shaxsiy chat): guruhga «botga ulaning» tugmasi + egasi va laoshidan botni admin qilishni so'rash
const UG_AT = new Map();
/** Guruh holati: bot adminmi, Telegram egasi kim, laoshi kim */
async function ugInfo(env, g) {
  const me = Number(String(env.TELEGRAM_BOT_TOKEN).split(':')[0]);
  const [adm, bot, st, tl] = await Promise.all([tg(env, 'getChatAdministrators', { chat_id: g.chat_id }), tg(env, 'getChatMember', { chat_id: g.chat_id, user_id: me }),
    sbq(env, 'rpc/_tg_group_status', { method: 'POST', body: JSON.stringify({ p_chat: g.chat_id }) }),
    g.groups.teacher_id ? sbq(env, `tg_links?teacher_id=eq.${g.groups.teacher_id}&chat_id=not.is.null&select=chat_id,teachers(name)&limit=1`) : []]);
  const own = adm.ok ? (adm.result.find((x) => x.status === 'creator' && !x.is_anonymous) || {}).user : null, t = (tl || [])[0];
  let teacher = t ? { id: Number(t.chat_id), name: (t.teachers || {}).name } : null;
  if (teacher && !(own && own.id === teacher.id)) { const c = await tg(env, 'getChatMember', { chat_id: g.chat_id, user_id: teacher.id }); if (!c.ok || ['left', 'kicked'].includes(c.result.status)) teacher = null; }   // guruhda bo'lmagan odam belgilanmaydi
  return { ok: bot.ok, admin: bot.ok && bot.result.status === 'administrator', st: st || {}, teacher,
    owner: own ? { id: own.id, name: [own.first_name, own.last_name].filter(Boolean).join(' ') } : null };
}
async function ugGroups(env, code) {   // group_chats → groups orasida tashqi kalit yo'q, shuning uchun ikki so'rov
  const C = await sbq(env, `group_chats?chat_id=lt.0${code ? `&group_code=eq.${encodeURIComponent(code)}` : ''}&select=group_code,chat_id`) || []; if (!C.length) return [];
  const G = await sbq(env, `groups?code=in.(${C.map((c) => encodeURIComponent(c.group_code)).join(',')})&frozen_at=is.null&select=code,name,teacher_id&order=name`) || [];
  return G.map((g) => ({ ...C.find((c) => c.group_code === g.code), groups: g }));
}
async function groupsCmd(env, m) {
  if (!(await isAdminChat(env, m.chat.id))) return tg(env, 'sendMessage', { chat_id: m.chat.id, text: 'Bu buyruq faqat admin uchun.' });
  const L = await ugGroups(env) || [], I = await Promise.all(L.map((g) => ugInfo(env, g)));
  const who = (x) => (x.owner && x.teacher && x.owner.id === x.teacher.id ? `👑👩‍🏫 ${nm(x.owner.name)}` : `👑 ${x.owner ? nm(x.owner.name) : 'topilmadi'} · 👩‍🏫 ${x.teacher ? nm(x.teacher.name) : 'topilmadi'}`);
  return tg(env, 'sendMessage', { chat_id: m.chat.id, parse_mode: 'HTML',
    text: "🤖 <b>Guruhlar va bot</b>\n\n" + L.map((g, i) => `👥 <b>${nm(g.groups.name)}</b>\n${I[i].ok ? (I[i].admin ? '✅ bot admin' : '⚠️ bot admin emas') : '⛔ bot guruhda emas'} · ${I[i].st.ok ? `${I[i].st.n_ok}/${I[i].st.n_all} ulangan` : ''}\n${who(I[i])}`).join('\n\n')
      + "\n\nTugmani bossangiz, guruhga «Botga ulanish» tugmali xabar ketadi. Bot admin bo'lmasa, egasi va laoshi belgilanib, admin qilish so'raladi.",
    reply_markup: { inline_keyboard: L.filter((g, i) => I[i].ok).map((g) => [{ text: `📨 ${String(g.groups.name).slice(0, 40)}`, callback_data: `rs:ug:${g.group_code}` }]) } });
}
async function onGroupAsk(env, cq, code) {
  const ans = (t) => tg(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: t, show_alert: true });
  if (!(await isAdminChat(env, cq.from.id))) return ans('Faqat admin uchun');
  const g = (await ugGroups(env, code) || [])[0]; if (!g) return ans('Guruh topilmadi');
  if (Date.now() - (UG_AT.get(code) || 0) < 300e3) return ans('Hozirgina yuborildi. 5 daqiqadan keyin qayta yuborish mumkin.');
  UG_AT.set(code, Date.now());
  const x = await ugInfo(env, g), men = (p) => `<a href="tg://user?id=${p.id}">${nm(p.name)}</a>`;
  const ppl = [x.owner, x.teacher && !(x.owner && x.owner.id === x.teacher.id) ? x.teacher : null].filter(Boolean).map(men).join(', ');
  const text = `🤖 <b>Botga ulaning — 🎁 50 suyak!</b>${x.st.ok ? `\n👥 ${nm(x.st.group)} · ✅ ${x.st.n_ok}/${x.st.n_all} ulangan` : ''}`
    + "\n\n📚 Dars xulosalari, 📝 uyga vazifa, 🔔 eslatmalar va 🎁 ustoz sovg'alari shaxsan Telegramingizga keladi.\n\n👇 Tugmani bosing → «Start» → Laoshi Zhuli kodingizni yozing."
    + (x.admin ? '' : `\n\n${ppl ? `👑 ${ppl}, iltimos` : 'Guruh egasi, iltimos'}, <b>@rest_osbot ni guruhga admin qiling</b>: guruh nomi → Tahrirlash → Administratorlar → @rest_osbot.\n请把 @rest_osbot 设为群管理员（群资料 → 编辑 → 管理员）。谢谢！`);
  const j = await tg(env, 'sendMessage', { chat_id: g.chat_id, text, parse_mode: 'HTML', __raw: 1, reply_markup: { inline_keyboard: [[{ text: '🤖 Botga ulanish · 连接机器人', url: 'https://t.me/rest_osbot?start=kod' }]] } });
  if (!j.ok) UG_AT.delete(code);
  return ans(j.ok ? `✅ «${g.groups.name}» guruhiga yuborildi` : `Yuborilmadi: ${String(j.description || '').slice(0, 120)}`);
}

// ---------- 🔁 Guruhni boshqa laoshiga o'tkazish ----------
// Laoshi o'z guruhini taklif qiladi → ikkinchi laoshi saytda yoki shu yerda tasdiqlaydi. Admin va «groups_transfer» ruxsati borlar tasdiqsiz o'tkaza oladi.
// Guruh egasi Firebase'da (FB_SA bilan yoziladi), so'rovlar va huquqlar Supabase'da: laoshi-zhuli tools/group-transfer.sql.
const GT_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/, GT_KEY = /^[A-Za-z0-9_-]{1,128}$/;
const gtRpc = (env, fn, args) => sbq(env, `rpc/${fn}`, { method: 'POST', body: JSON.stringify(args) });
/** Xodim Firebase'da ham faol bo'lishi shart (Supabase sessiyasi 30 kun yashaydi) */
async function gtMe(env, arg) {
  const m = await gtRpc(env, 'gt_me', arg); if (!m || !GT_KEY.test(m.uid || '')) return null;
  const f = await fb(env, `teachers/${m.uid}`); if (!f || f.active === false) return null;
  const admin = m.admin && f.role === 'admin';
  return { ...m, admin, transfer: admin || (m.transfer && !m.admin), name: f.name || m.name };
}
async function gtTell(env, uid, mk, kb) {
  const t = (await sbq(env, `teachers?fb_uid=eq.${encodeURIComponent(uid)}&select=id&limit=1`) || [])[0]; if (!t) return false;
  const l = (await sbq(env, `tg_links?teacher_id=eq.${t.id}&chat_id=not.is.null&select=chat_id&limit=1`) || [])[0]; if (!l) return false;
  const zh = (await langOf(env, l.chat_id)) === 'zh';
  const j = await tg(env, 'sendMessage', { chat_id: l.chat_id, text: mk(zh), parse_mode: 'HTML', __raw: 1, ...(kb ? { reply_markup: { inline_keyboard: kb(zh) } } : {}) });
  return !!(j && j.ok);
}
const gtSafe = (p) => p.catch((e) => { console.log(`gt: ${String(e.message).slice(0, 13)}`); return false; });
/** Egani almashtirish. r — band qilingan (claimed) so'rov. Guruh shu orada boshqaga o'tgan yoki arxivlangan bo'lsa bajarilmaydi */
async function gtApply(env, r) {
  let ok = false;
  try {
    const [g, to] = await Promise.all([fb(env, `groups/${r.zgid}`), fb(env, `teachers/${r.to_uid}`)]);
    if (!g || g.ownerUid !== r.from_uid || g.archived || !to || to.active === false) { await gtRpc(env, 'gt_finish', { p_id: r.id, p_ok: false }); if (r.kind === 'ask') await gtRpc(env, 'gt_close', { p_id: r.id, p_uid: r.from_uid, p_any: true, p_to: 'cancelled' }); return 'changed'; }
    await fb(env, '', 'PATCH', { [`groups/${r.zgid}/ownerUid`]: r.to_uid, [`groups/${r.zgid}/ownerName`]: to.name || r.to_name, [`groups/${r.zgid}/members/${r.to_uid}`]: null,
      [`groups/${r.zgid}/members/${r.from_uid}`]: r.keep ? true : null, [`roster/${r.zgid}/_owner`]: r.to_uid });
    ok = true;
  } finally { if (!ok) await gtSafe(gtRpc(env, 'gt_finish', { p_id: r.id, p_ok: false })); }
  // Firebase'da egasi almashdi. Supabase nusxasi yozilmay qolsa, bir marta qayta uriniladi (keyin guruhlar sinxroni ham to'g'rilaydi)
  if ((await gtSafe(gtRpc(env, 'gt_finish', { p_id: r.id, p_ok: true }).then(() => true))) !== true) await gtSafe(gtRpc(env, 'gt_finish', { p_id: r.id, p_ok: true }));
  return 'ok';
}
async function gtAccept(env, me, id) {
  const r = await gtRpc(env, 'gt_claim', { p_id: id, p_uid: me.uid }); if (!r) return { err: 'gone' };
  const x = await gtApply(env, r); if (x !== 'ok') return { err: x };
  const g = nm(r.gname);
  await gtSafe(gtTell(env, r.from_uid, (z) => z ? `✅ <b>${nm(r.to_name)}</b> 已接收班级「${g}」。${r.keep ? '你仍是该班的协助老师。' : ''}` : `✅ <b>${nm(r.to_name)}</b> «${g}» guruhini qabul qildi.${r.keep ? ' Siz guruhda yordamchi laoshi bo\'lib qoldingiz.' : ''}`));
  if (r.by_uid !== r.from_uid) await gtSafe(gtTell(env, r.by_uid, (z) => z ? `✅ 班级「${g}」已转给 <b>${nm(r.to_name)}</b>。` : `✅ «${g}» guruhi <b>${nm(r.to_name)}</b>ga o'tdi.`));
  return { r };
}
async function gtDecline(env, me, id) {
  const r = await gtRpc(env, 'gt_close', { p_id: id, p_uid: me.uid, p_any: false, p_to: 'declined' }); if (!r) return { err: 'gone' };
  for (const u of new Set([r.from_uid, r.by_uid])) await gtSafe(gtTell(env, u, (z) => z ? `✖️ <b>${nm(r.to_name)}</b> 未接收班级「${nm(r.gname)}」，班级保持不变。` : `✖️ <b>${nm(r.to_name)}</b> «${nm(r.gname)}» guruhini qabul qilmadi. Guruh o'zgarmadi.`));
  return { r };
}
async function gtNew(env, me, b) {
  const gid = String(b.gid || ''), to = String(b.to || ''), direct = b.direct === true;
  if (!GT_KEY.test(gid) || !GT_KEY.test(to)) return { err: 'bad' };
  const [g, T] = await Promise.all([fb(env, `groups/${gid}`), fb(env, `teachers/${to}`)]);
  if (!g || !g.ownerUid || g.archived) return { err: 'not_found' };
  if (direct ? !me.transfer : !(me.transfer || (g.ownerUid === me.uid && me.give))) return { err: 'no_access' };
  if (!T || T.active === false || to === g.ownerUid) return { err: 'bad_teacher' };
  const from = await fb(env, `teachers/${g.ownerUid}/name`), n = Object.keys(await fb(env, `groupStudents/${gid}`) || {}).length;
  const row = { zgid: gid, gname: g.name, from_uid: g.ownerUid, from_name: from || g.ownerName || '—', to_uid: to, to_name: T.name || '—', by_uid: me.uid, by_name: me.name || '—', kind: direct ? 'direct' : 'ask', keep: b.keep === true, note: String(b.note || '').slice(0, 300) };
  let id; try { id = await gtRpc(env, 'gt_new', { p: row }); } catch (e) { const m = /pending_exists|too_many/.exec(e.message); if (m) return { err: m[0] }; throw e; }
  const G = nm(g.name), note = row.note.trim() ? `\n\n💬 <i>${esc(row.note.trim())}</i>` : '';
  if (direct) {
    const x = await gtApply(env, { ...row, id }); if (x !== 'ok') return { err: x };
    const link = (z) => [[{ text: z ? '👥 打开班级' : '👥 Guruhni ochish', url: LZ + 'laoshi/#groups' }]];
    const told = to === me.uid ? true : await gtSafe(gtTell(env, to, (z) => z ? `🔁 <b>${nm(me.name)}</b> 把班级「${G}」（${n} 名学生）转给了你。${note}` : `🔁 <b>${nm(me.name)}</b> «${G}» guruhini (${n} o'quvchi) sizga o'tkazdi.${note}`, link));
    if (g.ownerUid !== me.uid) await gtSafe(gtTell(env, g.ownerUid, (z) => z ? `🔁 <b>${nm(me.name)}</b> 把你的班级「${G}」转给了 <b>${nm(row.to_name)}</b>。${row.keep ? '你仍是该班的协助老师。' : ''}${note}` : `🔁 <b>${nm(me.name)}</b> «${G}» guruhingizni <b>${nm(row.to_name)}</b>ga o'tkazdi.${row.keep ? ' Siz yordamchi laoshi bo\'lib qoldingiz.' : ''}${note}`));
    return { ok: true, done: true, told };
  }
  const told = await gtSafe(gtTell(env, to, (z) => z
    ? `🔁 <b>${nm(row.from_name)}</b> 想把班级「${G}」交给你\n👥 ${n} 名学生${me.uid !== g.ownerUid ? `\n发起人：${nm(me.name)}` : ''}${note}\n\n接收后，班级、学生、代码、考勤和班级群都由你管理。7 天内有效。`
    : `🔁 <b>${nm(row.from_name)}</b> «${G}» guruhini sizga topshirmoqchi\n👥 ${n} o'quvchi${me.uid !== g.ownerUid ? `\nSo'rov yuborgan: ${nm(me.name)}` : ''}${note}\n\nQabul qilsangiz, guruh, o'quvchilar, kodlar, davomat va guruh chati sizning nomingizga o'tadi. So'rov 7 kun amal qiladi.`,
  (z) => [[{ text: z ? '✅ 接收' : '✅ Qabul qilaman', callback_data: `rs:gt:y:${id}` }, { text: z ? '✖️ 不接收' : "✖️ Yo'q", callback_data: `rs:gt:n:${id}` }]]));
  return { ok: true, id, told };
}
async function onGtCb(env, cq, k, id) {
  const msg = cq.message, ans = (t) => tg(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: t, show_alert: true, __raw: 1 });
  if (!msg || Number(msg.chat.id) !== Number(cq.from.id) || !GT_ID.test(id || '') || !/^[yn]$/.test(k)) return ans('⚠️');
  const zh = (await langOf(env, cq.from.id)) === 'zh', t = await teacherOf(env, cq.from.id);
  let me = null, x; try { me = t && await gtMe(env, { p_t: t.id }); if (!me) return ans(zh ? '仅限老师' : 'Faqat laoshilar uchun'); x = await (k === 'y' ? gtAccept : gtDecline)(env, me, id); }
  catch (e) { console.log(`gt cb: ${String(e.message).slice(0, 13)}`); return ans(zh ? '服务器出错，请稍后再试。' : "Serverda xato. Birozdan keyin qayta bosing."); }
  const say = x.err ? (zh ? '⚠️ 该请求已失效（已处理、已取消或已过期）。' : "⚠️ So'rov eskirgan: allaqachon hal qilingan, bekor qilingan yoki muddati o'tgan.") : k === 'y' ? (zh ? `✅ 班级「${nm(x.r.gname)}」现在由你负责。` : `✅ «${nm(x.r.gname)}» guruhi endi sizniki.`) : (zh ? `✖️ 你未接收班级「${nm(x.r.gname)}」。` : `✖️ «${nm(x.r.gname)}» guruhini qabul qilmadingiz.`);
  await tg(env, 'answerCallbackQuery', { callback_query_id: cq.id });
  return tg(env, 'editMessageText', { chat_id: msg.chat.id, message_id: msg.message_id, text: say, parse_mode: 'HTML', __raw: 1, reply_markup: { inline_keyboard: k === 'y' && !x.err ? [[{ text: zh ? '👥 打开班级' : '👥 Guruhni ochish', url: LZ + 'laoshi/#groups' }]] : [] } });
}
async function transferApi(env, req) {
  if (req.method === 'OPTIONS') return new Response(null, { headers: secCors(req) });
  if (req.method !== 'POST') return secJson(req, { ok: false }, 405);
  if (!env.FB_SA) return secJson(req, { ok: false, err: 'server' }, 503);
  const raw = await req.text(); if (raw.length > 3000) return secJson(req, { ok: false }, 413);
  let b; try { b = JSON.parse(raw) || {}; } catch { return secJson(req, { ok: false }, 400); }
  if (!/^[0-9a-f]{64}$/.test(String(b.pin || ''))) return secJson(req, { ok: false, err: 'bad_session' }, 401);
  try {
    const me = await gtMe(env, { p_pin: b.pin }); if (!me) return secJson(req, { ok: false, err: 'no_access' }, 403);
    let x;
    if (b.a === 'list') {
      const L = await gtRpc(env, 'gt_list', { p_uid: me.uid, p_all: me.transfer });
      return secJson(req, { ok: true, me: { uid: me.uid, admin: me.admin, give: me.give, transfer: me.transfer }, ...L });
    } else if (b.a === 'new') x = await gtNew(env, me, b);
    else if (!GT_ID.test(String(b.id || ''))) return secJson(req, { ok: false }, 400);
    else if (b.a === 'accept') x = await gtAccept(env, me, b.id);
    else if (b.a === 'decline') x = await gtDecline(env, me, b.id);
    else if (b.a === 'cancel') x = (await gtRpc(env, 'gt_close', { p_id: b.id, p_uid: me.uid, p_any: me.transfer, p_to: 'cancelled' })) ? {} : { err: 'gone' };
    else return secJson(req, { ok: false }, 400);
    if (x.err) return secJson(req, { ok: false, err: x.err }, x.err === 'no_access' ? 403 : 409);
    return secJson(req, { ok: true, done: !!x.done, told: !!x.told });
  } catch (e) {
    if (/bad_session/.test(e.message)) return secJson(req, { ok: false, err: 'bad_session' }, 401);
    console.log(`transfer: ${String(e.message).slice(0, 13)}`); return secJson(req, { ok: false, err: 'server' }, 503);
  }
}

// ---------- 🐞 «Muammo bor»: xodim saytdan xabar yuboradi, adminlarga sahifa va qurilma ma'lumoti bilan keladi ----------
// Baza: laoshi-zhuli tools/bug-reports.sql. Skrinshot bazada saqlanmaydi, faqat admin chatiga boradi.
async function bugTell(env, tid, mk) {
  const l = tid && (await sbq(env, `tg_links?teacher_id=eq.${tid}&chat_id=not.is.null&select=chat_id&limit=1`) || [])[0]; if (!l) return false;
  const j = await tg(env, 'sendMessage', { chat_id: l.chat_id, text: mk((await langOf(env, l.chat_id)) === 'zh'), parse_mode: 'HTML', __raw: 1 }); return !!(j && j.ok);
}
const bugDone = (env, r) => gtSafe(bugTell(env, r.by_t, (z) => (z ? `✅ 你反馈的问题 #${r.num} 已处理` : `✅ Siz yozgan muammo #${r.num} hal qilindi`) + `\n<i>${esc(String(r.text).slice(0, 200))}</i>` + (r.answer ? `\n\n💬 ${esc(r.answer)}` : '')));
async function bugApi(env, req) {
  if (req.method === 'OPTIONS') return new Response(null, { headers: secCors(req) });
  if (req.method !== 'POST') return secJson(req, { ok: false }, 405);
  const raw = await req.text(); if (raw.length > 1000000) return secJson(req, { ok: false, err: 'big' }, 413);
  let b; try { b = JSON.parse(raw) || {}; } catch { return secJson(req, { ok: false }, 400); }
  if (!/^[0-9a-f]{64}$/.test(String(b.pin || ''))) return secJson(req, { ok: false, err: 'bad_session' }, 401);
  try {
    if (b.a === 'done') {
      if (!GT_ID.test(String(b.id || ''))) return secJson(req, { ok: false }, 400);
      const r = await gtRpc(env, 'bug_close', { p_pin: b.pin, p_t: null, p_id: b.id, p_answer: String(b.answer || '') }); if (r) await bugDone(env, r);
      return secJson(req, { ok: !!r, err: r ? undefined : 'gone' }, r ? 200 : 409);
    }
    const s = (v, n) => String(v == null ? '' : v).slice(0, n), I = b.info || {}, img = typeof b.img === 'string' && b.img.length > 100 && /^[A-Za-z0-9+/]+={0,2}$/.test(b.img) ? b.img : '';
    const info = { ua: s(I.ua, 220), scr: s(I.scr, 30), lang: s(I.lang, 5), ver: s(I.ver, 160), role: s(I.role, 20), errs: (Array.isArray(I.errs) ? I.errs : []).slice(-6).map((x) => s(x, 260)) };
    const r = await gtRpc(env, 'bug_new', { p_pin: b.pin, p_page: s(b.page, 120), p_text: s(b.text, 1000), p_info: info, p_img: !!img });
    const dev = /iPhone|iPad/.test(info.ua) ? 'iPhone/iPad' : /Android/.test(info.ua) ? 'Android' : /Mac OS/.test(info.ua) ? 'Mac' : /Windows/.test(info.ua) ? 'Windows' : '—', br = (/(Edg|OPR|YaBrowser|SamsungBrowser|Firefox|CriOS|Chrome|Version)\/(\d+)/.exec(info.ua) || []).slice(1).join(' ').replace('Version', 'Safari');
    const mk = (z) => `🐞 <b>${z ? '问题' : 'Muammo'} #${r.num}</b>\n👤 ${esc(r.name)}\n📍 <code>${esc(s(b.page, 120))}</code>\n📱 ${esc(dev)} · ${esc(br)} · ${esc(info.scr)} · ${esc(info.lang)}\n\n${esc(s(b.text, 600))}` + (info.errs.length ? `\n\n⚠️ <code>${esc(info.errs.slice(-2).join('\n').slice(0, 260))}</code>` : '');
    const kb = (z) => ({ inline_keyboard: [[{ text: z ? '✅ 已解决' : '✅ Hal qilindi', callback_data: `rs:bg:d:${r.id}` }]] });
    const ad = await sbq(env, 'teachers?role=eq.admin&select=id') || [], L = ad.length ? await sbq(env, `tg_links?teacher_id=in.(${ad.map((x) => x.id).join(',')})&chat_id=not.is.null&select=chat_id`) || [] : [];
    let told = 0;
    for (const l of L) await gtSafe((async () => {
      const z = (await langOf(env, l.chat_id)) === 'zh';
      if (img) {
        const fd = new FormData(); fd.append('chat_id', String(l.chat_id)); fd.append('caption', mk(z)); fd.append('parse_mode', 'HTML'); fd.append('reply_markup', JSON.stringify(kb(z)));
        fd.append('photo', new Blob([Uint8Array.from(atob(img), (c) => c.charCodeAt(0))], { type: 'image/jpeg' }), 'muammo.jpg');
        const j = await (await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendPhoto`, { method: 'POST', body: fd })).json(); if (j.ok) { told++; return; }
      }
      const j = await tg(env, 'sendMessage', { chat_id: l.chat_id, text: mk(z), parse_mode: 'HTML', __raw: 1, reply_markup: kb(z) }); if (j && j.ok) told++;
    })());
    return secJson(req, { ok: true, num: r.num, told: told > 0 });
  } catch (e) {
    const m = /bad_session|no_access|invalid|too_many/.exec(e.message); if (!m) console.log(`bug: ${String(e.message).slice(0, 13)}`);
    return secJson(req, { ok: false, err: m ? m[0] : 'server' }, m ? (m[0] === 'bad_session' ? 401 : 409) : 503);
  }
}
async function onBugCb(env, cq, k, id) {
  const msg = cq.message, zh = (await langOf(env, cq.from.id)) === 'zh', ans = (t) => tg(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: t, show_alert: true, __raw: 1 });
  if (!msg || Number(msg.chat.id) !== Number(cq.from.id) || k !== 'd' || !GT_ID.test(id || '')) return ans('⚠️');
  const t = await teacherOf(env, cq.from.id); if (!t) return ans(zh ? '仅限管理员' : 'Faqat admin uchun');
  let r; try { r = await gtRpc(env, 'bug_close', { p_pin: null, p_t: t.id, p_id: id, p_answer: '' }); } catch (e) { return ans(/no_access/.test(e.message) ? (zh ? '仅限管理员' : 'Faqat admin uchun') : (zh ? '服务器出错' : 'Serverda xato, qayta bosing')); }
  if (r) await bugDone(env, r);
  await tg(env, 'editMessageReplyMarkup', { chat_id: msg.chat.id, message_id: msg.message_id, reply_markup: { inline_keyboard: [] } });
  return ans(r ? (zh ? `✅ 问题 #${r.num} 已关闭，已通知反馈人` : `✅ Muammo #${r.num} yopildi, yozgan odamga xabar ketdi`) : (zh ? '已经处理过了' : 'Bu allaqachon yopilgan'));
}

async function appsCmd(env, m) {
  const t = await isAdminChat(env, m.chat.id);
  if (!t) return tg(env, 'sendMessage', { chat_id: m.chat.id, text: 'Bu buyruq faqat admin uchun.' });
  const list = await sbq(env, `applications?or=(status.is.null,status.in.(new,called,waiting))&select=id,name,status,test_level,level,target&order=id.desc&limit=15`) || [];
  if (!list.length) return tg(env, 'sendMessage', { chat_id: m.chat.id, text: "📝 Ochiq ariza yo'q ✅" });
  return tg(env, 'sendMessage', { chat_id: m.chat.id, parse_mode: 'HTML', text: `📝 <b>Ochiq arizalar</b> (${list.length})\n\nArizani tanlang:`,
    reply_markup: { inline_keyboard: list.map((a) => [{ text: `#${a.id} · ${String(a.name).slice(0, 24)} · ${AST[a.status || 'new']}`, callback_data: `rs:av:${a.id}` }]) } });
}

// Cron (har daqiqa): yangi ariza → adminga tugmalar; saytdagi o'zgarishlar → arizachiga; birinchi dars oldidan eslatma
async function appWatch(env) {
  if (!env.HSKX_SERVICE_KEY) return;
  const seen = +((await cget('app-seen')) || 0) || Math.max(0, ...((await sbq(env, 'dict_events?kind=eq.app_seen&select=info&order=id.desc&limit=20')) || []).map((e) => +e.info || 0));
  const fresh = await sbq(env, `applications?id=gt.${seen}&select=id,name,status,test_level,level,target,admin_note&order=id.asc&limit=10`) || [];
  if (!seen && fresh.length) {   // birinchi ishga tushish: eski arizalar uchun xabar yubormaymiz
    const mx = Math.max(...fresh.map((a) => a.id), (((await sbq(env, 'applications?select=id&order=id.desc&limit=1')) || [])[0] || {}).id || 0);
    await logEv(env, { kind: 'app_seen', info: String(mx) }); await cput('app-seen', mx, 86400); return;
  }
  if (fresh.length) {
    const chats = await adminChats(env);
    for (const a of fresh) for (const c of chats) await tg(env, 'sendMessage', { chat_id: c, text: `${appCard(a)}\n\n⬆️ Batafsil — yuqoridagi xabarda. Amallar:`, parse_mode: 'HTML', reply_markup: { inline_keyboard: appKb(a) } });
    const mx = fresh[fresh.length - 1].id;
    await logEv(env, { kind: 'app_seen', info: String(mx) }); await cput('app-seen', mx, 86400);
  }
  // Saytda (Laoshi Zhuli → Arizalar) qilingan o'zgarishlar
  const links = await sbq(env, 'app_links?select=app_id,last_status,last_note,start_date,reminded,chat_id') || [];
  if (!links.length) return;
  const apps = await sbq(env, `applications?id=in.(${links.map((l) => l.app_id).join(',')})&select=id,name,phone,lang,status,admin_note`) || [];
  for (const a of apps) {
    const l = links.find((x) => x.app_id === a.id);
    if ((a.status || 'new') !== (l.last_status || 'new') || (a.admin_note || '') !== (l.last_note || '')) await notifyApplicant(env, a);
  }
  // Ertaga birinchi dars — eslatma (har kuni 18:00 dan keyin bir marta)
  const loc = new Date(Date.now() + 5 * 3600e3);
  if (loc.getUTCHours() >= 18) {
    const tom = new Date(Date.UTC(loc.getUTCFullYear(), loc.getUTCMonth(), loc.getUTCDate() + 1)).toISOString().slice(0, 10);
    for (const l of links.filter((x) => x.start_date === tom && x.reminded !== tom)) {
      const a = apps.find((x) => x.id === l.app_id);
      if (!a || !['enrolled', 'waiting'].includes(a.status)) continue;
      await tg(env, 'sendMessage', { chat_id: l.chat_id, text: a.lang === 'ru' ? `⏰ Напоминание: завтра первое занятие! Ждём вас 📚` : `⏰ Eslatma: ertaga birinchi darsingiz! Sizni kutamiz 📚` });
      await sbq(env, `app_links?app_id=eq.${l.app_id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ reminded: tom }) });
    }
  }
}

// ---------- ⏱ /soatlar — oylik dars soni har bir ustoz bo'yicha (davomatdan) + CSV (Excel) ----------
// Darsni kim o'tgan: o'sha kuni davomatni eng ko'p belgilagan (rec.by), bo'lmasa guruh egasi (o'rinbosar ham to'g'ri hisoblanadi).
async function monthHours(env, ym) {
  const [y, mo] = ym.split('-').map(Number);
  const start = `${ym}-01`, end = `${y}-${String(mo).padStart(2, '0')}-31_9`;
  const [gs, tch] = await Promise.all([fbGroups(env), fb(env, 'teachers')]);
  const rows = [];   // {date, group, teacher, present, total}
  await Promise.all(Object.entries(gs).map(async ([gid, g]) => {
    const att = await fbq(env, `attendance/${gid}`, `orderBy=%22$key%22&startAt=%22${start}%22&endAt=%22${end}%22`).catch(() => ({})) || {};
    for (const [k, d] of Object.entries(att)) {
      if (!d || (!d.rec && !d.meta)) continue;
      const recs = Object.values(d.rec || {});
      if (!recs.length) continue;   // hech kim belgilanmagan — dars o'tilmagan deb hisoblanadi
      const by = {}; for (const r of recs) if (r.by) by[r.by] = (by[r.by] || 0) + 1;
      const who = Object.entries(by).sort((p, r) => r[1] - p[1])[0];
      const uid = who ? who[0] : (d.meta && d.meta.ownerUid) || g.o;
      rows.push({ date: k.slice(0, 10), n: +(k.split('_')[1] || 1), gid, group: g.n, uid, teacher: ((tch || {})[uid] || {}).name || '—',
        present: recs.filter((r) => r.st === 'p' || r.st === 'l').length, total: recs.length, sub: uid !== g.o });
    }
  }));
  rows.sort((p, r) => p.teacher.localeCompare(r.teacher) || p.date.localeCompare(r.date) || p.group.localeCompare(r.group));
  return rows;
}
const UZ_MONTH = ['yanvar', 'fevral', 'mart', 'aprel', 'may', 'iyun', 'iyul', 'avgust', 'sentabr', 'oktabr', 'noyabr', 'dekabr'];
async function hoursSend(env, chat, ym) {
  const rows = await monthHours(env, ym);
  const [y, mo] = ym.split('-').map(Number);
  const title = `${UZ_MONTH[mo - 1]} ${y}`;
  if (!rows.length) return tg(env, 'sendMessage', { chat_id: chat, text: `⏱ ${title}: davomat qilingan dars topilmadi.` });
  const by = {};
  for (const r of rows) { const t = by[r.uid] = by[r.uid] || { n: r.teacher, l: 0, g: {}, sub: 0 }; t.l++; t.g[r.group] = (t.g[r.group] || 0) + 1; if (r.sub) t.sub++; }
  const list = Object.values(by).sort((p, r) => r.l - p.l);
  const text = `⏱ <b>Dars soni — ${title}</b>\n<i>davomat qilingan darslar bo'yicha</i>\n\n${list.map((t) => `👩‍🏫 <b>${nm(t.n)}</b> — <b>${t.l}</b> dars${t.sub ? ` (shundan ${t.sub} tasi o'rinbosar sifatida)` : ''}\n${Object.entries(t.g).map(([g, c]) => `   • ${nm(g)}: ${c}`).join('\n')}`).join('\n\n')}\n\nJami: ${rows.length} dars · 📎 batafsil jadval — ilovada (Excel'da ochiladi)`;
  await tg(env, 'sendMessage', { chat_id: chat, text: text.slice(0, 4000), parse_mode: 'HTML' });
  const q = (v) => `"${String(v).replace(/"/g, '""')}"`;
  const csv = '﻿' + [['Ustoz', 'Sana', 'Dars', 'Guruh', 'Kelgan', 'Belgilangan', "O'rinbosar"].map(q).join(';'),
    ...rows.map((r) => [r.teacher, r.date.split('-').reverse().join('.'), r.n, r.group, r.present, r.total, r.sub ? 'ha' : ''].map(q).join(';')),
    '', [q('Jami'), '', q(rows.length)].join(';'), ...list.map((t) => [q(t.n), '', q(t.l)].join(';'))].join('\r\n');
  const fd = new FormData();
  fd.append('chat_id', String(chat));
  fd.append('caption', `⏱ Dars soni — ${title} (${rows.length} dars)`);
  fd.append('document', new Blob([csv], { type: 'text/csv' }), `dars-soatlari-${ym}.csv`);
  await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendDocument`, { method: 'POST', body: fd });
}
async function hoursCmd(env, m, arg) {
  const t = await isAdminChat(env, m.chat.id);
  if (!t) return tg(env, 'sendMessage', { chat_id: m.chat.id, text: 'Bu buyruq faqat admin uchun.' });
  const loc = new Date(Date.now() + 5 * 3600e3);
  const cur = `${loc.getUTCFullYear()}-${String(loc.getUTCMonth() + 1).padStart(2, '0')}`;
  const prevD = new Date(Date.UTC(loc.getUTCFullYear(), loc.getUTCMonth() - 1, 1));
  const prev = `${prevD.getUTCFullYear()}-${String(prevD.getUTCMonth() + 1).padStart(2, '0')}`;
  const ym = /^\d{4}-\d{2}$/.test(arg) ? arg : null;
  if (!ym) return tg(env, 'sendMessage', { chat_id: m.chat.id, text: '⏱ Qaysi oy?', reply_markup: { inline_keyboard: [[
    { text: `📅 ${UZ_MONTH[prevD.getUTCMonth()]}`, callback_data: `rs:hs:${prev}` }, { text: `📅 ${UZ_MONTH[loc.getUTCMonth()]} (hozirgacha)`, callback_data: `rs:hs:${cur}` }]] } });
  await tg(env, 'sendChatAction', { chat_id: m.chat.id, action: 'upload_document' });
  return hoursSend(env, m.chat.id, ym);
}

// ---------- 📣 /elon — admin e'loni: o'quvchilarga (daraja/guruh bo'yicha) va guruh chatlariga ----------
// Yuborish HSK Xotira navbati orqali (notify_queue → tg-notify, ~10 daqiqa ichida), Telegram chegaralariga tushmaslik uchun.
const elonKey = (c) => `elon-${c}`;
async function elonGet(env, c) { const s = await cget(elonKey(c)); return s ? JSON.parse(s) : null; }
async function elonPut(env, c, st) { await cput(elonKey(c), JSON.stringify(st), 3600); }

async function elonRecipients(env, st) {
  const gs = await liveSb(env, await sbq(env, 'groups?select=code,name,level,zhuli_gid') || []);
  let codes = gs.map((g) => g.code);
  if (!st.all) codes = gs.filter((g) => st.groups.includes(g.code) || st.levels.includes(String(Math.min(g.level || 0, 4)))).map((g) => g.code);
  if (!codes.length) return { students: [], chats: [] };
  const studs = await sbq(env, `students?group_code=in.(${codes.map(encodeURIComponent).join(',')})&frozen_at=is.null&select=id`) || [];
  const ids = studs.map((s) => s.id);
  let chats = [];
  for (let i = 0; i < ids.length; i += 80) {
    const part = await sbq(env, `student_tg?student_id=in.(${ids.slice(i, i + 80).map(encodeURIComponent).join(',')})&chat_id=not.is.null&select=chat_id`) || [];
    chats = chats.concat(part.map((x) => x.chat_id));
  }
  const gchats = st.chats ? ((await sbq(env, `group_chats?group_code=in.(${codes.map(encodeURIComponent).join(',')})&chat_id=not.is.null&select=chat_id`)) || []).map((x) => x.chat_id) : [];
  return { students: [...new Set(chats)], chats: [...new Set(gchats)], ngroups: codes.length };
}

async function elonMenu(env, st) {
  const gs = await liveSb(env, await sbq(env, 'groups?select=code,name,level,zhuli_gid&order=name') || []);
  const on = (b) => (b ? '✅ ' : '▫️ ');
  const kb = [[{ text: on(st.all) + 'Hamma guruhlar', callback_data: 'rs:eA' }],
    ['1', '2', '3', '4'].map((l) => ({ text: on(st.levels.includes(l)) + `HSK ${l}${l === '4' ? '+' : ''}`, callback_data: `rs:eL:${l}` }))];
  if (st.showGroups) for (let i = 0; i < gs.length && i < 40; i += 2) kb.push(gs.slice(i, i + 2).map((g) => ({ text: on(st.groups.includes(g.code)) + String(g.name).slice(0, 22), callback_data: `rs:eG:${g.code}`.slice(0, 64) })));
  else kb.push([{ text: `👥 Aniq guruhlarni tanlash${st.groups.length ? ` (${st.groups.length})` : ''}`, callback_data: 'rs:eS' }]);
  kb.push([{ text: on(st.chats) + 'Guruh chatlariga ham', callback_data: 'rs:eC' }]);
  kb.push([{ text: "👁 Ko'rib chiqish", callback_data: 'rs:eP' }, { text: '❌ Bekor', callback_data: 'rs:eX' }]);
  return { text: `📣 <b>E'lon</b>\n\n${esc(st.text).slice(0, 600)}${st.text.length > 600 ? '…' : ''}\n\n<b>Kimga yuboramiz?</b>`, kb };
}

async function elonCmd(env, m) {
  const t = await isAdminChat(env, m.chat.id);
  if (!t) return tg(env, 'sendMessage', { chat_id: m.chat.id, text: 'Bu buyruq faqat admin uchun.' });
  await elonPut(env, m.chat.id, { stage: 'text', levels: [], groups: [], all: false, chats: true });
  return tg(env, 'sendMessage', { chat_id: m.chat.id, parse_mode: 'HTML', text: "📣 <b>Yangi e'lon</b>\n\nE'lon matnini bitta xabar qilib yuboring.\nBekor qilish: /bekor" });
}
async function elonText(env, m, st) {
  st.text = String(m.text || m.caption || '').trim().slice(0, 3500);
  if (st.text.length < 3) return tg(env, 'sendMessage', { chat_id: m.chat.id, text: "Matn juda qisqa. Qaytadan yuboring yoki /bekor." });
  st.stage = 'aud';
  await elonPut(env, m.chat.id, st);
  const v = await elonMenu(env, st);
  return tg(env, 'sendMessage', { chat_id: m.chat.id, text: v.text, parse_mode: 'HTML', reply_markup: { inline_keyboard: v.kb } });
}
async function onElonCb(env, cq, act, x) {
  const ans = (text, alert = false) => tg(env, 'answerCallbackQuery', { callback_query_id: cq.id, ...(text ? { text, show_alert: alert } : {}) });
  const t = await isAdminChat(env, cq.from.id);
  if (!t) return ans('Faqat admin uchun', true);
  const st = await elonGet(env, cq.from.id);
  if (!st || !st.text) return ans("E'lon eskirgan — /elon ni qaytadan bosing", true);
  const show = (v) => cq.message && tg(env, 'editMessageText', { chat_id: cq.message.chat.id, message_id: cq.message.message_id, text: v.text, parse_mode: 'HTML', reply_markup: { inline_keyboard: v.kb } });
  const tog = (arr, v) => (arr.includes(v) ? arr.filter((z) => z !== v) : arr.concat([v]));
  if (act === 'eX') { await cdel(elonKey(cq.from.id)); await ans('Bekor qilindi'); return show({ text: "📣 E'lon bekor qilindi.", kb: [] }); }
  if (act === 'eA') st.all = !st.all;
  if (act === 'eL') st.levels = tog(st.levels, x);
  if (act === 'eG') st.groups = tog(st.groups, x);
  if (act === 'eS') st.showGroups = !st.showGroups;
  if (act === 'eC') st.chats = !st.chats;
  if (act === 'eP' || act === 'eY') {
    if (!st.all && !st.levels.length && !st.groups.length) return ans('Avval kimga yuborishni tanlang', true);
    const r = await elonRecipients(env, st);
    if (act === 'eP') {
      await ans();
      await elonPut(env, cq.from.id, st);
      return show({ text: `📣 <b>Ko'rib chiqish</b>\n\n${esc(st.text)}\n\n———\n👤 O'quvchilar (botga ulangan): <b>${r.students.length}</b>\n💬 Guruh chatlari: <b>${r.chats.length}</b>\n👥 Guruhlar: ${r.ngroups || 0}\n\nYuboraymi?`.slice(0, 4000),
        kb: [[{ text: `📤 Yuborish (${r.students.length + r.chats.length})`, callback_data: 'rs:eY' }], [{ text: "✏️ Qabul qiluvchilarni o'zgartirish", callback_data: 'rs:eB' }, { text: '❌ Bekor', callback_data: 'rs:eX' }]] });
    }
    const all = r.students.concat(r.chats);
    if (!all.length) return ans("Qabul qiluvchi yo'q", true);
    const txt = `📣 <b>E'lon</b>\n\n${esc(st.text)}`;
    for (let i = 0; i < all.length; i += 200) await sbq(env, 'notify_queue', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(all.slice(i, i + 200).map((c) => ({ chat_id: c, text: txt }))) });
    await sbq(env, 'rpc/_kick_notify', { method: 'POST', body: '{}' }).catch(() => null);
    await logEv(env, { chat_id: cq.from.id, kind: 'elon', info: `${r.students.length} o'quvchi, ${r.chats.length} chat · ${st.all ? 'hamma' : [...st.levels.map((l) => 'HSK' + l), ...st.groups].join(',')}`.slice(0, 300) });
    await cdel(elonKey(cq.from.id));
    await ans('📤 Navbatga qo\'yildi');
    return show({ text: `📤 <b>E'lon yuborildi</b>\n\n👤 ${r.students.length} o'quvchi · 💬 ${r.chats.length} guruh chati\n<i>HSK Xotira navbati orqali bir necha daqiqada yetib boradi.</i>`, kb: [] });
  }
  if (act === 'eB') { /* menyuga qaytish */ }
  await elonPut(env, cq.from.id, st);
  await ans();
  return show(await elonMenu(env, st));
}

// ---------- 🎟 Sinov (trial) kirishi: lug'at + Laoshi Zhuli «🎟 Sinov» guruhi, muddatni admin (yoki ruxsatli laoshi) belgilaydi ----------
const TRIAL_GROUP = '🎟 Sinov';
async function addStudentFb(env, t, gid, name, note) {
  const gs = await fbGroups(env);
  const studs = await fb(env, `groupStudents/${gid}`) || {};
  const used = new Set(Object.values(studs).map((s) => s.code));
  let code;
  for (let i = 0; i < 20 && !code; i++) {
    const c = Array.from({ length: 6 }, () => CODE_ALPHA[Math.floor(Math.random() * CODE_ALPHA.length)]).join('');
    if (!used.has(c) && !(await fb(env, `codes/${await sha('code:' + c)}`))) code = c;
  }
  if (!code) throw new Error('Kod yaratilmadi');
  const sid = rid(10); name = String(name).trim().replace(/\s+/g, ' ').slice(0, 80);
  await fb(env, '', 'PATCH', { [`groupStudents/${gid}/${sid}`]: { name, code, addedAt: Date.now() },
    [`roster/${gid}/${await sha(gid + ':' + code)}`]: { s: sid, n: name }, [`codes/${await sha('code:' + code)}`]: { g: gid } });
  await fb(env, 'logs', 'POST', { at: { '.sv': 'timestamp' }, action: 'group.students', byUid: t.fb_uid || 'telegram-bot', byName: `${t.name} (Telegram)`, byEmail: '', targetName: (gs[gid] || {}).n || '', groupId: gid, note });
  return { code, sid, gname: (gs[gid] || {}).n || '' };
}
async function freezeFb(env, gid, sid, code, name, on, by) {
  await fb(env, '', 'PATCH', on
    ? { [`groupStudents/${gid}/${sid}/frozen`]: { at: Date.now(), by: by || 'telegram-bot' }, [`roster/${gid}/${await sha(gid + ':' + code)}`]: null, [`codes/${await sha('code:' + code)}`]: null }
    : { [`groupStudents/${gid}/${sid}/frozen`]: null, [`roster/${gid}/${await sha(gid + ':' + code)}`]: { s: sid, n: name }, [`codes/${await sha('code:' + code)}`]: { g: gid } });
}
async function trialGroup(env, t) {
  const gs = await fbGroups(env);
  const ex = Object.entries(gs).find(([, g]) => g.n === TRIAL_GROUP);
  if (ex) return ex[0];
  const gid = rid(10);
  await fb(env, '', 'PATCH', { [`groups/${gid}`]: { name: TRIAL_GROUP, note: "Bot orqali berilgan sinov kirishlari (@rest_osbot /sinov). Muddat tugaganda o'quvchi muzlatiladi.", ownerUid: t.fb_uid, ownerName: t.name, createdAt: Date.now() },
    [`roster/${gid}/_owner`]: t.fb_uid });
  await fb(env, 'logs', 'POST', { at: { '.sv': 'timestamp' }, action: 'group.create', byUid: t.fb_uid, byName: `${t.name} (Telegram)`, byEmail: '', targetName: TRIAL_GROUP, groupId: gid });
  await cdel('fb-groups');
  return gid;
}
async function canTrial(env, chat) {
  const t = await teacherFb(env, chat);
  if (!t) return null;
  if (t.role === 'admin') return t;
  const p = (await sbq(env, `trial_teachers?teacher_id=eq.${t.id}&select=teacher_id&limit=1`) || [])[0];
  return p ? t : null;
}
const trKey = (c) => `sinov-${c}`;
const dmy = (iso) => { const d = new Date(new Date(iso).getTime() + 5 * 3600e3); return `${String(d.getUTCDate()).padStart(2, '0')}.${String(d.getUTCMonth() + 1).padStart(2, '0')}.${d.getUTCFullYear()}`; };
const daysLeft = (iso) => Math.ceil((new Date(iso) - Date.now()) / 864e5);
function trialCard(x, bot) {
  const st = x.status === 'closed' ? '🔒 yopilgan' : daysLeft(x.expires_at) > 0 ? `🟢 ${daysLeft(x.expires_at)} kun qoldi` : '⏰ muddati tugagan — qaror kutilmoqda';
  return `🎟 <b>${esc(x.name)}</b> · ${st}\n📅 ${dmy(x.created_at)} → ${dmy(x.expires_at)} (${x.days} kun)\n👤 Bergan: ${esc(x.created_by_name || '—')}\n${x.chat_id ? '✅ Botga ulangan' : `🔗 Havola: https://t.me/${bot}?start=tr_${x.token}`}${x.code ? `\n🔑 Laoshi Zhuli kodi: <code>${x.code}</code>` : ''}`;
}
function trialKb(x) {
  const kb = [[3, 7, 14, 30].map((d) => ({ text: `+${d} kun`, callback_data: `rs:yx:${x.id}:${d}` })), [{ text: '✏️ Boshqa muddat', callback_data: `rs:ye:${x.id}` }]];
  if (x.status !== 'closed') kb.push([{ text: '🔒 Hozir yopish', callback_data: `rs:yz:${x.id}` }]);
  kb.push([{ text: '📋 Barcha sinovlar', callback_data: 'rs:yl' }]);
  return kb;
}
async function trialsList(env, t) {
  const mine = t.role === 'admin' ? '' : `created_by=eq.${t.id}&`;
  const list = await sbq(env, `trials?${mine}or=(status.eq.active,closed_at.gt.${new Date(Date.now() - 14 * 864e5).toISOString()})&select=*&order=created_at.desc&limit=25`) || [];
  const kb = list.map((x) => [{ text: `${x.status === 'closed' ? '🔒' : daysLeft(x.expires_at) > 0 ? '🟢' : '⏰'} ${String(x.name).slice(0, 22)} · ${x.status === 'closed' ? 'yopilgan' : daysLeft(x.expires_at) > 0 ? daysLeft(x.expires_at) + ' kun' : 'tugagan'}`, callback_data: `rs:yv:${x.id}` }]);
  kb.push([{ text: '➕ Yangi sinov', callback_data: 'rs:yn' }]);
  if (t.role === 'admin') kb.push([{ text: '👩‍🏫 Laoshilarga ruxsat', callback_data: 'rs:yP' }]);
  return { text: `🎟 <b>Sinov kirishlari</b> (${list.length})\n\nSinov — lug'at, /mavzu, Laoshi Zhuli va HSK Xotira. Muddat tugaganda kirish to'xtaydi va sizdan uzaytirish yoki yopish so'raladi.`, kb };
}
async function trialCmd(env, m, list) {
  const t = await canTrial(env, m.chat.id);
  if (!t) return tg(env, 'sendMessage', { chat_id: m.chat.id, text: "Sinov berish huquqi faqat admin va admin ruxsat bergan laoshilarda." });
  if (!env.FB_SA) return tg(env, 'sendMessage', { chat_id: m.chat.id, text: "Firebase kaliti yo'q." });
  if (list) { const v = await trialsList(env, t); return tg(env, 'sendMessage', { chat_id: m.chat.id, text: v.text, parse_mode: 'HTML', reply_markup: { inline_keyboard: v.kb } }); }
  await cput(trKey(m.chat.id), JSON.stringify({ stage: 'name' }), 1800);
  return tg(env, 'sendMessage', { chat_id: m.chat.id, parse_mode: 'HTML', text: "🎟 <b>Yangi sinov kirishi</b>\n\nKimga? <b>Ism va familiyasini</b> yozing.\nBekor qilish: /bekor" });
}
async function trialCreate(env, chat, t, name, days) {
  const gid = await trialGroup(env, t);
  const s = await addStudentFb(env, t, gid, name, `+1 (sinov ${days} kun)`);
  const token = rid(14);
  const exp = new Date(Date.now() + days * 864e5).toISOString();
  await sbq(env, 'trials', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ token, name, days, status: 'active', created_at: new Date().toISOString(), expires_at: exp, created_by: t.id, created_by_name: t.name, gid, sid: s.sid, code: s.code }) });
  const x = (await sbq(env, `trials?token=eq.${token}&select=*&limit=1`) || [])[0];
  const bot = (await botName(env)) || 'rest_osbot';
  await tg(env, 'sendMessage', { chat_id: chat, parse_mode: 'HTML', link_preview_options: { is_disabled: true },
    text: `✅ <b>Sinov yaratildi</b>\n\n${trialCard(x, bot)}\n\n👇 Shu havolani ${esc(name)}ga yuboring — u bosib botga kirsa, hammasi ochiladi:\nhttps://t.me/${bot}?start=tr_${token}`, reply_markup: { inline_keyboard: trialKb(x) } });
}
async function trialText(env, m, st, text) {
  const t = await canTrial(env, m.chat.id);
  if (!t) { await cdel(trKey(m.chat.id)); return; }
  if (st.stage === 'name') {
    if (text.length < 2) return tg(env, 'sendMessage', { chat_id: m.chat.id, text: 'Ismni yozing (kamida 2 harf).' });
    await cput(trKey(m.chat.id), JSON.stringify({ stage: 'days', name: text.slice(0, 80) }), 1800);
    return tg(env, 'sendMessage', { chat_id: m.chat.id, parse_mode: 'HTML', text: `🎟 <b>${esc(text)}</b> — necha kunlik sinov?\nTugmani bosing yoki kunlar sonini yozing (1–180).`,
      reply_markup: { inline_keyboard: [[3, 7, 14, 30].map((d) => ({ text: `${d} kun`, callback_data: `rs:yc:${d}` }))] } });
  }
  const n = parseInt(text, 10);
  if (!(n >= 1 && n <= 180)) return tg(env, 'sendMessage', { chat_id: m.chat.id, text: 'Kunlar sonini raqam bilan yozing (1–180).' });
  await cdel(trKey(m.chat.id));
  if (st.stage === 'days') return trialCreate(env, m.chat.id, t, st.name, n);
  if (st.stage === 'ext') return trialExtend(env, m.chat.id, t, st.id, n, null);
}
async function trialAllowed(env, t, x) { return t.role === 'admin' || x.created_by === t.id; }
async function trialExtend(env, chat, t, id, days, cq) {
  const x = (await sbq(env, `trials?id=eq.${+id}&select=*&limit=1`) || [])[0];
  if (!x || !(await trialAllowed(env, t, x))) return tg(env, 'sendMessage', { chat_id: chat, text: 'Sinov topilmadi.' });
  const base = Math.max(Date.now(), new Date(x.expires_at).getTime());
  const exp = new Date(base + days * 864e5).toISOString();
  if (x.status === 'closed' || new Date(x.expires_at) < new Date()) await freezeFb(env, x.gid, x.sid, x.code, x.name, false);
  await sbq(env, `trials?id=eq.${x.id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ expires_at: exp, days: x.days + days, status: 'active', asked_at: null, closed_at: null }) });
  if (x.chat_id) { await cdel(`role-${x.chat_id}`); await tg(env, 'sendMessage', { chat_id: x.chat_id, text: `⏳ Sinov kirishingiz uzaytirildi — ${dmy(exp)} gacha. Davom eting! 加油！` }); }
  const y = { ...x, expires_at: exp, days: x.days + days, status: 'active' };
  const v = { text: `${trialCard(y, (await botName(env)) || 'rest_osbot')}\n\n✅ +${days} kun qo'shildi`, kb: trialKb(y) };
  if (cq && cq.message) return tg(env, 'editMessageText', { chat_id: cq.message.chat.id, message_id: cq.message.message_id, text: v.text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: { inline_keyboard: v.kb } });
  return tg(env, 'sendMessage', { chat_id: chat, text: v.text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: { inline_keyboard: v.kb } });
}
async function trialClose(env, t, x) {
  if (x.status !== 'closed' && new Date(x.expires_at) > new Date()) await freezeFb(env, x.gid, x.sid, x.code, x.name, true, t ? t.fb_uid : null);
  else if (x.status !== 'closed' && !x.asked_at) await freezeFb(env, x.gid, x.sid, x.code, x.name, true, t ? t.fb_uid : null);
  await sbq(env, `trials?id=eq.${x.id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ status: 'closed', closed_at: new Date().toISOString() }) });
  if (x.chat_id) { await cdel(`role-${x.chat_id}`); await tg(env, 'sendMessage', { chat_id: x.chat_id, text: `🎟 Sinov kirishingiz yakunlandi. Qatnashganingiz uchun rahmat!\n\nKursga yozilish: ${LZ}ariza/` }); }
}
async function trialOpen(env, m, token) {
  const x = (await sbq(env, `trials?token=eq.${encodeURIComponent(token)}&select=*&limit=1`) || [])[0];
  if (!x || x.status === 'closed') return tg(env, 'sendMessage', { chat_id: m.chat.id, text: "Bu sinov havolasi eskirgan yoki yopilgan." });
  if (x.chat_id && +x.chat_id !== +m.chat.id) return tg(env, 'sendMessage', { chat_id: m.chat.id, text: "Bu havola boshqa Telegram akkauntda allaqachon ishlatilgan." });
  if (new Date(x.expires_at) < new Date()) return tg(env, 'sendMessage', { chat_id: m.chat.id, text: "Sinov muddati tugagan. Uzaytirish uchun sizga havola bergan ustozga murojaat qiling." });
  if (!x.chat_id) await sbq(env, `trials?id=eq.${x.id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ chat_id: m.chat.id }) });
  await cdel(`role-${m.chat.id}`);
  const bot = (await botName(env)) || 'rest_osbot';
  await tg(env, 'sendMessage', { chat_id: m.chat.id, parse_mode: 'HTML', link_preview_options: { is_disabled: true },
    text: `🎟 <b>Xush kelibsiz, ${esc(x.name)}!</b>\nSinov kirishi ${dmy(x.expires_at)} gacha ochiq.\n
📖 <b>Lug'at</b> — shu botga xitoycha so'z yoki gap yozing (masalan 你好), istalgan chatda: <code>@${bot} 你好</code>
🗂 /mavzu — kanal postlari mavzu bo'yicha
📚 <b>Laoshi Zhuli</b> (testlar): ${LZ}laoshi/?portal=${x.gid}
🔑 Laoshi Zhuli kodi: <code>${x.code}</code>
🎮 <b>HSK Xotira</b> (so'z o'yinlari, kod shart emas): ${LZ}hsk-xotira/
📢 Kanal: @${env.CHANNEL || 'xiaogou_hsk'}

Kodni hech kimga bermang. Yoqsa — kursga yoziling: ${LZ}ariza/` });
  if (x.created_by) {
    const l = (await sbq(env, `tg_links?teacher_id=eq.${x.created_by}&chat_id=not.is.null&select=chat_id&limit=1`) || [])[0];
    if (l) await tg(env, 'sendMessage', { chat_id: l.chat_id, text: `✅ ${x.name} sinov kirishini ochdi (${dmy(x.expires_at)} gacha).` });
  }
}
// Cron: muddati tugaganlar → kirish to'xtaydi (muzlatiladi), bergan laoshi va adminlardan qaror so'raladi
async function trialWatch(env) {
  const due = await sbq(env, `trials?status=eq.active&asked_at=is.null&expires_at=lt.${new Date().toISOString()}&select=*&limit=10`) || [];
  if (!due.length) return;
  const admins = await adminChats(env);
  const bot = (await botName(env)) || 'rest_osbot';
  for (const x of due) {
    await sbq(env, `trials?id=eq.${x.id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ asked_at: new Date().toISOString() }) });
    try { await freezeFb(env, x.gid, x.sid, x.code, x.name, true); } catch (e) { console.log(`trial freeze: ${e.message}`); }
    if (x.chat_id) await cdel(`role-${x.chat_id}`);
    const to = new Set(admins);
    if (x.created_by) { const l = (await sbq(env, `tg_links?teacher_id=eq.${x.created_by}&chat_id=not.is.null&select=chat_id&limit=1`) || [])[0]; if (l) to.add(l.chat_id); }
    for (const c of to) await tg(env, 'sendMessage', { chat_id: c, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, text: `⏰ <b>Sinov muddati tugadi</b> — kirish vaqtincha to'xtatildi\n\n${trialCard({ ...x, asked_at: 1 }, bot)}\n\nUzaytiramizmi yoki yopamizmi?`, reply_markup: { inline_keyboard: trialKb(x) } });
  }
}
async function onTrialCb(env, cq, act, a1, a2) {
  const ans = (text, alert = false) => tg(env, 'answerCallbackQuery', { callback_query_id: cq.id, ...(text ? { text, show_alert: alert } : {}) });
  const t = await canTrial(env, cq.from.id);
  if (!t) return ans("Ruxsat yo'q", true);
  const show = (v) => cq.message && tg(env, 'editMessageText', { chat_id: cq.message.chat.id, message_id: cq.message.message_id, text: v.text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: { inline_keyboard: v.kb } });
  const bot = (await botName(env)) || 'rest_osbot';
  try {
    if (act === 'yn') { await ans(); await cput(trKey(cq.from.id), JSON.stringify({ stage: 'name' }), 1800); return tg(env, 'sendMessage', { chat_id: cq.from.id, parse_mode: 'HTML', text: '🎟 Kimga? <b>Ism va familiyasini</b> yozing. Bekor: /bekor' }); }
    if (act === 'yc') {
      const st = JSON.parse((await cget(trKey(cq.from.id))) || 'null');
      if (!st || !st.name) return ans('Eskirgan — /sinov ni qaytadan bosing', true);
      await cdel(trKey(cq.from.id)); await ans('⏳ Yaratilmoqda…');
      return trialCreate(env, cq.from.id, t, st.name, +a1);
    }
    if (act === 'yl') { await ans(); return show(await trialsList(env, t)); }
    if (act === 'yP' || act === 'yp') {
      if (t.role !== 'admin') return ans('Faqat admin uchun', true);
      if (act === 'yp') {
        const ex = (await sbq(env, `trial_teachers?teacher_id=eq.${a1}&select=teacher_id`) || []).length;
        if (ex) await sbq(env, `trial_teachers?teacher_id=eq.${a1}`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } });
        else await sbq(env, 'trial_teachers', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ teacher_id: a1, granted_by: t.name }) });
      }
      const ts = await sbq(env, 'teachers?role=neq.admin&select=id,name&order=name') || [];
      const ok = new Set(((await sbq(env, 'trial_teachers?select=teacher_id')) || []).map((x) => x.teacher_id));
      await ans(act === 'yp' ? '✅ Saqlandi' : '');
      return show({ text: "👩‍🏫 <b>Sinov berish huquqi</b>\n\nBelgilangan laoshilar /sinov orqali o'zi sinov bera oladi, muddatni tanlaydi, uzaytiradi va yopadi (faqat o'zi berganlarini).",
        kb: ts.map((x) => [{ text: `${ok.has(x.id) ? '✅' : '▫️'} ${String(x.name).slice(0, 30)}`, callback_data: `rs:yp:${x.id}` }]).concat([[{ text: '⬅️ Sinovlar', callback_data: 'rs:yl' }]]) });
    }
    const x = (await sbq(env, `trials?id=eq.${+a1}&select=*&limit=1`) || [])[0];
    if (!x || !(await trialAllowed(env, t, x))) return ans('Sinov topilmadi', true);
    if (act === 'yv') { await ans(); return show({ text: trialCard(x, bot), kb: trialKb(x) }); }
    if (act === 'yx') { await ans(`+${a2} kun`); return trialExtend(env, cq.from.id, t, x.id, +a2, cq); }
    if (act === 'ye') { await ans(); await cput(trKey(cq.from.id), JSON.stringify({ stage: 'ext', id: x.id }), 1800); return tg(env, 'sendMessage', { chat_id: cq.from.id, text: `${x.name}: necha kun qo'shamiz? Raqam yozing (1–180).` }); }
    if (act === 'yz') { await trialClose(env, t, x); await ans('🔒 Yopildi'); return show({ text: trialCard({ ...x, status: 'closed' }, bot) + '\n\n🔒 Yopildi: kirish to\'xtatildi, Laoshi Zhuli\'da muzlatildi.', kb: [[{ text: '♻️ Qayta ochish (+7 kun)', callback_data: `rs:yx:${x.id}:7` }], [{ text: '📋 Barcha sinovlar', callback_data: 'rs:yl' }]] }); }
  } catch (e) { console.log(`trial: ${e.message}`); return ans('Xato: ' + e.message.slice(0, 150), true); }
}

// ---------- 🚨 Nosozlik signali: har 10 daqiqada tekshiruv, muammo 2 marta ketma-ket ko'rinsa — adminga; tuzalsa — «tiklandi» ----------
const GH_REPO = 'umidjon-userbot/chinese-content-manager';
const WATCH_SITES = [['Laoshi Zhuli sayti', 'https://darsliklar.github.io/laoshi-zhuli/'], ['HSK Xotira sayti', 'https://darsliklar.github.io/laoshi-zhuli/hsk-xotira/'],
  ['Kanal sayti (kontent menejer)', 'https://umidjon-userbot.github.io/chinese-content-manager/']];
async function healthProblems(env) {
  const P = {};   // kalit → izoh
  const okRuns = new Set(); Object.defineProperty(P, 'okRuns', { value: okRuns });   // oxirgi yurishi muvaffaqiyatli workflow'lar (kalitlar ro'yxatiga kirmaydi)
  // 1) HSK Xotira avtomatikasi (Supabase cron, xabarlar navbati)
  if (env.HSKX_SERVICE_KEY) {
    try {
      const h = await sbq(env, 'rpc/sys_health', { method: 'POST', body: '{}' });
      if (!h) P['sb'] = "HSK Xotira bazasi (Supabase) javob bermayapti";
      else {
        for (const f of h.cron_fail || []) P[`cron:${f.jobname}`] = `Avtomatik vazifa «${f.jobname}» xato bilan tugadi (${f.n} marta)${f.msg ? ': ' + String(f.msg).slice(0, 120) : ''}`;
        for (const j of h.cron_stuck || []) P[`stuck:${j}`] = `Avtomatik vazifa «${j}» 20 daqiqadan beri tugamayapti`;
        if (h.cron_last && Date.now() - new Date(h.cron_last) > 25 * 60e3) P['cronstop'] = "HSK Xotira avtomatik vazifalari to'xtab qolgan (25+ daqiqa)";
        if (h.queue_old > 0) P['queue'] = `${h.queue_old} ta xabar 40 daqiqadan beri yuborilmay turibdi (eslatmalar, xulosalar)`;
      }
    } catch (e) { P['sb'] = `HSK Xotira bazasi: ${String(e.message).slice(0, 100)}`; }
  }
  // 2) Saytlar
  await Promise.all(WATCH_SITES.map(async ([n, u]) => {
    try { const r = await fetch(u, { method: 'GET', cf: { cacheTtl: 0 } }); if (r.status >= 400) P[`site:${u}`] = `${n} ochilmayapti (HTTP ${r.status})`; }
    catch (e) { P[`site:${u}`] = `${n} ochilmayapti`; }
  }));
  // 3) Telegram botlar (webhook xatolari)
  for (const [n, tok] of [['@rest_osbot', env.TELEGRAM_BOT_TOKEN], ['Kanal boti (BotPapa)', env.DOGGY_BOT_TOKEN]]) {
    if (!tok) continue;
    try {
      const w = ((await (await fetch(`https://api.telegram.org/bot${tok}/getWebhookInfo`)).json()) || {}).result || {};
      if (!w.url) P[`tg:${n}`] = `${n}: webhook o'rnatilmagan — bot xabarlarni olmayapti`;
      else if (w.last_error_date && Date.now() / 1000 - w.last_error_date < 15 * 60 && (w.pending_update_count || 0) > 3)
        P[`tg:${n}`] = `${n}: xabarlar yetib bormayapti (${w.pending_update_count} ta kutmoqda) — ${String(w.last_error_message || '').slice(0, 80)}`;
    } catch (e) { /* Telegram'ning o'zi bir lahza javob bermasa — e'tiborsiz */ }
  }
  // 4) GitHub workflow'lar (kanal postlari, ob-havo)
  if (env.GH_TOKEN) {
    try {
      const r = await fetch(`https://api.github.com/repos/${GH_REPO}/actions/runs?per_page=40`, { headers: { Authorization: `Bearer ${env.GH_TOKEN}`, 'User-Agent': 'rest-osbot', Accept: 'application/vnd.github+json' } });
      if (r.ok) {
        const runs = ((await r.json()).workflow_runs || []).filter((x) => x.status === 'completed');
        const byName = {};
        for (const x of runs) (byName[x.name] = byName[x.name] || []).push(x);
        // Meta ilovani cheklagan bo'lsa, xabarni scripts/instagram.py o'zi beradi (blok va ochilgani) — bu yerda takrorlanmaydi
        let igBlock = false;
        try { const g = await fetch(`https://raw.githubusercontent.com/${GH_REPO}/main/data/instagram.json`, { cf: { cacheTtl: 0 } }); igBlock = g.ok && !!(await g.json()).blocked; } catch (e) { /* e'tiborsiz */ }
        for (const [n, xs] of Object.entries(byName)) {
          if (igBlock && /Instagram/.test(n)) continue;
          if (xs[0].conclusion === 'success') okRuns.add(`gh:${n}`);
          const last = xs.slice(0, 2);
          if (last.length === 2 && last.every((x) => x.conclusion === 'failure') && Date.now() - new Date(last[0].created_at) < 6 * 3600e3)
            P[`gh:${n}`] = `GitHub: «${n}» oxirgi 2 marta xato bilan tugadi`;
        }
        const t = new Date(Date.now() + 5 * 3600e3), hm = t.getUTCHours() * 60 + t.getUTCMinutes();
        if (hm >= 8 * 60 + 50 && hm < 12 * 60) {
          const since = Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate()) - 5 * 3600e3;
          const ok = runs.some((x) => /Ob-havo/i.test(x.name) && x.conclusion === 'success' && new Date(x.created_at) >= since);
          if (!ok) P['weather'] = "Bugungi ob-havo posti hali chiqmagan";
        }
      }
    } catch (e) { /* GitHub API vaqtincha javob bermasa — e'tiborsiz */ }
  }
  // 5) HSK Xotira botiga uzatish xatolari
  const ff = +(await cget('fwd-fail') || 0);
  if (ff >= 5) P['fwd'] = `HSK Xotira boti (eslatmalar, /join) javob bermayapti — ${ff} ta xabar uzatilmadi`;
  return P;
}
async function healthWatch(env) {
  const P = await healthProblems(env);
  const last = ((await sbq(env, 'dict_events?kind=eq.health&select=info&order=id.desc&limit=1')) || [])[0];
  let st = { seen: [], alerted: [] };
  try { if (last) st = JSON.parse(last.info); } catch (e) { /* bo'sh holat */ }
  const keys = Object.keys(P), seen = new Set(st.seen || []), alerted = new Set(st.alerted || []);
  const fresh = keys.filter((k) => seen.has(k) && !alerted.has(k));           // 2-marta ketma-ket — haqiqiy muammo
  const fixed = [...alerted].filter((k) => !P[k]);
  const said = fixed.filter((k) => !k.startsWith('gh:') || P.okRuns.has(k));   // xato shunchaki eskirgan bo'lsa, «tiklandi» deyilmaydi
  const nowAlerted = keys.filter((k) => alerted.has(k) || fresh.includes(k));
  if (fresh.length || said.length) {
    const lines = [];
    if (fresh.length) lines.push('🚨 <b>Nosozlik</b>\n\n' + fresh.map((k) => '• ' + esc(P[k])).join('\n'));
    if (said.length) lines.push('✅ <b>Tiklandi</b> — endi ishlayapti:\n\n' + said.map((k) => '• ' + esc(st.text && st.text[k] ? st.text[k] : k)).join('\n'));
    for (const c of await adminChats(env)) await tg(env, 'sendMessage', { chat_id: c, parse_mode: 'HTML', text: lines.join('\n\n') });
  }
  const next = { seen: keys, alerted: nowAlerted, text: Object.fromEntries(nowAlerted.map((k) => [k, P[k]])) };
  if (JSON.stringify(next.seen) !== JSON.stringify(st.seen) || JSON.stringify(next.alerted) !== JSON.stringify(st.alerted || []))
    await logEv(env, { kind: 'health', info: JSON.stringify(next) });
  if (+(await cget('fwd-fail') || 0)) await cdel('fwd-fail');
}

let NAME = null;
async function botName(env) {
  if (NAME) return NAME;
  const j = await tg(env, 'getMe', {});
  NAME = j.result && j.result.username;
  return NAME;
}

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(secTick(env).catch((e) => console.log(`secTick: ${e.message}`)));   // 🔐 pauzaga bog'liq emas
    // Apply the same pause and quiet hours as the Zhuli queue. Leave incoming commands online.
    if (await sbq(env, 'rpc/zl_auto_open', { method: 'POST', body: '{}' }) !== true) return;
    const now = new Date(Date.now() + 5 * 3600e3);   // Toshkent
    if (now.getUTCDate() === 1 && now.getUTCHours() === 9 && now.getUTCMinutes() >= 5 && now.getUTCMinutes() < 8) {
      const pm = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)), ym = pm.toISOString().slice(0, 7);
      if (!(await cget(`hrs-${ym}`)) && !((await sbq(env, `dict_events?kind=eq.hours_report&info=eq.${ym}&select=id&limit=1`)) || []).length) {
        await cput(`hrs-${ym}`, 1, 86400); await logEv(env, { kind: 'hours_report', info: ym });
        for (const c of await adminChats(env)) { try { await hoursSend(env, c, ym); } catch (e) { console.log(`hours: ${e.message}`); } }
      }
      return;
    }
    if (now.getUTCDay() === 1 && now.getUTCHours() === 9 && now.getUTCMinutes() < 3) {
      try { await weeklyReport(env); } catch (e) { console.log(`weeklyReport: ${e.message}`); }
      return;
    }
    if (now.getUTCMinutes() % 5 === 1) { try { await dgameBoard(env); } catch (e) { console.log(`dgameBoard: ${String(e.message).slice(0, 13)}`); } }   // 🏆
    if (now.getUTCMinutes() % 10 === 3) { try { await healthWatch(env); } catch (e) { console.log(`healthWatch: ${e.message}`); } return; }
    try { await appWatch(env); } catch (e) { console.log(`appWatch: ${e.message}`); }
    try { await trialWatch(env); } catch (e) { console.log(`trialWatch: ${e.message}`); }
    try { await lockWatch(env); } catch (e) { console.log(`lockWatch: ${e.message}`); }
  },
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/health') return new Response('ok');
    if (url.pathname.startsWith('/admin/')) return adminApi(env, request, url);
    if (url.pathname === '/internal/ref-send' && request.method === 'POST') return refInternal(env, request);
    if (url.pathname === '/auth/device') return secDevice(env, request, url);
    if (url.pathname === '/auth/ips') return secIps(env, request);
    if (url.pathname === '/code/check') return codeCheck(env, request);
    if (url.pathname === '/dgame') return dgameApi(env, request, ctx);
    if (url.pathname === '/transfer') return transferApi(env, request);
    if (url.pathname === '/bug') return bugApi(env, request);
    if (request.method === 'POST' && url.pathname === '/tg') {
      if (request.headers.get('X-Telegram-Bot-Api-Secret-Token') !== env.WEBHOOK_SECRET) return new Response('forbidden', { status: 403 });
      const raw = await request.text();
      let u = null; try { u = JSON.parse(raw); } catch (e) { /* */ }
      if (u && ctx) ctx.waitUntil(tap(env, u).catch((e) => console.log(`tap: ${String(e.message).slice(0, 13)}`)));   // 💬 nusxa, botni kutdirmaydi
      if (u && u.message && /^\/stop\b/.test(String(u.message.text || '')) && u.message.chat) await cdel(`role-${u.message.chat.id}`);
      { const fr = u && ((u.message && u.message.from) || (u.callback_query && u.callback_query.from) || (u.inline_query && u.inline_query.from));
        if (fr && fr.language_code) LCODE.set(fr.id, fr.language_code);
        if (u && u.callback_query) { CBQ.set(u.callback_query.id, u.callback_query.from.id); if (CBQ.size > 500) CBQ.delete(CBQ.keys().next().value); } }
      { const mc = u && ((u.message && u.message.chat) || (u.callback_query && u.callback_query.message && u.callback_query.message.chat)); if (mc && mc.type === 'private') { env = Object.create(env); env._re = { chat: mc.id, ctx }; } }
      if (await inTalk(env, u)) return new Response('ok');
      try { const s = await startIn(env, u); if (s === true) return new Response('ok'); if (s) return forward(env, s); } catch (e) { console.log(`start: ${String(e.message).slice(0, 13)}`); }
      if (u && !(await isOurs(env, u))) {
        const res = await forward(env, raw);
        // /join, /start va h.k. HSK Xotira'da akkauntni ulashi mumkin — lug'at ruxsati keshini darhol yangilaymiz
        const pc = u.message && u.message.chat && u.message.chat.type === 'private' ? u.message.chat.id : null;
        if (pc && (await cget(`role-${pc}`)) === '') await cdel(`role-${pc}`);
        return res;
      }
      try {
        if (u && u.inline_query) await onInline(env, u.inline_query);
        else if (u && u.callback_query) await onCallback(env, u.callback_query);
        else if (u && u.poll_answer) await onPollAnswer(env, u.poll_answer);
        else if (u && u.message) await onMessage(env, u.message);
      } catch (e) { console.log(`xato: ${e.message}`); }
      return new Response('ok');
    }
    return new Response('📖 rest-osbot ishlayapti');
  },
};
