// ✍️ Seriya postini oddiy formada qo'lda yozish (JSON'siz). Forma maydonlari seriyaning mavjud postlaridan
// avtomatik yig'iladi, shuning uchun hamma seriyada (dashboard'da yaratilganida ham) ishlaydi.
// Yonida: shu bitta post uchun AI prompti va AI javobini formaga joylash. Yozilgani qoralama bo'lib saqlanib turadi.
import * as U from './utils.js';
import { state } from './storage.js';
import { hasGh, updateJSON, dispatch } from './github.js';
import { formatPost, renderTgPreview, tgLength, CAPTION_LIMIT, TG_LIMIT } from './formatter.js';
import { loadSeries, fileFor, nameOf, posts, sampleOf, buildPrompt, parseAI, topicOf, idPattern, nextIds, nextDates, busyTimes, genericSample, addToState, modal, SYSTEM } from './series-tool.js';
import { imgDir } from './series-edit.js';

const LABELS = {
  title: 'Sarlavha', title_zh: 'Sarlavha (xitoycha)', title_pinyin: 'Sarlavha pinyini', title_uz: "Sarlavha (o'zbekcha)", lesson_title: 'Dars nomi (xitoycha)',
  zh: 'Xitoycha', hanzi: 'Xitoycha', pinyin: 'Pinyin', uz: "O'zbekcha", zh_pinyin: 'Pinyin', emoji: 'Emoji', text: 'Matn', intro: 'Kirish', note: 'Izoh', use: 'Qachon ishlatiladi', usage: 'Qachon ishlatiladi',
  wrong: '❌ Xato', right: "✅ To'g'ri", why: 'Nega?', more: '✏️ Yana misollar', ex: '✏️ Misollar', tip: '💡 Eslab qoling', tags: 'Hashteglar (vergul bilan)', quiz: '🧠 Viktorina',
  char: 'Ieroglif', parts: "Qismlari", part: 'Qism', story: 'Hikoya', words: "🔑 So'zlar", vocab: "🔑 So'zlar", gif: 'Yozilish animatsiyasi (1 ta ieroglif)',
  mw: "O'lchov so'zi", nouns: '📦 Nimalar sanaladi', mistake: "⚠️ Ko'p uchraydigan xato", radical: 'Kalit', name_zh: 'Kalit nomi (xitoycha)', from: 'Qayerdan kelgan', meaning: "Ma'nosi",
  pairs: '🔗 Juftliklar', a: '1-so\'z', b: '2-so\'z', kind: 'Turi', listen: "🔊 Audio oxirida aytiladigan so'z", scene: '🎨 Rasm sahnasi (inglizcha)', link: '🔗 Havola', url: 'Manzil (https://…)',
  film_zh: 'Film (xitoycha)', film_pinyin: 'Film pinyini', film_uz: "Film (o'zbekcha)", year: 'Yil', line: 'Ibora (xitoycha)', place_zh: 'Joy (xitoycha)', place_pinyin: 'Joy pinyini', phrases: '🗣 Iboralar', dialog: '💬 Dialog', who: 'Kim',
  trust: 'Ishonchlilik', trust_note: 'Ishonchlilik izohi', note_admin: '🔒 Admin uchun izoh', sources: 'Manbalar (kanalga chiqmaydi)', hsk_level: 'HSK', lesson: 'Dars', text_number: 'Matn raqami', text_count: 'Matnlar soni',
  context_zh: 'Vaziyat (xitoycha)', context_uz: "Vaziyat (o'zbekcha)", lines: '💬 Gaplar', speaker: 'Kim (xitoycha)', speaker_uz: "Kim (o'zbekcha)", g: 'Ovoz', panels: 'Kadrlar',
};
const ENUM_UZ = { ant: 'antonim', syn: 'sinonim', M: 'erkak', F: 'ayol' };
const ENUMS = new Set(['kind', 'trust', 'g']);
/* Bularsiz post ma'nosiz (yoki kanalda bo'sh chiqadi) */
const MUST = new Set(['title', 'zh', 'char', 'mw', 'radical', 'words', 'pairs', 'wrong', 'right', 'line', 'phrases', 'dialog', 'lines', 'panels', 'title_zh', 'listen', 'story', 'nouns', 'film_zh', 'text', 'place_zh', 'title_uz', 'pinyin', 'uz', 'lesson_title', 'hsk_level', 'lesson', 'text_number', 'text_count']);
const label = (k) => LABELS[k] || k;
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);

/* ---------- Tuzilma ---------- */
export function shapeOf(vals, key = '') {
  const v = vals.filter((x) => x !== null && x !== undefined);
  if (key === 'quiz') return { t: 'quiz' };
  if (key === 'tags') return { t: 'tags' };
  if (v.length && v.every(Array.isArray)) {
    const lens = v.map((x) => x.length).filter(Boolean);
    return { t: 'a', of: shapeOf(v.flat(), key), n: Math.max(1, Math.round(lens.reduce((s, x) => s + x, 0) / (lens.length || 1))) };
  }
  if (v.some(isObj)) {
    const objs = v.filter(isObj); const keys = [];
    objs.forEach((o) => Object.keys(o).forEach((k) => { if (!keys.includes(k)) keys.push(k); }));
    return { t: 'o', k: keys.map((k) => [k, shapeOf(objs.map((o) => o[k]), k), objs.every((o) => k in o)]) };
  }
  if (v.length && v.every((x) => typeof x === 'number')) return { t: 'n' };
  if (v.length && v.every((x) => typeof x === 'boolean')) return { t: 'b' };
  if (ENUMS.has(key)) return { t: 'e', opts: [...new Set(v.map(String).filter(Boolean))] };
  return { t: 's', long: v.some((x) => String(x).length > 60) || key === 'text' || key === 'story' };
}
export function blank(sh) {
  if (sh.t === 'quiz') return { q: '', options: ['', '', ''], answer: 0, why: '' };
  if (sh.t === 'tags') return [];
  if (sh.t === 'a') return Array.from({ length: sh.n }, () => blank(sh.of));
  if (sh.t === 'o') return Object.fromEntries(sh.k.map(([k, s]) => [k, blank(s)]));
  if (sh.t === 'n') return null;
  if (sh.t === 'b') return false;
  if (sh.t === 'e') return sh.opts[0] || '';
  return '';
}
const empty = (sh, v) => {
  if (v === null || v === undefined || v === '') return true;
  if (sh.t === 'quiz') return !String(v.q || '').trim() && !(v.options || []).some((o) => String(o).trim());
  if (sh.t === 'a') return !Array.isArray(v) || v.every((x) => empty(sh.of, x));
  if (sh.t === 'o') return !isObj(v) || sh.k.every(([k, s]) => s.t === 'e' || s.t === 'b' || empty(s, v[k]));
  if (sh.t === 'tags') return !v.length;
  return sh.t === 's' ? !String(v).trim() : false;
};
/** Formadagi qiymatdan toza post: bo'sh qatorlar va maydonlar tushib qoladi */
export function cleanValue(sh, v) {
  if (sh.t === 's') return String(v ?? '').trim();
  if (sh.t === 'tags') return (Array.isArray(v) ? v : String(v || '').split(',')).map((x) => String(x).trim().replace(/^#/, '')).filter(Boolean);
  if (sh.t === 'quiz') {
    const opts = (v.options || []).map((o) => String(o).trim()); const right = opts[v.answer];
    const o = opts.filter(Boolean);
    return { q: String(v.q || '').trim(), options: o, answer: right ? o.indexOf(right) : -1, why: String(v.why || '').trim() };
  }
  if (sh.t === 'a') return (v || []).filter((x) => !empty(sh.of, x)).map((x) => cleanValue(sh.of, x));
  if (sh.t === 'o') return Object.fromEntries(sh.k.filter(([k, s]) => !empty(s, (v || {})[k])).map(([k, s]) => [k, cleanValue(s, v[k])]));
  return v;
}
/** Kelgan qiymatni (AI javobi, qoralama, mavjud post) forma tuzilmasiga moslash */
function fit(sh, v) {
  if (v === null || v === undefined) return sh.t === 'a' ? [] : blank(sh);
  if (sh.t === 'o') return isObj(v) ? { ...Object.fromEntries(sh.k.map(([k, s]) => [k, fit(s, v[k])])) } : blank(sh);
  if (sh.t === 'a') return Array.isArray(v) ? v.map((x) => fit(sh.of, x)) : blank(sh);
  if (sh.t === 'quiz') return isObj(v) ? { q: String(v.q || ''), options: (Array.isArray(v.options) ? v.options : []).map(String), answer: Number(v.answer) || 0, why: String(v.why || '') } : blank(sh);
  if (sh.t === 'tags') return Array.isArray(v) ? v.map(String) : [];
  if (sh.t === 'n') return Number.isFinite(Number(v)) && v !== '' ? Number(v) : null;
  if (sh.t === 's' || sh.t === 'e') return isObj(v) || Array.isArray(v) ? '' : String(v);
  return v;
}

export function checkPost(sh, p, required) {
  const errs = []; const warns = [];
  for (const [k, s] of sh.k) {
    if (!required.has(k) || k === 'tags' || k === 'gif') continue;
    if (empty(s, p[k])) (MUST.has(k) ? errs : warns).push(`«${label(k)}» bo'sh`);
  }
  if (p.quiz) {
    const q = p.quiz;
    if (!q.q) errs.push('Viktorina savoli yozilmagan');
    if (q.options.length < 2) errs.push('Viktorinada kamida 2 ta javob kerak');
    if (new Set(q.options).size < q.options.length) errs.push('Viktorinada bir xil javoblar bor');
    if (q.answer < 0) errs.push("Viktorinada to'g'ri javobni belgilang (◉)");
    if (q.options.some((o) => o.length > 100)) errs.push('Viktorina javobi 100 belgidan oshmasin');
    if (q.why.length > 200) errs.push('Viktorina izohi 200 belgidan oshmasin');
  }
  if (p.gif && [...p.gif].length !== 1) errs.push('Animatsiya uchun faqat 1 ta ieroglif yozing');
  if (p.link && !/^https?:\/\//.test(p.link.url || '')) errs.push('Havola https:// bilan boshlansin');
  let digit = false; let half = false;
  (function walk(sx, v, row) {
    if (v === null || v === undefined) return;
    if (sx.t === 'a') v.forEach((x) => walk(sx.of, x, true));
    else if (sx.t === 'o') for (const [k, s2] of sx.k) {
      if (row && ['zh', 'hanzi', 'pinyin', 'uz'].includes(k) && sx.k.every(([, x]) => x.t !== 'a') && empty(s2, v[k])) half = true;
      if (/pinyin/.test(k) && /[a-zü][1-5](?![0-9])/.test(String(v[k] || ''))) digit = true;
      walk(s2, v[k], false);
    }
  }(sh, p, false));
  if (digit) warns.push('Pinyinda raqamli ton bor (ni3) — belgi bilan yozing (nǐ)');
  if (half) warns.push("Ba'zi qatorlarda xitoycha, pinyin yoki tarjima yetishmaydi");
  return { errs, warns };
}

/* ---------- Chizish ---------- */
const at = (o, path) => path.reduce((v, k) => (v === null || v === undefined ? undefined : v[k]), o);
const hintAt = (sample, path) => { const v = at(sample, path) ?? at(sample, path.map((k) => (/^\d+$/.test(k) ? '0' : k))); return typeof v === 'string' || typeof v === 'number' ? String(v).slice(0, 90) : ''; };

function field(sh, v, path, key, ctx) {
  const id = path.join('.'); const P = `data-p="${U.esc(id)}"`; const hint = U.esc(hintAt(ctx.sample, path));
  const lb = path.length > 2 && !ctx.wide ? '' : U.esc(label(key));
  const req = path.length === 1 && ctx.required.has(key) && MUST.has(key) ? ' <b class="sf-req">*</b>' : '';
  if (sh.t === 'quiz') {
    const q = v || blank(sh);
    return `<fieldset class="sf-box" data-quiz><legend>${label('quiz')}</legend>
      <label>Savol<input data-q="q" value="${U.esc(q.q)}" placeholder="${U.esc(hintAt(ctx.sample, ['quiz', 'q']))}"></label>
      <div class="muted small">To'g'ri javob yonidagi doirachani belgilang</div>
      ${q.options.map((o, i) => `<div class="sf-opt"><input type="radio" name="sfAns" value="${i}" ${i === q.answer ? 'checked' : ''} aria-label="To'g'ri javob"><input data-qo="${i}" value="${U.esc(o)}" placeholder="${i + 1}-javob"><button type="button" class="btn small ghost danger" data-qdel="${i}" title="Olib tashlash">✕</button></div>`).join('')}
      ${q.options.length < 10 ? '<button type="button" class="btn small ghost" data-qadd>＋ Javob</button>' : ''}
      <label>Izoh (javobdan keyin chiqadi)<input data-q="why" value="${U.esc(q.why)}" placeholder="${U.esc(hintAt(ctx.sample, ['quiz', 'why']))}"></label></fieldset>`;
  }
  if (sh.t === 'tags') return `<label>${U.esc(label(key))}<input data-tags value="${U.esc((v || []).join(', '))}"></label>`;
  if (sh.t === 'a') {
    const flat = sh.of.t === 'o' && sh.of.k.every(([, s]) => ['s', 'e', 'n'].includes(s.t)) && !sh.of.k.some(([k]) => k === 'scene');
    return `<fieldset class="sf-box"><legend>${U.esc(label(key))}${req}</legend>
      ${(v || []).map((x, i) => {
        const p = [...path, String(i)]; const del = `<button type="button" class="btn small ghost danger" data-adel="${U.esc(p.join('.'))}" title="Qatorni olib tashlash">✕</button>`;
        if (sh.of.t !== 'o') return `<div class="sf-row" style="--n:1">${field(sh.of, x, p, key, { ...ctx, wide: false })}${del}</div>`;
        if (flat) return `<div class="sf-row" style="--n:${Math.min(sh.of.k.length, 4)}"><div class="sf-cells">${sh.of.k.map(([k, s]) => field(s, x[k], [...p, k], k, { ...ctx, wide: false, row: true })).join('')}</div>${del}</div>`;
        return `<div class="sf-item"><div class="sf-item-h"><b>${i + 1}</b>${del}</div>${sh.of.k.map(([k, s]) => field(s, x[k], [...p, k], k, { ...ctx, wide: true })).join('')}</div>`;
      }).join('')}
      <button type="button" class="btn small ghost" data-aadd="${U.esc(id)}">＋ Qator</button></fieldset>`;
  }
  if (sh.t === 'o') return `<fieldset class="sf-box"><legend>${U.esc(label(key))}${req}</legend><div class="sf-cells" style="--n:${Math.min(sh.k.length, 3)}">${sh.k.map(([k, s]) => field(s, (v || {})[k], [...path, k], k, { ...ctx, wide: true })).join('')}</div></fieldset>`;
  const wrap = (inner) => (ctx.row ? inner.replace(/<(input|select|textarea) /, `<$1 aria-label="${U.esc(label(key))}" title="${U.esc(label(key))}" `) : `<label>${lb}${req}${inner}</label>`);
  if (sh.t === 'b') return `<label class="check"><input type="checkbox" ${P} ${v ? 'checked' : ''}> ${lb}</label>`;
  if (sh.t === 'e') return wrap(`<select ${P}>${[...new Set([...sh.opts, v].filter(Boolean))].map((o) => `<option value="${U.esc(o)}" ${o === v ? 'selected' : ''}>${U.esc(ENUM_UZ[o] || o)}</option>`).join('')}</select>`);
  if (sh.t === 'n') return wrap(`<input type="number" ${P} value="${v ?? ''}" placeholder="${hint}">`);
  const ph = ctx.row ? `${label(key)}${hint ? `: ${hint}` : ''}` : hint;
  if (sh.long && !ctx.row) return wrap(`<textarea ${P} rows="2" placeholder="${ph}">${U.esc(v || '')}</textarea>`);
  return wrap(`<input ${P} value="${U.esc(v || '')}" placeholder="${ph}">`);
}

/* ---------- Oyna ---------- */
const draftKey = (type) => `ccm.sdraft.${type}`;
const readDraft = (type) => { try { return JSON.parse(localStorage.getItem(draftKey(type)) || 'null'); } catch { return null; } };
const writeDraft = (type, d) => { try { d ? localStorage.setItem(draftKey(type), JSON.stringify(d)) : localStorage.removeItem(draftKey(type)); } catch { /* */ } };

/** type — seriya turi. opt: { toast, onDone, post } — post berilsa, shu postni tahrirlaydi */
export async function openSeriesForm(type, { toast, onDone, post = null } = {}) {
  const { el, close } = modal(`<h3>✍️ ${U.esc(nameOf(type))}</h3><p class="muted">Yuklanmoqda…</p>`);
  el.classList.add('sf-modal');
  const file = fileFor(type);
  if (post) { post = { ...post }; for (const k of ['_series', 'published_at', 'hanzi']) delete post[k]; }
  let doc;
  try { doc = await loadSeries(file); } catch (e) { el.innerHTML = `<h3>Xato</h3><p>${U.esc(e.message)}</p><div class="row end"><button class="btn" data-a="close">Yopish</button></div>`; return; }
  const list = posts(doc);
  const samples = list.length ? list.slice(-12).map(sampleOf) : [genericSample(type)];
  if (post) samples.push(sampleOf(post));
  const sh = shapeOf(samples);
  const required = new Set(sh.k.filter(([, , all]) => all).map(([k]) => k));
  const sample = samples[post ? Math.max(0, samples.length - 2) : samples.length - 1];
  const times = busyTimes(type);
  const next = nextDates(list, 1, times)[0] || U.toISO(U.addDays(U.todayKey(), 1), '20:00');
  const commonTags = (samples[0].tags || []).filter((t) => samples.every((s) => (s.tags || []).includes(t)));
  const fresh = () => { const v = blank(sh); if (sh.k.some(([k]) => k === 'tags')) v.tags = commonTags.slice(); return v; };
  const draft = post ? null : readDraft(type);
  let val = post ? fit(sh, sampleOf(post)) : draft && draft.v ? fit(sh, draft.v) : fresh();
  let when = { d: post ? U.postKey(post) : U.postKey({ scheduled_at: next }), t: post ? U.postTime(post) : U.postTime({ scheduled_at: next }), s: post ? post.status : 'Scheduled' };
  if (draft && draft.w && draft.w.d >= U.todayKey()) when = draft.w;
  const ctx = { sample, required, wide: true };

  el.innerHTML = `<div class="sf-head"><h3>${post ? '✏️' : '✍️'} ${U.esc(nameOf(type))} — ${post ? U.esc(post.id) : 'yangi post'}</h3><button class="btn small ghost" data-a="close">✕ Yopish</button></div>
    ${hasGh() ? '' : `<div class="msg warn">Saqlash uchun <a href="#settings" data-a="close">Sozlamalar</a>da GitHub token kiriting. Yozganingiz qoralama bo'lib saqlanib turadi.</div>`}
    ${draft && draft.v ? '<div class="msg ok" id="sfDraft">📝 Oldingi qoralamangiz tiklandi.</div>' : ''}
    <div class="sf-grid"><div>
      <details class="sf-ai"><summary>🤖 AI yordamida to'ldirish</summary>
        <label>Mavzu (ixtiyoriy)<input id="sfTopic" placeholder="Masalan: ${U.esc(topicOf(sample).slice(0, 50))}"></label>
        <div class="row wrap"><button type="button" class="btn" id="sfPrompt">📋 Promptni nusxalash</button><span class="muted small">ChatGPT, Gemini yoki Claude'ga bering</span></div>
        <label>AI javobini shu yerga qo'ying — forma o'zi to'ladi<textarea id="sfAI" rows="3" class="mono" placeholder='{"posts": [ … ]}'></textarea></label>
        <div id="sfAImsg"></div></details>
      <form id="sfForm" autocomplete="off"></form>
      <div class="sf-when"><label>Sana<input type="date" id="sfD" min="${U.todayKey()}" value="${when.d}"></label><label>Vaqt<input type="time" id="sfT" step="300" value="${when.t}"></label>
        <label>Holat<select id="sfS"><option value="Scheduled">⏳ Rejalashtirilgan</option><option value="Skipped" ${when.s === 'Skipped' ? 'selected' : ''}>⏸ Hozircha chiqmasin</option></select></label></div>
    </div><aside><div class="muted small">Kanalda shunday chiqadi · <span id="sfLen"></span></div><div class="tg-bubble" id="sfPrev"></div></aside></div>
    <div id="sfMsg"></div>
    <div class="row end sf-foot">${post ? '' : '<button type="button" class="btn ghost" id="sfClear">🧹 Tozalash</button>'}<button type="button" class="btn primary" id="sfSave">💾 Saqlash</button></div>`;
  const q = (s) => el.querySelector(s); const qq = (s) => [...el.querySelectorAll(s)];
  const form = q('#sfForm');
  form.onsubmit = (e) => e.preventDefault();

  const collect = () => {
    qq('[data-p]').forEach((i) => {
      const path = i.dataset.p.split('.'); const last = path.pop(); const o = at(val, path);
      if (o) o[last] = i.type === 'checkbox' ? i.checked : i.type === 'number' ? (i.value === '' ? null : Number(i.value)) : i.value;
    });
    const t = q('[data-tags]'); if (t) val.tags = t.value.split(',').map((x) => x.trim()).filter(Boolean);
    if (q('[data-quiz]')) val.quiz = { q: q('[data-q="q"]').value, why: q('[data-q="why"]').value, options: qq('[data-qo]').map((i) => i.value), answer: Number((q('[name="sfAns"]:checked') || {}).value ?? -1) };
    when = { d: q('#sfD').value, t: q('#sfT').value, s: q('#sfS').value };
  };
  const built = () => {
    const c = cleanValue(sh, val);
    if (sh.k.some(([k]) => k === 'gif') && !c.gif) { const h = c.char || (c.words && c.words[0] && c.words[0].hanzi) || ''; if ([...h].length === 1) c.gif = h; }
    return c;
  };
  const preview = () => {
    const c = built(); let txt = '';
    try { txt = formatPost({ type, ...c }); } catch { /* yarim to'ldirilgan */ }
    q('#sfPrev').innerHTML = txt ? renderTgPreview(txt) : '<span class="muted">…</span>';
    const n = txt ? tgLength(txt) : 0; const pic = Boolean(imgDir(type));
    q('#sfLen').textContent = `${n} belgi${pic && n > CAPTION_LIMIT ? ' · uzun: matn rasmdan alohida chiqadi' : ''}`;
    const w = [];
    if (when.d && when.t) {
      const ms = Date.parse(U.toISO(when.d, when.t));
      if (ms < Date.now()) w.push("Tanlangan vaqt o'tib ketgan");
      else if (times.has(ms) && !(post && Date.parse(post.scheduled_at) === ms)) w.push('Shu vaqtda boshqa post ham chiqadi');
      if (when.t < '08:00' || when.t > '21:45') w.push('Kanal odatda 08:00–21:45 oralig\'ida ishlaydi');
    }
    return { c, n, w };
  };
  let tm = 0;
  const changed = () => { clearTimeout(tm); tm = setTimeout(() => { if (!document.contains(form)) return; collect(); preview(); if (!post) writeDraft(type, { v: val, w: when }); }, 250); };
  const draw = () => { form.innerHTML = sh.k.map(([k, s]) => field(s, val[k], [k], k, ctx)).join(''); preview(); };
  const show = (errs, warns = []) => { q('#sfMsg').innerHTML = (errs.length ? `<div class="msg err">${errs.map(U.esc).join('<br>')}</div>` : '') + (warns.length ? `<div class="msg warn">${warns.map(U.esc).join('<br>')}</div>` : ''); };
  draw();

  el.addEventListener('input', (e) => { if (!e.target.closest('.sf-ai')) changed(); });
  el.addEventListener('change', (e) => { if (!e.target.closest('.sf-ai')) changed(); });
  form.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    collect();
    if (b.dataset.aadd !== undefined) {
      const path = b.dataset.aadd.split('.'); let s = sh;
      for (const k of path) s = s.t === 'a' ? s.of : (s.k.find(([x]) => x === k) || [])[1];
      at(val, path).push(blank(s.of));
    } else if (b.dataset.adel !== undefined) { const path = b.dataset.adel.split('.'); const i = Number(path.pop()); at(val, path).splice(i, 1); }
    else if (b.dataset.qadd !== undefined) val.quiz.options.push('');
    else if (b.dataset.qdel !== undefined) { const i = Number(b.dataset.qdel); val.quiz.options.splice(i, 1); if (val.quiz.answer === i) val.quiz.answer = -1; else if (val.quiz.answer > i) val.quiz.answer--; }
    else return;
    draw(); changed();
  });
  q('#sfPrompt').onclick = async () => { const t = q('#sfTopic').value.trim(); toast(await U.copyText(buildPrompt(doc, type, 1, t ? `mavzu — ${t}` : '')) ? '📋 Prompt nusxalandi' : "Nusxa olib bo'lmadi"); };
  const fill = () => {
    const s = q('#sfAI').value.trim(); if (!s) return;
    try {
      const arr = parseAI(s); if (!arr.length || !isObj(arr[0])) throw new Error('post topilmadi');
      val = fit(sh, sampleOf(arr[0])); if (!val.tags || !val.tags.length) val.tags = commonTags.slice();
      draw(); collect(); if (!post) writeDraft(type, { v: val, w: when });
      const known = new Set(list.map((p) => topicOf(p).split(' — ')[0])); const top = topicOf(built()).split(' — ')[0];
      q('#sfAImsg').innerHTML = `<div class="msg ok">✅ Forma to'ldi — tekshirib, saqlang.${arr.length > 1 ? ` Javobda ${arr.length} ta post bor, birinchisi olindi. Hammasini birdan qo'shish uchun «📥 AI javobi» tugmasidan foydalaning.` : ''}</div>${known.has(top) ? `<div class="msg warn">«${U.esc(top)}» mavzusi avval ham bo'lgan</div>` : ''}`;
    } catch (e) { q('#sfAImsg').innerHTML = `<div class="msg err">Javob o'qilmadi: ${U.esc(e.message)}</div>`; }
  };
  q('#sfAI').addEventListener('input', () => { clearTimeout(q('#sfAI')._t); q('#sfAI')._t = setTimeout(fill, 300); });
  const cl = q('#sfClear'); if (cl) cl.onclick = () => { clearTimeout(tm); val = fresh(); writeDraft(type, null); const d = q('#sfDraft'); if (d) d.remove(); show([]); draw(); };

  q('#sfSave').onclick = async (e) => {
    collect();
    const { c, n, w } = preview();
    const { errs, warns } = checkPost(sh, c, required);
    if (!when.d || !when.t) errs.push('Sana va vaqtni tanlang');
    else if (when.s === 'Scheduled' && Date.parse(U.toISO(when.d, when.t)) < Date.now()) errs.push("Tanlangan vaqt o'tib ketgan");
    if (n > TG_LIMIT) errs.push(`Matn juda uzun: ${n} / ${TG_LIMIT}`);
    if (!hasGh()) errs.push("GitHub token kiritilmagan (Sozlamalar)");
    warns.push(...w);
    const b = e.currentTarget;
    show(errs, warns);
    if (errs.length) { b.dataset.ok = ''; b.textContent = '💾 Saqlash'; return; }
    if (warns.length && b.dataset.ok !== warns.join()) { b.dataset.ok = warns.join(); b.textContent = '💾 Baribir saqlash'; return; }
    b.disabled = true; b.textContent = '⏳ Saqlanmoqda…';
    try {
      let out = null;
      await updateJSON(`data/series/${file}`, (d) => {
        d.posts = d.posts || [];
        if (post) {
          const cur = d.posts.find((x) => x.id === post.id);
          if (!cur) throw new Error(`${post.id} faylda topilmadi`);
          for (const k of Object.keys(cur)) if (!SYSTEM.includes(k) && !(k in c)) delete cur[k];
          Object.assign(cur, c, { scheduled_at: U.toISO(when.d, when.t), status: when.s }); out = cur;
        } else {
          const id = nextIds(idPattern(posts(d), type), 1)[0];
          out = { id, type, ...c, ...(imgDir(type) ? { image: `assets/images/${imgDir(type)}/${id}.jpg` } : {}), scheduled_at: U.toISO(when.d, when.t), status: when.s };
          d.posts.push(out);
        }
        return true;
      }, `Seriya: ${nameOf(type)} — ${post ? `${post.id} tahrirlandi` : 'yangi post'} (forma)`, { posts: [] }, 1, false);
      if (!post) writeDraft(type, null);
      clearTimeout(tm);
      addToState(out, file);
      dispatch('upcoming.yml').catch(() => { /* keyingi avtomatik yangilanishda */ });
      toast(`✅ ${out.id} saqlandi: ${U.fmtDT(out.scheduled_at)}`);
      close(); if (onDone) onDone(out);
    } catch (x) { show([x.message, ...(post ? [] : ["Yozganingiz qoralama bo'lib saqlandi."])]); b.disabled = false; b.textContent = '💾 Saqlash'; }
  };
}
