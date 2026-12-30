// 🔘 Post tugmalari: har bir post ostiga avtomatik qo'shiladigan havola tugmalari (data/config.json → post_buttons, button_mode).
// Qoida scripts/publish.py → post_buttons() bilan bir xil bo'lishi shart.
import * as U from './utils.js';
import { getConfig, TYPES, SERIES_TYPES, postButtons, DEFAULT_BUTTONS } from './formatter.js';

const MAX = 8;
export const PRESETS = [
  { text: "🎮 Bugungi HSK chellenj — bepul o'yin", url: 'https://darsliklar.github.io/laoshi-zhuli/hsk-xotira/#dc', about: 'HSK Xotira: kunlik chellenj' },
  { text: "🏹 Doggy o'yini", url: 'https://t.me/rest_osbot?start=doggy', about: 'Doggy sarguzashtlari (botda ochiladi)' },
  { text: "🔍 So'zni lug'atdan topish", url: 'https://t.me/rest_osbot?start=lugat', about: "Bot lug'ati" },
  { text: "🎁 Do'stni taklif qilish", url: 'https://t.me/rest_osbot?start=taklif', about: "Shaxsiy taklif havolasi" },
  { text: '🎓 Kursga yozilish', url: 'https://darsliklar.github.io/laoshi-zhuli/ariza/', about: 'Laoshi Zhuli ariza sahifasi' },
  { text: "📤 Do'stlarga ulashish", url: `https://t.me/share/url?url=${encodeURIComponent('https://t.me/xiaogou_hsk')}&text=${encodeURIComponent("Har kuni xitoycha so'z — Doggy bilan 🐶")}`, about: 'Kanalni ulashish oynasi' },
];

// 🎵 Audio ko'rinishi — scripts/publish.py → DEFAULT_AUDIO bilan bir xil
export const DEFAULT_AUDIO = { mode: 'voice', performer: '@xiaogou_hsk', links: [
  { text: 'Daily Chinese with Doggy 🐶', url: 'https://t.me/xiaogou_hsk' },
  { text: "🏹 Doggy o'yini", url: 'https://t.me/rest_osbot?start=doggy' }] };
const MAX_LINKS = 4;

/** 't.me/x' → https://t.me/x, '@bot' → https://t.me/bot */
export function fixUrl(v) {
  const s = String(v || '').trim();
  if (/^@[A-Za-z]\w{3,}$/.test(s)) return `https://t.me/${s.slice(1)}`;
  if (/^http:\/\//i.test(s)) return s.replace(/^http/i, 'https');
  if (s && !/^[a-z]+:/i.test(s) && /^[\w-]+(\.[\w-]+)+([/?#].*)?$/.test(s)) return `https://${s}`;
  return s;
}
const okUrl = (u) => { try { const x = new URL(u); return x.protocol === 'https:' && x.hostname.includes('.'); } catch { return false; } };

export const buttonsHtml = (p) => postButtons(p).map((b) => `<div class="tg-btn">${U.esc(b.text)}</div>`).join('');

export function renderButtons(el, h) {
  const cfg = getConfig();
  let list = U.clone(Array.isArray(cfg.post_buttons) ? cfg.post_buttons : DEFAULT_BUTTONS).map((b) => ({ text: b.text || '', url: b.url || '', on: b.on !== false, types: Array.isArray(b.types) ? b.types : [] }));
  let mode = cfg.button_mode === 'rotate' ? 'rotate' : 'all';
  let dirty = false; let pick = 0;
  // Post turlari: HSK so'zlari + seriyalar
  const kinds = [{ k: 'hsk', name: "📚 HSK so'zlari" }, ...Object.entries(SERIES_TYPES).filter(([k]) => k !== 'toc').map(([k, t]) => ({ k, name: `${t.emoji || '▫️'} ${t.uz || k}` }))];
  const next = () => {   // namuna uchun har turdan eng yaqin post
    const now = Date.now(); const seen = new Map();
    for (const p of [...h.posts(), ...h.seriesPosts()].filter((x) => ['Scheduled', 'Approved'].includes(x.status) && x.scheduled_at && Date.parse(x.scheduled_at) > now).sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at))) if (!seen.has(p.type)) seen.set(p.type, p);
    return [...seen.values()];
  };
  const samples = next();

  el.innerHTML = `
  <div class="page-head"><div><h1>Post tugmalari <span class="zh">按钮</span></h1>
    <p class="sub">Bu yerdagi tugmalar har bir yangi post ostiga avtomatik qo'shiladi. Chiqib bo'lgan postlar o'zgarmaydi.</p></div></div>
  <div class="editor"><div>
    <div class="card">
      <h3>Tugmalar</h3><div id="btList"></div>
      <h4 class="mt">Tayyoridan qo'shish</h4>
      <div class="row wrap" id="btPre">${PRESETS.map((p, i) => `<button type="button" class="btn small" data-pre="${i}" title="${U.esc(p.about)}">${U.esc(p.text)}</button>`).join('')}
        <button type="button" class="btn small ghost" data-new>＋ O'zim yozaman</button></div>
    </div>
    <div class="card mt"><h3>Qanday chiqsin</h3>
      <label class="check"><input type="radio" name="btMode" value="all" ${mode === 'all' ? 'checked' : ''}> Hammasi birga <span class="muted small">— har post ostida yoqilgan tugmalarning barchasi</span></label>
      <label class="check"><input type="radio" name="btMode" value="rotate" ${mode === 'rotate' ? 'checked' : ''}> Navbat bilan bittadan <span class="muted small">— har postda boshqasi, post ixcham qoladi</span></label>
    </div>
    <div class="card mt"><div class="row wrap"><button class="btn primary" id="btSave" disabled>${h.hasGh() ? '☁️ Saqlash' : '🔑 GitHub kaliti kerak'}</button>
      <button class="btn" id="btTest">🧪 O'zimga yuborib ko'rish</button><span class="muted small" id="btMsg"></span></div></div>
    <div class="card mt" id="auBox"></div>
  </div>
  <aside class="preview-col"><div class="card preview-card">
    <div class="tg-head"><span class="tg-avatar">中</span><div><b>Kanal</b><small>Telegram preview</small></div></div>
    <label>Namuna<select id="btSample">${samples.map((p, i) => `<option value="${i}">${U.esc((kinds.find((x) => x.k === p.type) || {}).name || (TYPES[p.type] || {}).uz || p.type)}</option>`).join('')}</select></label>
    <div class="tg-bubble" id="btPrev"></div><div id="btPrevB"></div></div></aside></div>`;

  const $ = (s) => el.querySelector(s);
  const problems = () => {
    const out = [];
    list.forEach((b, i) => {
      if (!b.text.trim()) out.push(`${i + 1}-tugma: matni bo'sh`);
      else if (!okUrl(b.url)) out.push(`${i + 1}-tugma: havola https:// bilan boshlansin`);
    });
    return out;
  };
  const where = (b) => (!b.types.length ? 'Hamma postlarda' : b.types.length === 1 ? (kinds.find((k) => k.k === b.types[0]) || { name: b.types[0] }).name : `${b.types.length} xil postda`);
  const drawPrev = () => {
    const p = samples[pick]; const bs = p ? postButtons(p, { post_buttons: list, button_mode: mode }) : [];
    $('#btPrev').innerHTML = p ? h.preview(p) : '<span class="muted">Navbatda post yo\'q</span>';
    $('#btPrevB').innerHTML = bs.map((b) => `<div class="tg-btn">${U.esc(b.text)}</div>`).join('') || (p ? '<p class="muted small">Bu postda tugma chiqmaydi.</p>' : '');
    const pr = problems();
    $('#btSave').disabled = !dirty || !!pr.length || !h.hasGh();
    $('#btTest').disabled = dirty || !p || !h.hasGh();
    $('#btMsg').textContent = pr[0] ? `⚠️ ${pr[0]}` : dirty ? "Saqlanmagan o'zgarish bor" : "Sinov kanalga chiqmaydi, faqat o'zingizga keladi";
  };
  const draw = () => {
    $('#btList').innerHTML = list.map((b, i) => `<div class="bt-row ${b.on ? '' : 'off'}" data-i="${i}">
      <label class="ez-sw"><input type="checkbox" data-on ${b.on ? 'checked' : ''} aria-label="Yoqilgan"><i></i></label>
      <div class="bt-f"><input data-t value="${U.esc(b.text)}" placeholder="Tugma matni" maxlength="64" aria-label="Tugma matni"><input data-u value="${U.esc(b.url)}" placeholder="https://… yoki @bot" maxlength="500" aria-label="Havola">
        <details><summary class="small">📍 ${U.esc(where(b))}</summary><div class="bt-kinds">${kinds.map((k) => `<label class="check"><input type="checkbox" data-k="${U.esc(k.k)}" ${!b.types.length || b.types.includes(k.k) ? 'checked' : ''}> ${U.esc(k.name)}</label>`).join('')}</div></details></div>
      <div class="bt-act"><button type="button" class="btn small ghost" data-up ${i ? '' : 'disabled'} aria-label="Yuqoriga">↑</button><button type="button" class="btn small ghost" data-dn ${i < list.length - 1 ? '' : 'disabled'} aria-label="Pastga">↓</button><button type="button" class="btn small ghost danger" data-del aria-label="O'chirish">✕</button></div></div>`).join('') || '<p class="muted">Tugma yo\'q — postlar tugmasiz chiqadi.</p>';
    el.querySelectorAll('[data-pre]').forEach((x) => { x.disabled = list.length >= MAX || list.some((b) => b.url === PRESETS[x.dataset.pre].url); });
    $('[data-new]').disabled = list.length >= MAX;
    drawPrev();
  };
  const mark = (full = true) => { dirty = true; if (full) draw(); else drawPrev(); };

  el.addEventListener('input', (e) => {
    const b = list[e.target.closest('[data-i]')?.dataset.i]; if (!b) return;
    if (e.target.matches('[data-t]')) { b.text = e.target.value; mark(false); } else if (e.target.matches('[data-u]')) { b.url = fixUrl(e.target.value); mark(false); }
  });
  el.addEventListener('change', (e) => {
    const t = e.target; const b = list[t.closest('[data-i]')?.dataset.i];
    if (t.matches('[data-u]')) { t.value = b.url; return; }
    if (t.matches('[data-on]')) { b.on = t.checked; mark(); } else if (t.name === 'btMode') { mode = t.value; mark(false); } else if (t.id === 'btSample') { pick = Number(t.value); drawPrev(); } else if (t.matches('[data-k]')) {
      const box = t.closest('.bt-kinds'); const on = [...box.querySelectorAll('[data-k]:checked')].map((x) => x.dataset.k);
      if (!on.length) { t.checked = true; h.toast("Hech bo'lmasa bitta tur qolsin. Kerak bo'lmasa, tugmani o'chirib qo'ying", 'warn'); return; }
      b.types = on.length === kinds.length ? [] : on; box.previousElementSibling.textContent = `📍 ${where(b)}`; mark(false);
    }
  });
  el.addEventListener('click', async (e) => {
    const x = e.target.closest('button'); if (!x) return;
    const i = Number(x.closest('[data-i]')?.dataset.i);
    if (x.dataset.pre) { const p = PRESETS[x.dataset.pre]; list.push({ text: p.text, url: p.url, on: true, types: [] }); mark(); }
    else if (x.matches('[data-new]')) { list.push({ text: '', url: '', on: true, types: [] }); mark(); el.querySelector('.bt-row:last-of-type [data-t]')?.focus(); }
    else if (x.matches('[data-del]')) { list.splice(i, 1); mark(); }
    else if (x.matches('[data-up]')) { [list[i - 1], list[i]] = [list[i], list[i - 1]]; mark(); }
    else if (x.matches('[data-dn]')) { [list[i + 1], list[i]] = [list[i], list[i + 1]]; mark(); }
    else if (x.id === 'btSave') {
      const out = list.map((b) => ({ text: b.text.trim(), url: b.url, on: b.on, types: b.types }));
      x.disabled = true; x.textContent = '⏳ Saqlanmoqda…';
      try {
        await h.ghUpdate('data/config.json', (c) => { c.post_buttons = out; c.button_mode = mode; return true; }, `Post tugmalari: ${out.filter((b) => b.on).map((b) => b.text).join(' · ') || "yo'q"}`.slice(0, 180));
        cfg.post_buttons = out; cfg.button_mode = mode; dirty = false;
        h.toast('✅ Saqlandi — keyingi postdan boshlab chiqadi');
      } catch (err) { h.toast(err.message, 'bad'); }
      x.textContent = '☁️ Saqlash'; drawPrev();
    } else if (x.id === 'btTest') {
      const p = samples[pick]; x.disabled = true;
      try { await h.dispatch('test-send.yml', { ids: p.id }); h.toast('🧪 Yuborildi — 1–2 daqiqada BotPapa chatingizga keladi'); } catch (err) { h.toast(err.message, 'bad'); }
      setTimeout(drawPrev, 5000);
    }
  });
  draw();
  audioCard($('#auBox'), h, samples);
}

/** 🎵 Post ostidagi ovoz qanday chiqadi: ovozli xabar yoki nomi va havolalari bor musiqa fayli (config.json → audio_style) */
function audioCard(el, h, samples) {
  const cfg = getConfig();
  let st = { ...U.clone(DEFAULT_AUDIO), ...U.clone(cfg.audio_style || {}) };
  let dirty = false;
  const p = samples.find((x) => x.type === 'hsk' || x.type === 'vocabulary') || samples[0];
  const problem = () => {
    if (st.mode !== 'music') return '';
    if (!st.performer.trim()) return "Kanal nomi bo'sh";
    const i = st.links.findIndex((l) => !l.text.trim() || !okUrl(l.url));
    return i < 0 ? '' : `${i + 1}-havola: matni va https:// manzili to'liq bo'lsin`;
  };
  const prev = () => {
    const w = p ? (p.hanzi ? `${p.hanzi}${p.pinyin ? ` (${p.pinyin})` : ''}` : p.title || '') : '爱护 (àihù)';
    el.querySelector('#auPrev').innerHTML = st.mode === 'music'
      ? `<div class="au-file"><span class="au-ic">▶</span><div><b>${U.esc(st.performer)} – ${U.esc(w)}</b><small class="muted">00:09</small></div></div>${st.links.filter((l) => l.text.trim()).map((l) => `<div class="au-link">${U.esc(l.text)}</div>`).join('')}`
      : `<div class="au-file"><span class="au-ic">▶</span><div><b class="au-wave">ılıılıılılıılıılılıılı</b><small class="muted">00:09</small></div></div><div>🔊 ${U.esc(p?.hanzi || '爱护')} — talaffuz</div>`;
    const e = problem();
    el.querySelector('#auSave').disabled = !dirty || !!e || !h.hasGh();
    el.querySelector('#auTest').disabled = dirty || !p || !h.hasGh();
    el.querySelector('#auMsg').textContent = e ? `⚠️ ${e}` : dirty ? "Saqlanmagan o'zgarish bor" : 'Sinov faqat o\'zingizga keladi';
  };
  const draw = () => {
    const music = st.mode === 'music';
    el.innerHTML = `<h3>🎵 Post ostidagi ovoz</h3>
      <label class="check"><input type="radio" name="auMode" value="voice" ${music ? '' : 'checked'}> Ovozli xabar <span class="muted small">— to'lqinli, tezligini o'zgartirsa bo'ladi</span></label>
      <label class="check"><input type="radio" name="auMode" value="music" ${music ? 'checked' : ''}> Musiqa fayli <span class="muted small">— kanal nomi, so'z va havolalar ko'rinadi, ulashilganda ham qoladi</span></label>
      <div class="au-prev" id="auPrev"></div>
      <div id="auSet" ${music ? '' : 'hidden'}>
        <label>Kanal nomi (pleyerda ko'rinadi)<input data-perf value="${U.esc(st.performer)}" maxlength="64"></label>
        <h4 class="mt">Tagidagi havolalar</h4>
        ${st.links.map((l, i) => `<div class="au-row" data-l="${i}"><input data-lt value="${U.esc(l.text)}" placeholder="Yozuvi" maxlength="64" aria-label="Havola yozuvi"><input data-lu value="${U.esc(l.url)}" placeholder="https://… yoki @kanal" maxlength="500" aria-label="Havola manzili"><button type="button" class="btn small ghost danger" data-ldel aria-label="O'chirish">✕</button></div>`).join('')}
        <button type="button" class="btn small ghost" data-ladd ${st.links.length >= MAX_LINKS ? 'disabled' : ''}>＋ Havola qo'shish</button></div>
      <div class="row wrap mt"><button type="button" class="btn primary" id="auSave">${h.hasGh() ? '☁️ Saqlash' : '🔑 GitHub kaliti kerak'}</button>
        <button type="button" class="btn" id="auTest">🧪 O'zimga yuborib ko'rish</button><span class="muted small" id="auMsg"></span></div>`;
    prev();
  };
  // Tugmalar bo'limining umumiy tinglovchilari bu kartaga aralashmasin
  const stop = (fn) => (e) => { e.stopPropagation(); fn(e); };
  el.addEventListener('input', stop((e) => {
    const l = st.links[e.target.closest('[data-l]')?.dataset.l];
    if (e.target.matches('[data-perf]')) st.performer = e.target.value;
    else if (l && e.target.matches('[data-lt]')) l.text = e.target.value;
    else if (l && e.target.matches('[data-lu]')) l.url = fixUrl(e.target.value);
    else return;
    dirty = true; prev();
  }));
  el.addEventListener('change', stop((e) => {
    if (e.target.name === 'auMode') { st.mode = e.target.value; dirty = true; draw(); }
    else if (e.target.matches('[data-lu]')) e.target.value = st.links[e.target.closest('[data-l]').dataset.l].url;
  }));
  el.addEventListener('click', stop(async (e) => {
    const x = e.target.closest('button'); if (!x) return;
    if (x.matches('[data-ladd]')) { st.links.push({ text: '', url: '' }); dirty = true; draw(); }
    else if (x.matches('[data-ldel]')) { st.links.splice(Number(x.closest('[data-l]').dataset.l), 1); dirty = true; draw(); }
    else if (x.id === 'auSave') {
      const out = { mode: st.mode, performer: st.performer.trim(), links: st.links.map((l) => ({ text: l.text.trim(), url: l.url })) };
      x.disabled = true; x.textContent = '⏳ Saqlanmoqda…';
      try {
        await h.ghUpdate('data/config.json', (c) => { c.audio_style = out; return true; }, `Post ostidagi ovoz: ${out.mode === 'music' ? 'musiqa fayli' : 'ovozli xabar'}`);
        cfg.audio_style = out; dirty = false; h.toast('✅ Saqlandi — keyingi postdan boshlab shunday chiqadi');
      } catch (err) { h.toast(err.message, 'bad'); }
      x.textContent = '☁️ Saqlash'; prev();
    } else if (x.id === 'auTest') {
      x.disabled = true;
      try { await h.dispatch('test-send.yml', { ids: p.id, audio: 'true' }); h.toast('🧪 Yuborildi — 1–2 daqiqada BotPapa chatingizga keladi'); } catch (err) { h.toast(err.message, 'bad'); }
      setTimeout(prev, 5000);
    }
  }));
  draw();
}
