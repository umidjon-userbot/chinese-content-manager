// ⚡ Oson jadval: qaysi HSK darajasi chiqsin va kuniga nechta — vaqtlar va davomini tizim o'zi tuzadi.
// O'chirilgan daraja postlari «Paused» holatida kutib turadi (kanalga chiqmaydi), qayta yoqilsa navbat to'xtagan joyidan davom etadi.
import { state, persist } from './storage.js';
import * as U from './utils.js';
import { getConfig } from './formatter.js';

const LIVE = new Set(['Scheduled', 'Approved']);
const COLORS = { 1: '#d64545', 2: '#2f7fd1', 3: '#2e9e5b', 4: '#7a5bd6', 5: '#c8102e', 6: '#d08a1a' };
const EXTRA = ['11:30', '17:30', '13:30', '18:30', '09:30', '14:30', '10:30', '15:30'];   // 10 tadan ko'p bo'lsa
export const MAX_DAY = 18;
const MAX_LEVEL = 9;
const MAX_DAYS = 3650;

const lvlOf = (p) => (p.type === 'hsk' ? Number(p.hsk_level || (String(p.id).match(/^hsk(\d)-/) || [])[1]) || 0 : 0);
const num = (p) => Number(String(p.id).split('-').pop()) || 0;
const day = (p) => (p.scheduled_at ? U.postKey(p) : '');
const fmtD = (k) => (k ? k.split('-').reverse().join('.') : '—');
const byOrder = (a, b) => (a.scheduled_at || '9').localeCompare(b.scheduled_at || '9') || num(a) - num(b);

/** Kuniga n ta post uchun vaqtlar: asosiy soatlardan bir tekis, 10 tadan ko'p bo'lsa — yarim soatlar ham */
export function pickTimes(n, base = state.settings.slots) {
  const pool = [...new Set(base)].filter((t) => t !== '16:00' && t !== '16:30').sort();
  if (n <= 0) return [];
  if (n > pool.length) return [...pool, ...EXTRA.filter((t) => !pool.includes(t))].slice(0, n).sort();
  if (n === 1) return [pool[Math.floor(pool.length / 2)]];
  return Array.from({ length: n }, (_, i) => pool[Math.round((i * (pool.length - 1)) / (n - 1))]);
}

/** Bir kunlik tartib: darajalar kun bo'ylab aralash, bir xil daraja ketma-ket kelmaydi */
export function layout(cur, base) {
  const items = [];
  for (const [L, n] of Object.entries(cur)) for (let j = 0; j < n; j++) items.push({ L: Number(L), x: (j + 0.5) / n + Number(L) / 1000 });
  items.sort((a, b) => a.x - b.x);
  const t = pickTimes(items.length, base);
  return items.map((it, i) => ({ t: t[i], L: it.L }));
}

/** Darajalar holati: navbatdagilar soni, hozirgi kunlik soni, o'chirilganmi */
export function easyLevels(from) {
  const map = new Map();
  for (const p of state.posts) {
    const L = lvlOf(p);
    if (!L) continue;
    if (!map.has(L)) map.set(L, { L, total: 0, sent: 0, before: 0, queue: [], paused: 0 });
    const s = map.get(L);
    s.total++;
    if (p.status === 'Published') s.sent++;
    else if (p.status === 'Paused') { s.queue.push(p); s.paused++; }
    else if (LIVE.has(p.status)) { if (day(p) && day(p) < from) s.before++; else s.queue.push(p); }
  }
  for (const s of map.values()) s.queue.sort(byOrder);
  return [...map.values()].sort((a, b) => a.L - b.L);
}

/** Boshlang'ich sozlama — hozirgi jadvalning o'zidan (from kunidan keyingi bir hafta) */
export function easyCurrent(from) {
  const saved = (getConfig().hsk_plan || {}).levels || {};
  const week = Array.from({ length: 7 }, (_, i) => U.addDays(from, i));
  const levels = {};
  for (const s of easyLevels(from)) {
    if (!s.queue.length) continue;
    const c = week.map((d) => s.queue.filter((p) => LIVE.has(p.status) && day(p) === d).length);
    const on = s.paused < s.queue.length;
    levels[s.L] = { on, n: on ? Math.max(...c) : Math.min(MAX_LEVEL, Number((saved[s.L] || {}).n) || 1) };
  }
  return { from, levels, fill: (getConfig().hsk_plan || {}).fill !== false };
}

/** Butun jadvalni tuzish. cfg: {from, levels: {L: {on, n}}, fill}. n = 0 — navbatda: boshqa daraja tugashi bilan o'zi boshlanadi */
export function easyCompute(cfg, base) {
  const info = easyLevels(cfg.from);
  const q = {}; const left = {}; const cur = {}; const ends = {}; const assign = new Map(); const pause = [];
  for (const s of info) {
    const c = cfg.levels[s.L];
    if (!c || !s.queue.length) continue;
    if (!c.on) { pause.push(...s.queue.filter((p) => p.status !== 'Paused').map((p) => p.id)); continue; }
    q[s.L] = s.queue; left[s.L] = s.queue.length; cur[s.L] = Math.max(0, Math.min(MAX_LEVEL, Number(c.n) || 0));
  }
  const Ls = Object.keys(q).map(Number).sort((a, b) => a - b);
  const pos = Object.fromEntries(Ls.map((L) => [L, 0]));
  const phases = [];
  const perDay = Ls.reduce((a, L) => a + cur[L], 0);
  if (!perDay || perDay > MAX_DAY) return { assign, pause, phases, ends, perDay, error: !Ls.length ? 'off' : perDay ? 'many' : 'zero', waiting: [] };
  let d = cfg.from; let sig = '';
  for (let n = 0; n < MAX_DAYS; n++, d = U.addDays(d, 1)) {
    let free = 0;
    for (const L of Ls) if (cur[L] && pos[L] >= left[L]) { free += cur[L]; cur[L] = 0; }
    if (free) {
      const rest = Ls.filter((L) => pos[L] < left[L]);
      const pool = cfg.fill ? rest : rest.filter((L) => !cur[L]);
      for (; free && pool.length; free--) { const L = pool.reduce((m, x) => (cur[x] < cur[m] ? x : m)); cur[L]++; }
    }
    const act = Object.fromEntries(Ls.filter((L) => cur[L]).map((L) => [L, cur[L]]));
    if (!Object.keys(act).length) break;
    const plan = layout(act, base);
    const s = JSON.stringify(act);
    if (s !== sig) { phases.push({ start: d, end: d, cur: act, total: plan.length, plan }); sig = s; }
    phases[phases.length - 1].end = d;
    for (const { t, L } of plan) {
      if (pos[L] >= left[L]) continue;
      assign.set(q[L][pos[L]++].id, U.toISO(d, t)); ends[L] = d;
    }
  }
  return { assign, pause, phases, ends, perDay, error: null, waiting: Ls.filter((L) => !Number(cfg.levels[L].n)) };
}

/** Nechta post o'zgaradi */
export function easyChanges(r) {
  const by = new Map(state.posts.map((p) => [p.id, p]));
  let move = 0; let resume = 0;
  for (const [id, at] of r.assign) { const p = by.get(id); if (p.status === 'Paused') resume++; else if (p.scheduled_at !== at) move++; }
  return { move, resume, pause: r.pause.length, total: move + resume + r.pause.length };
}

export function easyApply(r) {
  const off = new Set(r.pause); const now = U.nowISO();
  for (const p of state.posts) {
    const at = r.assign.get(p.id);
    if (at && (p.scheduled_at !== at || !LIVE.has(p.status))) { p.scheduled_at = at; p.status = 'Scheduled'; p.updated_at = now; }
    else if (off.has(p.id)) { p.status = 'Paused'; p.updated_at = now; }
  }
  persist();
}

/* ---------- Ko'rinish ---------- */

/** Seriyalar kuniga o'rtacha nechta (from kunidan 4 hafta) */
function seriesAvg(list, from) {
  const to = U.addDays(from, 28);
  return list.filter((p) => p.scheduled_at && p.status !== 'Published' && p.status !== 'Skipped' && U.postKey(p) >= from && U.postKey(p) < to).length / 28;
}

export function renderEasy(box, h, { from, floor, min }) {
  let cfg = easyCurrent(from);
  let touched = false;
  const chip = (L, n) => `<span class="sch-chip" style="--c:${COLORS[L] || '#888'}">HSK${L} × ${n}</span>`;

  const draw = () => {
    const info = easyLevels(cfg.from);
    const r = easyCompute(cfg);
    const ch = easyChanges(r);
    const avg = seriesAvg(h.seriesPosts(), cfg.from);
    const rows = info.map((s) => {
      const c = cfg.levels[s.L];
      const name = `<b class="ez-name" style="color:${COLORS[s.L] || 'inherit'}">HSK${s.L}</b>`;
      if (!c) return `<div class="ez-row done"><span class="ez-sw"></span>${name}<span class="muted small ez-info">✅ tugagan · ${s.sent} ta chiqqan${s.before ? `, ${s.before} tasi ${fmtD(cfg.from)} gacha chiqadi` : ''}</span></div>`;
      const st = r.phases.find((f) => f.cur[s.L]);
      const note = !c.on ? `⏸ to'xtatilgan · ${s.queue.length} ta post kutib turadi`
        : r.error ? `${s.queue.length} ta post navbatda`
          : !c.n ? `⏳ navbatda · ${st ? `${fmtD(st.start)} da o'zi boshlanadi, ${fmtD(r.ends[s.L])} da tugaydi` : `${s.queue.length} ta post`}`
            : `${s.queue.length} ta post · ${fmtD(r.ends[s.L])} da tugaydi`;
      return `<div class="ez-row ${c.on ? '' : 'off'}" data-l="${s.L}">
        <label class="ez-sw"><input type="checkbox" data-on ${c.on ? 'checked' : ''} aria-label="HSK${s.L} yoqilgan"><i></i></label>${name}
        <div class="sch-step"><button type="button" class="btn small" data-dec ${c.on && c.n > 0 ? '' : 'disabled'} aria-label="Kamaytirish">−</button><span class="sch-n">${c.on ? c.n : '—'}</span><button type="button" class="btn small" data-inc ${c.on && c.n < MAX_LEVEL && r.perDay < MAX_DAY ? '' : 'disabled'} aria-label="Ko'paytirish">+</button></div>
        <span class="muted small ez-info">${note}</span></div>`;
    }).join('');
    const err = { off: 'Hamma daraja o\'chirilgan — kanalga HSK so\'zlari chiqmaydi, faqat seriyalar.', zero: 'Hech bo\'lmasa bitta darajaga kuniga 1 ta bering.', many: `Kuniga ko'pi bilan ${MAX_DAY} ta HSK posti.` }[r.error];
    const can = ch.total > 0 && (!r.error || r.error === 'off');
    box.innerHTML = `
      ${floor || ''}
      <div class="ez-rows">${rows}</div>
      <p class="ez-sum">Kuniga jami: <b>${r.perDay}</b> ta HSK posti${avg >= 0.5 ? ` <span class="muted">+ seriyalardan o'rtacha ${Math.round(avg)} ta</span>` : ''}</p>
      <div class="row wrap ez-opts">
        <label class="sch-chk"><input type="checkbox" id="ezFill" ${cfg.fill ? 'checked' : ''}>Daraja tugasa, uning o'rnini qolganlari olsin <span class="muted small">(kunlik son kamaymaydi)</span></label>
        <label class="sch-chk">Qaysi kundan <input type="date" id="ezFrom" value="${cfg.from}" min="${min}"></label>
      </div>
      ${err ? `<div class="msg warn">⚠️ ${err}</div>` : ''}
      ${r.phases.length ? `<h4>Davomi <span class="muted small">(o'zi tuzildi)</span></h4><div class="ez-line">${r.phases.map((f) => `
        <div class="sch-day"><span class="ez-date">${fmtD(f.start)} – ${fmtD(f.end)}</span><span class="muted small">kuniga ${f.total} ta</span>${Object.entries(f.cur).map(([L, n]) => chip(L, n)).join('')}</div>`).join('')}</div>
      <details class="ez-times"><summary>Soatlarini ko'rish</summary>${r.phases.slice(0, 6).map((f) => `<div class="sch-day"><span class="ez-date">${fmtD(f.start)} dan</span>${f.plan.map((x) => `<span class="sch-chip" style="--c:${COLORS[x.L] || '#888'}">${x.t} · HSK${x.L}</span>`).join('')}</div>`).join('')}</details>` : ''}
      <div class="row wrap mt"><button type="button" class="btn primary" id="ezSave" ${can ? '' : 'disabled'}>${h.hasGh() ? '☁️ Saqlash' : '✅ Qo\'llash'}</button>
        ${touched ? '<button type="button" class="btn ghost" id="ezUndo">↺ Hozirgi holatga qaytarish</button>' : ''}
        <span class="muted small">${!touched && !ch.total ? "Hozirgi jadval ko'rsatilgan. Biror narsani o'zgartirsangiz, natijasi shu zahoti chiqadi."
    : !touched ? `Bu — hozirgi kunlik sonlardan tuzilgan taklif, hali saqlanmagan. Saqlasangiz, ${ch.total} ta post vaqti o'zgaradi.`
    : ch.total ? [ch.move && `${ch.move} ta post vaqti o'zgaradi`, ch.pause && `${ch.pause} tasi to'xtaydi`, ch.resume && `${ch.resume} tasi qayta yoqiladi`].filter(Boolean).join(' · ') : "O'zgarish yo'q"}</span></div>`;
  };

  box.addEventListener('change', (e) => {
    const t = e.target; const L = t.closest('[data-l]')?.dataset.l;
    if (t.matches('[data-on]')) { cfg.levels[L].on = t.checked; if (t.checked && !cfg.levels[L].n && !Object.values(cfg.levels).some((x) => x.on && x.n)) cfg.levels[L].n = 1; }
    else if (t.id === 'ezFill') cfg.fill = t.checked;
    else if (t.id === 'ezFrom') { if (t.value) { const from2 = t.value < min ? min : t.value; const old = cfg; cfg = easyCurrent(from2); cfg.fill = old.fill; for (const k of Object.keys(cfg.levels)) if (old.levels[k]) cfg.levels[k] = { ...old.levels[k] }; } }
    else return;
    touched = true; draw();
  });
  box.addEventListener('click', async (e) => {
    const b = e.target.closest('button'); if (!b) return;
    const L = b.closest('[data-l]')?.dataset.l;
    if (b.matches('[data-inc]')) { cfg.levels[L].n++; touched = true; draw(); box.querySelector(`[data-l="${L}"] [data-inc]`)?.focus(); }
    else if (b.matches('[data-dec]')) { cfg.levels[L].n--; touched = true; draw(); box.querySelector(`[data-l="${L}"] [data-dec]`)?.focus(); }
    else if (b.id === 'ezUndo') { cfg = easyCurrent(from); touched = false; draw(); }
    else if (b.id === 'ezSave') {
      const r = easyCompute(cfg); const ch = easyChanges(r);
      if (!ch.total || (r.error && r.error !== 'off')) return;
      const on = Object.entries(cfg.levels).filter(([, c]) => c.on).map(([k, c]) => `HSK${k}${c.n ? ` × ${c.n}` : ' (navbatda)'}`).join(', ') || "hammasi o'chiq";
      const off = Object.entries(cfg.levels).filter(([, c]) => !c.on).map(([k]) => `HSK${k}`).join(', ');
      if (!await h.confirmBox(`${fmtD(cfg.from)} dan: ${on}.${off ? ` To'xtatiladi: ${off} (keyin qayta yoqsangiz, davom etadi).` : ''} Saqlansinmi?`, 'Saqlash')) return;
      easyApply(r); h.updateChrome();
      if (h.hasGh()) {
        b.disabled = true; b.textContent = '⏳ Saqlanmoqda…';
        try {
          // avval sozlama, keyin postlar: sayt ikkinchi saqlashdan keyin yangilanadi va ikkalasini ham oladi
          const hp = { levels: Object.fromEntries(Object.entries(cfg.levels).map(([k, c]) => [k, { on: c.on, n: c.n }])), fill: cfg.fill, from: cfg.from };
          await h.ghUpdate('data/config.json', (c) => { c.hsk_plan = hp; return true; }, 'Oson jadval sozlamasi [skip ci]');
          await h.saveToRepo(`Oson jadval: ${on}${off ? ` · to'xtadi: ${off}` : ''}`);
          getConfig().hsk_plan = hp;
          h.toast('✅ Jadval saqlandi');
        } catch (err) { h.toast(err.message, 'bad'); }
      } else h.toast("✅ Qo'llandi. Endi Eksport → Repo'ga saqlash");
      h.rerender();
    }
  });
  draw();
}
