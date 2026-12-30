// 📸 Instagram (@learnwithdoggy): kunlik Reels va storislar. Sozlama va holat — data/instagram.json, so'zlar — data/instagram_pool.json.
// Tanlash tartibi scripts/instagram.py → next_reel() / next_stories() bilan bir xil bo'lishi shart.
import * as U from './utils.js';

const F = 'data/instagram.json';
const LV = (id) => `HSK ${id[3]}`;
export const shortUz = (s) => String(s || '').replace(/\([^)]*\)/g, '').split(/[,;/]/)[0].trim();
const dayOf = (at) => new Date(Date.parse(at) + 5 * 3600e3).toISOString().slice(0, 10);   // Toshkent kuni

/** Keyingi n kunlik Reels: [{day, w}] */
export function planReels(d, pool, n, from) {
  const used = new Set([...d.posted.map((x) => x.id), ...(d.skip || [])]); const by = new Map(pool.words.map((w) => [w.id, w]));
  const q = (d.queue || []).filter((i) => !used.has(i)); const out = [];
  for (let k = 0; k < n; k++) {
    const day = U.addDays(from, k); const free = pool.words.filter((w) => !used.has(w.id));
    let w = free.find((x) => x.on === day);
    if (!w && q.length) { const i = q.shift(); w = by.get(i) || { id: i }; w = { ...w, q: true }; }
    if (!w) w = free.find((x) => !x.on || x.on < day);
    if (!w) break;
    used.add(w.id); const qi = q.indexOf(w.id); if (qi >= 0) q.splice(qi, 1);
    out.push({ day, w });
  }
  return out;
}

/** Keyingi n kunlik storislar: har kuni bitta soha → [{day, t, words}] */
export function planStories(d, pool, n, from) {
  const skip = new Set(d.skip || []); const cnt = new Map(); for (const x of d.stories || []) cnt.set(x.id, (cnt.get(x.id) || 0) + 1);
  const words = pool.words.filter((w) => !skip.has(w.id)); const keys = Object.keys(pool.topics); const per = (d.story || {}).count || 3;
  let last = (d.stories || []).length ? d.stories[d.stories.length - 1].t : null; const out = [];
  for (let k = 0; k < n && words.length; k++) {
    const m = Math.min(...words.map((w) => cnt.get(w.id) || 0)); const i = keys.indexOf(last) + 1; let ws = [];
    for (const t of [...keys.slice(i), ...keys.slice(0, i)]) { ws = words.filter((w) => w.t === t && (cnt.get(w.id) || 0) === m).slice(0, per); if (ws.length) break; }
    ws.forEach((w) => cnt.set(w.id, (cnt.get(w.id) || 0) + 1)); last = ws[0].t; out.push({ day: U.addDays(from, k), t: last, words: ws });
  }
  return out;
}

export async function renderInstagram(el, h) {
  const head = (extra = '') => `<div class="page-head"><div><h1>📸 Instagram <span class="zh">@learnwithdoggy</span></h1>
    <p class="sub">Reels va storislar o'zi tayyorlanib, o'zi chiqadi. Kompyuter o'chiq bo'lsa ham ishlaydi.</p></div>
    <div class="row"><a class="btn ghost" href="https://www.instagram.com/learnwithdoggy/" target="_blank" rel="noopener">↗ Sahifani ochish</a>${extra}</div></div>`;
  el.innerHTML = head() + '<div class="card empty">Yuklanmoqda…</div>';
  let d; let pool;
  try {
    const raw = async (p) => { const r = await fetch(`${h.rawUrl(p)}?t=${Date.now()}`, { cache: 'no-store' }); if (!r.ok) throw new Error(`${p}: HTTP ${r.status}`); return r.json(); };
    [d, pool] = await Promise.all([h.hasGh() ? h.ghRead(F).then((x) => x.data) : raw(F), raw('data/instagram_pool.json')]);
  } catch (e) { el.querySelector('.card').textContent = `⚠️ ${e.message}`; return; }
  const P = new Map(h.posts().map((p) => [p.id, p])); const W = new Map(pool.words.map((w) => [w.id, w])); const bad = new Set(pool.bad || []);
  const info = (id) => { const p = P.get(id) || {}; const w = W.get(id) || {}; return { hanzi: p.hanzi || id, pinyin: p.pinyin || '', uz: w.uz || shortUz(p.translation_uz), topic: w.t ? pool.topics[w.t] : null }; };
  const img = (id) => `<img class="ig-th" loading="lazy" alt="" src="${U.esc(h.rawUrl(`assets/doggy/raw/${id}.jpg`))}">`;
  const today = U.todayKey();
  let shown = 7; let st; let dirty = false;
  const reset = () => { st = { r: d.enabled !== false, rt: d.time || '19:30', s: !!(d.story || {}).enabled, tt: (d.story || {}).time || '12:00', n: (d.story || {}).count || 3 }; dirty = false; };
  reset();

  el.innerHTML = head() + `<div class="stats ig-stats" id="igStats"></div>
  <div class="grid-2"><div>
    <div class="card"><h3>Qachon chiqadi</h3>
      <div class="ig-set"><label class="ez-sw"><input type="checkbox" id="igR" aria-label="Reels yoqilgan"><i></i></label><div><b>🎬 Reels</b><small>kuniga 1 ta</small></div><input type="time" id="igRt" min="08:15" max="21:45" aria-label="Reels vaqti"></div>
      <div class="ig-set"><label class="ez-sw"><input type="checkbox" id="igS" aria-label="Storis yoqilgan"><i></i></label><div><b>📱 Storis</b><small>kuniga <select id="igN" aria-label="Storis soni">${[1, 2, 3, 4, 5].map((n) => `<option>${n}</option>`).join('')}</select> ta, bitta sohadan</small></div><input type="time" id="igSt" min="08:15" max="21:45" aria-label="Storis vaqti"></div>
      <div class="row wrap mt"><button class="btn primary" id="igSave" disabled>${h.hasGh() ? '☁️ Saqlash' : '🔑 GitHub kaliti kerak'}</button><span class="muted small" id="igMsg"></span></div></div>
    <div class="card mt"><h3>Keyingi Reels</h3><div id="igNext"></div>
      <button class="btn small ghost" id="igMore">Yana ko'rsatish</button></div>
    <div class="card mt"><h3>So'z qo'shish</h3><p class="muted small">Iyeroglif, pinyin yoki o'zbekcha yozing. Tanlangan so'z navbatning boshiga tushadi.</p>
      <input id="igFind" placeholder="masalan: 猫, mao yoki mushuk" autocomplete="off" aria-label="So'z qidirish"><div id="igRes"></div></div>
  </div><div>
    <div class="card"><h3>Keyingi storislar</h3><div id="igStory"></div></div>
    <div class="card mt" id="igHl"></div>
    <div class="card mt"><h3>Chiqqan Reels</h3><div id="igDone"></div></div>
  </div></div>`;
  const $ = (s) => el.querySelector(s);

  const line = (id, left, acts) => { const x = info(id); return `<div class="ig-row" data-id="${U.esc(id)}">${img(id)}<div class="ig-w"><b>${U.esc(x.hanzi)}</b> <span>${U.esc(x.uz)}</span><small>${left}${LV(id)}${x.topic ? ` · ${U.esc(x.topic[0])} ${U.esc(x.topic[1])}` : ''}</small></div><div class="ig-act">${acts}</div></div>`; };
  const drawSet = () => {
    $('#igR').checked = st.r; $('#igRt').value = st.rt; $('#igS').checked = st.s; $('#igSt').value = st.tt; $('#igN').value = st.n;
    const okT = (t) => t >= '08:15' && t <= '21:45'; const bad1 = (st.r && !okT(st.rt)) || (st.s && !okT(st.tt));
    $('#igSave').disabled = !dirty || bad1 || !h.hasGh();
    $('#igMsg').textContent = bad1 ? '⚠️ Vaqt 08:15 – 21:45 oralig\'ida bo\'lsin' : dirty ? "Saqlanmagan o'zgarish bor" : '15 daqiqagacha kechikishi mumkin';
  };
  const draw = () => {
    const rToday = d.posted.some((x) => dayOf(x.at) === today); const sToday = (d.stories || []).some((x) => dayOf(x.at) === today);
    const rFrom = rToday ? U.addDays(today, 1) : today; const plan = planReels(d, pool, shown, rFrom);
    const left = pool.words.filter((w) => !d.posted.some((x) => x.id === w.id) && !(d.skip || []).includes(w.id)).length;
    $('#igStats').innerHTML = [['Obunachi', (d.stats || {}).followers ?? '—', d.stats ? `yangilangan ${U.fmtDT(d.stats.at)}` : ''], ['Reels', d.posted.length, 'chiqqan'], ['Storis', (d.stories || []).length, 'chiqqan'], ["Zaxirada", left, `so'z · ${U.fmtDate(U.addDays(rFrom, left))} gacha`]]
      .map(([a, b, c]) => `<div class="stat"><span class="stat-label">${a}</span><b>${b}</b><small>${U.esc(c)}</small></div>`).join('');
    const w8 = h.hasGh() ? '' : 'disabled';
    $('#igNext').innerHTML = (st.r || dirty ? '' : '<p class="muted small">⏸ Reels o\'chirilgan, quyidagilar yoqilganda chiqadi.</p>') + plan.map(({ day, w }, i) => line(w.id, `${U.esc(U.fmtDate(day))}${w.on === day ? ' 🎉' : ''}${w.q ? ' 📌' : ''} · `,
      `${i ? `<button class="btn small ghost" data-top ${w8} title="Birinchi qilish" aria-label="Birinchi qilish">↑</button>` : `<button class="btn small" data-now ${w8}>▶ Hozir</button>`}<button class="btn small ghost" data-test ${w8} title="Namunani faqat o'zimga yuborish" aria-label="Namuna">🧪</button><button class="btn small ghost danger" data-skip ${w8} title="Bu so'z chiqmasin" aria-label="Olib tashlash">✕</button>`)).join('');
    $('#igMore').hidden = plan.length < shown;
    $('#igStory').innerHTML = planStories({ ...d, story: { count: st.n } }, pool, 5, sToday ? U.addDays(today, 1) : today).map((x) => `<div class="ig-day"><div><b>${U.esc(U.fmtDate(x.day))}</b><small>${U.esc(pool.topics[x.t].slice(0, 2).join(' '))}</small></div>${x.words.map((w) => `<figure>${img(w.id)}<figcaption>${U.esc(info(w.id).hanzi)}</figcaption></figure>`).join('')}</div>`).join('');
    const todo = (d.stories || []).filter((x) => !x.hl); const g = new Map();
    const cov = new Set((d.covers || []).filter((x) => !x.hl).map((x) => (/^hsk\d$/.test(x.k) ? LV(x.k) : (pool.topics[x.k] || []).slice(0, 2).join(' '))));   // sarlavha kartasi chiqqan
    for (const x of todo) for (const k of [LV(x.id), pool.topics[x.t] ? pool.topics[x.t].slice(0, 2).join(' ') : '']) if (k) g.set(k, [...(g.get(k) || []), info(x.id).hanzi]);
    $('#igHl').innerHTML = `<h3>Highlights'ga qo'shish ${todo.length ? `<span class="badge">${todo.length}</span>` : ''}</h3>
      <p class="muted small">Instagram buni dasturga ruxsat bermaydi, shuning uchun qo'lda: profilda <b>New</b> yoki mavjudini bosib turib <b>Edit → Stories</b>. Storislar arxivda saqlanadi, haftada bir marta yig'ib qo'shsa bo'ladi. 🗂 sarlavha kartasini muqova qiling.</p>
      ${g.size ? `<div class="ig-hl">${[...g].sort((a, b) => a[0].localeCompare(b[0])).map(([k, v]) => `<div><b>${U.esc(k)}</b><span>${cov.has(k) ? '🗂 sarlavha + ' : ''}${U.esc(v.join(' '))}</span></div>`).join('')}</div><button class="btn small" id="igHlOk" ${w8}>✅ Hammasini qo'shib bo'ldim</button>` : '<p>✅ Hammasi qo\'shilgan.</p>'}`;
    $('#igDone').innerHTML = [...d.posted].reverse().slice(0, 30).map((x) => line(x.id, `${U.esc(U.fmtDate(dayOf(x.at)))} · ❤️ ${x.likes ?? 0} 💬 ${x.comments ?? 0} · `, x.link ? `<a class="btn small ghost" href="${U.esc(x.link)}" target="_blank" rel="noopener">↗ Ochish</a>` : '')).join('') || '<div class="empty">Hali chiqmagan</div>';
    drawSet();
  };
  const find = () => {
    const flat = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f\s'’ʻ]/g, '').toLowerCase(); const q = flat($('#igFind').value); const box = $('#igRes');
    if (!q) { box.innerHTML = ''; return; }
    const done = new Set(d.posted.map((x) => x.id)); const hit = [];
    for (const p of P.values()) {
      if (!/^hsk\d-/.test(p.id) || p.status === 'Draft' || !(p.examples || []).length) continue;
      const uz = flat(info(p.id).uz); const py = flat(p.pinyin); const r = p.hanzi === $('#igFind').value.trim() || uz === q || py === q ? 0 : uz.startsWith(q) || py.startsWith(q) || p.hanzi.includes(q) ? 1 : uz.includes(q) ? 2 : 9;
      if (r < 9) hit.push([r + (W.has(p.id) ? 0 : .5), p.id]);
    }
    box.innerHTML = hit.sort((a, b) => a[0] - b[0]).slice(0, 10).map(([, id]) => line(id, done.has(id) ? '✅ chiqqan · ' : bad.has(id) ? "⚠️ rasmi to'g'ri kelmagan · " : W.has(id) ? '' : "👀 rasmini tekshiring · ",
      `<button class="btn small" data-add ${done.has(id) || !h.hasGh() ? 'disabled' : ''}>＋ Navbatga</button>`)).join('') || '<p class="muted small">Topilmadi</p>';
    box.querySelectorAll('img').forEach((m) => m.addEventListener('error', () => { const b = m.closest('.ig-row').querySelector('[data-add]'); if (b) { b.disabled = true; b.textContent = "Rasmi yo'q"; } }));
  };
  const save = async (fn, msg, ok) => {
    try { let out; await h.ghUpdate(F, (c) => { fn(c); out = c; return true; }, `Instagram: ${msg} [skip ci]`); d = out; h.toast(ok); draw(); find(); return true; } catch (e) { h.toast(e.message, 'bad'); return false; }
  };
  const touch = () => { dirty = true; draw(); };
  el.addEventListener('change', (e) => {
    const t = e.target; if (t.id === 'igR') st.r = t.checked; else if (t.id === 'igS') st.s = t.checked; else if (t.id === 'igRt') st.rt = t.value; else if (t.id === 'igSt') st.tt = t.value; else if (t.id === 'igN') st.n = Number(t.value); else return;
    touch();
  });
  let tm; $('#igFind').addEventListener('input', () => { clearTimeout(tm); tm = setTimeout(find, 200); });
  el.addEventListener('click', async (e) => {
    const b = e.target.closest('button'); if (!b || b.disabled) return; const id = b.closest('[data-id]')?.dataset.id; const x = id && info(id);
    if (b.id === 'igMore') { shown += 14; draw(); return; }
    if (b.id === 'igSave') {
      b.disabled = true; b.textContent = '⏳ Saqlanmoqda…';
      const ok = await save((c) => { c.enabled = st.r; c.time = st.rt; c.story = { enabled: st.s, time: st.tt, count: st.n }; }, `Reels ${st.r ? st.rt : "o'chirildi"}, storis ${st.s ? `${st.tt} (${st.n} ta)` : "o'chirildi"}`, '✅ Saqlandi');
      b.textContent = '☁️ Saqlash'; if (ok) reset(); draw(); return;
    }
    if (b.id === 'igHlOk') { b.disabled = true; await save((c) => { for (const s of [...(c.stories || []), ...(c.covers || [])]) s.hl = 1; }, "storislar Highlights'ga qo'shildi", '✅ Belgilandi'); return; }
    if (!id) return;
    if (b.matches('[data-top], [data-add]')) { b.disabled = true; await save((c) => { c.queue = [id, ...(c.queue || []).filter((i) => i !== id)]; c.skip = (c.skip || []).filter((i) => i !== id); }, `navbat boshiga ${x.hanzi}`, `📌 ${x.hanzi} — navbat boshida`); }
    else if (b.matches('[data-skip]')) { b.disabled = true; await save((c) => { c.queue = (c.queue || []).filter((i) => i !== id); c.skip = [...new Set([...(c.skip || []), id])]; }, `${x.hanzi} olib tashlandi`, `${x.hanzi} olib tashlandi`); }
    else if (b.matches('[data-test]')) { b.disabled = true; try { await h.dispatch('reel.yml', { id, kind: 'reel', send: 'true' }); h.toast('🧪 2–3 daqiqada Telegramingizga keladi'); } catch (err) { h.toast(err.message, 'bad'); } setTimeout(() => { b.disabled = false; }, 8000); }
    else if (b.matches('[data-now]')) {
      const again = d.posted.some((y) => dayOf(y.at) === today);
      if (!(await h.confirmBox(`«${x.hanzi} — ${x.uz}» hozir @learnwithdoggy sahifasiga chiqsinmi?${again ? "\nBugun bitta Reels chiqqan, bu ikkinchisi bo'ladi." : `\nBugungi ${st.rt} dagi o'rniga hisoblanadi.`}`, '▶ Chiqarish'))) return;
      b.disabled = true; try { await h.dispatch('instagram.yml', { mode: 'reel', arg: id }); h.toast('▶ Tayyorlanmoqda, 3–4 daqiqada chiqadi va Telegramga havolasi keladi'); } catch (err) { h.toast(err.message, 'bad'); b.disabled = false; }
    }
  });
  draw();
}
