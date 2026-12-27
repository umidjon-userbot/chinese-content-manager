// 📚 Seriyalar zaxirasi: AI uchun prompt yasash va AI javobini seriyaga joylashtirish.
// Prompt seriya faylidan avtomatik yig'iladi (namuna post, ishlatilgan mavzular, keyingi ID va sanalar).
// Joylashtirish: JSON tekshiriladi → ID, type, status, scheduled_at avtomatik qo'yiladi → repo'ga bitta commit.
import * as U from './utils.js';
import { state } from './storage.js';
import { SERIES_TYPES } from './formatter.js';
import { imgDir } from './series-edit.js';
import { hasGh, readJSON as ghRead, updateJSON as ghUpdate, dispatch as ghDispatch } from './github.js';

/* Seriya turi → fayl (series_check.py dagi NAMES bilan bir xil) */
export const SERIES_FILES = {
  dialog: 'dialogs.json', farq: 'farq.json', xato: 'xato.json', bushou: 'bushou.json', ohang: 'ohang.json',
  liangci: 'liangci.json', yizi: 'yizi.json', mnemonika: 'mnemonika.json', fanyi: 'fanyi.json', komiks: 'komiks.json', tarix: 'tarix.json',
  kino: 'kino.json', vaziyat: 'vaziyat.json',
};
const NAMES = {
  dialog: '💬 Kunlik dialog', farq: '🤔 Farqi nima?', xato: "❌ O'zbeklar ko'p qiladigan xato",
  bushou: '🔤 Ieroglif kaliti', ohang: '🎧 Ohang mashqi', liangci: "📏 O'lchov so'zlari",
  yizi: "🀄 Bir ieroglif, ko'p so'z", mnemonika: '🧠 Ieroglif hikoyasi', fanyi: '↔️ Antonim va sinonim',
  komiks: '🐶 Doggy komiksi', tarix: '📜 Tarix',
  kino: '🎬 Kinodan ibora', vaziyat: '🗣 Vaziyatli iboralar',
};
/* Dashboard'da yaratilgan seriyalar ham: fayl nomi = kalit */
export const fileFor = (type) => SERIES_FILES[type] || `${type}.json`;
export const nameOf = (type) => { const t = SERIES_TYPES[type]; return t ? `${t.emoji || ''} ${t.uz || type}`.trim() : NAMES[type] || type; };
export const canAdd = (type) => Boolean(type && type !== 'toc' && (SERIES_FILES[type] || (SERIES_TYPES[type] && SERIES_TYPES[type].custom)));
/* Boshqa hamma postlar band qilgan vaqtlar (ms) */
export function busyTimes(exceptType) {
  const b = new Set();
  [...(state.server.series || []).filter((p) => p.type !== exceptType), ...state.posts].forEach((p) => { const t = Date.parse(p.scheduled_at); if (!isNaN(t) && p.status !== 'Skipped') b.add(t); });
  return b;
}
/* Saqlangan postni dashboard xotirasiga ham qo'shish */
export function addToState(p, file) {
  const key = file.replace(/\.json$/, ''); const list = (state.server.series ||= []);
  const i = list.findIndex((x) => x.id === p.id && x._series === key);
  if (i >= 0) list[i] = { ...p, _series: key }; else list.push({ ...p, _series: key });
}
/* Yangi, hali posti yo'q seriya uchun umumiy shablon */
export const genericSample = (type) => ({ title: 'Sarlavha', zh: '欲速则不达。', pinyin: 'Yù sù zé bù dá.', uz: 'Shoshgan qiz erga yolchimas.', text: 'Qisqa tushuntirish: bu ibora qachon va nima uchun ishlatiladi, qanday kelib chiqqan.',
  words: [{ hanzi: '速', pinyin: 'sù', uz: 'tezlik' }, { hanzi: '达', pinyin: 'dá', uz: 'yetib bormoq' }], ex: [{ zh: '别着急，欲速则不达。', pinyin: 'Bié zháojí, yù sù zé bù dá.', uz: 'Shoshilma, shoshgan ishda baraka yo\'q.' }],
  tip: 'Eslab qolish uchun maslahat.', quiz: { q: '速 nima degani?', options: ['uzoq', 'tezlik', 'yaqin'], answer: 1, why: '速度 — tezlik.' }, tags: [String(nameOf(type)).replace(/[^\p{L}\p{N}]+/gu, '') || type],
  ...(imgDir(type) ? { scene: 'running too fast and tripping over a small stone' } : {}) });
export const typeByName = (name) => Object.keys(NAMES).find((k) => NAMES[k] === name) || null;

/* Tizim maydonlari — AI yozmaydi, joylashtirishda avtomatik qo'yiladi */
export const SYSTEM = ['id', 'type', 'status', 'scheduled_at', 'image', 'anim'];
/* Mavzuni aniqlash uchun maydonlar (takrorlanmaslik ro'yxati) */
const TOPIC_KEYS = ['char', 'radical', 'mw', 'title_zh', 'title', 'lesson_title', 'listen', 'wrong', 'intro'];

export async function loadSeries(file) {
  // eng yangi holat — GitHub'dan; kalit bo'lmasa yoki rad etilsa — saytdagi nusxa (prompt va forma baribir ishlaydi)
  if (hasGh()) { try { const r = await ghRead(`data/series/${file}`, null); if (r.data) return r.data; } catch { /* saytdan o'qiymiz */ } }
  const r = await fetch(`data/series/${file}?t=${Date.now()}`, { cache: 'no-store' });
  if (!r.ok) throw new Error(`${file}: HTTP ${r.status}`);
  return r.json();
}

export const posts = (doc) => (doc && Array.isArray(doc.posts) ? doc.posts.filter((p) => p.type !== 'toc') : []);

export function topicOf(p) {
  const hz = [];
  (p.words || []).forEach((w) => { if (w && (w.hanzi || w.zh)) hz.push(w.hanzi || w.zh); });
  (p.pairs || []).forEach((x) => { if (Array.isArray(x)) hz.push(x.join('↔')); else if (x && typeof x === 'object') hz.push(Object.values(x).filter((v) => typeof v === 'string').slice(0, 2).join('↔')); });
  let main = '';
  for (const k of TOPIC_KEYS) { if (typeof p[k] === 'string' && p[k].trim()) { main = p[k].trim(); break; } }
  return [main.slice(0, 60), hz.slice(0, 6).join(', ')].filter(Boolean).join(' — ');
}

/* ID: "farq-30" → prefiks "farq-", raqam 30, uzunlik 2 */
export function idPattern(list, type) {
  // Murakkab ID (masalan dlg-h3-18-2 — darslik/dars/matn): yangi postlar uchun alohida "-ai-" ketma-ketligi
  if (list.some((p) => /\d+\D+\d+$/.test(String(p.id || '')))) {
    const pre = `${String((list[0] && list[0].id) || 'post').split('-')[0]}-ai-`;
    const n = list.reduce((m, p) => { const x = String(p.id || '').startsWith(pre) ? parseInt(String(p.id).slice(pre.length), 10) : 0; return Math.max(m, x || 0); }, 0);
    return { pre, n, w: 2 };
  }
  let best = null;
  list.forEach((p) => {
    const m = String(p.id || '').match(/^(.*?)(\d+)$/);
    if (m && (!best || +m[2] > best.n)) best = { pre: m[1], n: +m[2], w: m[2].length };
  });
  return best || { pre: `${(list[0] && list[0].type) || type || 'post'}-`, n: 0, w: 2 };
}
export const nextIds = (pat, n) => Array.from({ length: n }, (_, i) => pat.pre + String(pat.n + 1 + i).padStart(pat.w, '0'));

/* Sanalar: oxirgi 4 oraliq navbat bilan takrorlanadi (hafta kuni va vaqt saqlanadi) */
export function nextDates(list, n, busy) {
  const ds = list.map((p) => p.scheduled_at).filter(Boolean).map((s) => ({ s, t: Date.parse(s) })).filter((x) => !isNaN(x.t)).sort((a, b) => a.t - b.t);
  if (!ds.length) return Array(n).fill('');
  const last = ds[ds.length - 1];
  const off = (last.s.match(/([+-]\d\d:\d\d|Z)$/) || ['+05:00'])[0];
  let gaps = [];
  for (let i = Math.max(1, ds.length - 4); i < ds.length; i++) gaps.push(Math.round((ds[i].t - ds[i - 1].t) / 86400000));
  gaps = gaps.filter((g) => g > 0);
  if (!gaps.length) gaps = [7];
  const out = []; let t = last.t;
  // Boshqa seriya shu vaqtni band qilgan bo'lsa — keyingi navbatdagi sanaga suriladi
  let gi = 0;
  for (let i = 0; i < n; i++) {
    let guard = 0;
    do { t += gaps[gi++ % gaps.length] * 86400000; } while (busy && busy.has(t) && ++guard < 20);
    out.push(isoWith(t, off));
  }
  return out;
}
function isoWith(t, off) {
  const m = off === 'Z' ? 0 : (off[0] === '-' ? -1 : 1) * (parseInt(off.slice(1, 3), 10) * 60 + parseInt(off.slice(4, 6), 10));
  const d = new Date(t + m * 60000);
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}T${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:00${off === 'Z' ? '+00:00' : off}`;
}

export function sampleOf(p) {
  const o = {};
  Object.keys(p).forEach((k) => { if (!SYSTEM.includes(k)) o[k] = p[k]; });
  return o;
}

export function buildPrompt(doc, type, count, extra) {
  const list = posts(doc);
  const ex = list.length ? list.slice(-2).map(sampleOf) : [genericSample(type)];
  const used = list.map((p) => `- ${p.id}: ${topicOf(p)}`).join('\n');
  const keys = Object.keys(ex[0] || {});
  return `Sen tajribali xitoy tili o'qituvchisi va @xiaogou_hsk Telegram kanali muallifisan. O'zbek tilida so'zlashuvchi o'quvchilar uchun "${nameOf(type)}" seriyasiga YANGI postlar tayyorla.

## Seriya haqida
${doc.about || ''}

## Vazifa
- Aynan ${count} ta yangi post.
- Har bir post quyidagi namunalar bilan AYNAN BIR XIL tuzilmada bo'lsin: maydonlar nomi, ichki tuzilma va uzunligi namunadek. Maydonlar: ${keys.join(', ')}.
- "id", "type", "status", "scheduled_at", "image" maydonlarini YOZMA — ular avtomatik qo'yiladi.
- "tags" namunadagidek bo'lsin.${ex[0] && 'gif' in ex[0] ? '\n- "gif" — yozilish tartibi animatsiyasi ko\'rsatiladigan bitta ieroglif (namunadagidek).' : ''}${extra ? `\n- Qo'shimcha talab: ${extra}` : ''}

## Sifat talablari
- Pinyin faqat ton belgilari bilan (nǐ hǎo), raqamli ton (ni3) ishlatma; 一 va 不 ton o'zgarishlarini to'g'ri yoz.
- O'zbek lotin yozuvi, o' va g' oddiy apostrof (') bilan. Sodda, tabiiy til.
- Xitoycha gaplarda xitoycha tinish belgilari (，。？！).
- Misollar kundalik hayotdan, HSK 1–4 darajasida, tabiiy va to'g'ri.
- "quiz" bo'lsa: "answer" — to'g'ri variantning 0 dan boshlangan raqami; "why" — qisqa izoh; to'g'ri javob har doim 1-variant bo'lmasin.
- Faktlar aniq bo'lsin; ishonchsiz ma'lumot yozma.

## Takrorlamaslik
Quyidagi mavzular allaqachon bor — ularni va ulardagi asosiy ierogliflarni QAYTA ISHLATMA:
${used || '(hali yo\'q)'}

## Namuna (oxirgi ${ex.length} ta post)
${JSON.stringify(ex, null, 2)}

## Javob formati
FAQAT toza JSON qaytar — izohsiz, markdown belgilarisiz:
{"posts": [ {…}, {…} ]}`;
}

/* AI javobini o'qish: ```json bloklari, ortiqcha matn bo'lsa ham */
export function parseAI(text) {
  let s = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  const a = s.indexOf('{'), b = s.indexOf('[');
  const start = a < 0 ? b : b < 0 ? a : Math.min(a, b);
  if (start > 0) s = s.slice(start);
  const end = Math.max(s.lastIndexOf('}'), s.lastIndexOf(']'));
  if (end >= 0) s = s.slice(0, end + 1);
  const v = JSON.parse(s);
  const arr = Array.isArray(v) ? v : Array.isArray(v.posts) ? v.posts : null;
  if (!arr) throw new Error('"posts" ro\'yxati topilmadi');
  return arr;
}

export function checkImport(doc, type, text, busy) {
  const list = posts(doc);
  const errs = [], warns = [];
  let arr;
  try { arr = parseAI(text); } catch (e) { return { errs: [`JSON o'qilmadi: ${e.message}`], warns, items: [] }; }
  if (!arr.length) errs.push("Bo'sh ro'yxat");
  const ref = list.length ? sampleOf(list[list.length - 1]) : genericSample(type);
  const all = list.length ? list.slice(-12).map(sampleOf) : [ref];
  const need = Object.keys(ref).filter((k) => all.every((x) => k in x));   // ba'zi postlardagina bor maydon majburiy emas
  const known = new Set(all.flatMap((x) => Object.keys(x)));
  const usedTopics = new Set(list.map((p) => topicOf(p).split(' — ')[0]).filter(Boolean));
  const pat = idPattern(list, type), ids = nextIds(pat, arr.length), dates = nextDates(list, arr.length, busy);
  const items = arr.map((raw, i) => {
    const p = {};
    Object.keys(raw || {}).forEach((k) => { if (!SYSTEM.includes(k)) p[k] = raw[k]; });
    const miss = need.filter((k) => !(k in p) && k !== 'tags');
    if (miss.length) errs.push(`${i + 1}-post: maydon yetishmaydi — ${miss.join(', ')}`);
    const extraK = Object.keys(p).filter((k) => !known.has(k));
    if (extraK.length) warns.push(`${i + 1}-post: ortiqcha maydon — ${extraK.join(', ')} (qoldiriladi)`);
    if (!p.tags && ref.tags) p.tags = ref.tags;
    if (p.quiz && Array.isArray(p.quiz.options) && !(p.quiz.answer >= 0 && p.quiz.answer < p.quiz.options.length)) errs.push(`${i + 1}-post: quiz.answer noto'g'ri`);
    const top = topicOf(p).split(' — ')[0];
    if (top && usedTopics.has(top)) warns.push(`${i + 1}-post: «${top}» avval ham bo'lgan`);
    if (top) usedTopics.add(top);
    const post = { id: ids[i], type, ...p, status: 'Scheduled', scheduled_at: dates[i] };
    if (imgDir(type)) post.image = `assets/images/${imgDir(type)}/${ids[i]}.jpg`;
    return post;
  });
  return { errs, warns, items };
}

/* ---------- Oynalar ---------- */
export function modal(html) {
  const m = document.getElementById('modal');
  m.innerHTML = `<div class="modal-card st-modal" role="dialog" aria-modal="true">${html}</div>`;
  m.hidden = false;
  const close = () => { m.hidden = true; m.innerHTML = ''; m.onclick = null; };
  m.onclick = (e) => { if (e.target === m || e.target.closest('[data-a="close"]')) close(); };
  return { el: m.firstElementChild, close };
}

export async function promptDialog(type, toast, onDone) {
  const file = fileFor(type);
  const { el } = modal(`<h3>🤖 ${U.esc(nameOf(type))} — AI uchun prompt</h3><p class="muted">Yuklanmoqda…</p>`);
  let doc;
  try { doc = await loadSeries(file); } catch (e) { el.innerHTML = `<h3>Xato</h3><p>${U.esc(e.message)}</p><div class="row end"><button class="btn" data-a="close">Yopish</button></div>`; return; }
  const list = posts(doc);
  el.innerHTML = `<h3>🤖 ${U.esc(nameOf(type))} — AI uchun prompt</h3>
    <p class="muted small">Hozir ${list.length} ta post. Prompt namunani, ishlatilgan mavzularni va qoidalarni o'z ichiga oladi. Nusxalab ChatGPT / Gemini / Claude'ga bering, javobini «📥 Joylashtirish» ga qo'ying.</p>
    <div class="row wrap"><label>Nechta post <input type="number" id="stN" min="1" max="30" value="8" style="width:70px"></label></div>
    <label class="mt" style="display:block">Qo'shimcha talab (ixtiyoriy)<input type="text" id="stX" placeholder="Masalan: HSK 3 so'zlari, bahor mavzusi" style="width:100%"></label>
    <textarea id="stP" rows="12" readonly style="width:100%;margin-top:10px;font-size:12px" class="mono"></textarea>
    <div class="row end"><button class="btn ghost" data-a="close">Yopish</button><button class="btn" id="stImp">📥 Joylashtirishga o'tish</button><button class="btn primary" id="stCp">📋 Nusxa olish</button></div>`;
  const upd = () => { el.querySelector('#stP').value = buildPrompt(doc, type, Math.max(1, Math.min(30, +el.querySelector('#stN').value || 8)), el.querySelector('#stX').value.trim()); };
  el.querySelector('#stN').oninput = upd; el.querySelector('#stX').oninput = upd; upd();
  el.querySelector('#stCp').onclick = async () => toast(await U.copyText(el.querySelector('#stP').value) ? '📋 Prompt nusxalandi' : "Nusxa olib bo'lmadi");
  el.querySelector('#stImp').onclick = () => importDialog(type, toast, onDone);
}

export async function importDialog(type, toast, onDone) {
  const file = fileFor(type);
  const { el, close } = modal(`<h3>📥 ${U.esc(nameOf(type))} — joylashtirish</h3><p class="muted">Yuklanmoqda…</p>`);
  if (!hasGh()) { el.innerHTML = `<h3>📥 Joylashtirish</h3><div class="msg warn">Saqlash uchun GitHub kaliti kerak. <a href="#settings">Sozlamalar</a>da kiriting (yoki Laoshi Zhuli Kabinetidan oching).</div><div class="row end"><button class="btn" data-a="close">Yopish</button></div>`; return; }
  let doc;
  try { doc = await loadSeries(file); } catch (e) { el.innerHTML = `<p>${U.esc(e.message)}</p><div class="row end"><button class="btn" data-a="close">Yopish</button></div>`; return; }
  const busy = busyTimes(type);
  el.innerHTML = `<h3>📥 ${U.esc(nameOf(type))} — joylashtirish</h3>
    <p class="muted small">AI javobini to'liqligicha qo'ying (\`\`\`json belgilari bo'lsa ham bo'ladi). ID, sana va holat avtomatik qo'yiladi.</p>
    <textarea id="stIn" rows="10" style="width:100%;font-size:12px" class="mono" placeholder='{"posts": [ … ]}'></textarea>
    <div id="stRes"></div>
    <div class="row end"><button class="btn ghost" data-a="close">Bekor qilish</button><button class="btn" id="stChk">🔎 Tekshirish</button><button class="btn primary" id="stSave" disabled>✅ Qo'shish va saqlash</button></div>`;
  let res = null;
  const chk = () => {
    res = checkImport(doc, type, el.querySelector('#stIn').value, busy);
    const ok = !res.errs.length && res.items.length;
    el.querySelector('#stRes').innerHTML =
      (res.errs.length ? `<div class="msg err">${res.errs.map(U.esc).join('<br>')}</div>` : '') +
      (res.warns.length ? `<div class="msg warn">${res.warns.map(U.esc).join('<br>')}</div>` : '') +
      (res.items.length ? `<ul class="list st-list">${res.items.map((p) => `<li class="li"><span class="li-time">${U.esc(String(p.scheduled_at).slice(0, 10))}</span><b>${U.esc(p.id)}</b> <span class="muted">${U.esc(topicOf(p).slice(0, 70))}</span></li>`).join('')}</ul>` : '');
    el.querySelector('#stSave').disabled = !ok;
    if (ok) el.querySelector('#stSave').textContent = `✅ ${res.items.length} ta postni qo'shish`;
  };
  el.querySelector('#stChk').onclick = chk;
  el.querySelector('#stIn').addEventListener('paste', () => setTimeout(chk, 50));
  el.querySelector('#stSave').onclick = async (e) => {
    if (!res || res.errs.length) return;
    const b = e.currentTarget; b.disabled = true; b.textContent = '⏳ Saqlanmoqda…';
    try {
      let added = 0;
      await ghUpdate(`data/series/${file}`, (d) => {
        // Shu orada fayl o'zgargan bo'lsa — ID va sanalarni yangi holatdan qayta hisoblaymiz
        d.posts = d.posts || [];
        const again = checkImport(d, type, el.querySelector('#stIn').value, busy);
        if (again.errs.length) throw new Error(again.errs[0]);
        const have = new Set((d.posts || []).map((p) => p.id));
        again.items.forEach((p) => { if (!have.has(p.id)) { d.posts.push(p); added++; addToState(p, file); } });
        return added > 0;
      }, `Sayt: ${nameOf(type)} — ${res.items.length} ta yangi post`, { version: 1, posts: [] }, 1, false);
      ghDispatch('upcoming.yml').catch(() => { /* Actions ruxsati bo'lmasa — keyingi avtomatik yangilanishda */ });
      toast(`✅ ${added} ta post qo'shildi`);
      close();
      if (onDone) onDone();
    } catch (x) { toast(x.message, 'bad'); b.disabled = false; b.textContent = "✅ Qo'shish va saqlash"; }
  };
}
