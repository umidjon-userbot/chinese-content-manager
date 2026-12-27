// ✏️ Seriya postlarini dashboard'dan tahrirlash (data/series/<fayl>.json — GitHub orqali to'g'ridan-to'g'ri).
// Komiks uchun alohida forma: sarlavha, kadrlar (rasm sahnasi + xitoycha/pinyin/o'zbekcha), lug'at,
// Gemini sahifasini yuklash (assets/komiks_pages/<id>.jpg), kadrni qayta chizish, Gemini prompti.
// Rasmni qayta yig'ish GitHub Actions'da (komiks.yml — komiks.json o'zgarganda o'zi ishga tushadi).
import { state, seriesPosts } from './storage.js';
import { updateJSON, writeBinary, readJSON } from './github.js';
import { registerCustom, SERIES_TYPES } from './formatter.js';
import * as U from './utils.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const PROMPT_HEAD = `Use the attached image as the exact character and style reference.
Draw ONE comic page: {grid}, thin black panel borders, wide white gutters between panels, plain white page background.
Style in every panel: cute cartoon white Shiba Inu puppy mascot with rosy red cheeks and a curled fluffy tail, simple black ink doodle line art, flat white fill, only small red accents, no shading. The puppy must look identical in all panels. Other characters (if any) are simple cute animals in the same style.
ABSOLUTELY NO TEXT: no speech bubbles, no captions, no letters, no numbers, no Chinese characters, no sound effects. Any sign, card, screen, menu, ticket or calendar is completely blank.
Panels (left to right, top to bottom):`;
const GRID = { 3: 'a 1-column × 3-row grid of 3 equal wide panels', 4: 'a 2 × 2 grid of 4 equal square panels', 5: 'a 2-column × 3-row grid (the last cell empty) of 5 equal square panels', 6: 'a 2-column × 3-row grid of 6 equal square panels' };

export function komiksPrompt(p) {
  const pan = p.panels || [];
  return `${PROMPT_HEAD.replace('{grid}', GRID[pan.length] || GRID[4])}\n${pan.map((x, i) => `${i + 1}. ${String(x.scene || '...').replace(/\.*$/, '')}.`).join('\n')}`;
}

/** Bitta rasmli postlar uchun Gemini prompti (namuna rasm bilan yuboriladi) */
export const singlePrompt = (scene) => `Use the attached image as the exact character reference: the same white puppy mascot.
Draw ONE square 1:1 illustration: cute cartoon white Shiba Inu puppy with rosy red cheeks and a curled fluffy tail, simple black ink doodle line art, thick clean outlines, flat white fill, only small red accents, no shading, plain pure white background, lots of empty space around.
ABSOLUTELY NO TEXT: no letters, no numbers, no Chinese characters, no signature. Any paper, sign, envelope or screen is completely blank.
Scene: the puppy is ${String(scene || '...').replace(/\.*$/, '')}.`;

const fileOf = (p) => `data/series/${p._series}.json`;
const clean = (p) => { const o = { ...p }; for (const k of ['_series', 'published_at', 'hanzi']) delete o[k]; return o; };

/** Seriya faylidagi bitta postni o'zgartirib saqlash. fn(post, doc) → false bo'lsa saqlanmaydi */
export async function savePost(p, fn, message) {
  let out = null;
  await updateJSON(fileOf(p), (doc) => {
    const i = (doc.posts || []).findIndex((x) => x.id === p.id);
    if (i < 0) throw new Error(`${p.id} faylda topilmadi`);
    const r = fn(doc.posts[i], doc, i);
    out = doc.posts[i];
    return r !== false;
  }, message, { posts: [] }, 1, false);
  // dashboard xotirasini yangilash
  const list = state.server.series || [];
  const j = list.findIndex((x) => x.id === p.id && x._series === p._series);
  if (out && j >= 0) list[j] = { ...out, _series: p._series };
  if (!out && j >= 0) list.splice(j, 1);
  return out;
}

async function deletePost(p) {
  await updateJSON(fileOf(p), (doc) => {
    const i = (doc.posts || []).findIndex((x) => x.id === p.id);
    if (i < 0) return false;
    doc.posts.splice(i, 1);
    return true;
  }, `Seriya: ${p.id} o'chirildi`, { posts: [] }, 1, false);
  const list = state.server.series || [];
  const j = list.findIndex((x) => x.id === p.id && x._series === p._series);
  if (j >= 0) list.splice(j, 1);
}

/** Rasmni brauzerda kichraytirib (eng ko'pi 2048 px) JPEG base64 qiladi */
export async function imageToB64(file, max = 2048) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = bad; i.src = url; });
    const k = Math.min(1, max / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    g.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.9).split(',')[1];
  } finally { URL.revokeObjectURL(url); }
}

/* ---------- Ko'rinish ---------- */

const row = (x, i) => `
  <div class="kp" data-pi="${i}" data-src="${x._src ?? i + 1}">
    <div class="kp-head"><b>${i + 1}-kadr</b>
      <label class="kp-redo"><input type="checkbox" data-redo> 🔄 AI qayta chizsin</label>
      <button class="btn small ghost danger" data-delp title="Kadrni olib tashlash">✕</button></div>
    <label>Rasm sahnasi (inglizcha, Gemini/AI uchun)<input data-f="scene" value="${U.esc(x.scene || '')}" placeholder="waving hello to a small cat"></label>
    <div class="kp-3">
      <label>Xitoycha<input data-f="zh" value="${U.esc(x.zh || '')}"></label>
      <label>Pinyin<input data-f="pinyin" value="${U.esc(x.pinyin || '')}"></label>
      <label>O'zbekcha<input data-f="uz" value="${U.esc(x.uz || '')}"></label>
    </div>
  </div>`;
const vrow = (v, i) => `<div class="kv" data-vi="${i}"><input data-v="hanzi" value="${U.esc(v.hanzi || '')}" placeholder="汉字"><input data-v="pinyin" value="${U.esc(v.pinyin || '')}" placeholder="pinyin"><input data-v="uz" value="${U.esc(v.uz || '')}" placeholder="o'zbekcha"><button class="btn small ghost danger" data-delv>✕</button></div>`;

/**
 * Tahrirlash kartasi. el — konteyner; p — seriyaPosts() dagi post; h — {toast, confirmBox, go, hasGh, imageUrl}
 */
export function renderSeriesEditor(el, p, h) {
  const published = p.status === 'Published';
  if (!h.hasGh()) {
    el.innerHTML = `<h3>✏️ Tahrirlash</h3><p class="muted small">Tahrirlash uchun <a href="#settings">Sozlamalar</a>da GitHub token kiriting (Contents: Read and write).</p>`;
    return;
  }
  if (published) {
    el.innerHTML = `<h3>✏️ Tahrirlash</h3><p class="muted small">Bu post kanalga chiqib bo'lgan — o'zgartirib bo'lmaydi.</p>`;
    return;
  }
  const k = p.type === 'komiks';
  const card = (SERIES_TYPES[p.type] || {}).draw === 'card';   // rasmi tayyor Doggy'lardan yig'iladi (duoyin.yml)
  const work = JSON.parse(JSON.stringify(clean(p)));
  const date = p.scheduled_at ? U.postKey(p) : U.addDays(U.todayKey(), 1);
  const time = p.scheduled_at ? U.postTime(p) : '20:00';
  el.innerHTML = `
    <h3>✏️ Tahrirlash</h3>
    <div class="row wrap se-when">
      <label>Sana<input type="date" id="seDate" value="${date}" min="${U.todayKey()}"></label>
      <label>Vaqt<input type="time" id="seTime" value="${time}" step="300"></label>
      <label>Holat<select id="seStatus">
        <option value="Scheduled" ${p.status !== 'Skipped' ? 'selected' : ''}>⏳ Rejalashtirilgan</option>
        <option value="Skipped" ${p.status === 'Skipped' ? 'selected' : ''}>⏸ Chiqmasin (o'tkazib yuborish)</option></select></label>
    </div>
    ${k ? `
    <div class="kp-3 mt">
      <label>Sarlavha (xitoycha)<input id="seTz" value="${U.esc(work.title_zh || '')}"></label>
      <label>Pinyin<input id="seTp" value="${U.esc(work.title_pinyin || '')}"></label>
      <label>O'zbekcha<input id="seTu" value="${U.esc(work.title_uz || '')}"></label>
    </div>
    <h4 class="mt">Kadrlar</h4>
    <div id="sePanels">${(work.panels || []).map(row).join('')}</div>
    <div class="row wrap"><button class="btn small" id="seAddP">＋ Kadr qo'shish</button><span class="muted small">3–6 ta kadr</span></div>
    <h4 class="mt">📚 Lug'at</h4>
    <div id="seVocab">${(work.vocab || []).map(vrow).join('')}</div>
    <button class="btn small" id="seAddV">＋ So'z</button>
    <h4 class="mt">🎨 Gemini sahifasi</h4>
    <p class="muted small">Butun sahifani (hamma kadrlar bitta rasmda, matnsiz) Gemini'da chizdiring: avval <b>📋 Gemini prompti</b> ni nusxalang, keyin rasmni shu yerga yuklang — kadrlarga avtomatik bo'linadi va ostiga matn qo'yiladi.</p>
    <div class="row wrap">
      <button class="btn" id="sePrompt">📋 Gemini prompti</button>
      <label class="btn">⬆️ Sahifani yuklash<input type="file" id="sePage" accept="image/*" hidden></label>
      ${work.page ? `<span class="muted small">Yuklangan: <code>${U.esc(work.page)}</code></span>` : ''}
    </div>` : `
    <h4 class="mt">🖼 Rasm</h4>
    <p class="muted small">O'zingizning rasmingizni (masalan, Gemini chizganini) qo'ying: faylni tanlang yoki rasmni nusxalab, shu sahifada <b>Ctrl+V</b> (Mac'da ⌘V) bosing. Eskisi o'rniga yoziladi.${card ? ' Bu seriyada karta tayyor Doggy rasmlaridan <b>o\'zi yasaladi</b>: yangi post saqlangach 2–3 daqiqada chiqadi.' : ''}</p>
    <div class="row wrap">
      ${card ? '' : '<button class="btn" id="seOneP">📋 Gemini prompti</button>'}
      <label class="btn">⬆️ Rasmni almashtirish<input type="file" id="seImg" accept="image/*" hidden></label>
    </div>`}
    ${!k && h.openForm ? '<div class="row wrap mt"><button class="btn" id="seForm">✏️ Matnni formada tahrirlash</button></div>' : ''}
    <details class="mt"><summary>🧩 Kengaytirilgan: postning to'liq JSON'i</summary>
      <textarea id="seJson" rows="14" class="mono">${U.esc(JSON.stringify(work, null, 1))}</textarea>
      <p class="muted small">Bu yerda istalgan maydonni o'zgartirish mumkin (masalan, tarix manbalari, viktorina). Forma bilan birga ishlatmang — saqlashda JSON ustun turadi, agar uni o'zgartirgan bo'lsangiz.</p>
    </details>
    <div class="row wrap mt">
      <button class="btn primary" id="seSave">💾 Saqlash</button>
      <button class="btn ghost danger" id="seDel">🗑 O'chirish</button>
      <span class="muted small" id="seMsg"></span>
    </div>`;

  const jsonBox = $('#seJson', el);
  const json0 = jsonBox.value;
  const collect = () => {
    if (!k) return;
    work.title_zh = $('#seTz', el).value.trim();
    work.title_pinyin = $('#seTp', el).value.trim();
    work.title_uz = $('#seTu', el).value.trim();
    work.panels = $$('.kp', el).map((d) => ({ ...Object.fromEntries(['scene', 'zh', 'pinyin', 'uz'].map((f) => [f, $(`[data-f="${f}"]`, d).value.trim()])), _src: Number(d.dataset.src) }));
    work.vocab = $$('.kv', el).map((d) => Object.fromEntries(['hanzi', 'pinyin', 'uz'].map((f) => [f, $(`[data-v="${f}"]`, d).value.trim()]))).filter((v) => v.hanzi);
  };
  const redraw = () => {
    $('#sePanels', el).innerHTML = (work.panels || []).map(row).join('');
    $('#seVocab', el).innerHTML = (work.vocab || []).map(vrow).join('');
  };

  /** Bitta rasmli post: rasmni fayl yoki clipboard'dan almashtirish */
  let busyImg = false;
  const putImage = async (f) => {
    if (busyImg) return;
    if (!f || !/^image\//.test(f.type)) return h.toast('Faqat rasm fayl', 'warn');
    const path = /^assets\/images\/[\w./-]+\.jpe?g$/i.test(p.image || '') && !p.image.includes('..') ? p.image : `assets/images/${imgDir(p.type) || 'custom'}/${p.id}.jpg`;
    busyImg = true; $('#seMsg', el).textContent = '⏳ Rasm yuklanmoqda…';
    try {
      await writeBinary(path, await imageToB64(f, 1280), `Rasm: ${p.id} almashtirildi (dashboard)`);
      if (p.image !== path) await savePost(p, (cur) => { cur.image = path; }, `Seriya: ${p.id} — rasm ulandi`);
      h.toast(`✅ ${p.id} rasmi almashtirildi (saytda 1–2 daqiqada ko'rinadi)`);
      $('#seMsg', el).textContent = '✅ Rasm yuklandi';
    } catch (err) { h.toast(err.message, 'bad'); $('#seMsg', el).textContent = ''; } finally { busyImg = false; }
  };
  if (!k) {
    const onPaste = (e) => {
      if (!document.contains(jsonBox)) return document.removeEventListener('paste', onPaste);   // boshqa sahifaga o'tilgan
      const f = [...(e.clipboardData?.files || [])].find((x) => x.type.startsWith('image/'));
      if (f) { e.preventDefault(); putImage(f); }
    };
    document.addEventListener('paste', onPaste);
  }

  el.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.id === 'seForm') return h.openForm(p);
    if (b.id === 'seOneP') {
      const txt = singlePrompt(work.scene);
      try { await navigator.clipboard.writeText(txt); h.toast('📋 Prompt nusxalandi — Gemini\'ga namuna rasm bilan yuboring'); }
      catch { prompt('Promptni nusxalang:', txt); }
    } else if (b.id === 'seAddP') { collect(); if (work.panels.length >= 6) return h.toast("Ko'pi bilan 6 ta kadr", 'warn'); work.panels.push({ scene: '', zh: '', pinyin: '', uz: '', _src: 0 }); redraw(); }
    else if (b.hasAttribute('data-delp')) { collect(); if (work.panels.length <= 3) return h.toast('Kamida 3 ta kadr', 'warn'); work.panels.splice(Number(b.closest('.kp').dataset.pi), 1); redraw(); }
    else if (b.id === 'seAddV') { collect(); work.vocab = [...(work.vocab || []), { hanzi: '', pinyin: '', uz: '' }]; redraw(); }
    else if (b.hasAttribute('data-delv')) { collect(); work.vocab.splice(Number(b.closest('.kv').dataset.vi), 1); redraw(); }
    else if (b.id === 'sePrompt') {
      collect();
      const txt = komiksPrompt(work);
      try { await navigator.clipboard.writeText(txt); h.toast('📋 Prompt nusxalandi — Gemini\'ga namuna rasm bilan yuboring'); }
      catch { prompt('Promptni nusxalang:', txt); }
    } else if (b.id === 'seDel') {
      if (!await h.confirmBox(`${p.id} butunlay o'chirilsinmi? (faylda ham)`, "O'chirish", true)) return;
      try { await deletePost(p); h.toast(`🗑 ${p.id} o'chirildi`); h.go('#series'); } catch (err) { h.toast(err.message, 'bad'); }
    } else if (b.id === 'seSave') {
      collect();
      let next;
      if (jsonBox.value !== json0) {
        try { next = JSON.parse(jsonBox.value); } catch (err) { return h.toast(`JSON xato: ${err.message}`, 'bad'); }
        if (next.id !== p.id) return h.toast("JSON'dagi id o'zgartirilmasin", 'bad');
      } else next = work;
      const d = $('#seDate', el).value; const t = $('#seTime', el).value || '20:00';
      if (!d) return h.toast('Sanani tanlang', 'warn');
      next.scheduled_at = U.toISO(d, t);
      next.status = $('#seStatus', el).value;
      const redo = $$('.kp', el).map((x, i) => ($('[data-redo]', x).checked ? i + 1 : 0)).filter(Boolean);
      if (k && Array.isArray(next.panels)) {
        const map = next.panels.map((x, i) => (x._src === undefined ? i + 1 : x._src));
        next.panels = next.panels.map(({ _src, ...x }) => x);
        if (map.some((v, i) => v !== i + 1)) next.panel_map = map;   // kadrlar o'chirildi/qo'shildi → rasmlar ham siljiydi
      }
      if (k) {
        const before = JSON.stringify([p.title_zh, p.title_pinyin, (p.panels || []).map((x) => [x.zh, x.pinyin])]);
        const after = JSON.stringify([next.title_zh, next.title_pinyin, (next.panels || []).map((x) => [x.zh, x.pinyin])]);
        if (before !== after || next.panel_map) next.rebuild = true;
        if (redo.length) next.redo_panels = redo;
        if (!next.image) next.image = `assets/images/komiks/${p.id}.jpg`;
      }
      b.disabled = true; $('#seMsg', el).textContent = '⏳ Saqlanmoqda…';
      try {
        await savePost(p, (cur) => { for (const key of Object.keys(cur)) if (!(key in next)) delete cur[key]; Object.assign(cur, next); }, `Seriya: ${p.id} tahrirlandi (dashboard)`);
        h.toast(k && (next.rebuild || redo.length) ? '✅ Saqlandi. Komiks rasmi 2–5 daqiqada qayta yig\'iladi' : '✅ Saqlandi');
        h.go(`#series/${encodeURIComponent(p.id)}`);
      } catch (err) { h.toast(err.message, 'bad'); b.disabled = false; $('#seMsg', el).textContent = ''; }
    }
  });
  el.addEventListener('change', async (e) => {
    if (e.target.id === 'seImg' && e.target.files[0]) { const f = e.target.files[0]; e.target.value = ''; return putImage(f); }
    if (e.target.id !== 'sePage' || !e.target.files[0]) return;
    collect();
    const f = e.target.files[0];
    const path = `assets/komiks_pages/${p.id}.jpg`;
    $('#seMsg', el).textContent = '⏳ Rasm yuklanmoqda…';
    try {
      const b64 = await imageToB64(f);
      await writeBinary(path, b64, `Komiks: ${p.id} uchun Gemini sahifasi`);
      await savePost(p, (cur) => { cur.page = path; cur.split = true; if (!cur.image) cur.image = `assets/images/komiks/${p.id}.jpg`; }, `Komiks: ${p.id} — sahifa kadrlarga bo'linsin`);
      h.toast('✅ Sahifa yuklandi. 2–5 daqiqada kadrlarga bo\'linib, komiks rasmi tayyor bo\'ladi');
      h.go(`#series/${encodeURIComponent(p.id)}`);
    } catch (err) { h.toast(err.message, 'bad'); $('#seMsg', el).textContent = ''; }
  });
}

/** ➕ Yangi komiks: keyingi ID, 4 ta bo'sh kadr, eng yaqin bo'sh shanba 20:00 */
export async function newKomiks(h) {
  const list = (state.server.series || []).filter((x) => x._series === 'komiks');
  const max = Math.max(0, ...list.map((x) => Number(String(x.id).split('-').pop()) || 0));
  const id = `komiks-${String(max + 1).padStart(2, '0')}`;
  const busy = new Set([...(state.server.series || []), ...state.posts].filter((x) => x.scheduled_at).map((x) => `${U.postKey(x)}|${U.postTime(x)}`));
  let d = U.addDays(U.todayKey(), 7);
  for (let i = 0; i < 400; i++, d = U.addDays(d, 1)) if (U.dowOf(d) === 5 && !busy.has(`${d}|20:00`)) break;
  const post = { id, type: 'komiks', title_zh: '', title_pinyin: '', title_uz: '',
    panels: Array.from({ length: 4 }, () => ({ scene: '', zh: '', pinyin: '', uz: '' })), vocab: [], tags: ['DoggyKomiks'],
    image: `assets/images/komiks/${id}.jpg`, scheduled_at: U.toISO(d, '20:00'), status: 'Skipped' };
  await updateJSON('data/series/komiks.json', (doc) => { doc.posts = doc.posts || []; if (doc.posts.some((x) => x.id === id)) return false; doc.posts.push(post); return true; },
    `Komiks: yangi ${id} (dashboard)`, { posts: [] }, 1, false);
  (state.server.series ||= []).push({ ...post, _series: 'komiks' });
  h.toast(`➕ ${id} yaratildi — matn va sahifani kiriting, keyin holatni "Rejalashtirilgan" qiling`);
  h.go(`#series/${encodeURIComponent(id)}`);
}

/* ---------- Qo'lda boshqarish: istalgan seriyaga yangi post, ommaviy amallar, seriyani to'xtatish ---------- */
const IMG_DIRS = { komiks: 'komiks', tarix: 'tarix', kino: 'kino', vaziyat: 'vaziyat' };
export const imgDir = (kind) => IMG_DIRS[kind] || (SERIES_TYPES[kind] && SERIES_TYPES[kind].custom && SERIES_TYPES[kind].images ? 'custom' : '');   // rasmi avtomatik chiziladiganlar
const busySet = () => new Set([...(state.server.series || []), ...state.posts].filter((x) => x.scheduled_at).map((x) => `${U.postKey(x)}|${U.postTime(x)}`));

/** ➕ Istalgan seriyaga yangi post: oxirgi postni namuna qilib nusxalaydi (holati «Chiqmasin»), keyin JSON/forma bilan tahrirlanadi */
export async function newSeriesPost(kind, h) {
  if (kind === 'komiks') return newKomiks(h);
  const list = (state.server.series || []).filter((x) => x.type === kind).sort((a, b) => String(a.scheduled_at).localeCompare(String(b.scheduled_at)));
  let last = list[list.length - 1];
  if (!last && SERIES_TYPES[kind] && SERIES_TYPES[kind].custom) {   // yangi (bo'sh) seriya — umumiy shablon
    last = { id: `${kind}-00`, type: kind, _series: kind, title: '', zh: '', pinyin: '', uz: '', text: '', words: [{ hanzi: '', pinyin: '', uz: '' }],
      ex: [{ zh: '', pinyin: '', uz: '' }], tip: '', tags: [SERIES_TYPES[kind].uz.replace(/[^\p{L}\p{N}]+/gu, '')], scene: '', scheduled_at: U.toISO(U.todayKey(), '20:00') };
  }
  if (!last) throw new Error("Bu seriyada namuna post yo'q");
  const file = last._series;
  const pre = String(last.id).replace(/-?\d+$/, '') || kind;
  const max = Math.max(0, ...list.map((x) => Number(String(x.id).match(/(\d+)$/)?.[1]) || 0));
  const id = `${pre}-${String(max + 1).padStart(2, '0')}`;
  // vaqt: seriyaning odatiy hafta kunlari va soati bo'yicha keyingi bo'sh joy
  const recent = list.slice(-6);
  const dows = new Set(recent.map((x) => U.dowOf(U.postKey(x))));
  const time = U.postTime(last) || '20:00';
  const busy = busySet();
  let d = U.postKey(last) < U.todayKey() ? U.todayKey() : U.postKey(last);
  for (let i = 0; i < 400; i++) { d = U.addDays(d, 1); if (dows.has(U.dowOf(d)) && !busy.has(`${d}|${time}`)) break; }
  const post = JSON.parse(JSON.stringify(last));
  for (const k of ['_series', 'published_at', 'hanzi', 'message_id', 'link', 'anim']) delete post[k];
  if (kind === 'kino' && last.link) post.link = { url: '', text: last.link.text || '' };
  Object.assign(post, { id, scheduled_at: U.toISO(d, time), status: 'Skipped' });
  if (imgDir(kind)) post.image = `assets/images/${imgDir(kind)}/${id}.jpg`; else delete post.image;
  await updateJSON(`data/series/${file}.json`, (doc) => { doc.posts = doc.posts || []; if (doc.posts.some((x) => x.id === id)) return false; doc.posts.push(post); return true; },
    `Seriya: yangi ${id} (dashboard)`, { posts: [] }, 1, false);
  (state.server.series ||= []).push({ ...post, _series: file });
  h.toast(`➕ ${id} yaratildi (oxirgi post nusxasi). Matnni o'zgartiring va holatni «Rejalashtirilgan» qiling`);
  h.go(`#series/${encodeURIComponent(id)}`);
}

/** Ommaviy amal: 'skip' | 'resume' | 'delete'. Faqat chiqmagan postlarga. Fayllar bo'yicha guruhlab saqlaydi. */
export async function bulkSeries(ids, action) {
  const pub = new Set(seriesPosts().filter((x) => x.status === 'Published').map((x) => x.id));   // published.json bo'yicha
  const want = new Set(ids.filter((id) => !pub.has(id)));
  const files = [...new Set((state.server.series || []).filter((x) => want.has(x.id)).map((x) => x._series))];
  let n = 0;
  const now = Date.now();
  for (const file of files) {
    await updateJSON(`data/series/${file}.json`, (doc) => {
      const before = n;
      doc.posts = (doc.posts || []).filter((x) => {
        if (!want.has(x.id) || x.status === 'Published' || x.published_at) return true;
        if (action === 'delete') { n++; return false; }
        if (action === 'skip' && x.status !== 'Skipped') { x.status = 'Skipped'; n++; }
        if (action === 'resume' && x.status === 'Skipped' && Date.parse(x.scheduled_at) > now) { x.status = 'Scheduled'; n++; }
        return true;
      });
      return n > before;
    }, `Seriya: ${ids.length} ta post — ${action} (dashboard)`, { posts: [] }, 1, false);
  }
  // xotirani yangilash
  const list = state.server.series || [];
  for (let i = list.length - 1; i >= 0; i--) {
    const x = list[i];
    if (!want.has(x.id) || x.status === 'Published') continue;
    if (action === 'delete') list.splice(i, 1);
    else if (action === 'skip') x.status = 'Skipped';
    else if (action === 'resume' && Date.parse(x.scheduled_at) > now) x.status = 'Scheduled';
  }
  return n;
}


/** ✨ Yangi seriya turi (custom): data/series/<kalit>.json + index.json. Kanalda umumiy shablon bilan chiqadi */
export async function newSeries({ key, uz, zh, emoji, images }, h) {
  key = String(key || '').trim().toLowerCase();
  if (!/^[a-z][a-z0-9_]{1,30}$/.test(key)) throw new Error("Kalit: lotin kichik harflar/raqamlar, 2–31 belgi (masalan: maqol)");
  if (SERIES_TYPES[key]) throw new Error('Bunday seriya allaqachon bor');
  if (!String(uz || '').trim()) throw new Error('Seriya nomini yozing');
  const file = `data/series/${key}.json`;
  const { data } = await readJSON(file, null);
  if (data) throw new Error(`${key}.json fayli allaqachon bor`);
  const doc = { series: key, custom: true, title: `${emoji || '📌'} ${uz.trim()}`, meta: { emoji: emoji || '📌', zh: String(zh || '').trim(), uz: uz.trim() },
    images: !!images, about: "Dashboard'da yaratilgan seriya (umumiy shablon: title, zh, pinyin, uz, text, words, ex, tip, quiz, link, scene).", posts: [] };
  await updateJSON(file, () => true, `Yangi seriya: ${key} (dashboard)`, doc, 1, false);
  await updateJSON('data/series/index.json', (d) => { d.files = d.files || []; if (d.files.includes(`${key}.json`)) return false; d.files.push(`${key}.json`); return true; },
    `Seriyalar ro'yxati: +${key}`, { files: [] }, 1, true);
  registerCustom(doc); SERIES_TYPES[key].images = !!images;
  h.toast(`✨ «${uz}» seriyasi yaratildi. Endi «＋ Yangi post» bilan postlar qo'shing`);
}

/** 🗑 Dashboard'da yaratilgan seriyani o'chirish: fayl «disabled» bo'ladi va ro'yxatdan chiqadi (chiqqan postlar tarixi saqlanadi) */
export async function deleteSeries(key) {
  if (!(SERIES_TYPES[key] && SERIES_TYPES[key].custom)) throw new Error("Faqat dashboard'da yaratilgan seriyani o'chirish mumkin. Boshqalarini «⏸ Seriyani to'xtatish» bilan to'xtating.");
  await updateJSON(`data/series/${key}.json`, (d) => { d.disabled = true; return true; }, `Seriya o'chirildi: ${key} (dashboard)`, { posts: [] }, 1, false);
  await updateJSON('data/series/index.json', (d) => { const n = (d.files || []).length; d.files = (d.files || []).filter((f) => f !== `${key}.json`); return d.files.length !== n; },
    `Seriyalar ro'yxati: −${key}`, { files: [] }, 1, true);
  delete SERIES_TYPES[key];
  state.server.series = (state.server.series || []).filter((x) => x.type !== key);
}
