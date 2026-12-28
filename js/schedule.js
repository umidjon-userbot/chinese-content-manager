// ⏱ Jadval rejasi: har bir HSK darajasi uchun kuniga nechta post va qaysi vaqtda chiqishini qo'lda sozlash.
// Faqat "Rejalashtirilgan" HSK postlarining vaqti o'zgaradi; chiqqan postlarga tegilmaydi, tartib saqlanadi.
import { state, persist } from './storage.js';
import * as U from './utils.js';
import { getConfig } from './formatter.js';
import { renderEasy } from './easy.js';

const K_PLAN = 'ccm.plan.v1';
const PENDING = new Set(['Scheduled', 'Approved']);
const CRON_FROM = '08:00';   // publish.yml: har 15 daqiqada, Toshkent 08:07 – 21:52
const CRON_TO = '21:45';
const MAX_DAYS = 3650;
const MAX_PERIODS = 12;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const COLORS = { 1: '#d64545', 2: '#2f7fd1', 3: '#2e9e5b', 4: '#7a5bd6', 5: '#c8102e', 6: '#d08a1a' };

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const lvlOf = (p) => (p.type === 'hsk' ? Number(p.hsk_level || (String(p.id).match(/^hsk(\d)-/) || [])[1]) || 0 : 0);
const dk = (p) => (p.scheduled_at ? U.postKey(p) : null);
const tm = (p) => (p.scheduled_at ? U.postTime(p) : '');
const num = (p) => Number(String(p.id).split('-').pop()) || 0;
const fmtD = (k) => (k ? k.split('-').reverse().join('.') : '—');

function normTimes(txt) {
  const out = [];
  for (const raw of String(txt || '').split(/[\s,;]+/)) {
    if (!raw) continue;
    let t = raw.replace('.', ':');
    if (/^\d{1,2}$/.test(t)) t = `${t}:00`;
    if (/^\d:\d\d$/.test(t)) t = `0${t}`;
    if (TIME_RE.test(t) && !out.includes(t)) out.push(t);
  }
  return out.sort();
}

/** "Kamroq post" sinovi (config.json → trial) tugamagan bo'lsa — uning oxirgi kuni, aks holda null.
 *  Sinov kunlari qo'lda tuzilgan (har kuni har xil), shuning uchun rejaga kirmaydi va unga tegilmaydi. */
function trialEnd() {
  const t = getConfig().trial || {};
  return /^\d{4}-\d\d-\d\d$/.test(t.to || '') && t.to >= U.todayKey() ? t.to : null;
}
/** Reja eng erta qaysi kundan boshlanishi mumkin */
const floorKey = () => { const t = trialEnd(); return t ? U.addDays(t, 1) : U.todayKey(); };
const startKey = () => { const f = floorKey(); const t = U.addDays(U.todayKey(), 1); return f > t ? f : t; };

/* ---------- Hozirgi holat ---------- */

function levelStats() {
  const map = new Map();
  for (const p of state.posts) {
    const L = lvlOf(p);
    if (!L) continue;
    if (!map.has(L)) map.set(L, { L, total: 0, published: 0, pending: 0, end: null, first: null });
    const s = map.get(L);
    s.total++;
    if (p.status === 'Published') s.published++;
    else if (PENDING.has(p.status)) {
      s.pending++;
      const k = dk(p);
      if (k && (!s.end || k > s.end)) s.end = k;
      if (k && (!s.first || k < s.first)) s.first = k;
    }
  }
  return [...map.values()].sort((a, b) => a.L - b.L);
}

/** Hozirgi jadvaldan rejani tiklash: kunma-kun har darajaning vaqtlari; o'zgargan joyda yangi davr */
function deriveFromSchedule(fromKey, levels) {
  const byDay = new Map();
  const lastDay = {};
  for (const p of state.posts) {
    const L = lvlOf(p);
    if (!levels.includes(L) || !PENDING.has(p.status)) continue;
    const k = dk(p);
    if (!k || k < fromKey) continue;
    if (!byDay.has(k)) byDay.set(k, {});
    (byDay.get(k)[L] ||= []).push(tm(p));
    if (!lastDay[L] || k > lastDay[L]) lastDay[L] = k;
  }
  const days = [...byDay.keys()].sort();
  const periods = [];
  let prev = null;
  for (const d of days) {
    const sig = {};
    const day = byDay.get(d);
    for (const L of levels) {
      let t = [...new Set(day[L] || [])].sort();
      // daraja tugaydigan oxirgi kun to'liq bo'lmasligi mumkin — oldingi kun vaqtlari bilan hisoblaymiz
      // (boshqa daraja o'sha kuni egallagan vaqtlarni olmagan holda)
      if (prev && d === lastDay[L] && prev[L] && t.length < prev[L].length) {
        const busy = new Set(levels.filter((x) => x !== L).flatMap((x) => day[x] || []));
        const full = prev[L].filter((x) => !busy.has(x));
        if (t.every((x) => full.includes(x))) t = full;
      }
      sig[L] = t;
    }
    const s = JSON.stringify(sig);
    if (!prev || s !== JSON.stringify(prev)) {
      if (periods.length >= MAX_PERIODS) break;
      periods.push({ start: d, levels: Object.fromEntries(levels.map((L) => [L, sig[L].join(', ')])) });
    }
    prev = sig;
  }
  if (!periods.length) periods.push({ start: fromKey, levels: Object.fromEntries(levels.map((L) => [L, ''])) });
  periods[0].start = fromKey;
  // tugagan daraja vaqtlari boshqasiga o'tgan joylar — "bo'shagan vaqt o'tsin" bilan bir xil natija beradi
  return periods;
}

export function defaultPlan() {
  const levels = levelStats().filter((s) => s.pending).map((s) => s.L);
  const from = startKey();
  return { auto: true, from, include: levels, reflow: false, periods: deriveFromSchedule(from, levels) };
}

function loadPlan() {
  try {
    const p = JSON.parse(localStorage.getItem(K_PLAN) || 'null');
    if (p && !p.auto && Array.isArray(p.periods) && p.periods.length && p.from && p.from >= floorKey()) return p;
  } catch { /* */ }
  return defaultPlan();
}
function savePlan(plan) { try { localStorage.setItem(K_PLAN, JSON.stringify(plan)); } catch { /* */ } }

/* ---------- Hisoblash ---------- */

export function computePlan(plan) {
  const inc = [...plan.include].sort((a, b) => a - b);
  const from = plan.from;
  const queues = {};
  for (const L of inc) queues[L] = [];
  for (const p of state.posts) {
    const L = lvlOf(p);
    if (!queues[L] || !PENDING.has(p.status)) continue;
    const k = dk(p);
    if (k && k < from) continue;
    queues[L].push(p);
  }
  for (const L of inc) {
    queues[L].sort((a, b) => (a.scheduled_at || '9').localeCompare(b.scheduled_at || '9') || num(a) - num(b));
  }
  const periods = plan.periods.map((p, i) => ({
    start: i === 0 ? from : p.start,
    times: Object.fromEntries(inc.map((L) => [L, normTimes(p.levels[L])])),
  })).sort((a, b) => a.start.localeCompare(b.start));

  const warn = [];
  // bitta davrda ikki daraja bir vaqtni olgan bo'lsa
  periods.forEach((per, i) => {
    const seen = {};
    for (const L of inc) {
      for (const t of per.times[L]) {
        if (seen[t]) warn.push(`${i + 1}-davr: ${t} vaqti HSK${seen[t]} va HSK${L} da takrorlangan`);
        seen[t] = L;
        if (t < CRON_FROM || t > CRON_TO) warn.push(`${t} — kanal avtomatik faqat ${CRON_FROM}–${CRON_TO} oralig'ida yuboradi`);
      }
    }
  });

  const now = Date.now() + 10 * 60000;
  const assign = new Map();
  const ends = {};
  const counts = {};
  const left = Object.fromEntries(inc.map((L) => [L, queues[L].length]));
  const pos = Object.fromEntries(inc.map((L) => [L, 0]));
  let d = from;
  let pi = 0;
  for (let day = 0; day < MAX_DAYS; day++, d = U.addDays(d, 1)) {
    while (pi + 1 < periods.length && periods[pi + 1].start <= d) pi++;
    const per = periods[pi];
    const active = inc.filter((L) => pos[L] < left[L]);
    if (!active.length) break;
    const today = {};
    for (const L of inc) today[L] = [...per.times[L]];
    if (plan.reflow) {
      const freed = inc.filter((L) => pos[L] >= left[L]).flatMap((L) => today[L]).sort();
      freed.forEach((t, i) => today[active[i % active.length]].push(t));
    }
    // kelgusida vaqt bo'lmasa — qolgan postlar joylashmaydi
    const anyTime = active.some((L) => today[L].length);
    if (!anyTime && pi === periods.length - 1) break;
    for (const L of active) {
      for (const t of today[L].sort()) {
        if (pos[L] >= left[L]) break;
        if (U.parse(U.toISO(d, t)).getTime() <= now) continue;
        const p = queues[L][pos[L]++];
        assign.set(p.id, U.toISO(d, t));
        ends[L] = d;
        counts[`${d}|${t}`] = (counts[`${d}|${t}`] || 0) + 1;
      }
    }
  }
  const stuck = inc.filter((L) => pos[L] < left[L]).map((L) => ({ L, n: left[L] - pos[L] }));
  for (const s of stuck) warn.push(`HSK${s.L}: ${s.n} ta post joylashmadi — bu darajaga vaqt bering yoki "bo'shagan vaqtlar o'tsin" ni yoqing`);

  // rejadan tashqaridagi postlar bilan bir vaqtga tushganlar
  let clash = 0;
  for (const p of state.posts) {
    if (!PENDING.has(p.status) || !p.scheduled_at || assign.has(p.id)) continue;
    if (inc.includes(lvlOf(p)) && dk(p) >= from) continue;
    if (counts[`${dk(p)}|${tm(p)}`]) clash++;
  }
  for (const s of state.server.series || []) {
    if (s.status === 'Published' || !s.scheduled_at) continue;
    const k = `${U.postKey(s)}|${U.postTime(s)}`;
    if (counts[k]) clash++;
  }
  if (clash) warn.push(`${clash} ta boshqa post (yoki seriya) rejadagi vaqt bilan bir xil daqiqaga tushadi — ular ketma-ket yuboriladi`);
  return { assign, ends, warn, total: inc.reduce((a, L) => a + left[L], 0), periods };
}

export function applyPlan(plan) {
  const r = computePlan(plan);
  const stamp = U.nowISO();
  let n = 0;
  for (const p of state.posts) {
    const at = r.assign.get(p.id);
    if (!at || at === p.scheduled_at) continue;
    p.scheduled_at = at;
    if (p.status === 'Approved') p.status = 'Scheduled';
    p.updated_at = stamp;
    n++;
  }
  persist();
  return { n, r };
}

/* ---------- Ko'rinish ---------- */

const SUGGEST = ['10:00', '12:00', '14:00', '18:00', '09:00', '11:00', '13:00', '15:00', '17:00', '19:00', '20:00', '21:00', '08:30', '16:00'];
function suggestTimes(per, L, n, levels) {
  const used = new Set(levels.filter((x) => x !== L).flatMap((x) => normTimes(per.levels[x])));
  const mine = normTimes(per.levels[L]).filter((t) => !used.has(t));
  for (const t of SUGGEST) {
    if (mine.length >= n) break;
    if (!used.has(t) && !mine.includes(t) && t !== '16:00' && t !== '16:30') mine.push(t);
  }
  return mine.slice(0, n).sort();
}

export function renderSchedule(el, h) {
  let plan = loadPlan();
  const stats = levelStats();
  const levels = stats.map((s) => s.L);
  for (const per of plan.periods) for (const L of levels) per.levels[L] ??= '';
  plan.include = plan.include.filter((L) => levels.includes(L));

  el.innerHTML = `
  <div class="page-head"><div><h1>Jadval rejasi <span class="zh">排期</span></h1>
    <p class="sub">Qaysi daraja chiqishini va kuniga nechtaligini tanlang. Vaqtlari va davomini tizim o'zi tuzadi, so'zlar tartibi saqlanadi.</p></div></div>
  <div class="card"><h3>⚡ Oson sozlash</h3><div id="sEasy"></div></div>
  <details class="card sch-adv" ${sessionStorage.getItem('ccm.adv') === '1' ? 'open' : ''}><summary><b>⚙️ Batafsil sozlash</b> <span class="muted small">— soatlarni va davrlarni qo'lda belgilash (shart emas)</span></summary>
  <div class="row mt"><button class="btn small" id="sReset">↺ Hozirgi jadvaldan olish</button></div>
  <div class="sch-sub"><h3>Hozirgi holat</h3><div id="sStats"></div></div>
  <div class="sch-sub">
    <h3>Reja</h3>
    <div class="row wrap sch-top">
      <label>Qaysi kundan<input type="date" id="sFrom" value="${plan.from}" min="${floorKey()}"></label>
      <div class="sch-inc"><span class="muted small">Rejaga kiradigan darajalar</span><div class="row wrap">${levels.map((L) => `
        <label class="sch-chk"><input type="checkbox" data-inc="${L}" ${plan.include.includes(L) ? 'checked' : ''}><b style="color:${COLORS[L] || 'inherit'}">HSK${L}</b></label>`).join('')}</div></div>
      <label class="sch-chk wide"><input type="checkbox" id="sReflow" ${plan.reflow ? 'checked' : ''}>Daraja tugasa, uning vaqtlari qolgan darajalarga o'tsin</label>
    </div>
    <div id="sPeriods"></div>
    <div class="row"><button class="btn" id="sAdd">＋ Davr qo'shish</button>
      <span class="muted small">Masalan: 19-maydan HSK3 tugaydi — o'sha kundan yangi davr ochib, vaqtlarni qayta taqsimlang.</span></div>
    <p class="muted small">Vaqtlarni vergul bilan yozing (masalan <code>10:00, 14:30</code>) yoki − / + bilan sonini o'zgartiring. Kanal avtomatik ${CRON_FROM}–${CRON_TO} oralig'ida, har 15 daqiqada tekshirib yuboradi. 16:00 va 16:30 — seriyalar vaqti.</p>
  </div>
  <div class="sch-sub"><h3>Natija (oldindan ko'rish)</h3><div id="sResult"></div>
    <div class="row wrap mt">
      <button class="btn primary" id="sApply">✅ Jadvalni qo'llash</button>
      ${h.hasGh() ? '<button class="btn" id="sApplySave">☁️ Qo\'llash va repo\'ga saqlash</button>' : '<span class="muted small">Qo\'llagandan keyin <a href="#export">Eksport</a> sahifasidan posts.json ni repo\'ga yuklang.</span>'}
    </div></div></details>
  <div class="card"><h3>Seriyalar <span class="zh">系列</span></h3>
    <p class="muted small">Har bir seriya qaysi hafta kunlari va soatda chiqadi. Faqat hali chiqmagan postlar ko'chadi, tartib saqlanadi. ${h.hasGh() ? "Qo'llash bosilganda seriya fayli darhol repo'ga saqlanadi." : "GitHub kaliti kiritilmagan — o'zgargan fayl yuklab olinadi, uni GitHub'dagi data/series papkasiga joylaysiz."}</p>
    <div id="sSeries"></div></div>`;

  const statsBox = $('#sStats', el);
  const draw = () => {
    statsBox.innerHTML = `<div class="table-wrap"><table class="table small sch-table"><thead><tr><th>Daraja</th><th>Jami</th><th>Chiqqan</th><th>Navbatda</th><th>Hozir tugaydi</th><th>Reja bo'yicha</th></tr></thead><tbody>
      ${stats.map((s) => `<tr><td><b style="color:${COLORS[s.L] || 'inherit'}">HSK${s.L}</b></td><td>${s.total}</td><td>${s.published}</td><td>${s.pending}</td><td>${fmtD(s.end)}</td><td data-end="${s.L}">—</td></tr>`).join('')}
      </tbody></table></div>`;
    drawPeriods();
    drawResult();
  };

  function drawPeriods() {
    const box = $('#sPeriods', el);
    const inc = levels.filter((L) => plan.include.includes(L));
    box.innerHTML = plan.periods.map((per, i) => `
      <div class="sch-period" data-i="${i}">
        <div class="row sch-phead"><b>${i + 1}-davr</b>
          ${i === 0 ? `<span class="muted small">${fmtD(plan.from)} dan</span>` : `<label class="inline">boshlanishi<input type="date" data-start value="${per.start}" min="${plan.from}"></label>
          <button class="btn small ghost danger" data-del>✕ O'chirish</button>`}
          <span class="muted small sch-sum">kuniga ${inc.reduce((a, L) => a + normTimes(per.levels[L]).length, 0)} ta</span></div>
        ${inc.map((L) => {
          const n = normTimes(per.levels[L]).length;
          return `<div class="sch-lrow"><b style="color:${COLORS[L] || 'inherit'}">HSK${L}</b>
            <div class="sch-step"><button class="btn small" data-m="${L}">−</button><span class="sch-n">${n}</span><button class="btn small" data-p="${L}">+</button></div>
            <input class="sch-times" data-l="${L}" value="${U.esc(per.levels[L] || '')}" placeholder="to'xtatilgan (0 ta)"></div>`;
        }).join('')}
      </div>`).join('');
  }

  let timer = 0;
  function drawResult() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const r = computePlan(plan);
      const out = $('#sResult', el);
      for (const s of stats) {
        const c = $(`[data-end="${s.L}"]`, el);
        if (!c) continue;
        if (!plan.include.includes(s.L)) { c.textContent = "o'zgarmaydi"; c.className = 'muted'; continue; }
        const e = r.ends[s.L];
        c.innerHTML = e ? `<b>${fmtD(e)}</b>${s.end && e !== s.end ? ` <span class="muted small">(${e < s.end ? '⬆ ertaroq' : '⬇ kechroq'})</span>` : ''}` : '—';
      }
      // har davrning birinchi kuni namunasi
      const sample = r.periods.map((per, i) => {
        const inc = levels.filter((L) => plan.include.includes(L));
        const items = inc.flatMap((L) => per.times[L].map((t) => ({ t, L }))).sort((a, b) => a.t.localeCompare(b.t));
        return `<div class="sch-day"><span class="muted small">${i + 1}-davr · ${fmtD(per.start)}</span>
          ${items.length ? items.map((x) => `<span class="sch-chip" style="--c:${COLORS[x.L] || '#888'}">${x.t} · HSK${x.L}</span>`).join('') : '<span class="muted small">post yo\'q</span>'}</div>`;
      }).join('');
      const changed = [...r.assign].filter(([id, at]) => state.posts.find((p) => p.id === id)?.scheduled_at !== at).length;
      const stuck = r.warn.some((w) => w.includes('joylashmadi'));
      // Hozirgi jadval 12 davrga sig'maydigan darajada aralash bo'lsa: foydalanuvchi o'zgartirmaguncha hech narsa ko'chmaydi
      const mixed = plan.auto && changed > 0;
      out.innerHTML = mixed ? '<div class="msg ok">Hozirgi jadval kunma-kun har xil tuzilgan. Hammasi o\'z vaqtida chiqadi, bu yerda hech narsa qilish shart emas. Vaqtlarni o\'zgartirsangiz, natijasi shu yerda ko\'rinadi.</div>' : `${sample}
        <p class="small mt">Rejada <b>${r.total}</b> ta post · vaqti o'zgaradigani: <b>${changed}</b> ta.</p>
        ${r.warn.length ? [...new Set(r.warn)].slice(0, 8).map((w) => `<div class="msg warn">⚠️ ${U.esc(w)}</div>`).join('') : '<div class="msg ok">✅ To\'qnashuv yo\'q</div>'}
        ${stuck ? '<div class="msg err">Joylashmagan postlar bor, shuning uchun qo\'llab bo\'lmaydi. Shu darajaga vaqt bering yoki uni yuqoridagi belgidan chiqaring.</div>' : ''}`;
      const off = !changed || mixed || stuck;
      $('#sApply', el).disabled = off;
      const s2 = $('#sApplySave', el); if (s2) s2.disabled = off;
    }, 120);
  }

  const save = () => { plan.auto = false; savePlan(plan); };
  el.addEventListener('input', (e) => {
    const t = e.target;
    if (t.closest('#sSeries, #sEasy')) return;
    const per = plan.periods[Number(t.closest('[data-i]')?.dataset.i)];
    if (t.matches('.sch-times')) {
      per.levels[t.dataset.l] = t.value;
      const n = normTimes(t.value).length;
      t.parentElement.querySelector('.sch-n').textContent = n;
    } else if (t.matches('[data-start]')) {
      per.start = t.value;
    } else return;
    save(); drawResult();
  });
  el.addEventListener('change', (e) => {
    const t = e.target;
    if (t.closest('#sSeries, #sEasy')) return;
    if (t.id === 'sFrom') {
      if (!t.value) return;
      plan.from = t.value < floorKey() ? floorKey() : t.value;
      t.value = plan.from;
      plan.periods = plan.periods.filter((p, i) => i === 0 || p.start > plan.from);
    } else if (t.dataset.inc) {
      const L = Number(t.dataset.inc);
      plan.include = t.checked ? [...new Set([...plan.include, L])] : plan.include.filter((x) => x !== L);
    } else if (t.id === 'sReflow') {
      plan.reflow = t.checked;
    } else if (t.matches('.sch-times')) {
      const per = plan.periods[Number(t.closest('[data-i]').dataset.i)];
      per.levels[t.dataset.l] = normTimes(t.value).join(', ');
      t.value = per.levels[t.dataset.l];
      save(); drawPeriods(); drawResult(); return;
    } else if (t.matches('[data-start]')) {
      plan.periods.sort((a, b) => (a === plan.periods[0] ? -1 : b === plan.periods[0] ? 1 : a.start.localeCompare(b.start)));
    } else return;
    save(); drawPeriods(); drawResult();
  });
  el.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b || b.closest('#sSeries, #sEasy')) return;
    const box = b.closest('[data-i]');
    const per = box ? plan.periods[Number(box.dataset.i)] : null;
    if (b.dataset.m || b.dataset.p) {
      const L = Number(b.dataset.m || b.dataset.p);
      const cur = normTimes(per.levels[L]);
      if (b.dataset.m) cur.pop();
      per.levels[L] = (b.dataset.p ? suggestTimes(per, L, cur.length + 1, levels) : cur).join(', ');
      save(); drawPeriods(); drawResult();
    } else if (b.hasAttribute('data-del')) {
      plan.periods.splice(Number(box.dataset.i), 1);
      save(); drawPeriods(); drawResult();
    } else if (b.id === 'sAdd') {
      if (plan.periods.length >= MAX_PERIODS) { h.toast(`Ko'pi bilan ${MAX_PERIODS} ta davr`, 'warn'); return; }
      const last = plan.periods[plan.periods.length - 1];
      const start = U.addDays(last.start > plan.from ? last.start : plan.from, 30);
      plan.periods.push({ start, levels: { ...last.levels } });
      save(); drawPeriods(); drawResult();
    } else if (b.id === 'sReset') {
      plan = defaultPlan(); savePlan(plan); h.rerender();
    } else if (b.id === 'sApply' || b.id === 'sApplySave') {
      const r = computePlan(plan);
      if (r.warn.some((w) => w.includes('joylashmadi'))) { h.toast("Joylashmagan postlar bor — avval ularga vaqt bering", 'bad'); return; }
      const msg = `${plan.include.map((L) => `HSK${L}`).join(', ')} postlarining vaqti ${fmtD(plan.from)} dan boshlab qayta taqsimlansinmi?`;
      if (!await h.confirmBox(msg, b.id === 'sApply' ? 'Qo\'llash' : 'Qo\'llash va saqlash')) return;
      const { n } = applyPlan(plan);
      h.updateChrome();
      if (b.id === 'sApplySave') {
        b.disabled = true; b.textContent = '⏳ Saqlanmoqda…';
        try {
          await h.saveToRepo(`Jadval: ${n} ta postning vaqti o'zgardi (${plan.include.map((L) => `HSK${L}`).join(', ')})`);
          h.toast(`✅ ${n} ta post qayta joylandi va repo'ga saqlandi`);
        } catch (err) { h.toast(err.message, 'bad'); }
      } else {
        h.toast(`✅ ${n} ta post qayta joylandi. Endi Eksport → Repo'ga saqlash`);
      }
      h.rerender();
    }
  });
  draw();
  $('.sch-adv', el).addEventListener('toggle', (e) => { try { sessionStorage.setItem('ccm.adv', e.target.open ? '1' : '0'); } catch { /* */ } });
  renderEasy($('#sEasy', el), h, { from: startKey(), min: floorKey(),
    floor: trialEnd() ? `<div class="msg ok">🧪 «${U.esc((getConfig().trial || {}).title || 'Kamroq post sinovi')}» ${fmtD(trialEnd())} gacha davom etadi, o'sha kunlarga tegilmaydi. O'zgarishlar ${fmtD(floorKey())} dan boshlanadi.</div>` : '' });
  renderSeriesSchedule($('#sSeries', el), h);
}

/* ---------- Seriyalar jadvali ---------- */
// Har bir seriya fayli: qaysi hafta kunlari, qaysi soat(lar)da. Chiqmagan postlar tartib bilan qayta joylanadi.
const WD = ['Du', 'Se', 'Ch', 'Pa', 'Ju', 'Sh', 'Ya'];   // U.dowOf: 0 = Dushanba
const K_SPLAN = 'ccm.splan.v1';

function seriesGroups(seriesPosts, SERIES_TYPES) {
  const g = new Map();
  for (const p of seriesPosts) {
    if (p.type === 'toc') continue;
    const f = p._series;
    if (!g.has(f)) {
      const t = SERIES_TYPES[p.type] || {};
      g.set(f, { file: f, type: p.type, name: `${t.emoji || '▫️'} ${t.uz || p.type}`, all: [], pending: [] });
    }
    const x = g.get(f);
    x.all.push(p);
    if (p.status !== 'Published' && p.status !== 'Skipped' && p.scheduled_at) x.pending.push(p);
  }
  // hali posti yo'q (yangi yaratilgan) seriyalar ham ko'rinsin
  for (const [k, t] of Object.entries(SERIES_TYPES)) if (t.custom && !g.has(k)) g.set(k, { file: k, type: k, name: `${t.emoji || '▫️'} ${t.uz || k}`, all: [], pending: [] });
  for (const x of g.values()) {
    x.pending.sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at) || String(a.id).localeCompare(String(b.id)));
    // hozirgi naqsh: hafta kunlari va vaqtlar (kelgusi postlardan)
    const days = new Set();
    const times = new Map();
    for (const p of x.pending) { days.add(U.dowOf(U.postKey(p))); times.set(U.postTime(p), (times.get(U.postTime(p)) || 0) + 1); }
    const perDay = Math.max(1, ...[...x.pending.reduce((m, p) => m.set(U.postKey(p), (m.get(U.postKey(p)) || 0) + 1), new Map()).values()]);
    x.days = [...days].sort();
    x.times = [...times].sort((a, b) => b[1] - a[1]).slice(0, perDay).map(([t]) => t).sort();
    // necha haftada bir marta: ketma-ket kunlar orasidagi farqdan (masalan, 14 kun → 2 hafta)
    const uniq = [...new Set(x.pending.map((p) => U.postKey(p)))];
    const gaps = uniq.slice(1).map((k, i) => (Date.parse(k) - Date.parse(uniq[i])) / 86400000);
    const perWeekday = x.days.length === 1 && gaps.length && gaps.every((g) => g % 7 === 0);
    x.every = perWeekday ? Math.max(1, Math.min(8, Math.round(gaps.sort((a, b) => a - b)[Math.floor(gaps.length / 2)] / 7))) : 1;
    x.end = x.pending.length ? U.postKey(x.pending[x.pending.length - 1]) : null;
    x.first = x.pending.length ? U.postKey(x.pending[0]) : null;
  }
  return [...g.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Seriya postlariga yangi vaqtlar: from kunidan boshlab, tanlangan hafta kunlari × vaqtlar */
export function computeSeries(group, rule) {
  const from = rule.from;
  const times = normTimes(rule.times);
  const days = new Set(rule.days);
  const keep = group.pending.filter((p) => U.postKey(p) < from);
  const queue = group.pending.filter((p) => U.postKey(p) >= from);
  const assign = new Map();
  if (!times.length || !days.size) return { assign, end: null, stuck: queue.length, keep: keep.length };
  const now = Date.now() + 10 * 60000;
  const every = Math.max(1, Number(rule.every) || 1);
  // hafta hisobi: navbatdagi birinchi postning haftasidan (hozirgi ritm saqlanadi)
  const monday = (k) => U.addDays(k, -U.dowOf(k));
  const anchor = monday(queue.length ? U.postKey(queue[0]) : from);
  let d = from;
  let i = 0;
  for (let n = 0; n < MAX_DAYS && i < queue.length; n++, d = U.addDays(d, 1)) {
    if (!days.has(U.dowOf(d))) continue;
    const wk = Math.round((Date.parse(monday(d)) - Date.parse(anchor)) / (7 * 86400000));
    if (((wk % every) + every) % every !== 0) continue;
    for (const t of times) {
      if (i >= queue.length) break;
      const iso = U.toISO(d, t);
      if (U.parse(iso).getTime() <= now) continue;
      assign.set(queue[i++].id, iso);
    }
  }
  const last = [...assign.values()].pop();
  return { assign, end: last ? last.slice(0, 10) : null, stuck: queue.length - i, keep: keep.length };
}

export function renderSeriesSchedule(box, h) {
  const groups = seriesGroups(h.seriesPosts(), h.SERIES_TYPES);
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(K_SPLAN) || '{}') || {}; } catch { /* */ }
  const from0 = startKey();
  const rules = {};
  for (const g of groups) {
    const s = saved[g.file];
    rules[g.file] = s && s.from >= floorKey() ? s : { from: from0, days: g.days.length ? g.days : [0, 2, 4], times: g.times.join(', ') || '16:30', every: g.every || 1 };
  }
  const keepRules = () => { try { localStorage.setItem(K_SPLAN, JSON.stringify(rules)); } catch { /* */ } };
  // HSK va boshqa seriyalar band qilgan daqiqalar (to'qnashuv ogohlantirishi uchun)
  const busy = (exceptFile) => {
    const m = new Map();
    for (const p of state.posts) if (PENDING.has(p.status) && p.scheduled_at) m.set(`${dk(p)}|${tm(p)}`, p.type === 'hsk' ? `HSK${lvlOf(p)}` : p.type);
    for (const g of groups) if (g.file !== exceptFile) for (const p of g.pending) m.set(`${U.postKey(p)}|${U.postTime(p)}`, g.name);
    return m;
  };

  box.innerHTML = groups.length ? `<div class="table-wrap"><table class="table small sch-table sch-series"><thead><tr>
      <th>Seriya</th><th>Navbatda</th><th>Kunlar</th><th>Har</th><th>Vaqt</th><th>Qaysi kundan</th><th>Tugashi</th><th></th></tr></thead><tbody>
    ${groups.map((g) => {
      const r = rules[g.file];
      return `<tr data-f="${U.esc(g.file)}"><td><b>${U.esc(g.name)}</b><div class="muted small">${g.all.length} ta · hozir: ${g.days.map((x) => WD[x]).join(', ') || '—'} ${g.times.join(', ')}${g.every > 1 ? `, ${g.every} haftada` : ''}</div></td>
        <td>${g.pending.length}</td>
        <td><div class="sch-wd">${WD.map((w, i) => `<label><input type="checkbox" data-wd="${i}" ${r.days.includes(i) ? 'checked' : ''}>${w}</label>`).join('')}</div></td>
        <td><select data-se2>${[1, 2, 3, 4].map((n) => `<option value="${n}" ${Number(r.every || 1) === n ? 'selected' : ''}>${n === 1 ? 'har hafta' : `${n} haftada`}</option>`).join('')}</select></td>
        <td><input class="sch-stimes" data-st value="${U.esc(r.times)}" placeholder="16:30"></td>
        <td><input type="date" data-sf value="${r.from}" min="${floorKey()}"></td>
        <td data-se></td>
        <td><button class="btn small" data-sapply ${g.pending.length ? '' : 'disabled'}>✅ Qo'llash</button></td></tr>${h.canAdd && h.canAdd(g.type) ? `<tr class="sch-addrow" data-type="${U.esc(g.type)}"><td colspan="8"><div class="sch-add"><button class="btn small" data-add="form" title="Formada qo'lda yozish">✍️ Qo'lda</button><button class="btn small ghost" data-add="prompt" title="AI uchun tayyor prompt">🤖 Prompt</button><button class="btn small ghost" data-add="import" title="AI javobidagi postlarni birdan qo'shish">📥 AI javobi</button></div></td></tr>` : ''}`;
    }).join('')}</tbody></table></div><div data-swarn></div>` : '<p class="muted">Seriya topilmadi.</p>';

  const refresh = (tr) => {
    const g = groups.find((x) => x.file === tr.dataset.f);
    const r = rules[g.file];
    const res = computeSeries(g, r);
    const changed = [...res.assign].filter(([id, at]) => g.pending.find((p) => p.id === id)?.scheduled_at !== at).length;
    const b = busy(g.file);
    const clash = [...res.assign.values()].filter((at) => b.has(`${at.slice(0, 10)}|${at.slice(11, 16)}`)).length;
    const bad = normTimes(r.times).filter((t) => t < CRON_FROM || t > CRON_TO);
    if (!touched.has(g.file) && changed) {
      // hozirgi jadval qo'lda (aralash) tuzilgan — foydalanuvchi o'zgartirmaguncha hech narsa ko'chmaydi
      tr.querySelector('[data-se]').innerHTML = `${fmtD(g.end)}<div class="muted small">hozirgi jadval aralash (qo'lda tuzilgan) — kun/vaqtni o'zgartirsangiz, qayta taqsimlanadi</div>`;
      tr.querySelector('[data-sapply]').disabled = true;
      return { g, res, changed: 0 };
    }
    tr.querySelector('[data-se]').innerHTML = `${fmtD(res.end || g.end)}${res.end && g.end && res.end !== g.end ? ` <span class="muted small">(${res.end < g.end ? '⬆' : '⬇'})</span>` : ''}
      <div class="muted small">${changed ? `${changed} ta ko'chadi` : "o'zgarish yo'q"}${clash ? ` · ⚠️ ${clash} ta to'qnashuv` : ''}${res.stuck ? ` · ⚠️ ${res.stuck} ta joylashmadi` : ''}${bad.length ? ` · ⚠️ ${bad.join(', ')} kanal vaqtidan tashqari` : ''}</div>`;
    tr.querySelector('[data-sapply]').disabled = !changed || res.stuck > 0;
    return { g, res, changed };
  };
  const touched = new Set();
  $$('tr[data-f]', box).forEach(refresh);

  box.addEventListener('input', (e) => {
    const tr = e.target.closest('tr[data-f]');
    if (!tr) return;
    touched.add(tr.dataset.f);
    const r = rules[tr.dataset.f];
    if (e.target.matches('[data-wd]')) r.days = $$('[data-wd]', tr).filter((c) => c.checked).map((c) => Number(c.dataset.wd));
    else if (e.target.matches('[data-st]')) r.times = e.target.value;
    else if (e.target.matches('[data-se2]')) r.every = Number(e.target.value) || 1;
    else if (e.target.matches('[data-sf]') && e.target.value) r.from = e.target.value < floorKey() ? floorKey() : e.target.value;
    keepRules(); refresh(tr);
  });
  box.addEventListener('change', (e) => { if (e.target.matches('[data-se2]')) e.target.dispatchEvent(new Event('input', { bubbles: true })); });
  box.addEventListener('click', async (e) => {
    const ad = e.target.closest('[data-add]');
    if (ad) return h.addPost(ad.dataset.add, ad.closest('[data-type]').dataset.type);
    const b = e.target.closest('[data-sapply]');
    if (!b) return;
    const tr = b.closest('tr[data-f]');
    const { g, res, changed } = refresh(tr);
    if (!changed) return;
    const r = rules[g.file];
    if (!await h.confirmBox(`${g.name}: ${changed} ta postning vaqti o'zgarsinmi? (${r.days.map((x) => WD[x]).join(', ')}${Number(r.every) > 1 ? `, ${r.every} haftada bir` : ''} · ${normTimes(r.times).join(', ')}, ${fmtD(r.from)} dan)`, "Qo'llash")) return;
    const file = `data/series/${g.file}.json`;
    if (!h.hasGh()) {
      // tokensiz: o'zgargan faylni yuklab olish — GitHub'ga qo'lda joylanadi
      const doc = await (await fetch(`${file}?t=${Date.now()}`, { cache: 'no-store' })).json();
      for (const p of doc.posts || []) if (res.assign.has(p.id)) p.scheduled_at = res.assign.get(p.id);
      U.download(`${g.file}.json`, JSON.stringify(doc, null, 1));
      h.toast(`${g.file}.json yuklab olindi — GitHub'da data/series papkasiga joylang`);
      return;
    }
    b.disabled = true; b.textContent = '⏳';
    try {
      await h.ghUpdate(file, (doc) => {
        let n = 0;
        for (const p of doc.posts || []) {
          const at = res.assign.get(p.id);
          if (at && p.scheduled_at !== at) { p.scheduled_at = at; n++; }
        }
        return n > 0;
      }, `Jadval: ${g.name} — ${changed} ta post vaqti o'zgardi`, { posts: [] }, 1, false);
      for (const p of state.server.series || []) if (p._series === g.file && res.assign.has(p.id)) p.scheduled_at = res.assign.get(p.id);
      h.toast(`✅ ${g.name}: ${changed} ta post qayta joylandi va repo'ga saqlandi`);
      h.rerender();
    } catch (err) {
      h.toast(err.message, 'bad'); b.disabled = false; b.textContent = "✅ Qo'llash";
    }
  });
}
