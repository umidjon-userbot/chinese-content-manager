// Asosiy ilova: routing, sahifalar, amallar.
import {
  state, loadSettings, saveSettings, loadServer, initPosts, persist, isDirty, diffSummary,
  resetToServer, clearLocal, dropLocalPosts, getPost, upsertPost, deletePost, exportPayload, backupPayload,
  restoreBackup, applyPublished, seriesPosts, markSaved,
} from './storage.js';
import { getHistory, undoRedo, clearHistory, getGh, setGh, clearGh, hasGh, testGh, readJSON as ghRead, writeFile as ghWrite, writeBinary as ghWriteBin, updateJSON as ghUpdate, dispatch as ghDispatch, actionsUrl } from './github.js';
import { TYPES, SERIES_TYPES, STATUSES, STATUS_UZ, formatPost, renderTgPreview, TG_LIMIT, CAPTION_LIMIT, imageUrl, footerLine, toTgHtml, tgLength, seriesTitle, TARIX_STATUS, postButtons } from './formatter.js';
import { normalizePost, validatePost, findDuplicates, parseImport, normalizeHanzi } from './validator.js';
import { renderMonth, renderWeek } from './calendar.js';
import { renderSchedule } from './schedule.js';
import { renderButtons, buttonsHtml, PRESETS as BTN_PRESETS } from './buttons.js';
import { renderInstagram } from './instagram.js';
import { renderSeriesEditor, imageToB64, bulkSeries, newSeries, deleteSeries } from './series-edit.js';
import * as U from './utils.js';
import { requireUnlock, lock } from './auth.js';
import { typeByName, promptDialog, importDialog, canAdd } from './series-tool.js';
import { openSeriesForm } from './series-form.js';
import { getTg, setTg, clearTg, hasTg, testTg, sendDirect, messageLink, TOKEN_RE } from './telegram.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const main = () => $('#main');
let timers = [];
const ui = {
  postsFilter: { status: 'all', type: 'all', q: '', day: 'today', level: 'all' },
  cal: { mode: 'week', anchor: U.todayKey() },
  importReport: null,
  series: { kind: 'dialog', q: '', show: 'upcoming' },
};

const PENDING = new Set(['Approved', 'Scheduled']);
const WINDOW_MS = 12 * 3600 * 1000;
const EMOJIS = ['📚', '📐', '🐉', '🏮', '✍️', '💬', '😎', '💡', '🎯', '🌐', '🇨🇳', '🇺🇿', '🔥', '⭐', '✅', '❗', '🎉', '🍜', '🥟', '🍵', '🧧', '🐼', '📝', '🗣️', '🎧', '💪', '❤️', '😂', '🤔', '👉'];

/* ---------- Umumiy UI ---------- */

function toast(msg, kind = 'ok') {
  const t = document.createElement('div');
  t.className = `toast ${kind}`;
  t.textContent = msg;
  $('#toasts').appendChild(t);
  requestAnimationFrame(() => t.classList.add('show'));
  setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 300); }, 3500);
}

function confirmBox(msg, okText = 'Ha', danger = false) {
  return new Promise((resolve) => {
    const m = $('#modal');
    m.innerHTML = `<div class="modal-card" role="dialog" aria-modal="true">
      <p>${U.esc(msg)}</p>
      <div class="row end">
        <button class="btn ghost" data-a="no">Bekor qilish</button>
        <button class="btn ${danger ? 'danger' : 'primary'}" data-a="yes">${U.esc(okText)}</button>
      </div></div>`;
    m.hidden = false;
    m.onclick = (e) => {
      const a = e.target.closest('[data-a]')?.dataset.a;
      if (e.target === m || a) {
        m.hidden = true;
        m.innerHTML = '';
        resolve(a === 'yes');
      }
    };
  });
}

const statusBadge = (s) => `<span class="badge st-${s}">${STATUS_UZ[s] || U.esc(s)}</span>`;
const typeBadge = (t) => {
  const x = TYPES[t];
  return `<span class="type-badge">${x ? `${x.emoji} ${U.esc(x.uz)}` : U.esc(t || '—')}</span>`;
};
const go = (hash) => { if (location.hash === hash) route(); else location.hash = hash; };

function applyTheme() {
  const t = state.settings.theme;
  const dark = t === 'dark' || (t === 'auto' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = dark ? '#111114' : '#C8102E';
}

function updateChrome() {
  const dirty = isDirty();
  const pill = $('#dirtyPill');
  pill.hidden = !dirty;
  const banner = $('#banner');
  if (!state.server.ok) {
    banner.hidden = false;
    banner.className = 'banner bad';
    banner.innerHTML = `<span class="banner-text">⚠️ ${U.esc(state.server.error || "Ma'lumot yuklanmadi")}. Brauzerdagi nusxa ko'rsatilmoqda.</span>`;
  } else if (dirty) {
    const d = diffSummary();
    banner.hidden = false;
    banner.className = 'banner warn';
    banner.innerHTML = `<span class="banner-text">📝 Saqlanmagan o'zgarishlar: +${d.added} yangi, ${d.changed} o'zgargan, −${d.removed} o'chirilgan. Kanalga ketishi uchun <b>posts.json</b> ni repo'ga yuklang.</span>
      <a class="btn small primary" href="#export">Eksport qilish</a>`;
  } else {
    banner.hidden = true;
  }
}

function nextFreeSlot(fromKey = U.addDays(U.todayKey(), 1), exceptId = null) {
  const slots = state.settings.slots.slice(0, state.settings.perDay);
  const taken = new Set(state.posts.filter((p) => p.id !== exceptId && p.scheduled_at && p.status !== 'Failed' && p.status !== 'Paused')
    .map((p) => `${U.postKey(p)} ${U.postTime(p)}`));
  for (let i = 0; i < 400; i++) {
    const dk = U.addDays(fromKey, i);
    for (const t of slots) {
      if (dk === U.todayKey() && U.parse(U.toISO(dk, t)).getTime() <= Date.now()) continue;
      if (!taken.has(`${dk} ${t}`)) return U.toISO(dk, t);
    }
  }
  return null;
}

/** Tasdiqlangan, vaqti yo'q postlarni bo'sh slotlarga turiga qarab joylashtiradi */
function autoDistribute() {
  const slots = state.settings.slots.slice(0, state.settings.perDay);
  const pool = state.posts.filter((p) => p.status === 'Approved' && !p.scheduled_at);
  if (!pool.length) return 0;
  const occupied = new Map();
  for (const p of state.posts) {
    if (!p.scheduled_at || p.status === 'Failed') continue;
    const k = U.postKey(p);
    if (!occupied.has(k)) occupied.set(k, { times: new Set(), types: new Set() });
    occupied.get(k).times.add(U.postTime(p));
    occupied.get(k).types.add(p.type);
  }
  let count = 0;
  let dk = U.todayKey();
  for (let day = 0; day < 400 && pool.length; day++, dk = U.addDays(dk, 1)) {
    if (!occupied.has(dk)) occupied.set(dk, { times: new Set(), types: new Set() });
    const o = occupied.get(dk);
    slots.forEach((time, idx) => {
      if (!pool.length || o.times.has(time)) return;
      if (U.parse(U.toISO(dk, time)).getTime() <= Date.now() + 10 * 60000) return;
      const want = slots.length === 1 ? null : (idx < slots.length / 2 ? 'am' : 'pm');
      let i = pool.findIndex((p) => (!want || TYPES[p.type]?.slot === want) && !o.types.has(p.type));
      if (i < 0) i = pool.findIndex((p) => !o.types.has(p.type));
      if (i < 0) return;
      const [p] = pool.splice(i, 1);
      p.scheduled_at = U.toISO(dk, time);
      p.status = 'Scheduled';
      p.updated_at = U.nowISO();
      o.times.add(time);
      o.types.add(p.type);
      count++;
    });
  }
  persist();
  return count;
}


/** "Hozir yuborish": token brauzerda yo'q, shuning uchun GitHub Actions'ni post ID bilan qo'lda ishga tushirish yo'riqnomasi */
async function sendNowDialog(id) {
  const p = getPost(id);
  if (!p) return;
  const s = state.settings;
  const onServer = state.server.posts.some((q) => q.id === id);
  const localChanged = isDirty();
  const url = s.owner && s.repo
    ? `https://github.com/${encodeURIComponent(s.owner)}/${encodeURIComponent(s.repo)}/actions/workflows/publish.yml`
    : '';
  const copied = await U.copyText(id);
  const m = $('#modal');
  m.innerHTML = `<div class="modal-card send-now" role="dialog" aria-modal="true">
    <h3>⚡ Hozir yuborish</h3>
    <p class="muted">Bot tokeni xavfsizlik uchun faqat GitHub'da turadi, shuning uchun yuborishni GitHub Actions bajaradi (30–60 soniya).</p>
    ${!onServer ? '<div class="msg err">❌ Bu post hali repo\'da yo\'q. Avval <a href="#export">Eksport</a> sahifasidan posts.json ni yuklang.</div>'
    : (localChanged ? '<div class="msg warn">⚠️ Brauzerda saqlanmagan o\'zgarishlar bor — repo\'dagi (eski) matn yuboriladi. Avval eksport qiling.</div>' : '')}
    <ol class="steps">
      <li>Post ID: <code class="mono">${U.esc(id)}</code> ${copied ? '<span class="muted">— nusxa olindi ✓</span>' : ''}</li>
      <li>${url ? `<a href="${url}" target="_blank" rel="noopener">GitHub → Publish to Telegram</a>` : 'GitHub → Actions → Publish to Telegram'} sahifasini oching.</li>
      <li><b>Run workflow</b> → "Hozir yuboriladigan post ID" maydoniga ID ni qo'ying → yashil <b>Run workflow</b>.</li>
      <li>Bir daqiqadan so'ng post kanalda bo'ladi; dashboardda ↻ bosing.</li>
    </ol>
    <div class="row end">
      <button class="btn ghost" data-a="copy">📋 ID nusxa</button>
      ${url && onServer ? `<a class="btn primary" href="${url}" target="_blank" rel="noopener" data-a="open">GitHub'ni ochish</a>` : ''}
      <button class="btn" data-a="close">Yopish</button>
    </div></div>`;
  m.hidden = false;
  m.onclick = async (e) => {
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'copy') { toast(await U.copyText(id) ? 'ID nusxa olindi' : "Nusxa olib bo'lmadi"); return; }
    if (e.target === m || a === 'close' || a === 'open') { m.hidden = true; m.innerHTML = ''; }
  };
}

/* ---------- Darhol jo'natish (bazaga saqlamasdan) ---------- */

/** Bot token + kanal ID so'raydigan oyna. Saqlansa true qaytaradi */
function tgCredsDialog() {
  const cur = getTg();
  return new Promise((resolve) => {
    const m = $('#modal');
    m.innerHTML = `<div class="modal-card send-now" role="dialog" aria-modal="true">
      <h3>🔑 Telegram bot sozlamasi</h3>
      <p class="muted">Darhol jo'natish uchun bot token va kanal kerak. Ular faqat <b>shu brauzerda</b> saqlanadi — repo'ga, eksportga va zaxira fayliga tushmaydi.</p>
      <form id="tgForm" class="grid-form" autocomplete="off">
        <label class="span-2">Bot token<input name="token" type="password" value="${U.esc(cur.token)}" placeholder="123456789:AA..." required></label>
        <label class="span-2">Kanal (@username yoki -100… ID)<input name="chat" value="${U.esc(cur.chatId || '@xiaogou_hsk')}" required></label>
        <div class="span-2 muted small" id="tgMsg">Token: @BotFather → /mybots → bot → API Token.</div>
        <div class="span-2 row end">
          <button type="button" class="btn ghost" data-a="no">Bekor qilish</button>
          <button type="submit" class="btn primary">Tekshirish va saqlash</button>
        </div>
      </form></div>`;
    m.hidden = false;
    const close = (v) => { m.hidden = true; m.innerHTML = ''; m.onclick = null; resolve(v); };
    m.onclick = (e) => { if (e.target === m || e.target.closest('[data-a="no"]')) close(false); };
    $('#tgForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const token = String(fd.get('token')).trim();
      const chat = String(fd.get('chat')).trim();
      const msg = $('#tgMsg');
      if (!TOKEN_RE.test(token)) { msg.innerHTML = '<span class="msg err">❌ Token formati noto\'g\'ri</span>'; return; }
      msg.textContent = 'Tekshirilmoqda…';
      try {
        const r = await testTg(token, chat);
        setTg(token, chat);
        toast(`Saqlandi: @${r.bot} → ${r.chat}`);
        close(true);
      } catch (err) {
        msg.innerHTML = `<span class="msg err">❌ ${U.esc(err.message)}</span>`;
      }
    });
  });
}

/** Postni bazaga saqlamasdan darhol kanalga yuboradi */
async function sendDirectNow(post, btn, files = []) {
  const np = normalizePost(U.clone(post));
  const v = validatePost(np);
  if (v.errors.length) { toast('Xatolarni tuzating: ' + v.errors[0], 'bad'); return; }
  if (!hasTg() && !(await tgCredsDialog())) return;
  const what = np.hanzi || np.title_zh || 'post';
  const fn = files.length ? ` (${files.length} ta rasm fayl bilan)` : '';
  if (!(await confirmBox(`"${what}" hozir kanalga yuboriladi (${getTg().chatId})${fn}. Post bazaga saqlanmaydi. Davom etilsinmi?`, "🚀 Jo'natish"))) return;
  const old = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = 'Yuborilmoqda…'; }
  try {
    const msg = await sendDirect(formatPost(np), np.image, state.settings, files);
    const link = messageLink(msg);
    toast(link ? `✅ Kanalga yuborildi: ${link}` : '✅ Kanalga yuborildi');
  } catch (err) {
    toast(`❌ Yuborilmadi: ${err.message}`, 'bad');
    if (/token/i.test(err.message)) clearTg();
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = old; }
  }
}

/* ---------- Rasm fayl tanlash (qurilmadan) ---------- */

const MAX_FILES = 10;
const MAX_MB = 10;

/** host ichiga rasm tanlash bloki: tugma, sudrab tashlash, Ctrl+V. onChange(files) */
function imagePicker(host, onChange, { multiple = true } = {}) {
  let files = [];
  let urls = [];
  host.classList.add('img-pick');
  host.innerHTML = `<input type="file" accept="image/*" ${multiple ? 'multiple' : ''} hidden>
    <div class="img-drop" tabindex="0">🖼 <b>Rasm tanlash</b> <span class="muted small">— yoki shu yerga sudrab tashlang / Ctrl+V${multiple ? ` (ko'pi bilan ${MAX_FILES} ta)` : ''}</span></div>
    <div class="img-thumbs"></div>`;
  const input = host.querySelector('input');
  const drop = host.querySelector('.img-drop');
  const thumbs = host.querySelector('.img-thumbs');
  const draw = () => {
    urls.forEach((u) => URL.revokeObjectURL(u));
    urls = files.map((f) => URL.createObjectURL(f));
    thumbs.innerHTML = files.map((f, i) => `<div class="img-thumb"><img src="${urls[i]}" alt=""><button type="button" data-rm="${i}" title="Olib tashlash">✕</button></div>`).join('');
    onChange(files, urls);
  };
  const add = (list) => {
    const imgs = [...list].filter((f) => f && f.type && f.type.startsWith('image/'));
    if (!imgs.length) { if (list.length) toast('Faqat rasm fayllar', 'warn'); return; }
    const big = imgs.filter((f) => f.size > MAX_MB * 1024 * 1024);
    if (big.length) toast(`${MAX_MB} MB dan katta rasm qo'shilmadi`, 'warn');
    const ok = imgs.filter((f) => f.size <= MAX_MB * 1024 * 1024);
    files = multiple ? [...files, ...ok].slice(0, MAX_FILES) : ok.slice(0, 1);
    draw();
  };
  drop.addEventListener('click', () => input.click());
  drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
  input.addEventListener('change', () => { add(input.files); input.value = ''; });
  host.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  host.addEventListener('dragleave', () => drop.classList.remove('over'));
  host.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); add(e.dataTransfer.files); });
  thumbs.addEventListener('click', (e) => {
    const b = e.target.closest('[data-rm]');
    if (!b) return;
    files.splice(+b.dataset.rm, 1);
    draw();
  });
  return {
    get files() { return files; },
    addFromPaste(e) {
      const fl = [...(e.clipboardData?.files || [])];
      if (fl.some((f) => f.type.startsWith('image/'))) { e.preventDefault(); add(fl); }
    },
    clear() { files = []; draw(); },
  };
}

/* ---------- Tezkor post: yozish → rasm → jo'natish (bazaga saqlanmaydi) ---------- */

function renderQuick(el) {
  el.innerHTML = `
  <div class="page-head"><div><h1>Tezkor post <span class="zh">快速发布</span></h1>
    <p class="sub">Matn, rasm va havola tugmasi — darhol, keyinroq, ovozsiz yoki faqat adminga (sinov) yuboring.</p></div>
    <div class="row"><span class="pill ${hasTg() ? 'ok' : 'warn'}">${hasTg() ? `📡 ${U.esc(getTg().chatId)}` : '🔑 Bot ulanmagan'}</span></div></div>
  <div class="editor">
    <form class="card form" id="qform" autocomplete="off">
      <label>Matn
        <div class="toolbar">
          <button type="button" data-wrap="b"><b>B</b></button>
          <button type="button" data-wrap="i"><i>I</i></button>
          <button type="button" data-wrap="u"><u>U</u></button>
          <button type="button" data-wrap="s"><s>S</s></button>
          <button type="button" data-wrap="code">&lt;/&gt;</button>
          <button type="button" data-wrap="blockquote">❝ Iqtibos</button>
          <button type="button" data-wrap="tg-spoiler">Spoiler</button>
        </div>
        <textarea name="text" rows="10" placeholder="Masalan: 今天学习一个新词 🐶&#10;&#10;努力 — nǔlì — harakat qilmoq"></textarea>
      </label>
      <div class="emoji-bar">${EMOJIS.map((e) => `<button type="button" class="emoji-btn" data-emoji="${e}">${e}</button>`).join('')}</div>
      <div class="section-title">Rasmlar <span class="muted small">(ixtiyoriy · 2 tadan ko'p bo'lsa — albom)</span></div>
      <div id="qpick"></div>
      <div class="section-title">🔗 Havola tugmalari <span class="muted small">(ixtiyoriy · post ostida chiqadi)</span></div>
      <div class="q-btns">${[1, 2].map((i) => `<div class="q-btn"><input name="bt${i}" placeholder="Tugma matni, masalan: 📝 Testni ochish" maxlength="60"><input name="bu${i}" type="url" placeholder="https://..." maxlength="500"></div>`).join('')}</div>
      <div class="row wrap" id="qpre"><span class="muted small">Tayyoridan:</span>${BTN_PRESETS.map((b, i) => `<button type="button" class="btn small ghost" data-qpre="${i}" title="${U.esc(b.about)}">${U.esc(b.text)}</button>`).join('')}</div>
      <label class="check"><input type="checkbox" name="footer" checked> Oxiriga kanal havolasini qo'shish</label>
      <label class="check"><input type="checkbox" name="silent"> 🔕 Ovozsiz yuborish <span class="muted small">— obunachilarga ovozli bildirishnoma bormaydi</span></label>
      <label class="check"><input type="checkbox" name="keep"> Jo'natilgandan keyin matnni tozalamaslik</label>
      <div class="section-title">Qayerga</div>
      <div class="seg" id="qdest"><button type="button" data-dest="channel" class="on">📡 Kanalga</button><button type="button" data-dest="admin">👤 Faqat adminga (sinov)</button></div>
      <label class="check mt"><input type="checkbox" name="later"> ⏰ Keyinroq yuborish</label>
      <div id="qlater" hidden><input type="datetime-local" name="at" step="300"> <span class="muted small">Toshkent vaqti · har 15 daqiqada tekshiriladi · GitHub token kerak</span></div>
      <div id="qinfo"></div>
      <div class="actions-bar">
        <button type="submit" class="btn send-direct big" id="qsend">🚀 Kanalga jo'natish</button>
        <span class="muted small">Ctrl + Enter</span>
        <button type="button" class="btn ghost" id="qclear">Tozalash</button>
      </div>
    </form>
    <aside class="preview-col">
      <div class="card preview-card">
        <div class="tg-head"><span class="tg-avatar">中</span><div><b>Kanal</b><small>Telegram preview</small></div></div>
        <div id="qimgs"></div><div class="tg-bubble" id="qprev"></div><div id="qbtnprev"></div>
        <div class="counter" id="qcount"></div>
      </div>
    </aside>
  </div>
  <div class="card mt" id="qqueue"></div>`;

  const form = $('#qform', el);
  const ta = form.text;
  let thumbUrls = [];
  const build = () => {
    const body = toTgHtml(ta.value.trim());
    const foot = form.footer.checked ? footerLine() : '';
    return [body, foot].filter(Boolean).join('\n\n');
  };
  $('#qpre', el).addEventListener('click', (e) => {   // tayyor tugma: bo'sh qatorga, bo'lmasa ikkinchisiga
    const b = BTN_PRESETS[e.target.closest('[data-qpre]')?.dataset.qpre]; if (!b) return;
    if ([1, 2].some((i) => form['bu' + i].value === b.url)) return;
    const n = !form.bt1.value && !form.bu1.value ? 1 : 2;
    form['bt' + n].value = b.text; form['bu' + n].value = b.url;
    form['bt' + n].dispatchEvent(new Event('input', { bubbles: true }));
  });
  let dest = 'channel';
  const buttons = () => [1, 2].map((i) => ({ text: form['bt' + i].value.trim(), url: form['bu' + i].value.trim() })).filter((b) => b.text || b.url);
  const label = () => (form.later.checked ? '⏰ Rejalashtirish' : dest === 'admin' ? "👤 Adminga jo'natish" : "🚀 Kanalga jo'natish");
  const refresh = () => {
    const text = build();
    $('#qbtnprev', el).innerHTML = buttons().filter((b) => b.text).map((b) => `<div class="tg-btn">${U.esc(b.text)}${/^https:\/\//.test(b.url) ? '' : ' ⚠️'}</div>`).join('');
    $('#qsend', el).textContent = label();
    $('#qlater', el).hidden = !form.later.checked;
    const n = picker.files.length;
    $('#qprev', el).innerHTML = text ? renderTgPreview(text) : '<span class="muted">Matn yo\'q</span>';
    $('#qimgs', el).innerHTML = thumbUrls.length
      ? `<div class="tg-album n${Math.min(thumbUrls.length, 4)}">${thumbUrls.slice(0, 4).map((u) => `<img src="${u}" alt="">`).join('')}${thumbUrls.length > 4 ? `<span class="more">+${thumbUrls.length - 4}</span>` : ''}</div>` : '';
    const len = tgLength(text);
    const c = $('#qcount', el);
    c.textContent = n ? `${len} belgi · ${n} ta rasm · ${len <= CAPTION_LIMIT ? 'matn rasm ostida' : 'matn alohida xabarda'}` : `${len} / ${TG_LIMIT} belgi`;
    c.classList.toggle('over', len > TG_LIMIT);
    $('#qinfo', el).innerHTML = len > TG_LIMIT ? `<div class="msg err">❌ Matn juda uzun (${len} > ${TG_LIMIT})</div>` : '';
  };
  const picker = imagePicker($('#qpick', el), (f, urls) => { thumbUrls = urls; refresh(); });

  ta.addEventListener('input', refresh);
  form.addEventListener('input', (e) => { if (e.target !== ta) refresh(); });
  form.later.addEventListener('change', () => {
    if (form.later.checked && !form.at.value) { const d = new Date(Date.now() + 5 * 3600e3 + 3600e3); d.setUTCMinutes(Math.ceil(d.getUTCMinutes() / 5) * 5, 0, 0); form.at.value = d.toISOString().slice(0, 16); }
    refresh();
  });
  $$('[data-dest]', el).forEach((b) => b.addEventListener('click', () => { dest = b.dataset.dest; $$('[data-dest]', el).forEach((x) => x.classList.toggle('on', x === b)); refresh(); }));
  const adminId = async () => { try { const r = await fetch(`data/config.json?t=${Date.now()}`, { cache: 'no-store' }); const c = await r.json(); return String((c.admin_chat_ids || [])[0] || ''); } catch { return ''; } };
  const drawQueue = async () => {
    const box = $('#qqueue', el);
    let q = { items: [] };
    try { q = hasGh() ? (await ghRead('data/quick_queue.json', { items: [] })).data || q : await (await fetch(`data/quick_queue.json?t=${Date.now()}`, { cache: 'no-store' })).json(); } catch { /* fayl hali yo'q */ }
    const items = (q.items || []).filter((x) => !x.sent_at || Date.now() - Date.parse(x.sent_at) < 7 * 864e5).sort((a, b) => String(b.at).localeCompare(String(a.at)));
    box.innerHTML = `<h3>⏰ Rejalashtirilgan tezkor postlar</h3>${items.length ? `<ul class="list">${items.map((x) => `<li class="li">
      <span class="li-time">${U.fmtDT(x.at)}</span><span class="li-hanzi">${U.esc(String(x.text || '').replace(/<[^>]+>/g, '').slice(0, 60) || '🖼')}</span>
      <span class="li-meta">${x.to === 'admin' ? '👤 admin' : '📡 kanal'}${x.silent ? ' · 🔕' : ''}${(x.images || []).length ? ` · 🖼 ${x.images.length}` : ''}${(x.buttons || []).length ? ' · 🔗' : ''}</span>
      ${x.sent_at ? `<span class="badge st-Published">✅ ${U.fmtDT(x.sent_at)}</span>` : x.error ? `<span class="badge st-Failed" title="${U.esc(x.error)}">❌ xato</span>` : x.cancelled ? '<span class="badge">🚫</span>' : `<span class="badge st-Scheduled">⏳</span>${hasGh() ? ` <button class="btn small ghost" data-qc="${U.esc(x.id)}">Bekor qilish</button>` : ''}`}</li>`).join('')}</ul>` : '<p class="muted small">Hozircha yo\'q.</p>'}`;
    $$('[data-qc]', box).forEach((b) => b.addEventListener('click', async () => {
      if (!(await confirmBox('Bu post bekor qilinsinmi?', 'Bekor qilish', true))) return;
      try { await ghUpdate('data/quick_queue.json', (d) => { const it = (d.items || []).find((x) => x.id === b.dataset.qc && !x.sent_at); if (!it) return false; it.cancelled = true; return true; }, 'Tezkor post bekor qilindi', { items: [] }); toast('Bekor qilindi'); drawQueue(); } catch (e2) { toast(e2.message, 'bad'); }
    }));
  };
  drawQueue();
  ta.addEventListener('paste', (e) => picker.addFromPaste(e));
  form.footer.addEventListener('change', refresh);
  $$('[data-wrap]', el).forEach((b) => b.addEventListener('click', () => {
    const tag = b.dataset.wrap;
    const s = ta.selectionStart; const e2 = ta.selectionEnd;
    ta.setRangeText(`<${tag}>${ta.value.slice(s, e2)}</${tag}>`, s, e2, 'select');
    ta.focus();
    refresh();
  }));
  $$('.emoji-btn', el).forEach((b) => b.addEventListener('click', () => {
    const s = ta.selectionStart ?? ta.value.length;
    ta.setRangeText(b.dataset.emoji, s, ta.selectionEnd ?? s, 'end');
    ta.focus();
    refresh();
  }));
  ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); form.requestSubmit(); } });
  $('#qclear', el).addEventListener('click', () => { ta.value = ''; picker.clear(); refresh(); ta.focus(); });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = build();
    const files = picker.files;
    const btns = buttons();
    if (!ta.value.trim() && !files.length) { toast('Matn yozing yoki rasm qo\'shing', 'warn'); ta.focus(); return; }
    if (tgLength(text) > TG_LIMIT) { toast('Matn juda uzun', 'bad'); return; }
    if (btns.some((b) => !b.text || !/^https:\/\//.test(b.url))) { toast('Tugma uchun matn va https:// bilan boshlanadigan havola kerak', 'warn'); return; }
    const silent = form.silent.checked;
    const btn = $('#qsend', el);
    const done = () => { if (!form.keep.checked) { ta.value = ''; picker.clear(); [1, 2].forEach((i) => { form['bt' + i].value = ''; form['bu' + i].value = ''; }); } refresh(); };
    if (form.later.checked) {
      if (!hasGh()) { toast('Keyinroq yuborish uchun Sozlamalarda GitHub token kiriting', 'warn'); return; }
      const at = Date.parse(form.at.value + ':00+05:00');
      if (!(at > Date.now())) { toast('Kelajakdagi vaqtni tanlang', 'warn'); return; }
      if (!(await confirmBox(`Post ${U.fmtDT(new Date(at).toISOString())} da ${dest === 'admin' ? 'faqat adminga' : 'kanalga'} yuboriladi${silent ? ' (ovozsiz)' : ''}. Rejalashtirilsinmi?`, '⏰ Rejalashtirish'))) return;
      btn.disabled = true; btn.textContent = 'Saqlanmoqda…';
      try {
        const id = `q${Date.now().toString(36)}`;
        const images = [];
        for (let i = 0; i < files.length; i++) {
          const path = `assets/quick/${id}-${i + 1}.jpg`;
          await ghWriteBin(path, await imageToB64(files[i], 1600), `Tezkor post ${id}: rasm ${i + 1}`);
          images.push(path);
        }
        await ghUpdate('data/quick_queue.json', (d) => { d.items = d.items || []; d.items.push({ id, at: new Date(at).toISOString(), text, images, buttons: btns, silent, to: dest, created_at: new Date().toISOString() }); return true; },
          `Tezkor post rejalashtirildi: ${id}`, { items: [] });
        toast(`⏰ Rejalashtirildi: ${U.fmtDT(new Date(at).toISOString())}`);
        done(); drawQueue();
      } catch (err) { toast(`❌ Saqlanmadi: ${err.message}`, 'bad'); }
      finally { btn.disabled = false; refresh(); }
      return;
    }
    if (!hasTg() && !(await tgCredsDialog())) return;
    let chatId = null;
    if (dest === 'admin') { chatId = await adminId(); if (!chatId) { toast("data/config.json da admin_chat_ids yo'q", 'bad'); return; } }
    if (!(await confirmBox(`Post hozir ${dest === 'admin' ? 'faqat adminga' : getTg().chatId + ' kanaliga'} yuboriladi${files.length ? ` (${files.length} ta rasm bilan)` : ''}${silent ? ', ovozsiz' : ''}. Davom etilsinmi?`, "🚀 Jo'natish"))) return;
    btn.disabled = true; btn.textContent = 'Yuborilmoqda…';
    try {
      const msg = await sendDirect(text, null, state.settings, files, { chatId, silent, buttons: btns });
      const link = dest === 'admin' ? '' : messageLink(msg);
      toast(dest === 'admin' ? '✅ Adminga yuborildi' : link ? `✅ Kanalga yuborildi: ${link}` : '✅ Kanalga yuborildi');
      done();
    } catch (err) {
      toast(`❌ Yuborilmadi: ${err.message}`, 'bad');
    } finally {
      btn.disabled = false; refresh();
    }
  });
  refresh();
  ta.focus();
}

/* ---------- Dashboard ---------- */

function renderDashboard(el) {
  const now = Date.now();
  const today = U.todayKey();
  const posts = state.posts;
  const todays = posts.filter((p) => U.postKey(p) === today).sort(U.byTime);
  const pending = posts.filter((p) => PENDING.has(p.status) && p.scheduled_at
    && U.parse(p.scheduled_at).getTime() > now - WINDOW_MS).sort(U.byTime);
  const next = pending[0];
  const published = [...(state.server.published.items || [])].sort((a, b) => String(b.sent_at).localeCompare(String(a.sent_at))).slice(0, 10);
  const count = (s) => posts.filter((p) => p.status === s).length;
  const upcoming7 = posts.filter((p) => {
    const k = U.postKey(p);
    return k && k >= today && k <= U.addDays(today, 6);
  }).sort(U.byTime);

  el.innerHTML = `
  <div class="page-head"><div><h1>Dashboard <span class="zh">控制台</span></h1><p class="sub">${U.fmtDate(today)} · Asia/Tashkent</p></div>
    <div class="row"><a class="btn primary" href="#editor/new">+ Yangi post</a></div></div>

  <div class="stats">
    <div class="stat"><span class="stat-label">Bugungi postlar</span><b>${todays.length}</b></div>
    <div class="stat"><span class="stat-label">Jami tayyorlangan</span><b>${posts.length}</b></div>
    <div class="stat"><span class="stat-label">Rejalashtirilgan</span><b>${pending.length}</b><small>${count('Draft')} qoralama</small></div>
    <div class="stat"><span class="stat-label">Nashr qilingan</span><b>${(state.server.published.items || []).length}</b></div>
    <div class="stat ${count('Failed') ? 'alert' : ''}"><span class="stat-label">Xato</span><b>${count('Failed')}</b></div>
  </div>

  <div class="grid-2">
    <div class="card next-card">
      <h3>Keyingi post</h3>
      ${next ? `
        <div class="next-main" data-open="${U.esc(next.id)}">
          <div class="next-hanzi">${U.esc(next.hanzi || '(matn)')}</div>
          <div>${typeBadge(next.type)} ${statusBadge(next.status)}</div>
          <div class="next-when">${U.fmtDT(next.scheduled_at)}</div>
          <div class="countdown" id="countdown" data-at="${U.esc(next.scheduled_at)}">—</div>
        </div>` : `<div class="empty">Rejalashtirilgan post yo'q. <a href="#posts">Postlarni</a> tasdiqlang va kalendarga joylang.</div>`}
    </div>
    <div class="card">
      <h3>Telegram holati</h3>
      ${tgStatusHTML()}
      <p class="quiz-line"><a href="#quiz">🧠 ${quizStatusLine()}</a></p>
    </div>
  </div>

  <div class="grid-2">
    <div class="card">
      <h3>Bugun</h3>
      ${todays.length ? `<ul class="list">${todays.map(rowItem).join('')}</ul>` : '<div class="empty">Bugunga post yo\'q.</div>'}
      <h3 class="mt">Ertaga <a class="muted small" href="#posts" id="seeWeek">· 7 kunlik ro'yxat →</a></h3>
      ${upcoming7.some((p) => U.postKey(p) === U.addDays(today, 1)) ? `<ul class="list">${upcoming7.filter((p) => U.postKey(p) === U.addDays(today, 1)).map(rowItem).join('')}</ul>` : '<div class="empty">Bo\'sh. <a href="#calendar">Kalendarni</a> oching.</div>'}
    </div>
    <div class="card">
      <h3>Oxirgi nashrlar</h3>
      ${published.length ? `<ul class="list">${published.map((it) => `<li class="li" data-open="${U.esc(it.id)}">
          <span class="li-hanzi">${U.esc(it.hanzi || it.id)}</span>
          <span class="li-meta">${U.fmtDT(it.sent_at)}</span>
          ${statusBadge('Published')}</li>`).join('')}</ul>` : '<div class="empty">Hali nashr yo\'q.</div>'}
    </div>
  </div>`;

  $$('[data-open]', el).forEach((n) => n.addEventListener('click', () => {
    if (getPost(n.dataset.open)) go(`#editor/${encodeURIComponent(n.dataset.open)}`);
  }));
  const sw = $('#seeWeek');
  if (sw) sw.addEventListener('click', () => { ui.postsFilter.day = 'week'; });
  const cd = $('#countdown');
  if (cd) {
    const tick = () => {
      const ms = U.parse(cd.dataset.at).getTime() - Date.now();
      cd.textContent = ms > 0 ? U.countdown(ms) : 'navbatda — GitHub Actions yuboradi';
    };
    tick();
    timers.push(setInterval(tick, 1000));
  }
}

function rowItem(p) {
  return `<li class="li" data-open="${U.esc(p.id)}">
    <span class="li-time">${U.postTime(p) || '—'}</span>
    <span class="li-hanzi">${U.esc(p.hanzi || '(matn)')}${postLevel(p) ? ` <span class="lvl lvl${postLevel(p)}">HSK ${postLevel(p)}</span>` : ''}</span>
    <span class="li-meta">${TYPES[p.type]?.emoji || ''} ${U.esc(p.translation_uz || '')}</span>
    ${statusBadge(p.status)}</li>`;
}

function tgStatusHTML() {
  const s = state.server.status;
  if (!s || !s.last_run) {
    return `<div class="tg-state unknown"><span class="dot"></span><div><b>Hali ishga tushmagan</b>
      <p>GitHub Actions'dagi <i>Publish to Telegram</i> birinchi marta ishlagach, holat shu yerda chiqadi. Sinash uchun Actions → Publish to Telegram → Run workflow.</p></div></div>`;
  }
  const age = Date.now() - (U.parse(s.last_run)?.getTime() || 0);
  let cls = 'good';
  let title = 'Ulangan';
  if (s.secrets_ok === false) { cls = 'bad'; title = 'Secrets sozlanmagan'; }
  else if (s.bot_ok === false) { cls = 'bad'; title = "Bot token noto'g'ri"; }
  else if (s.channel_ok === false) { cls = 'bad'; title = 'Kanalga ulanib bo\'lmadi'; }
  else if ((s.failed || []).length) { cls = 'warn'; title = 'Oxirgi ishga tushishda xato bor'; }
  else if (age > 26 * 3600e3) { cls = 'warn'; title = 'Actions uzoq vaqt ishlamagan'; }
  return `<div class="tg-state ${cls}"><span class="dot"></span><div>
    <b>${title}</b>
    <p>${s.bot_username ? `Bot: @${U.esc(s.bot_username)}` : ''}${s.channel_title ? ` · Kanal: ${U.esc(s.channel_title)}` : ''}</p>
    <p class="muted">Oxirgi tekshiruv: ${U.fmtDT(s.last_run)} (${U.ago(s.last_run)})${s.dry_run ? ' · sinov rejimi' : ''}</p>
    ${s.message ? `<p class="muted">${U.esc(s.message)}</p>` : ''}
    ${(s.failed || []).map((f) => `<p class="err">❌ ${U.esc(f.id)}: ${U.esc(f.error)}</p>`).join('')}
    ${(s.expired || []).length ? `<p class="warn-text">⏰ Muddati o'tib ketgan (yuborilmagan): ${s.expired.map(U.esc).join(', ')}</p>` : ''}
    ${s.last_sent_at ? `<p class="muted">Oxirgi yuborilgan: ${U.fmtDT(s.last_sent_at)}</p>` : ''}
  </div></div>`;
}

/* ---------- Kunlar bo'yicha guruhlash ---------- */

const DAY_TABS = [['yesterday', 'Kecha'], ['today', 'Bugun'], ['tomorrow', 'Ertaga'], ['week', '7 kun'], ['all', 'Hammasi']];

function dayLabel(dk) {
  if (!dk) return 'Vaqti belgilanmagan';
  const t = U.todayKey();
  const rel = dk === t ? 'Bugun' : dk === U.addDays(t, -1) ? 'Kecha' : dk === U.addDays(t, 1) ? 'Ertaga' : '';
  const base = `${U.fmtDate(dk)}, ${U.DAYS_FULL[U.dowOf(dk)]}`;
  return rel ? `${rel} · ${base}` : base;
}

function inDayRange(p, day) {
  if (day === 'all') return true;
  const k = U.postKey(p);
  const t = U.todayKey();
  if (day === 'today') return k === t;
  if (day === 'yesterday') return k === U.addDays(t, -1);
  if (day === 'tomorrow') return k === U.addDays(t, 1);
  if (day === 'week') return !!k && k >= t && k <= U.addDays(t, 6);
  return true;
}

function postLevel(p) {
  if (p.hsk_level) return String(p.hsk_level);
  const m = /^hsk(\d)-/.exec(p.id || '');
  return m ? m[1] : '';
}

/* Ro'yxatni kunlarga bo'lib, har kun uchun sarlavha qo'yadi. */
function groupByDay(rows) {
  const groups = [];
  let cur = null;
  for (const p of rows) {
    const k = U.postKey(p);
    if (!cur || cur.key !== k) { cur = { key: k, items: [] }; groups.push(cur); }
    cur.items.push(p);
  }
  return groups;
}

/* ---------- Postlar ro'yxati ---------- */

function renderPosts(el) {
  const f = ui.postsFilter;
  el.innerHTML = `
  <div class="page-head"><div><h1>Postlar <span class="zh">帖子</span></h1><p class="sub">${state.posts.length} ta post</p></div>
    <div class="row">
      <button class="btn ghost" id="autoDist">⚡ Avto-taqsimlash</button>
      <a class="btn primary" href="#editor/new">+ Yangi post</a>
    </div></div>
  <div class="card">
    <div class="filters">
      <input type="search" id="fq" placeholder="Qidirish: hanzi, pinyin, tarjima..." value="${U.esc(f.q)}">
      <select id="fs"><option value="all">Barcha statuslar</option>${STATUSES.map((s) => `<option value="${s}" ${f.status === s ? 'selected' : ''}>${STATUS_UZ[s]}</option>`).join('')}</select>
      <select id="ft"><option value="all">Barcha turlar</option>${Object.entries(TYPES).map(([k, t]) => `<option value="${k}" ${f.type === k ? 'selected' : ''}>${t.emoji} ${t.uz}</option>`).join('')}</select>
      <select id="fl"><option value="all">Barcha darajalar</option>${['1', '2', '3', '4', '5', '6'].map((l) => `<option value="${l}" ${f.level === l ? 'selected' : ''}>HSK ${l}</option>`).join('')}</select>
    </div>
    <div class="day-tabs">
      <div class="seg" id="fday">${DAY_TABS.map(([k, t]) => `<button type="button" data-day="${k}" class="${f.day === k ? 'on' : ''}">${t}</button>`).join('')}</div>
      <span class="muted small" id="fcount"></span>
    </div>
    <div class="bulk" id="bulk" hidden>
      <span id="bulkCount"></span>
      <button class="btn small" data-bulk="approve">✓ Tasdiqlash</button>
      <button class="btn small" data-bulk="draft">Qoralamaga qaytarish</button>
      <button class="btn small danger" data-bulk="delete">O'chirish</button>
    </div>
    <div class="table-wrap"><table class="table">
      <thead><tr><th><input type="checkbox" id="selAll" aria-label="Hammasini tanlash"></th><th>Vaqt</th><th>Tur</th><th>Hanzi</th><th class="hide-sm">Pinyin</th><th class="hide-sm">Tarjima</th><th>Status</th><th></th></tr></thead>
      <tbody id="tbody"></tbody>
    </table></div>
  </div>`;

  const draw = () => {
    const q = f.q.trim().toLowerCase();
    const rows = state.posts.filter((p) => (f.status === 'all' || p.status === f.status)
      && (f.type === 'all' || p.type === f.type)
      && (f.level === 'all' || postLevel(p) === f.level)
      && (q || inDayRange(p, f.day))
      && (!q || [p.hanzi, p.pinyin, p.translation_uz, p.id, p.explanation_uz].some((x) => String(x || '').toLowerCase().includes(q))))
      .sort(U.byTime);
    $('#fcount').textContent = `${rows.length} ta post${q ? ' (qidiruv barcha kunlar bo\'yicha)' : ''}`;
    const tr = (p) => `<tr data-id="${U.esc(p.id)}">
      <td><input type="checkbox" class="sel" value="${U.esc(p.id)}" aria-label="Tanlash"></td>
      <td class="nowrap">${p.scheduled_at ? U.fmtDT(p.scheduled_at) : '<span class="muted">—</span>'}</td>
      <td class="nowrap">${typeBadge(p.type)}${postLevel(p) ? ` <span class="lvl lvl${postLevel(p)}">HSK ${postLevel(p)}</span>` : ''}</td>
      <td class="hanzi-cell">${U.esc(p.hanzi || '(matn)')}${p.image ? ' <span title="Rasm bor">🖼</span>' : ''}</td>
      <td class="hide-sm">${U.esc(p.pinyin)}</td>
      <td class="hide-sm">${U.esc(p.translation_uz)}</td>
      <td>${statusBadge(p.status)}${p.last_error ? `<div class="err small" title="${U.esc(p.last_error)}">${U.esc(p.last_error.slice(0, 60))}</div>` : ''}</td>
      <td class="nowrap actions">
        <a class="icon-btn" href="#editor/${encodeURIComponent(p.id)}" title="Tahrirlash">✎</a>
        ${p.status !== 'Published' ? `<button class="icon-btn" data-send="${U.esc(p.id)}" title="Hozir yuborish">⚡</button>` : ''}
        <button class="icon-btn" data-dup="${U.esc(p.id)}" title="Nusxa ko'paytirish">⧉</button>
        ${p.status !== 'Published' ? `<button class="icon-btn danger" data-del="${U.esc(p.id)}" title="O'chirish">🗑</button>` : ''}
      </td></tr>`;
    $('#tbody').innerHTML = rows.length
      ? groupByDay(rows).map((g) => `<tr class="day-row${g.key === U.todayKey() ? ' is-today' : ''}"><td colspan="8">${U.esc(dayLabel(g.key))} <span>${g.items.length} ta</span></td></tr>${g.items.map(tr).join('')}`).join('')
      : `<tr><td colspan="8" class="empty">${f.day === 'all' || q ? 'Post topilmadi.' : 'Bu kunga post yo\'q.'} <a href="#import">Import</a> qiling yoki yangi post yarating.</td></tr>`;
    syncBulk();
  };

  const selected = () => $$('.sel:checked', el).map((c) => c.value);
  const syncBulk = () => {
    const n = selected().length;
    $('#bulk').hidden = !n;
    $('#bulkCount').textContent = `${n} ta tanlandi`;
  };

  $('#fq').addEventListener('input', (e) => { f.q = e.target.value; draw(); });
  $('#fs').addEventListener('change', (e) => { f.status = e.target.value; draw(); });
  $('#ft').addEventListener('change', (e) => { f.type = e.target.value; draw(); });
  $('#fl').addEventListener('change', (e) => { f.level = e.target.value; draw(); });
  $('#fday').addEventListener('click', (e) => {
    const b = e.target.closest('[data-day]');
    if (!b) return;
    f.day = b.dataset.day;
    $$('#fday button', el).forEach((x) => x.classList.toggle('on', x === b));
    draw();
  });
  $('#selAll').addEventListener('change', (e) => { $$('.sel', el).forEach((c) => { c.checked = e.target.checked; }); syncBulk(); });
  el.addEventListener('change', (e) => { if (e.target.classList.contains('sel')) syncBulk(); });
  el.addEventListener('click', async (e) => {
    const send = e.target.closest('[data-send]');
    if (send) { sendNowDialog(send.dataset.send); return; }
    const dup = e.target.closest('[data-dup]');
    const del = e.target.closest('[data-del]');
    const bulk = e.target.closest('[data-bulk]');
    const row = e.target.closest('tr[data-id]');
    if (dup) { duplicatePost(dup.dataset.dup); return; }
    if (del) {
      if (await confirmBox("Post o'chirilsinmi?", "O'chirish", true)) { deletePost(del.dataset.del); toast("O'chirildi"); draw(); updateChrome(); }
      return;
    }
    if (bulk) {
      const ids = selected();
      if (bulk.dataset.bulk === 'delete') {
        const ok = await confirmBox(`${ids.length} ta post o'chirilsinmi? (Nashr qilinganlar o'chirilmaydi)`, "O'chirish", true);
        if (!ok) return;
        ids.forEach((id) => { if (getPost(id)?.status !== 'Published') deletePost(id); });
        toast("O'chirildi");
      } else {
        let done = 0; let skipped = 0;
        for (const id of ids) {
          const p = getPost(id);
          if (!p || p.status === 'Published') { skipped++; continue; }
          if (bulk.dataset.bulk === 'approve') {
            if (validatePost(p).errors.length) { skipped++; continue; }
            p.status = p.scheduled_at ? 'Scheduled' : 'Approved';
          } else p.status = 'Draft';
          upsertPost(p);
          done++;
        }
        toast(`${done} ta yangilandi${skipped ? `, ${skipped} ta o'tkazib yuborildi` : ''}`, skipped ? 'warn' : 'ok');
      }
      draw();
      updateChrome();
      return;
    }
    if (row && !e.target.closest('input,a,button')) go(`#editor/${encodeURIComponent(row.dataset.id)}`);
  });
  $('#autoDist').addEventListener('click', () => {
    const n = autoDistribute();
    toast(n ? `${n} ta post kalendarga joylandi` : "Joylanadigan post yo'q (vaqtsiz Tasdiqlangan postlar kerak)", n ? 'ok' : 'warn');
    draw();
    updateChrome();
  });
  draw();
}

function duplicatePost(id) {
  const src = getPost(id);
  if (!src) return;
  const p = U.clone(src);
  p.id = U.uid('post');
  p.status = 'Draft';
  p.scheduled_at = null;
  p.created_at = U.nowISO();
  delete p.published_at; delete p.message_id; delete p.last_error; delete p.status_updated_at;
  upsertPost(p);
  toast('Nusxa yaratildi');
  go(`#editor/${encodeURIComponent(p.id)}`);
}

/* ---------- Editor ---------- */

function blankPost(date, time) {
  return {
    id: U.uid('post'), type: 'vocabulary', title_zh: '', hanzi: '', pinyin: '', translation_uz: '',
    explanation_uz: '', examples: [{ zh: '', pinyin: '', uz: '' }, { zh: '', pinyin: '', uz: '' }],
    emoji: '', hsk_level: null, tags: [], text_override: null, image: null,
    scheduled_at: date ? U.toISO(date, time || state.settings.slots[0]) : null,
    status: 'Draft', created_at: U.nowISO(),
  };
}

function renderEditor(el, arg) {
  const [idPart, query] = String(arg || 'new').split('?');
  const params = new URLSearchParams(query || '');
  const isNew = idPart === 'new';
  const existing = isNew ? null : getPost(idPart);
  if (!isNew && !existing) {
    el.innerHTML = '<div class="card empty">Post topilmadi. <a href="#posts">Postlar ro\'yxatiga</a> qayting.</div>';
    return;
  }
  const p = isNew ? blankPost(params.get('date'), params.get('time')) : U.clone(existing);
  const ro = p.status === 'Published';
  const dis = ro ? 'disabled' : '';
  const date = U.postKey(p) || '';
  const time = U.postTime(p) || '';

  el.innerHTML = `
  <div class="page-head"><div><h1>${isNew ? 'Yangi post' : 'Postni tahrirlash'} <span class="zh">编辑</span></h1>
    <p class="sub">${statusBadge(p.status)} <span class="muted mono">${U.esc(p.id)}</span></p></div>
    <div class="row"><a class="btn ghost" href="#posts">← Ro'yxat</a></div></div>
  ${ro ? `<div class="banner info">✅ Bu post ${U.fmtDT(p.published_at)} da nashr qilingan, uni tahrirlab bo'lmaydi. Nusxa ko'paytirib yangisini yaratishingiz mumkin.</div>` : ''}
  ${p.last_error ? `<div class="banner bad">❌ Oxirgi xato: ${U.esc(p.last_error)}. Matnni tekshirib, qayta rejalashtiring.</div>` : ''}
  <div class="editor">
    <form class="card form" id="form" autocomplete="off">
      <div class="grid-form">
        <label>Tur<select name="type" ${dis}>${Object.entries(TYPES).map(([k, t]) => `<option value="${k}" ${p.type === k ? 'selected' : ''}>${t.emoji} ${t.uz}</option>`).join('')}</select></label>
        <label>Sarlavha (xitoycha)<input name="title_zh" value="${U.esc(p.title_zh)}" placeholder="${U.esc(TYPES[p.type]?.zh || '')}" ${dis}></label>
        <label>Hanzi<input name="hanzi" class="hanzi-input" value="${U.esc(p.hanzi)}" placeholder="努力" ${dis}></label>
        <label>Pinyin<input name="pinyin" value="${U.esc(p.pinyin)}" placeholder="nǔlì" ${dis}></label>
        <label class="span-2">O'zbekcha tarjima<input name="translation_uz" value="${U.esc(p.translation_uz)}" ${dis}></label>
        <label class="span-2">Sodda tushuntirish<textarea name="explanation_uz" rows="3" ${dis}>${U.esc(p.explanation_uz)}</textarea></label>
      </div>

      <div class="section-title">Misollar <button type="button" class="btn small ghost" id="addEx" ${dis}>+ Misol</button></div>
      <div id="examples"></div>

      <div class="grid-form">
        <label>Emoji<input name="emoji" value="${U.esc(p.emoji)}" placeholder="${TYPES[p.type]?.emoji || ''}" ${dis}></label>
        <label>HSK darajasi<select name="hsk_level" ${dis}><option value="">—</option>${[1, 2, 3, 4, 5, 6].map((n) => `<option value="${n}" ${p.hsk_level === n ? 'selected' : ''}>HSK ${n}</option>`).join('')}</select></label>
        <label class="span-2">Teglar (vergul bilan)<input name="tags" value="${U.esc((p.tags || []).join(', '))}" placeholder="HSK3, so'zlar" ${dis}></label>
        <label class="span-2">Rasm (ixtiyoriy)<input name="image" value="${U.esc(p.image || '')}" placeholder="assets/images/rasm.jpg yoki https://..." ${dis}>
          <span class="muted small">Rasmni GitHub'dagi <code>assets/images</code> papkasiga yuklang va yo'lini yozing, yoki internetdagi rasm manzilini qo'ying.</span></label>
        ${ro ? '' : `<div class="span-2"><div class="muted small">…yoki qurilmadan rasm fayl — faqat <b>🚀 Darhol jo'natish</b> uchun (bazaga saqlanmaydi):</div><div id="edPick"></div></div>`}
        <label>Sana<input type="date" name="date" value="${date}" ${dis}></label>
        <label>Vaqt<input type="time" name="time" value="${time}" list="slotTimes" ${dis}>
          <datalist id="slotTimes">${state.settings.slots.map((t) => `<option value="${t}">`).join('')}</datalist></label>
      </div>
      ${ro ? '' : '<div class="row"><button type="button" class="btn small ghost" id="pickSlot">📅 Keyingi bo\'sh slot</button><button type="button" class="btn small ghost" id="clearDate">Vaqtni olib tashlash</button></div>'}

      <div class="emoji-bar" ${ro ? 'hidden' : ''}>${EMOJIS.map((e) => `<button type="button" class="emoji-btn" data-emoji="${e}">${e}</button>`).join('')}</div>

      <details class="override" ${p.text_override ? 'open' : ''} ${ro ? 'hidden' : ''}>
        <summary>Matnni qo'lda tahrirlash (Telegram HTML)</summary>
        <p class="muted small">To'ldirilsa, avtomatik format o'rniga aynan shu matn yuboriladi. Ruxsat etilgan teglar: &lt;b&gt;, &lt;i&gt;, &lt;u&gt;, &lt;s&gt;, &lt;code&gt;, &lt;blockquote&gt;, &lt;tg-spoiler&gt;, &lt;a href&gt;.</p>
        <div class="toolbar">
          <button type="button" data-wrap="b"><b>B</b></button>
          <button type="button" data-wrap="i"><i>I</i></button>
          <button type="button" data-wrap="u"><u>U</u></button>
          <button type="button" data-wrap="code">&lt;/&gt;</button>
          <button type="button" data-wrap="tg-spoiler">Spoiler</button>
          <button type="button" id="fromAuto">Avtomatik matndan boshlash</button>
          <button type="button" id="clearOverride">Tozalash</button>
        </div>
        <textarea name="text_override" rows="12" class="mono">${U.esc(p.text_override || '')}</textarea>
      </details>

      <div id="validation"></div>

      <div class="actions-bar">
        ${ro ? '<button type="button" class="btn" data-act="dup">⧉ Nusxa ko\'paytirish</button><button type="button" class="btn send-direct" data-act="direct">🚀 Qayta jo\'natish</button>' : `
        <button type="button" class="btn ghost" data-act="draft">💾 Qoralama</button>
        <button type="button" class="btn" data-act="approve">✓ Tasdiqlash</button>
        <button type="button" class="btn primary" data-act="schedule">📅 Rejalashtirish</button>
        <button type="button" class="btn send-direct" data-act="direct" title="Bazaga saqlamasdan hozir kanalga yuborish">🚀 Darhol jo'natish</button>
        ${isNew ? '' : '<button type="button" class="btn ghost" data-act="sendnow">⚡ Hozir yuborish</button><button type="button" class="btn ghost" data-act="dup">⧉ Nusxa</button><button type="button" class="btn danger ghost" data-act="delete">🗑 O\'chirish</button>'}`}
      </div>
    </form>

    <aside class="preview-col">
      <div class="card preview-card">
        <div class="tg-head"><span class="tg-avatar">中</span><div><b>Kanal</b><small>Telegram preview</small></div></div>
        <img id="previewImg" class="tg-image" alt="" hidden><div class="tg-bubble" id="preview"></div><div id="prevBtns"></div>
        <div class="counter" id="counter"></div>
      </div>
    </aside>
  </div>`;

  const form = $('#form');
  const exBox = $('#examples');
  let localFiles = [];
  let localUrls = [];
  let lastFocused = null;

  const drawExamples = () => {
    exBox.innerHTML = p.examples.map((x, i) => `<div class="example">
      <div class="ex-num">${i + 1}</div>
      <div class="ex-fields">
        <input data-ex="${i}" data-k="zh" value="${U.esc(x.zh)}" placeholder="Xitoycha gap" class="hanzi-input" ${dis}>
        <input data-ex="${i}" data-k="pinyin" value="${U.esc(x.pinyin)}" placeholder="Pinyin" ${dis}>
        <input data-ex="${i}" data-k="uz" value="${U.esc(x.uz)}" placeholder="O'zbekcha tarjima" ${dis}>
      </div>
      ${ro ? '' : `<button type="button" class="icon-btn danger" data-rmex="${i}" title="Olib tashlash">✕</button>`}
    </div>`).join('') || '<div class="muted small">Misol yo\'q</div>';
  };

  const collect = () => {
    const fd = new FormData(form);
    p.type = fd.get('type') ?? p.type;
    for (const k of ['title_zh', 'hanzi', 'pinyin', 'translation_uz', 'explanation_uz', 'emoji']) {
      if (fd.has(k)) p[k] = String(fd.get(k)).trim();
    }
    if (fd.has('hsk_level')) p.hsk_level = fd.get('hsk_level') ? Number(fd.get('hsk_level')) : null;
    if (fd.has('tags')) p.tags = String(fd.get('tags')).split(',').map((t) => t.replace(/^#/, '').trim()).filter(Boolean);
    if (fd.has('image')) p.image = String(fd.get('image')).trim() || null;
    const ov = fd.get('text_override');
    if (ov !== null) p.text_override = String(ov).trim() ? String(ov) : null;
    const d = fd.get('date');
    const t = fd.get('time');
    if (d !== null) p.scheduled_at = d ? U.toISO(d, t || state.settings.slots[0]) : null;
    $$('[data-ex]', exBox).forEach((inp) => { p.examples[+inp.dataset.ex][inp.dataset.k] = inp.value.trim(); });
  };

  const refresh = () => {
    if (!ro) collect();
    const text = formatPost(p);
    $('#preview').innerHTML = renderTgPreview(text);
    const pbtn = $('#prevBtns'); if (pbtn) pbtn.innerHTML = buttonsHtml(p);
    const v = validatePost(p);
    const img = $('#previewImg');
    const src = localUrls[0] || imageUrl(p.image);
    if (src) { if (img.getAttribute('src') !== src) img.src = src; img.hidden = false; } else { img.hidden = true; img.removeAttribute('src'); }
    const c = $('#counter');
    c.textContent = src
      ? `${v.length} belgi · ${localFiles.length > 1 ? `${localFiles.length} ta rasm (albom)` : 'rasm'} bilan: ${v.length <= CAPTION_LIMIT ? 'bitta xabar' : 'rasm + alohida matn'}`
      : `${v.length} / ${TG_LIMIT} belgi`;
    c.classList.toggle('over', v.length > TG_LIMIT);
    const dups = findDuplicates(p, state.posts, state.server.published.items);
    const sched = U.parse(p.scheduled_at);
    const past = sched && sched.getTime() < Date.now() && !ro;
    const sameDay = p.scheduled_at ? state.posts.filter((q) => q.id !== p.id && U.postKey(q) === U.postKey(p) && q.type === p.type && q.type !== 'hsk' && q.status !== 'Failed' && q.status !== 'Paused') : [];
    const sameSlot = p.scheduled_at ? state.posts.filter((q) => q.id !== p.id && q.scheduled_at && U.postKey(q) === U.postKey(p) && U.postTime(q) === U.postTime(p) && q.status !== 'Failed' && q.status !== 'Paused') : [];
    $('#validation').innerHTML = `
      ${v.errors.map((x) => `<div class="msg err">❌ ${U.esc(x)}</div>`).join('')}
      ${v.warnings.map((x) => `<div class="msg warn">⚠️ ${U.esc(x)}</div>`).join('')}
      ${past ? '<div class="msg warn">⏰ Tanlangan vaqt o\'tib ketgan — yangi vaqt tanlang.</div>' : ''}
      ${sameDay.length ? `<div class="msg warn">📆 Shu kuni yana ${sameDay.length} ta "${U.esc(TYPES[p.type]?.uz || p.type)}" posti bor.</div>` : ''}
      ${sameSlot.length ? `<div class="msg warn">🕘 Shu vaqtda boshqa post ham bor: ${sameSlot.map((q) => U.esc(q.hanzi || q.id)).join(', ')}</div>` : ''}
      ${dups.map((d) => `<div class="msg warn">🔁 Takror: "${U.esc(d.hanzi)}" — ${d.source === 'published' ? 'nashr qilingan' : STATUS_UZ[d.status]} ${d.when ? '(' + U.fmtDT(d.when) + ')' : ''}
        ${d.source === 'post' ? `<a href="#editor/${encodeURIComponent(d.id)}">ochish</a>` : ''}</div>`).join('')}
      ${!v.errors.length && !v.warnings.length && !dups.length && !past ? '<div class="msg ok">✅ Hammasi joyida</div>' : ''}`;
    return v;
  };

  drawExamples();
  refresh();
  if (ro) return wireReadonly();
  const edPicker = imagePicker($('#edPick'), (f, urls) => { localFiles = f; localUrls = urls; refresh(); });
  form.addEventListener('paste', (e) => edPicker.addFromPaste(e));

  form.addEventListener('input', refresh);
  form.addEventListener('change', refresh);
  form.addEventListener('focusin', (e) => { if (e.target.matches('input,textarea')) lastFocused = e.target; });

  $('#addEx').addEventListener('click', () => {
    collect();
    if (p.examples.length >= 5) { toast("Ko'pi bilan 5 ta misol", 'warn'); return; }
    p.examples.push({ zh: '', pinyin: '', uz: '' });
    drawExamples();
    refresh();
  });
  exBox.addEventListener('click', (e) => {
    const b = e.target.closest('[data-rmex]');
    if (!b) return;
    collect();
    p.examples.splice(+b.dataset.rmex, 1);
    drawExamples();
    refresh();
  });
  $('#pickSlot').addEventListener('click', () => {
    const iso = nextFreeSlot(U.todayKey(), p.id);
    if (!iso) return;
    form.date.value = iso.slice(0, 10);
    form.time.value = iso.slice(11, 16);
    refresh();
  });
  $('#clearDate').addEventListener('click', () => { form.date.value = ''; form.time.value = ''; refresh(); });

  const ta = form.text_override;
  $$('.emoji-btn', el).forEach((b) => b.addEventListener('click', () => {
    const target = lastFocused && lastFocused.closest('form') === form && lastFocused.name !== 'emoji' ? lastFocused : null;
    if (target && target.type !== 'date' && target.type !== 'time' && target.tagName !== 'SELECT') {
      const s = target.selectionStart ?? target.value.length;
      target.setRangeText(b.dataset.emoji, s, target.selectionEnd ?? s, 'end');
      target.focus();
    } else {
      form.emoji.value = b.dataset.emoji;
    }
    refresh();
  }));
  $$('[data-wrap]', el).forEach((b) => b.addEventListener('click', () => {
    const tag = b.dataset.wrap;
    const s = ta.selectionStart; const e2 = ta.selectionEnd;
    const sel = ta.value.slice(s, e2);
    ta.setRangeText(`<${tag}>${sel}</${tag}>`, s, e2, 'select');
    ta.focus();
    refresh();
  }));
  $('#fromAuto').addEventListener('click', () => {
    const saved = p.text_override;
    p.text_override = null;
    ta.value = formatPost(p);
    p.text_override = saved;
    refresh();
  });
  $('#clearOverride').addEventListener('click', () => { ta.value = ''; refresh(); });

  $$('[data-act]', el).forEach((b) => b.addEventListener('click', async () => {
    const act = b.dataset.act;
    if (act === 'sendnow') { sendNowDialog(p.id); return; }
    if (act === 'direct') { collect(); sendDirectNow(p, b, localFiles); return; }
    if (act === 'dup') { collect(); duplicatePost(p.id); return; }
    if (act === 'delete') {
      if (await confirmBox("Post o'chirilsinmi?", "O'chirish", true)) {
        deletePost(p.id);
        toast("O'chirildi");
        go('#posts');
      }
      return;
    }
    collect();
    const np = normalizePost(p);
    if (act === 'draft') {
      np.status = 'Draft';
    } else {
      if (act === 'schedule' && !np.scheduled_at) {
        np.scheduled_at = nextFreeSlot(U.todayKey(), np.id);
        toast(`Keyingi bo'sh slot tanlandi: ${U.fmtDT(np.scheduled_at)}`);
      }
      np.status = act === 'approve' ? 'Approved' : 'Scheduled';
      const v = validatePost(np);
      if (v.errors.length) { toast('Xatolarni tuzating: ' + v.errors[0], 'bad'); refresh(); return; }
      if (np.scheduled_at && U.parse(np.scheduled_at).getTime() < Date.now()) {
        toast("O'tib ketgan vaqtga rejalashtirib bo'lmaydi", 'bad');
        return;
      }
    }
    if (np.status !== 'Failed') delete np.last_error;
    upsertPost(np);
    toast(act === 'draft' ? 'Qoralama saqlandi' : (np.status === 'Approved' ? (np.scheduled_at ? 'Tasdiqlandi va vaqtga qo\'yildi' : 'Tasdiqlandi (vaqti yo\'q — avto-taqsimlashda joylanadi)') : 'Rejalashtirildi'));
    go(`#editor/${encodeURIComponent(np.id)}`);
  }));

  function wireReadonly() {
    $$('[data-act="dup"]', el).forEach((b) => b.addEventListener('click', () => duplicatePost(p.id)));
    $$('[data-act="direct"]', el).forEach((b) => b.addEventListener('click', () => sendDirectNow(p, b)));
  }
}

/* ---------- Kalendar ---------- */

function renderCalendarView(el) {
  const c = ui.cal;
  const slots = state.settings.slots.slice(0, state.settings.perDay);
  const weekStart = U.addDays(c.anchor, -U.dowOf(c.anchor));
  const [ay, am] = c.anchor.split('-').map(Number);
  const title = c.mode === 'week'
    ? `${U.fmtDate(weekStart)} — ${U.fmtDate(U.addDays(weekStart, 6))}`
    : `${U.MONTHS[am - 1]} ${ay}`;

  el.innerHTML = `
  <div class="page-head"><div><h1>Kontent kalendari <span class="zh">日历</span></h1><p class="sub">Slotlar: ${slots.join(', ')} · Asia/Tashkent</p></div>
    <div class="row"><button class="btn ghost" id="autoDist">⚡ Avto-taqsimlash</button></div></div>
  <div class="card">
    <div class="cal-bar">
      <div class="seg"><button class="${c.mode === 'week' ? 'on' : ''}" data-mode="week">Hafta</button><button class="${c.mode === 'month' ? 'on' : ''}" data-mode="month">Oy</button></div>
      <div class="row"><button class="btn small ghost" id="prev" aria-label="Oldingi">‹</button><button class="btn small ghost" id="today">Bugun</button><button class="btn small ghost" id="next" aria-label="Keyingi">›</button></div>
      <b class="cal-title">${title}</b>
    </div>
    <div class="legend">${STATUSES.map((s) => `<span class="lg st-${s}">${STATUS_UZ[s]}</span>`).join('')}</div>
    <div id="cal"></div>
    <p class="muted small">Postni boshqa kun yoki slotga sudrab o'tkazing. Bo'sh joyni bossangiz — o'sha vaqtga yangi post. Telefonda: postni ochib sanasini o'zgartiring.</p>
  </div>`;

  const cb = {
    onOpen: (id) => go(`#editor/${encodeURIComponent(id)}`),
    onNew: (date, time) => go(`#editor/new?date=${date}${time ? `&time=${time}` : ''}`),
    onMove: (id, date, time) => {
      const p = getPost(id);
      if (!p || p.status === 'Published') return;
      const t = time || U.postTime(p) || slots[0];
      const iso = U.toISO(date, t);
      if (U.parse(iso).getTime() < Date.now()) { toast("O'tgan vaqtga ko'chirib bo'lmaydi", 'bad'); return; }
      p.scheduled_at = iso;
      if (p.status === 'Failed') { p.status = 'Scheduled'; delete p.last_error; }
      upsertPost(p);
      toast(`Ko'chirildi: ${U.fmtDT(iso)}`);
      renderCalendarView(el);
      updateChrome();
    },
  };
  const box = $('#cal');
  const series = seriesPosts().filter((p) => p.status !== 'Skipped');
  const seriesIds = new Set(series.map((p) => p.id));
  cb.onOpen = (id) => go(seriesIds.has(id) ? `#series/${encodeURIComponent(id)}` : `#editor/${encodeURIComponent(id)}`);
  const calPosts = state.posts.concat(series);
  if (c.mode === 'week') renderWeek(box, { startKey: weekStart, posts: calPosts, slots, ...cb });
  else renderMonth(box, { year: ay, month: am, posts: calPosts, ...cb });

  $$('[data-mode]', el).forEach((b) => b.addEventListener('click', () => { c.mode = b.dataset.mode; renderCalendarView(el); }));
  $('#prev').addEventListener('click', () => { c.anchor = shift(-1); renderCalendarView(el); });
  $('#next').addEventListener('click', () => { c.anchor = shift(1); renderCalendarView(el); });
  $('#today').addEventListener('click', () => { c.anchor = U.todayKey(); renderCalendarView(el); });
  $('#autoDist').addEventListener('click', () => {
    const n = autoDistribute();
    toast(n ? `${n} ta post joylandi` : "Joylanadigan post yo'q (vaqtsiz Tasdiqlangan postlar kerak)", n ? 'ok' : 'warn');
    renderCalendarView(el);
    updateChrome();
  });

  function shift(dir) {
    if (c.mode === 'week') return U.addDays(c.anchor, dir * 7);
    let y = ay; let m = am + dir;
    if (m < 1) { m = 12; y--; }
    if (m > 12) { m = 1; y++; }
    return `${y}-${U.pad(m)}-01`;
  }
}

/* ---------- Seriyalar: 💬 kunlik dialog va 🤔 "Farqi nima?" (data/series/*.json, faqat ko'rish) ---------- */

function seriesLabel(p) {
  if (p.type === 'dialog') return `HSK ${p.hsk_level} · ${p.lesson}-dars · ${p.text_number}-matn`;
  return seriesTitle(p);
}

function renderSeries(el, arg) {
  const all = seriesPosts();
  if (arg) return renderSeriesItem(el, all.find((p) => p.id === arg));
  const f = ui.series;
  const kinds = Object.entries(SERIES_TYPES);
  const count = (k, st) => all.filter((p) => p.type === k && (!st || p.status === st)).length;
  el.innerHTML = `
  <div class="page-head"><div><h1>Seriyalar <span class="zh">系列</span></h1>
    <p class="sub">Avtomatik chiqadigan seriyalar · fayllar: <code>data/series/</code> · postni bosib tahrirlang</p></div>
    <div class="row wrap">${hasGh() ? `<button class="btn ghost" id="newSeries">✨ Yangi seriya</button>
      ${(SERIES_TYPES[f.kind] || {}).custom ? '<button class="btn ghost danger" id="delSeries">🗑 Seriyani o\'chirish</button>' : ''}
      ` : '<span class="muted small">Saqlash uchun Sozlamalarda GitHub token kiriting</span>'}
      ${canAdd(f.kind) ? `<button class="btn primary" id="newSPost">✍️ Qo'lda qo'shish: ${U.esc((SERIES_TYPES[f.kind] || {}).uz || '')}</button><button class="btn" id="sPrompt">🤖 Prompt</button><button class="btn" id="sImport">📥 AI javobi</button>` : ''}</div></div>
  <div class="card" id="nsForm" hidden>
    <h3>✨ Yangi seriya</h3>
    <p class="muted small">Kanalda umumiy shablonda chiqadi: sarlavha · asosiy ibora (xitoycha, pinyin, tarjima) · matn · so'zlar · misollar · maslahat · viktorina · havola. Postlarni keyin «＋ Yangi post» bilan qo'shasiz.</p>
    <div class="kp-3">
      <label>Nomi (o'zbekcha)<input id="nsUz" placeholder="Maqollar"></label>
      <label>Xitoycha nomi<input id="nsZh" placeholder="谚语"></label>
      <label>Emoji<input id="nsEm" placeholder="📜" maxlength="4"></label>
    </div>
    <div class="row wrap mt">
      <label>Kalit (fayl nomi)<input id="nsKey" placeholder="maqol" pattern="[a-z][a-z0-9_]{1,30}"></label>
      <label class="check"><input type="checkbox" id="nsImg" checked> 🐶 Doggy rasmi avtomatik chizilsin (postdagi «scene» bo'yicha)</label>
    </div>
    <div class="row mt"><button class="btn primary" id="nsSave">Yaratish</button><button class="btn ghost" id="nsCancel">Bekor qilish</button></div>
  </div>
  <div class="grid-stats">${kinds.map(([k, t]) => `
    <div class="card stat"><div class="muted small">${t.emoji} ${t.uz}</div>
      <b class="big">${count(k, 'Published')} / ${count(k)}</b>
      <div class="muted small">chiqdi · ${count(k, 'Scheduled')} navbatda${count(k, 'Skipped') ? ` · ${count(k, 'Skipped')} o'tkazildi` : ''}</div></div>`).join('')}</div>
  <div class="card">
    <div class="filters">
      <div class="seg" id="skind">${kinds.map(([k, t]) => `<button type="button" data-k="${k}" class="${f.kind === k ? 'on' : ''}">${t.emoji} ${t.uz}</button>`).join('')}</div>
      <div class="seg" id="sshow">${[['upcoming', 'Navbatdagilar'], ['done', 'Chiqqanlar'], ['all', 'Hammasi']].map(([k, t]) => `<button type="button" data-s="${k}" class="${f.show === k ? 'on' : ''}">${t}</button>`).join('')}</div>
      <input type="search" id="sq" placeholder="Qidirish: hanzi, mavzu, tarjima..." value="${U.esc(f.q)}">
    </div>
    ${hasGh() ? `<div class="row wrap bulk-bar" id="sbulk">
      <label class="check"><input type="checkbox" id="sall"> Hammasini belgilash</label>
      <span class="muted small" id="scnt">0 ta tanlandi</span>
      <button class="btn small" data-sb="skip">⏸ Chiqmasin</button>
      <button class="btn small" data-sb="resume">▶ Rejaga qaytarish</button>
      <button class="btn small danger" data-sb="delete">🗑 O'chirish</button>
      <span class="spacer"></span>
      <button class="btn small ghost" id="spause">⏸ Seriyani to'xtatish</button>
      <button class="btn small ghost" id="sresume">▶ Seriyani davom ettirish</button>
    </div>` : ''}
    <ul class="list" id="slist"></ul>
  </div>`;
  const sel = new Set();
  const cnt = () => { const c = $('#scnt'); if (c) c.textContent = `${sel.size} ta tanlandi`; };
  const draw = () => {
    const q = f.q.trim().toLowerCase();
    let rows = all.filter((p) => p.type === f.kind);
    if (f.show === 'upcoming') rows = rows.filter((p) => p.status === 'Scheduled');
    if (f.show === 'done') rows = rows.filter((p) => p.status !== 'Scheduled').reverse();
    if (q) rows = rows.filter((p) => JSON.stringify(p).toLowerCase().includes(q));
    $('#slist').innerHTML = rows.length ? rows.slice(0, 200).map((p) => `
      <li class="li" data-sid="${U.esc(p.id)}">
        ${hasGh() && p.status !== 'Published' ? `<input type="checkbox" class="scb" data-cb="${U.esc(p.id)}" ${sel.has(p.id) ? 'checked' : ''}>` : hasGh() ? '<span class="scb"></span>' : ''}
        <span class="li-time">${U.fmtDT(p.scheduled_at)}</span>
        <span class="li-hanzi">${U.esc(p.type === 'dialog' ? `《${p.lesson_title}》` : seriesLabel(p))}${p.type === 'dialog' ? ` <span class="lvl lvl${p.hsk_level}">HSK ${p.hsk_level}</span>` : ''}</span>
        <span class="li-meta">${U.esc(p.type === 'dialog' ? `${p.lesson}-dars · ${p.text_number}/${p.text_count}-matn · ${(p.lines || []).length} gap` : (p.intro || ''))}</span>
        ${statusBadge(p.status)}</li>`).join('') : '<div class="empty">Bu yerda post yo\'q.</div>';
    $$('[data-sid]', el).forEach((li) => li.addEventListener('click', (e) => { if (e.target.closest('[data-cb]')) return; go(`#series/${encodeURIComponent(li.dataset.sid)}`); }));
    $$('[data-cb]', el).forEach((cb) => cb.addEventListener('change', () => { cb.checked ? sel.add(cb.dataset.cb) : sel.delete(cb.dataset.cb); cnt(); }));
    draw.rows = rows;
  };
  const runBulk = async (action, ids, label) => {
    if (!ids.length) return toast('Avval postlarni belgilang', 'warn');
    if (!(await confirmBox(`${ids.length} ta post: ${label}? (Chiqqanlarga tegilmaydi)`, label, action === 'delete'))) return;
    try { const n = await bulkSeries(ids, action); toast(`✅ ${n} ta post o'zgardi`); renderSeries(el); }
    catch (e) { toast(e.message, 'bad'); }
  };
  $$('[data-sb]', el).forEach((b) => b.addEventListener('click', () => runBulk(b.dataset.sb, [...sel], b.textContent.trim())));
  const sall = $('#sall');
  if (sall) sall.addEventListener('change', () => { sel.clear(); if (sall.checked) (draw.rows || []).filter((p) => p.status !== 'Published').slice(0, 200).forEach((p) => sel.add(p.id)); draw(); cnt(); });
  const kindIds = (st) => all.filter((p) => p.type === f.kind && p.status === st && Date.parse(p.scheduled_at) > Date.now()).map((p) => p.id);
  const sp = $('#spause'); if (sp) sp.addEventListener('click', () => runBulk('skip', kindIds('Scheduled'), "⏸ Seriya to'xtatilsin"));
  const sr = $('#sresume'); if (sr) sr.addEventListener('click', () => runBulk('resume', kindIds('Skipped'), '▶ Seriya davom ettirilsin'));
  $$('[data-k]', el).forEach((b) => b.addEventListener('click', () => { f.kind = b.dataset.k; renderSeries(el); }));
  $$('[data-s]', el).forEach((b) => b.addEventListener('click', () => { f.show = b.dataset.s; renderSeries(el); }));
  $('#sq').addEventListener('input', (e) => { f.q = e.target.value; draw(); });
  const nsf = $('#nsForm');
  const ns = $('#newSeries'); if (ns) ns.addEventListener('click', () => { nsf.hidden = !nsf.hidden; });
  if (nsf) {
    $('#nsUz').addEventListener('input', (e) => { const k = $('#nsKey'); if (!k.dataset.touched) k.value = U.slug ? U.slug(e.target.value) : e.target.value.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 30); });
    $('#nsKey').addEventListener('input', (e) => { e.target.dataset.touched = '1'; });
    $('#nsCancel').addEventListener('click', () => { nsf.hidden = true; });
    $('#nsSave').addEventListener('click', async (e) => {
      e.target.disabled = true;
      try {
        const key = $('#nsKey').value.trim();
        await newSeries({ key, uz: $('#nsUz').value, zh: $('#nsZh').value, emoji: $('#nsEm').value.trim(), images: $('#nsImg').checked }, { toast, go });
        f.kind = key; renderSeries(el);
      } catch (err) { toast(err.message, 'bad'); e.target.disabled = false; }
    });
  }
  const ds = $('#delSeries');
  if (ds) ds.addEventListener('click', async () => {
    const t = SERIES_TYPES[f.kind];
    if (!(await confirmBox(`«${t.uz}» seriyasi o'chirilsinmi? Navbatdagi postlari chiqmaydi (chiqqanlari kanalda qoladi). Amallar tarixidan qaytarish mumkin.`, "O'chirish", true))) return;
    try { await deleteSeries(f.kind); toast('🗑 Seriya o\'chirildi'); f.kind = 'dialog'; renderSeries(el); } catch (err) { toast(err.message, 'bad'); }
  });
  $('#newSPost')?.addEventListener('click', () => addSeriesPost('form', f.kind, () => renderSeries(el)));
  $('#sPrompt')?.addEventListener('click', () => addSeriesPost('prompt', f.kind, () => renderSeries(el)));
  $('#sImport')?.addEventListener('click', () => addSeriesPost('import', f.kind, () => renderSeries(el)));
  draw();
}

/** Seriyaga post qo'shish: form — qo'lda, prompt — AI uchun prompt, import — AI javobini joylash */
function addSeriesPost(how, type, onDone) {
  if (how === 'prompt') return promptDialog(type, toast, onDone);
  if (how === 'import') return importDialog(type, toast, onDone);
  return openSeriesForm(type, { toast, onDone });
}

function renderSeriesItem(el, p) {
  if (!p) {
    el.innerHTML = '<div class="card empty">Post topilmadi. <a href="#series">Seriyalarga</a> qayting.</div>';
    return;
  }
  const t = SERIES_TYPES[p.type] || { emoji: '•', uz: p.type };
  const text = formatPost(p);
  const len = tgLength(text);
  const img = p.image ? imageUrl(p.image) : '';
  const anim = /^assets\/anim\/[\w-]+\.(mp4|gif)$/.test(p.anim || '') ? p.anim : '';
  const quiz = p.quiz && Array.isArray(p.quiz.options) ? p.quiz : null;
  el.innerHTML = `
  <div class="page-head"><div><h1>${t.emoji} ${U.esc(t.uz)}</h1>
    <p class="sub">${U.esc(seriesLabel(p))} · ${U.fmtDT(p.scheduled_at)} · ${statusBadge(p.status)}</p></div>
    <div class="row"><a class="btn ghost" href="#series">← Seriyalar</a></div></div>
  <div class="editor">
    <div class="se-col"><div class="card">
      <h3>Nima chiqadi</h3>
      <ul class="muted small">
        ${anim ? `<li>🎞 Rasm o'rniga jonli animatsiya chiqadi · <a href="${U.esc(anim)}" target="_blank" rel="noopener">ko'rish</a></li>` : ''}
        <li>${img ? (len <= CAPTION_LIMIT ? 'Rasm + matn bitta xabarda' : 'Rasm, keyin matn alohida xabarda (matn uzun)') : 'Matnli xabar'} · ${len} belgi</li>
        <li>${p.type === 'dialog' ? "🔊 Ovozli dialog — har bir rol o'z ovozida" : '🔊 Misollar ovozi'}</li>
        ${quiz ? '<li>🧠 Post ostida viktorina (Telegram quiz)</li>' : ''}
        <li>🔘 Tugmalar: ${postButtons(p).map((b) => U.esc(b.text)).join(' · ') || "yo'q"} · <a href="#tugma">o'zgartirish</a></li>
        ${p.published_at ? `<li>✅ Chiqdi: ${U.fmtDT(p.published_at)}</li>` : ''}
      </ul>
      ${quiz ? `<h3 class="mt">🧠 Viktorina</h3>
        <p><b>${U.esc(quiz.q)}</b></p>
        <ol>${quiz.options.map((o, i) => `<li>${U.esc(o)}${i === quiz.answer ? ' ✅' : ''}</li>`).join('')}</ol>
        <p class="muted small">${U.esc(quiz.why || '')}</p>` : ''}
      ${p.type === 'tarix' ? (() => { const [em, nm] = TARIX_STATUS[p.trust] || TARIX_STATUS.taxmin; return `
      <h3 class="mt">🔒 Faqat admin uchun</h3>
      <p><b>${em} ${U.esc(nm)}</b>${p.trust_note ? ` — ${U.esc(p.trust_note)}` : ''}</p>
      ${p.note_admin ? `<p class="muted small">📝 ${U.esc(p.note_admin)}</p>` : ''}
      <ol class="small">${(p.sources || []).map((u) => `<li><a href="${U.esc(u)}" target="_blank" rel="noopener">${U.esc(u.replace(/^https?:\/\//, '').slice(0, 70))}</a></li>`).join('')}</ol>
      <p class="muted small">Manbalar kanalga chiqmaydi.</p>`; })() : ''}
      <p class="muted small mt">Fayl: <code>data/series/${U.esc(p._series)}.json</code> · <code>${U.esc(p.id)}</code></p>
    </div>
    <div class="card se-card mt" id="seEdit"></div></div>
    <aside class="preview-col">
      <div class="card preview-card">
        <div class="tg-head"><span class="tg-avatar">中</span><div><b>Kanal</b><small>Telegram preview</small></div></div>
        ${img ? `<img class="tg-image" alt="" src="${U.esc(img)}?t=${Date.now()}" onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'muted small',textContent:'🖼 Rasm hali tayyor emas'}))">` : ''}<div class="tg-bubble">${renderTgPreview(text)}</div>${buttonsHtml(p)}
      </div>
    </aside>
  </div>`;
  renderSeriesEditor($('#seEdit', el), p, { toast, confirmBox, go, hasGh,
    openForm: canAdd(p.type) ? (x) => openSeriesForm(x.type, { toast, post: x, onDone: () => renderSeries(el, p.id) }) : null });
}

/* ---------- 🤖 Bot va ob-havo ---------- */

async function loadBotData() {
  if (hasGh()) {
    const [st, up] = await Promise.all([ghRead('data/bot_state.json', {}), ghRead('data/upcoming.json', {})]);
    return { st: st.data || {}, up: up.data || {}, live: true };
  }
  const get = async (p) => { try { const r = await fetch(`${p}?t=${Date.now()}`, { cache: 'no-store' }); return r.ok ? r.json() : {}; } catch { return {}; } };
  const [st, up] = await Promise.all([get('data/bot_state.json'), get('data/upcoming.json')]);
  return { st, up, live: false };
}

async function renderBot(el) {
  el.innerHTML = `<div class="page-head"><div><h1>Bot va ob-havo <span class="zh">机器人</span></h1>
    <p class="sub">Telegram botdagi /ertaga, /obhavo_pauza tugmalari bilan bir xil sozlamalar (<code>data/bot_state.json</code>)</p></div></div>
    <div class="card empty">Yuklanmoqda…</div>`;
  let d;
  try { d = await loadBotData(); } catch (e) { el.querySelector('.card').textContent = e.message; return; }
  const { st, up, live } = d;
  const cancelled = st.cancelled || {};
  const days = Object.keys(up.days || {}).sort();
  const ro = !live;
  const dis = ro ? 'disabled' : '';
  const dayName = (k) => (k === U.todayKey() ? 'Bugun' : k === U.addDays(U.todayKey(), 1) ? 'Ertaga' : k);
  el.innerHTML = `
  <div class="page-head"><div><h1>Bot va ob-havo <span class="zh">机器人</span></h1>
    <p class="sub">Botdagi /ertaga, /obhavo_pauza bilan bir xil sozlamalar · <code>data/bot_state.json</code></p></div>
    <div class="row"><button class="btn ghost" id="botReload">↻ Yangilash</button></div></div>
  ${ro ? `<div class="msg warn">Faqat ko'rish rejimi. O'zgartirish uchun <a href="#settings">Sozlamalar</a>da GitHub token kiriting.</div>` : ''}
  <div class="grid-2">
    <div class="card">
      <h3>🌤 Ob-havo posti</h3>
      <p>Holat: <b>${st.weather_paused ? "⏸ to'xtatilgan" : '▶️ yoqilgan — har kuni 07:28'}</b></p>
      <div class="row wrap">
        <button class="btn ${st.weather_paused ? 'primary' : 'danger ghost'}" id="wToggle" ${dis}>${st.weather_paused ? '▶️ Yoqish' : "⏸ To'xtatish"}</button>
        <button class="btn" data-wf="weather.yml" data-in='{"mode":"admin"}' ${dis}>🧪 Hozir sinov (faqat menga)</button>
      </div>
      <h3 class="mt">⚙️ Amallar</h3>
      <div class="row wrap">
        <button class="btn" data-wf="komiks.yml" ${dis}>🖼 Doggy rasmlarini yasash</button>
        <button class="btn" data-wf="upcoming.yml" ${dis}>📅 Ro'yxatni yangilash</button>
        <button class="btn" data-wf="series-check.yml" data-in='{"force":"true"}' ${dis}>⏳ Zaxira hisoboti</button>
        <button class="btn" data-wf="bot-worker.yml" ${dis}>🤖 Botni qayta joylash</button>
      </div>
      <p class="muted small">Tugmalar uchun token'da <b>Actions: Read and write</b> bo'lishi kerak. <a href="${U.esc(actionsUrl())}" target="_blank" rel="noopener">Actions ↗</a></p>
      <h3 class="mt">📊 Haftalik so'rovnoma</h3>
      <p class="muted small">Har yakshanba 18:28 da kanalga chiqadi; o'tgan haftaniki yopilib, natija shu yerda va botda. Sozlash: <code>data/config.json → weekly_poll</code></p>
      ${(() => { const P = Object.values(st.polls || {}).sort((a, b) => String(b.week).localeCompare(String(a.week))).slice(0, 6);
        return P.length ? P.map((x) => { const mx = Math.max(1, ...x.results.map((r) => r.v)); return `<details ${x === P[0] ? 'open' : ''}><summary><b>${U.esc(x.week)}</b> · ${x.total} kishi ovoz berdi</summary>
          ${x.results.slice().sort((a, b) => b.v - a.v).map((r) => `<div class="poll-row"><span>${U.esc(r.t)}</span><span class="poll-bar"><i style="width:${Math.round(100 * r.v / mx)}%"></i></span><b>${r.v}</b></div>`).join('')}</details>`; }).join('')
          : `<p class="muted small">${st.poll ? `Joriy so'rovnoma: ${U.esc(st.poll.week)} — natija keyingi yakshanba` : 'Hali natija yo\'q — birinchi so\'rovnoma yakshanba kuni chiqadi.'}</p>`; })()}
      <h3 class="mt">🎁 Do'stni taklif qil</h3>
      <p class="muted small">Obunachi botga <b>/taklif</b> yozsa — shaxsiy havola. 3 · 10 · 25 taklifda Doggy sovg'asi (<code>assets/gifts/</code>), har oyning 1-kuni g'oliblar kanalda. Ismlar faqat shifrlangan faylda; to'liq reyting — botda <b>/taklif_top</b>.</p>
      ${Object.keys(st.ref_stats || {}).length ? `<ul class="list">${Object.entries(st.ref_stats).sort().reverse().slice(0, 6).map(([m, r]) => `<li class="li"><span class="li-time">${U.esc(m)}</span><span class="li-meta">${r.people} kishi · ${r.invited} ta yangi obunachi</span></li>`).join('')}</ul>` : '<p class="muted small">Oylik natijalar 1-sanada shu yerda chiqadi.</p>'}
      <h3 class="mt">📚 Seriyalar zaxirasi</h3>
      <p class="muted small">🤖 — AI uchun tayyor prompt (nusxalab ChatGPT/Gemini'ga bering) · 📥 — AI javobini qo'yib, seriyaga qo'shish (ID va sanalar o'zi qo'yiladi)</p>
      <ul class="list st-res">${(up.reserve || []).map((r) => { const ty = r.type || typeByName(r.name); return `<li class="li"><span class="li-hanzi">${U.esc(r.name)}</span>
        <span class="li-meta">${r.left} ta · ${U.esc(r.last)} gacha</span>${r.days < 7 ? '<span class="badge st-Failed">7 kundan kam</span>' : r.days < 21 ? '<span class="badge st-Draft">3 haftadan kam</span>' : ''}${ty ? `<span class="st-btns"><button class="btn small ghost" data-sp="${U.esc(ty)}" title="AI uchun prompt">🤖 Prompt</button><button class="btn small" data-si="${U.esc(ty)}" title="AI javobini joylashtirish" ${dis}>📥 Joylash</button></span>` : ''}</li>`; }).join('') || '<div class="empty">—</div>'}</ul>
    </div>
    <div class="card">
      <h3>❌ Postlarni bekor qilish</h3>
      <p class="muted small">Bekor qilingan post chiqmaydi. ${up.generated_at ? `Ro'yxat: ${U.esc(String(up.generated_at).slice(0, 16).replace('T', ' '))}` : ''}</p>
      ${days.map((k) => `<h4 class="mt">${dayName(k)} · ${U.esc(k)}</h4>
        <ul class="list">${(k === days[0] ? '<li class="li"><span class="li-time">07:28</span><span class="li-hanzi">🌤 Ob-havo</span></li>' : '')}${up.days[k].map((it) => {
          const off = Boolean(cancelled[it.id]);
          return `<li class="li${off ? ' off' : ''}"><span class="li-time">${U.esc(it.time)}</span>
            <span class="li-hanzi">${off ? `<s>${U.esc(it.label)}</s>` : U.esc(it.label)}</span>
            <button class="btn small ${off ? '' : 'danger ghost'}" data-cid="${U.esc(it.id)}" data-off="${off ? 1 : 0}" ${dis}>${off ? '↩️ Qaytarish' : '❌'}</button></li>`;
        }).join('')}</ul>`).join('') || '<div class="empty">Ro\'yxat hali tayyorlanmagan.</div>'}
    </div>
  </div>`;
  $('#botReload').addEventListener('click', () => renderBot(el));
  $$('[data-sp]', el).forEach((b) => b.addEventListener('click', () => promptDialog(b.dataset.sp, toast, () => renderBot(el))));
  $$('[data-si]', el).forEach((b) => b.addEventListener('click', () => importDialog(b.dataset.si, toast, () => renderBot(el))));
  $('#wToggle')?.addEventListener('click', async (e) => {
    e.currentTarget.disabled = true;
    try {
      const pause = !st.weather_paused;
      await ghUpdate('data/bot_state.json', (s) => { s.weather_paused = pause; return true; }, pause ? "Sayt: ob-havo to'xtatildi [skip ci]" : 'Sayt: ob-havo yoqildi [skip ci]');
      toast(pause ? "⏸ Ob-havo to'xtatildi" : '▶️ Ob-havo yoqildi');
    } catch (err) { toast(err.message, 'bad'); }
    renderBot(el);
  });
  $$('[data-cid]', el).forEach((b) => b.addEventListener('click', async () => {
    b.disabled = true;
    const id = b.dataset.cid; const undo = b.dataset.off === '1';
    try {
      await ghUpdate('data/bot_state.json', (s) => {
        s.cancelled = s.cancelled || {};
        if (undo) delete s.cancelled[id]; else s.cancelled[id] = new Date().toISOString();
        return true;
      }, `Sayt: ${id} ${undo ? 'qaytarildi' : 'bekor qilindi'} [skip ci]`);
      toast(undo ? `↩️ Qaytarildi: ${id}` : `❌ Bekor qilindi: ${id}`);
    } catch (err) { toast(err.message, 'bad'); }
    renderBot(el);
  }));
  $$('[data-wf]', el).forEach((b) => b.addEventListener('click', async () => {
    b.disabled = true;
    try {
      await ghDispatch(b.dataset.wf, b.dataset.in ? JSON.parse(b.dataset.in) : {});
      toast('🚀 Ishga tushdi — natija 1–3 daqiqada');
    } catch (err) { toast(err.message, 'bad'); }
    b.disabled = false;
  }));
}

/* ---------- Import va prompt ---------- */

let promptTemplate = null;
async function getPromptTemplate() {
  if (promptTemplate) return promptTemplate;
  try {
    const r = await fetch('prompts/content_prompt.md', { cache: 'no-cache' });
    if (r.ok) promptTemplate = await r.text();
  } catch { /* oflayn */ }
  return promptTemplate || 'prompts/content_prompt.md yuklanmadi. Sahifani internetga ulangan holda qayta oching.';
}

function renderImport(el) {
  const tomorrow = U.addDays(U.todayKey(), 1);
  el.innerHTML = `
  <div class="page-head"><div><h1>Import va Claude prompt <span class="zh">导入</span></h1>
    <p class="sub">Postlarni Claude chatida tayyorlang → JSON'ni shu yerga qo'ying → tekshiring → import qiling.</p></div></div>
  <div class="grid-2 wide-left">
    <div class="card">
      <h3>1. Claude uchun prompt</h3>
      <div class="grid-form">
        <label>Boshlanish sanasi<input type="date" id="pStart" value="${tomorrow}"></label>
        <label>Necha kun<input type="number" id="pDays" value="7" min="1" max="31"></label>
        <label>Kuniga<select id="pPer">${state.settings.slots.map((_, i) => `<option value="${i + 1}" ${state.settings.perDay === i + 1 ? 'selected' : ''}>${i + 1} ta</option>`).join('')}</select></label>
      </div>
      <div class="type-checks">${Object.entries(TYPES).map(([k, t]) => `<label class="check"><input type="checkbox" value="${k}" checked> ${t.emoji} ${t.uz}</label>`).join('')}</div>
      <label>Qo'shimcha talab (ixtiyoriy)<input id="pExtra" placeholder="Masalan: HSK 2–3 darajasi, mavzu — oila"></label>
      <div class="row"><button class="btn primary" id="genPrompt">Promptni yaratish</button><button class="btn" id="copyPrompt">📋 Nusxa olish</button></div>
      <textarea id="promptOut" rows="10" class="mono" readonly placeholder="Bu yerda tayyor prompt chiqadi"></textarea>
    </div>
    <div class="card">
      <h3>2. JSON import</h3>
      <textarea id="importText" rows="10" class="mono" placeholder='Claude javobini shu yerga qo&apos;ying (\`\`\`json bloki bilan ham bo&apos;ladi)'></textarea>
      <div class="row">
        <label class="btn ghost file-btn">📂 Fayl tanlash<input type="file" id="importFile" accept=".json,application/json,text/plain" hidden></label>
        <button class="btn" id="checkImport">🔍 Tekshirish</button>
        <button class="btn primary" id="doImport">⬇️ Import qilish</button>
      </div>
      <label class="check"><input type="checkbox" id="skipDup" checked> Takroriy hanzili postlarni o'tkazib yuborish</label>
      <label class="check"><input type="checkbox" id="replaceId"> Bir xil ID bo'lsa, eskisini almashtirish (nashr qilinganlar bundan mustasno)</label>
      <label class="check"><input type="checkbox" id="asDraft" checked> Hammasini Qoralama sifatida import qilish</label>
      <div id="report"></div>
    </div>
  </div>`;

  const out = $('#promptOut');
  $('#genPrompt').addEventListener('click', async () => {
    const tpl = await getPromptTemplate();
    const start = $('#pStart').value || tomorrow;
    const days = Math.max(1, Math.min(31, Number($('#pDays').value) || 7));
    const per = Math.min(Math.max(Number($('#pPer').value) || 1, 1), state.settings.slots.length);
    const types = $$('.type-checks input:checked', el).map((c) => c.value);
    if (!types.length) { toast('Kamida bitta tur tanlang', 'warn'); return; }
    const slots = state.settings.slots.slice(0, per);
    const used = [...new Set([
      ...state.posts.map((p) => p.hanzi),
      ...(state.server.published.items || []).map((i) => i.hanzi),
    ].filter(Boolean))];
    const map = {
      START: start,
      END: U.addDays(start, days - 1),
      DAYS: days,
      PER_DAY: per,
      COUNT: days * per,
      SLOTS: slots.join(' va '),
      AM: slots.slice(0, Math.ceil(slots.length / 2)).join(', '),
      PM: slots.slice(Math.ceil(slots.length / 2)).join(', ') || slots[0],
      TYPES: types.map((k) => `${k} (${TYPES[k].uz})`).join(', '),
      TYPE_KEYS: Object.keys(TYPES).join(' | '),
      USED_HANZI: used.length ? used.join('、') : "(hali yo'q)",
      EXTRA: $('#pExtra').value.trim() || "Yo'q",
    };
    out.value = tpl.replace(/\{\{(\w+)\}\}/g, (m, k) => (k in map ? String(map[k]) : m));
    toast('Prompt tayyor — nusxa olib Claude chatiga yuboring');
  });
  $('#copyPrompt').addEventListener('click', async () => {
    if (!out.value) { toast('Avval promptni yarating', 'warn'); return; }
    toast(await U.copyText(out.value) ? 'Nusxa olindi' : "Nusxa olib bo'lmadi", 'ok');
  });

  $('#importFile').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    $('#importText').value = await f.text();
    toast(`${f.name} o'qildi`);
  });

  const analyze = () => {
    let rawList;
    try {
      rawList = parseImport($('#importText').value);
    } catch (err) {
      $('#report').innerHTML = `<div class="msg err">❌ ${U.esc(err.message)}</div>`;
      return null;
    }
    const asDraft = $('#asDraft').checked;
    const replace = $('#replaceId').checked;
    const skipDup = $('#skipDup').checked;
    const seenKeys = new Set();
    const pubIds = new Set((state.server.published.items || []).map((i) => i.id));
    const rows = rawList.map((raw) => {
      const p = normalizePost(raw);
      if (asDraft) p.status = 'Draft';
      if (p.status === 'Published' && !pubIds.has(p.id)) p.status = 'Draft';
      const v = validatePost(p);
      const dups = findDuplicates(p, state.posts.filter((q) => !(replace && q.id === p.id)), state.server.published.items);
      const key = normalizeHanzi(p.hanzi);
      const dupInBatch = key && seenKeys.has(key);
      if (key) seenKeys.add(key);
      const existing = getPost(p.id);
      let action = 'add';
      if (v.errors.length) action = 'error';
      else if (existing && existing.status === 'Published') action = 'skip-published';
      else if (existing && !replace) { p.id = U.uid('post'); action = 'add-newid'; }
      else if (existing && replace) action = 'replace';
      if (action !== 'error' && action !== 'skip-published' && skipDup && (dups.length || dupInBatch)) action = 'skip-dup';
      return { p, v, dups, dupInBatch, action };
    });
    const label = {
      add: "✅ qo'shiladi", 'add-newid': "✅ qo'shiladi (ID band — yangi ID)", replace: '♻️ almashtiriladi',
      error: '❌ xato', 'skip-dup': "⏭ takror — o'tkaziladi", 'skip-published': "⏭ nashr qilingan — o'tkaziladi",
    };
    const ok = rows.filter((r) => ['add', 'add-newid', 'replace'].includes(r.action)).length;
    $('#report').innerHTML = `<div class="report-sum">Jami: ${rows.length} · import qilinadi: <b>${ok}</b> · o'tkaziladi: ${rows.length - ok}</div>
      <div class="table-wrap"><table class="table small"><thead><tr><th>Hanzi</th><th>Tur</th><th>Vaqt</th><th>Natija</th><th>Izoh</th></tr></thead><tbody>
      ${rows.map((r) => `<tr><td class="hanzi-cell">${U.esc(r.p.hanzi || '—')}</td><td>${typeBadge(r.p.type)}</td><td class="nowrap">${U.fmtDT(r.p.scheduled_at)}</td>
        <td class="nowrap">${label[r.action]}</td>
        <td>${[...r.v.errors.map((x) => `<div class="err">${U.esc(x)}</div>`), ...r.v.warnings.map((x) => `<div class="warn-text">${U.esc(x)}</div>`),
    ...r.dups.map((d) => `<div class="warn-text">🔁 takror: ${U.esc(d.hanzi)} (${d.source === 'published' ? 'nashr qilingan' : STATUS_UZ[d.status]})</div>`),
    r.dupInBatch ? '<div class="warn-text">🔁 shu import ichida takror</div>' : ''].join('')}</td></tr>`).join('')}
      </tbody></table></div>`;
    return rows;
  };

  $('#checkImport').addEventListener('click', analyze);
  $('#doImport').addEventListener('click', () => {
    const rows = analyze();
    if (!rows) return;
    let n = 0;
    for (const r of rows) {
      if (!['add', 'add-newid', 'replace'].includes(r.action)) continue;
      upsertPost(r.p);
      n++;
    }
    applyPublished();
    persist();
    updateChrome();
    toast(n ? `${n} ta post import qilindi` : 'Import qilinadigan post yo\'q', n ? 'ok' : 'warn');
  });
}

/* ---------- Eksport ---------- */

function renderExport(el) {
  const s = state.settings;
  const dirty = isDirty();
  const d = diffSummary();
  const base = s.owner && s.repo ? `https://github.com/${encodeURIComponent(s.owner)}/${encodeURIComponent(s.repo)}` : '';
  el.innerHTML = `
  <div class="page-head"><div><h1>Eksport va repo'ga yuklash <span class="zh">导出</span></h1>
    <p class="sub">Dashboard repo'ga o'zi yozmaydi — xavfsizlik uchun token saqlanmaydi.</p></div></div>
  <div class="grid-2">
    <div class="card">
      <h3>Holat</h3>
      ${dirty ? `<div class="msg warn">📝 Repo'dagi versiyadan farq bor: +${d.added} yangi, ${d.changed} o'zgargan, −${d.removed} o'chirilgan.</div>`
    : '<div class="msg ok">✅ Brauzerdagi ma\'lumot repo\'dagi posts.json bilan bir xil.</div>'}
      ${hasGh() ? `<div class="row wrap"><button class="btn primary" id="ghPush" ${dirty ? '' : 'disabled'}>☁️ Repo'ga saqlash</button>
        <span class="muted small">posts.json to'g'ridan-to'g'ri commit qilinadi</span></div>` : ''}
      <div class="row wrap">
        <button class="btn ${hasGh() ? '' : 'primary'}" id="dl">⬇️ posts.json yuklab olish</button>
        <button class="btn" id="cp">📋 JSON nusxa olish</button>
      </div>
      <h3 class="mt">Repo'ga joylash</h3>
      <ol class="steps">
        <li><b>posts.json</b> ni yuklab oling (yoki nusxa oling).</li>
        <li>${base ? `<a href="${base}/upload/${encodeURIComponent(s.branch)}/data" target="_blank" rel="noopener">GitHub → data papkasiga yuklash</a>` : 'GitHub → repo → <code>data</code> papkasi → Add file → Upload files'} sahifasida faylni tashlang va <b>Commit changes</b> bosing.</li>
        <li>Yoki ${base ? `<a href="${base}/edit/${encodeURIComponent(s.branch)}/data/posts.json" target="_blank" rel="noopener">posts.json'ni GitHub'da tahrirlash</a>` : 'GitHub\'da data/posts.json ni oching → ✎'} sahifasida hammasini o'chirib, nusxani qo'ying va commit qiling.</li>
        <li>1–2 daqiqada sayt yangilanadi, Actions esa postlarni o'z vaqtida yuboradi.</li>
      </ol>
      ${base ? '' : '<div class="msg warn">Sozlamalarda GitHub foydalanuvchi va repo nomini kiriting — shunda havolalar to\'g\'ridan-to\'g\'ri ochiladi.</div>'}
      <p class="muted small">Eslatma: GitHub Actions yuborgan postlarni posts.json'da "Nashr qilingan" deb belgilaydi. Eskirgan fayl yuklansa ham, published.json tufayli post qayta yuborilmaydi.</p>
    </div>
    <div class="card">
      <h3>Sinxronlash</h3>
      <p class="muted">Boshqa qurilmada tahrir qilgan bo'lsangiz yoki Actions holatlarni yangilagan bo'lsa:</p>
      <div class="row wrap">
        <button class="btn" id="refresh">🔄 Serverdan yangilash</button>
        <button class="btn danger ghost" id="reset">↩️ Repo'dagi versiyani qayta yuklash</button>
      </div>
      <h3 class="mt">Zaxira</h3>
      <p class="muted">Barcha postlar va sozlamalar bitta faylda.</p>
      <div class="row wrap">
        <button class="btn" id="backup">💾 Zaxira yuklab olish</button>
        <label class="btn ghost file-btn">📂 Zaxirani tiklash<input type="file" id="restore" accept=".json" hidden></label>
      </div>
    </div>
  </div>`;

  const json = () => JSON.stringify(exportPayload(), null, 2) + '\n';
  $('#ghPush')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    if (!await confirmBox("posts.json repo'ga saqlansinmi? (Actions shu orada belgilagan holatlar published.json'da saqlanib qoladi)", 'Saqlash')) return;
    btn.disabled = true; btn.textContent = '⏳ Saqlanmoqda…';
    try {
      const payload = exportPayload();
      await ghWrite('data/posts.json', JSON.stringify(payload, null, 2) + '\n', `Sayt: posts.json yangilandi (${payload.posts.length} ta post)`);
      markSaved(payload);
      toast("✅ Repo'ga saqlandi — 1–2 daqiqada sayt ham yangilanadi");
      route();
    } catch (err) {
      toast(err.message, 'bad'); btn.disabled = false; btn.textContent = "☁️ Repo'ga saqlash";
    }
  });
  $('#dl').addEventListener('click', () => { U.download('posts.json', json()); toast('posts.json yuklab olindi'); });
  $('#cp').addEventListener('click', async () => toast(await U.copyText(json()) ? 'Nusxa olindi' : "Nusxa olib bo'lmadi"));
  $('#refresh').addEventListener('click', refreshServer);
  $('#reset').addEventListener('click', async () => {
    if (!await confirmBox("Brauzerdagi saqlanmagan o'zgarishlar o'chadi va repo'dagi posts.json yuklanadi. Davom etilsinmi?", 'Qayta yuklash', true)) return;
    await loadServer();
    resetToServer();
    toast("Repo'dagi versiya yuklandi");
    route();
  });
  $('#backup').addEventListener('click', () => U.download(`ccm-zaxira-${U.todayKey()}.json`, JSON.stringify(backupPayload(), null, 2)));
  $('#restore').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      if (!await confirmBox(`Zaxiradan ${data.posts?.length ?? 0} ta post tiklansinmi? Hozirgi brauzerdagi nusxa almashtiriladi.`, 'Tiklash', true)) return;
      restoreBackup(data);
      applyTheme();
      toast('Zaxira tiklandi');
      route();
    } catch (err) {
      toast(err.message, 'bad');
    }
  });
}

/* ---------- Sozlamalar ---------- */

/** GitHub'ning yangi token sahifasi: nomi, egasi va ruxsatlari oldindan to'ldirilgan */
const tokenUrl = () => `https://github.com/settings/personal-access-tokens/new?name=doggy-dashboard&target_name=${encodeURIComponent(state.settings.owner || '')}&contents=write&actions=write&expires_in=365`;

function renderSettings(el) {
  const s = state.settings;
  el.innerHTML = `
  <div class="page-head"><div><h1>Sozlamalar <span class="zh">设置</span></h1></div></div>
  <div class="grid-2">
    <form class="card form" id="sform">
      <h3>Jadval</h3>
      <div class="grid-form">
        <label class="span-2">Post vaqtlari (kuniga ${s.slots.length} ta)<input value="${U.esc(s.slots.join(', '))}" disabled></label>
        <label>Mavzu<select name="theme"><option value="auto" ${s.theme === 'auto' ? 'selected' : ''}>Tizimga mos</option><option value="light" ${s.theme === 'light' ? 'selected' : ''}>Yorug'</option><option value="dark" ${s.theme === 'dark' ? 'selected' : ''}>Qorong'i</option></select></label>
      </div>
      <p class="muted small">Vaqtlar <code>data/config.json</code> dagi <code>slots</code> ro'yxatidan olinadi. O'zgartirsangiz, <code>.github/workflows/publish.yml</code> dagi cron qatorlarini ham yangilang (Toshkent vaqti − 5 soat = UTC).</p>
      <h3 class="mt">GitHub</h3>
      <div class="grid-form">
        <label>Foydalanuvchi<input name="owner" value="${U.esc(s.owner)}" placeholder="username"></label>
        <label>Repository<input name="repo" value="${U.esc(s.repo)}" placeholder="chinese-content-manager"></label>
        <label>Branch<input name="branch" value="${U.esc(s.branch)}"></label>
      </div>
      <p class="muted small">Repo nomi havolalar va to'g'ridan-to'g'ri saqlash uchun kerak.</p>
      <div class="row"><button class="btn primary" type="submit">Saqlash</button></div>
    </form>
    <div class="card">
      <h3>☁️ GitHub orqali saqlash</h3>
      <p class="muted small" id="ghState">${hasGh() ? '⏳ Token bor — yozish ruxsati tekshirilmoqda…' : "Token kiritilmagan — o'zgarishlarni JSON yuklab olib, GitHub'ga qo'lda joylash kerak."}</p>
      <div class="row wrap">
        <input type="password" id="ghTok" placeholder="github_pat_…" autocomplete="off" style="flex:1;min-width:220px">
        <button class="btn" id="ghSave">Saqlash va tekshirish</button>
        ${hasGh() ? '<button class="btn danger ghost" id="ghClear">O\'chirish</button>' : ''}
      </div>
      <p class="muted small">Fine-grained token: faqat shu repo · <b>Contents: Read and write</b> · tugmalar uchun <b>Actions: Read and write</b>.
        <a href="${U.esc(tokenUrl())}" target="_blank" rel="noopener">Token ochish ↗</a> — GitHub'da <b>${U.esc(state.settings.owner || '')}</b> hisobi ochiq bo'lsin va <b>${U.esc(state.settings.repo || '')}</b> repo'si tanlansin.</p>
      <h3 class="mt">🚀 Darhol jo'natish (Telegram)</h3>
      <p class="muted small" id="tgState">${hasTg() ? `✅ Ulangan: <b>${U.esc(getTg().chatId)}</b>. Token faqat shu brauzerda saqlangan.` : "Ulanmagan. Editor'dagi «Darhol jo'natish» tugmasi uchun bot token va kanalni kiriting (faqat shu brauzerda saqlanadi)."}</p>
      <div class="row"><button class="btn" id="tgSetup">🔑 ${hasTg() ? "O'zgartirish" : 'Ulash'}</button>${hasTg() ? '<button class="btn danger ghost" id="tgClear">Tokenni o\'chirish</button>' : ''}</div>
      <h3 class="mt">Brauzer ma'lumotlari</h3>
      <p class="muted">Postlar shu brauzerning xotirasida (localStorage) saqlanadi va repo'ga eksport qilinmaguncha boshqa qurilmada ko'rinmaydi.</p>
      <button class="btn danger ghost" id="wipe">🧹 Brauzerdagi ma'lumotlarni tozalash</button>
      <h3 class="mt">Ilova haqida</h3>
      <p class="muted">AI Chinese Content Manager · GitHub Pages + GitHub Actions + Telegram Bot API. Hammasi bepul.</p>
      <p class="muted">© 2026 Narzullaev Umidjon (吴敏俊). Barcha huquqlar himoyalangan · <a href="https://github.com/umidjon-userbot/chinese-content-manager/blob/main/QOLLANMA.md" target="_blank" rel="noopener">📘 Qo'llanma</a></p>
    </div>
  </div>`;

  $('#sform').addEventListener('submit', (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    state.settings = {
      ...state.settings,
      theme: fd.get('theme'),
      owner: String(fd.get('owner')).trim(),
      repo: String(fd.get('repo')).trim(),
      branch: String(fd.get('branch')).trim() || 'main',
    };
    saveSettings();
    applyTheme();
    toast('Saqlandi');
  });
  if (hasGh()) testGh().then((r) => {
    const st = $('#ghState'); if (!st) return;
    if (r.push) { st.textContent = "✅ Token ishlayapti — o'zgarishlar repo'ga to'g'ridan-to'g'ri saqlanadi. Token faqat shu brauzerda."; return; }
    st.outerHTML = `<div class="msg err" id="ghState">⚠️ Token bor, lekin faqat <b>o'qiy oladi</b> — saqlash ishlamaydi. Ikki sababi bo'lishi mumkin: token <b>boshqa GitHub hisobida</b> (yoki boshqa repo'ga) ochilgan, yoki <b>Contents: Read and write</b> yoqilmagan. Eng osoni — <a href="${U.esc(tokenUrl())}" target="_blank" rel="noopener">yangi token oching ↗</a>: GitHub'da <b>${U.esc(state.settings.owner || '')}</b> hisobi turgan bo'lsin, <b>Only select repositories</b> → <b>${U.esc(state.settings.repo || '')}</b> ni tanlang.</div>`;
  }).catch((e) => { const st = $('#ghState'); if (st) st.textContent = `⚠️ Token tekshirilmadi: ${e.message}`; });
  $('#ghSave').addEventListener('click', async () => {
    const v = $('#ghTok').value.trim();
    if (!v && !hasGh()) { toast('Tokenni kiriting', 'bad'); return; }
    const old = getGh();
    if (v) setGh(v);
    try {
      const r = await testGh();
      if (!r.push) throw new Error(`Bu token ${state.settings.owner}/${state.settings.repo} ga yoza olmaydi. Boshqa hisobda yoki boshqa repo'ga ochilgan bo'lishi mumkin — GitHub'da ${state.settings.owner} hisobi turganini tekshiring`);
      toast(`✅ ${r.name} — yozish mumkin`);
      route();
    } catch (e) {
      if (v) { if (old) setGh(old); else clearGh(); }
      toast(e.message, 'bad');
    }
  });
  $('#ghClear')?.addEventListener('click', async () => {
    if (!await confirmBox("GitHub token shu brauzerdan o'chirilsinmi?", "O'chirish", true)) return;
    clearGh(); toast("Token o'chirildi"); route();
  });
  $('#tgSetup').addEventListener('click', async () => { if (await tgCredsDialog()) route(); });
  $('#tgClear')?.addEventListener('click', async () => {
    if (!await confirmBox("Bot token shu brauzerdan o'chirilsinmi?", "O'chirish", true)) return;
    clearTg(); toast("Token o'chirildi"); route();
  });
  $('#wipe').addEventListener('click', async () => {
    if (!await confirmBox("Brauzerdagi barcha postlar va sozlamalar o'chadi (repo'dagi fayllarga ta'sir qilmaydi). Davom etilsinmi?", 'Tozalash', true)) return;
    clearLocal();
    loadSettings();
    initPosts();
    applyTheme();
    toast('Tozalandi');
    route();
  });
}


/* ---------- Quiz ---------- */

const QUIZ_TIME = '20:00';
const QUIZ_COUNT = 3;

function quizLog() { return (state.server.quiz && state.server.quiz.days) || {}; }

function quizWorkflowUrl() {
  const s = state.settings;
  return s.owner && s.repo
    ? `https://github.com/${encodeURIComponent(s.owner)}/${encodeURIComponent(s.repo)}/actions/workflows/quiz.yml` : '';
}

/** scripts/quiz.py bilan bir xil tanlov: shu kuni chiqqan HSK so'zlari, yetmasa — oxirgi chiqqanlar */
function quizCandidates(day) {
  const byId = new Map([...state.server.posts, ...state.posts].map((p) => [p.id, p]));
  const items = (state.server.published.items || [])
    .filter((i) => byId.get(i.id)?.type === 'hsk')
    .sort((a, b) => String(a.sent_at).localeCompare(String(b.sent_at)));
  const todays = items.filter((i) => String(i.sent_at || '').slice(0, 10) === day).map((i) => byId.get(i.id));
  if (todays.length < QUIZ_COUNT) {
    for (const i of [...items].reverse()) {
      const p = byId.get(i.id);
      if (!todays.includes(p)) todays.push(p);
      if (todays.length >= QUIZ_COUNT) break;
    }
  }
  return { list: todays, fromToday: items.filter((i) => String(i.sent_at || '').slice(0, 10) === day).length };
}

function quizStatusLine() {
  const today = U.todayKey();
  const t = quizLog()[today];
  return t ? `✅ Bugun ${U.esc(String(t.sent_at || '').slice(11, 16))} da yuborildi (${(t.questions || []).length} ta savol)`
    : `⏳ Bugungi quiz: ${QUIZ_TIME} da (${QUIZ_COUNT} ta savol)`;
}

function wordChip(p) {
  if (!p) return '';
  return `<span class="qchip" data-open="${U.esc(p.id)}"><b>${U.esc(p.hanzi || p.id)}</b> <span class="muted">${U.esc(p.pinyin || '')}</span></span>`;
}

function renderQuiz(el) {
  const today = U.todayKey();
  const log = quizLog();
  const sentToday = log[today];
  const cand = quizCandidates(today);
  const url = quizWorkflowUrl();
  const byId = new Map([...state.server.posts, ...state.posts].map((p) => [p.id, p]));
  const days = Object.keys(log).sort().reverse();
  const totalQ = days.reduce((n, d) => n + ((log[d].questions || []).length), 0);

  el.innerHTML = `
  <div class="page-head"><div><h1>Quiz <span class="zh">测验</span></h1>
    <p class="sub">Har kuni ${QUIZ_TIME} da kanalga ${QUIZ_COUNT} ta Telegram quiz · 汉字→tarjima, tarjima→汉字, pinyin (ohang), gapdagi bo'sh joy</p></div>
    <div class="row">${url ? `<button class="btn primary" id="quizNow">⚡ Hozir yuborish</button>` : ''}</div></div>

  <div class="stats">
    <div class="stat"><span class="stat-label">Bugun</span><b>${sentToday ? '✅' : QUIZ_TIME}</b><small>${sentToday ? 'yuborildi' : 'navbatda'}</small></div>
    <div class="stat"><span class="stat-label">Jami quiz kunlari</span><b>${days.length}</b></div>
    <div class="stat"><span class="stat-label">Jami savollar</span><b>${totalQ}</b></div>
  </div>

  <div class="grid-2">
    <div class="card">
      <h3>${sentToday ? 'Bugungi quiz' : `Bugungi quiz — ${QUIZ_TIME}`}</h3>
      ${sentToday
        ? `<p class="muted">${U.fmtDT(sentToday.sent_at)} da yuborildi.</p>
           <div class="qchips">${(sentToday.questions || []).map((q) => wordChip(byId.get(q.id))).join('')}</div>`
        : (cand.list.length
          ? `<p class="muted">Savollar shu so'zlardan tanlanadi${cand.fromToday ? ` (bugun chiqqan ${cand.fromToday} ta so'z)` : ' (bugun hali HSK so\'z chiqmagan — oxirgilaridan)'}:</p>
             <div class="qchips">${cand.list.map(wordChip).join('')}</div>
             <p class="muted small">Aniq ${QUIZ_COUNT} tasi va savol turlari yuborish paytida tanlanadi. Kun davomida yangi postlar chiqsa, ro'yxat o'zgaradi.</p>`
          : '<div class="empty">Hali HSK so\'zlari chiqmagan — quiz yuborilmaydi.</div>')}
    </div>
    <div class="card">
      <h3>Qo'lda yuborish</h3>
      <ol class="steps">
        <li>${url ? `<a href="${url}" target="_blank" rel="noopener">GitHub → Kunlik quiz</a>` : 'GitHub → Actions → Kunlik quiz'} sahifasini oching.</li>
        <li><b>Run workflow</b> → kerak bo'lsa <i>Sana</i> (YYYY-MM-DD) va <i>Savollar soni</i>ni kiriting.</li>
        <li><i>Sinov rejimi</i> — hech narsa yubormaydi, savollarni faqat logda ko'rsatadi.</li>
        <li>Bir kunga quiz bir marta ketadi; qayta yuborish uchun <i>Bugun yuborilgan bo'lsa ham…</i> belgisini qo'ying.</li>
      </ol>
    </div>
  </div>

  <div class="card">
    <h3>Tarix</h3>
    ${days.length ? `<ul class="list">${days.map((d) => {
      const it = log[d];
      return `<li class="li quiz-li">
        <span class="li-time">${U.esc(U.fmtDate(d))}</span>
        <span class="qchips">${(it.questions || []).map((q) => wordChip(byId.get(q.id))).join('')}</span>
        <span class="li-meta">${U.esc(String(it.sent_at || '').slice(11, 16))} · ${(it.questions || []).length} savol</span></li>`;
    }).join('')}</ul>` : '<div class="empty">Hali quiz yuborilmagan.</div>'}
  </div>`;

  $$('[data-open]', el).forEach((n) => n.addEventListener('click', () => {
    if (getPost(n.dataset.open)) go(`#editor/${encodeURIComponent(n.dataset.open)}`);
  }));
  $('#quizNow', el)?.addEventListener('click', () => window.open(url, '_blank', 'noopener'));
}

/* ---------- Router va ishga tushirish ---------- */


// ---------- 👥 Lug'at foydalanuvchilari (@rest_osbot) ----------
const DICT_API = 'https://rest-osbot.narzullayevumidjon976.workers.dev';
const EV_UZ = { bad_code: "❌ Noto'g'ri kod", foreign: '⚠️ Begona akkaunt urindi', transfer_ok: "🔁 Boshqa akkauntga o'tkazildi", transfer_no: '🚫 Egasi rad etdi', unlink_teacher: '🔌 Ustoz uzdi', unlink_admin: '🔌 Admin uzdi', link: '✅ Ulandi' };
const fmtAt = (t) => (t ? String(t).slice(0, 16).replace('T', ' ') : '—');
async function dictApi(path, opt = {}) {
  const r = await fetch(DICT_API + path, { ...opt, headers: { Authorization: `Bearer ${getGh()}`, 'Content-Type': 'application/json', ...(opt.headers || {}) } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}
async function renderDict(el) {
  const head = `<div class="page-head"><div><h1>Lug'at foydalanuvchilari <span class="zh">词典</span></h1>
    <p class="sub">@rest_osbot — faqat HSK Xotira o'qituvchi va o'quvchilari. Kim ulangan, qachon ishlatgan, noto'g'ri urinishlar.</p></div>
    <div class="row"><button class="btn ghost" id="dReload">↻ Yangilash</button></div></div>`;
  if (!hasGh()) { el.innerHTML = head + `<div class="msg warn">Ko'rish uchun <a href="#settings">Sozlamalar</a>da GitHub token kiriting (repo'ga yozish huquqi bilan).</div>`; return; }
  el.innerHTML = head + '<div class="card empty">Yuklanmoqda…</div>';
  $('#dReload').addEventListener('click', () => renderDict(el));
  let d;
  try { d = await dictApi('/admin/users'); } catch (e) { el.querySelector('.card').textContent = '⚠️ ' + e.message; return; }
  const ago = (t) => { if (!t) return '<span class="muted">hali ishlatmagan</span>'; const h = (Date.now() - new Date(t)) / 36e5; return h < 1 ? 'shu soatda' : h < 24 ? `${Math.floor(h)} soat oldin` : `${Math.floor(h / 24)} kun oldin`; };
  const q = (x) => U.esc(x == null ? '' : String(x));
  el.innerHTML = head + `
  <div class="stats" style="grid-template-columns:repeat(3,1fr)">
    <div class="stat"><span class="stat-label">Ulangan o'quvchi</span><b>${d.stats.linked}</b></div>
    <div class="stat"><span class="stat-label">Ulangan o'qituvchi</span><b>${d.stats.teachers}</b></div>
    <div class="stat"><span class="stat-label">7 kunda foydalangan</span><b>${d.stats.active7}</b></div>
  </div>
  <div class="grid-2">
    <div class="card">
      <h3>👤 O'quvchilar <span class="muted small">(${d.students.length})</span></h3>
      <input id="dFind" style="margin:8px 0" placeholder="Ism yoki guruh bo'yicha qidirish…">
      <ul class="list" id="dList">${d.students.map((x) => `<li class="li" data-q="${q((x.name + ' ' + x.group + ' ' + (x.username || '')).toLowerCase())}">
        <span class="li-hanzi">${q(x.name)}${x.frozen ? ' <span class="badge st-Failed">muzlatilgan</span>' : ''}</span>
        <span class="li-meta">${q(x.group)}${x.username ? ' · @' + q(x.username) : ''}<br>ulangan: ${fmtAt(x.linked_at)} · oxirgi: ${ago(x.last_use)}</span>
        <button class="btn small danger ghost" data-unlink="${q(x.id)}" data-name="${q(x.name)}">🔌 Uzish</button></li>`).join('') || '<div class="empty">Hali hech kim ulanmagan</div>'}</ul>
      <h3 class="mt">👩‍🏫 O'qituvchilar</h3>
      <ul class="list">${d.teachers.map((x) => `<li class="li"><span class="li-hanzi">${q(x.name)}</span><span class="li-meta">${q(x.role)} · ulangan: ${fmtAt(x.linked_at)} · oxirgi: ${ago(x.last_use)}</span></li>`).join('') || '<div class="empty">—</div>'}</ul>
    </div>
    <div class="card">
      <h3>🛡 Hodisalar <span class="muted small">(30 kun)</span></h3>
      <div class="row wrap" id="dFilt">${['all', 'bad_code', 'foreign', 'transfer_ok', 'unlink_teacher', 'link'].map((k, i) => `<button class="btn small ${i ? 'ghost' : ''}" data-f="${k}">${k === 'all' ? 'Hammasi' : EV_UZ[k]}</button>`).join('')}</div>
      <ul class="list" id="dEv">${d.alerts.map((e) => `<li class="li" data-k="${q(e.kind)}"><span class="li-time">${fmtAt(e.at)}</span>
        <span class="li-hanzi">${EV_UZ[e.kind] || q(e.kind)}</span>
        <span class="li-meta">${e.name ? q(e.name) + ' · ' : ''}${e.username ? '@' + q(e.username) : 'id ' + q(e.chat_id)}${e.info ? ' · ' + q(e.info) : ''}</span></li>`).join('') || '<div class="empty">Hodisa yo\'q</div>'}</ul>
    </div>
  </div>`;
  $('#dReload').addEventListener('click', () => renderDict(el));
  $('#dFind').addEventListener('input', (e) => { const v = e.target.value.trim().toLowerCase(); $$('#dList [data-q]').forEach((li) => { li.hidden = v && !li.dataset.q.includes(v); }); });
  $$('#dFilt [data-f]').forEach((b) => b.addEventListener('click', () => {
    $$('#dFilt [data-f]').forEach((x) => x.classList.toggle('ghost', x !== b));
    $$('#dEv [data-k]').forEach((li) => { li.hidden = b.dataset.f !== 'all' && li.dataset.k !== b.dataset.f; });
  }));
  $$('[data-unlink]', el).forEach((b) => b.addEventListener('click', async () => {
    if (!confirm(`${b.dataset.name} — Telegram ulanishini uzaymi? O'quvchi kodini qayta yuborib ulanishi mumkin.`)) return;
    b.disabled = true;
    try { const r = await dictApi('/admin/unlink', { method: 'POST', body: JSON.stringify({ student_id: b.dataset.unlink }) }); toast(r.ok ? `🔌 ${b.dataset.name} uzildi` : (r.msg || 'Xato'), r.ok ? 'ok' : 'bad'); }
    catch (e) { toast(e.message, 'bad'); }
    renderDict(el);
  }));
}

const VIEWS = {
  dashboard: renderDashboard,
  posts: renderPosts,
  editor: renderEditor,
  calendar: renderCalendarView,
  import: renderImport,
  export: renderExport,
  settings: renderSettings,
  quiz: renderQuiz,
  quick: renderQuick,
  series: renderSeries,
  jadval: (el) => renderSchedule(el, {
    toast, confirmBox, updateChrome, hasGh, rerender: () => route(), seriesPosts, SERIES_TYPES, ghUpdate,
    canAdd, addPost: (how, type) => addSeriesPost(how, type, () => route()),
    saveToRepo: async (msg) => { const payload = exportPayload(); await ghWrite('data/posts.json', JSON.stringify(payload, null, 2) + '\n', msg); markSaved(payload); updateChrome(); },
  }),
  bot: renderBot,
  instagram: (el) => renderInstagram(el, { toast, hasGh, ghRead, ghUpdate, dispatch: ghDispatch, confirmBox, posts: () => state.posts, rawUrl: (p) => `https://raw.githubusercontent.com/${state.settings.owner}/${state.settings.repo}/${state.settings.branch || 'main'}/${p}` }),
  tugma: (el) => renderButtons(el, { toast, hasGh, ghUpdate, seriesPosts, dispatch: ghDispatch, posts: () => state.posts, preview: (p) => renderTgPreview(formatPost(p)) }),
  lugat: renderDict,
  history: renderHistory,
};

/* 🕘 Amallar tarixi: dashboard'dan qilingan har bir saqlash — bekor qilish va qaytarish */
function renderHistory(el) {
  const h = getHistory();
  el.innerHTML = `
  <div class="page-head"><div><h1>🕘 Amallar tarixi <span class="zh">操作记录</span></h1>
    <p class="sub">Shu brauzerdan qilingan saqlashlar (oxirgi 150 ta). ↩️ — bekor qilish, ↪️ — qayta bajarish. Har biri GitHub'da alohida commit.</p></div>
    <div class="row">${h.length ? '<button class="btn ghost" id="hClear">Ro\'yxatni tozalash</button>' : ''}</div></div>
  <div class="card">${h.length ? `<ul class="list">${h.map((x) => `<li class="li${x.undone ? ' undone' : ''}">
      <span class="li-time">${U.fmtDT(new Date(x.t).toISOString())}</span>
      <span class="li-hanzi">${U.esc(x.msg)}</span>
      <span class="li-meta"><code>${U.esc(x.path)}</code>${x.undone ? ` · ↩️ bekor qilingan ${x.tu ? U.fmtDT(new Date(x.tu).toISOString()) : ''}` : ''}</span>
      ${hasGh() ? (x.undone ? `<button class="btn small" data-redo="${U.esc(x.id)}">↪️ Qaytarish</button>` : `<button class="btn small" data-undo="${U.esc(x.id)}">↩️ Bekor qilish</button>`) : ''}
    </li>`).join('')}</ul>` : '<div class="empty">Hali amal yo\'q. Dashboard\'dan nimanidir saqlasangiz (post, seriya, jadval, tezkor post), shu yerda chiqadi.</div>'}</div>`;
  const run = async (id, redo, b) => {
    const e = h.find((x) => x.id === id);
    if (!(await confirmBox(`${redo ? '↪️ Qayta bajarilsinmi' : '↩️ Bekor qilinsinmi'}?\n«${e.msg}»\n(${e.path})`, redo ? 'Qaytarish' : 'Bekor qilish'))) return;
    b.disabled = true;
    const after = () => { if (e.path === 'data/posts.json') dropLocalPosts(); toast(`${redo ? '↪️ Qaytarildi' : '↩️ Bekor qilindi'}. Sayt 1–2 daqiqada yangilanadi`); setTimeout(() => location.reload(), 1500); };
    try { await undoRedo(id, redo); after(); }
    catch (err) {
      if (err.changed && await confirmBox(`${err.message}\n\nBaribir bajarilsinmi? (Keyingi o'zgarishlar shu faylda yo'qoladi)`, 'Baribir', true)) {
        try { await undoRedo(id, redo, true); after(); return; } catch (e2) { toast(e2.message, 'bad'); }
      } else if (!err.changed) toast(err.message, 'bad');
      b.disabled = false;
    }
  };
  $$('[data-undo]', el).forEach((b) => b.addEventListener('click', () => run(b.dataset.undo, false, b)));
  $$('[data-redo]', el).forEach((b) => b.addEventListener('click', () => run(b.dataset.redo, true, b)));
  const hc = $('#hClear', el);
  if (hc) hc.addEventListener('click', async () => { if (await confirmBox("Tarix ro'yxati tozalansinmi? (Fayllarga tegilmaydi)", 'Tozalash', true)) { clearHistory(); renderHistory(el); } });
}

function route() {
  timers.forEach(clearInterval);
  timers = [];
  const hash = location.hash.slice(1) || 'dashboard';
  const slash = hash.indexOf('/');
  const name = slash < 0 ? hash : hash.slice(0, slash);
  const arg = slash < 0 ? undefined : decodeURIComponent(hash.slice(slash + 1));
  const view = VIEWS[name] ? name : 'dashboard';
  $$('.nav a').forEach((a) => a.classList.toggle('active', a.dataset.view === view));
  document.body.classList.remove('nav-open');
  const el = main();
  const fresh = el.cloneNode(false);
  el.replaceWith(fresh);
  VIEWS[view](fresh, arg);
  updateChrome();
  window.scrollTo(0, 0);
}

async function refreshServer() {
  const btn = $('#refreshBtn');
  btn.classList.add('spin');
  await loadServer();
  initPosts();
  btn.classList.remove('spin');
  toast(state.server.ok ? 'Yangilandi' : state.server.error, state.server.ok ? 'ok' : 'bad');
  route();
}

async function init() {
  loadSettings();
  applyTheme();
  await requireUnlock();
  $('#lockBtn').addEventListener('click', lock);
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
  $('#themeBtn').addEventListener('click', () => {
    const cur = document.documentElement.dataset.theme;
    state.settings.theme = cur === 'dark' ? 'light' : 'dark';
    saveSettings();
    applyTheme();
  });
  $('#refreshBtn').addEventListener('click', refreshServer);
  $('#menuBtn').addEventListener('click', () => document.body.classList.toggle('nav-open'));
  $('#scrim').addEventListener('click', () => document.body.classList.remove('nav-open'));
  await loadServer();
  initPosts();
  window.addEventListener('hashchange', route);
  route();
  $('#app').classList.remove('loading');
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => { /* PWA ixtiyoriy */ });
  }
}

init();
