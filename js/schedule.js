// ⏱ Jadval rejasi: har bir HSK darajasi uchun kuniga nechta post va qaysi vaqtda chiqishini qo'lda sozlash.
// Faqat "Rejalashtirilgan" HSK postlarining vaqti o'zgaradi; chiqqan postlarga tegilmaydi, tartib saqlanadi.
import { state, persist } from './storage.js';
import * as U from './utils.js';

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
  const from = U.addDays(U.todayKey(), 1);
  return { from, include: levels, reflow: false, periods: deriveFromSchedule(from, levels) };
}

function loadPlan() {
  try {
    const p = JSON.parse(localStorage.getItem(K_PLAN) || 'null');
    if (p && Array.isArray(p.periods) && p.periods.length && p.from) return p;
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
    <p class="sub">Har bir HSK darajasidan kuniga nechta va qaysi soatda chiqishini belgilang. Faqat hali chiqmagan postlar ko'chadi, so'zlar tartibi saqlanadi.</p></div>
    <div class="row"><button class="btn" id="sReset">↺ Hozirgi jadvaldan olish</button></div></div>
  <div class="card"><h3>Hozirgi holat</h3><div id="sStats"></div></div>
  <div class="card">
    <h3>Reja</h3>
    <div class="row wrap sch-top">
      <label>Qaysi kundan<input type="date" id="sFrom" value="${plan.from}" min="${U.todayKey()}"></label>
      <div class="sch-inc"><span class="muted small">Rejaga kiradigan darajalar</span><div class="row wrap">${levels.map((L) => `
        <label class="sch-chk"><input type="checkbox" data-inc="${L}" ${plan.include.includes(L) ? 'checked' : ''}><b style="color:${COLORS[L] || 'inherit'}">HSK${L}</b></label>`).join('')}</div></div>
      <label class="sch-chk wide"><input type="checkbox" id="sReflow" ${plan.reflow ? 'checked' : ''}>Daraja tugasa, uning vaqtlari qolgan darajalarga o'tsin</label>
    </div>
    <div id="sPeriods"></div>
    <div class="row"><button class="btn" id="sAdd">＋ Davr qo'shish</button>
      <span class="muted small">Masalan: 19-maydan HSK3 tugaydi — o'sha kundan yangi davr ochib, vaqtlarni qayta taqsimlang.</span></div>
    <p class="muted small">Vaqtlarni vergul bilan yozing (masalan <code>10:00, 14:30</code>) yoki − / + bilan sonini o'zgartiring. Kanal avtomatik ${CRON_FROM}–${CRON_TO} oralig'ida, har 15 daqiqada tekshirib yuboradi. 16:00 va 16:30 — seriyalar vaqti.</p>
  </div>
  <div class="card"><h3>Natija (oldindan ko'rish)</h3><div id="sResult"></div>
    <div class="row wrap mt">
      <button class="btn primary" id="sApply">✅ Jadvalni qo'llash</button>
      ${h.hasGh() ? '<button class="btn" id="sApplySave">☁️ Qo\'llash va repo\'ga saqlash</button>' : '<span class="muted small">Qo\'llagandan keyin <a href="#export">Eksport</a> sahifasidan posts.json ni repo\'ga yuklang.</span>'}
    </div></div>`;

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
      out.innerHTML = `${sample}
        <p class="small mt">Rejada <b>${r.total}</b> ta post · vaqti o'zgaradigani: <b>${changed}</b> ta.</p>
        ${r.warn.length ? [...new Set(r.warn)].slice(0, 8).map((w) => `<div class="msg warn">⚠️ ${U.esc(w)}</div>`).join('') : '<div class="msg ok">✅ To\'qnashuv yo\'q</div>'}`;
      $('#sApply', el).disabled = !changed;
      const s2 = $('#sApplySave', el); if (s2) s2.disabled = !changed;
    }, 120);
  }

  const save = () => savePlan(plan);
  el.addEventListener('input', (e) => {
    const t = e.target;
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
    if (t.id === 'sFrom') {
      if (!t.value) return;
      plan.from = t.value < U.todayKey() ? U.todayKey() : t.value;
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
    if (!b) return;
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
      plan = defaultPlan(); save(); h.rerender();
    } else if (b.id === 'sApply' || b.id === 'sApplySave') {
      const r = computePlan(plan);
      const stuck = r.warn.some((w) => w.includes('joylashmadi'));
      const msg = `${plan.include.map((L) => `HSK${L}`).join(', ')} postlarining vaqti ${fmtD(plan.from)} dan boshlab qayta taqsimlansinmi?${stuck ? ' Diqqat: ba\'zi postlar joylashmaydi — ularning eski vaqti qoladi.' : ''}`;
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
}
