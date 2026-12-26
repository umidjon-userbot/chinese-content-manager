// GitHub orqali to'g'ridan-to'g'ri saqlash: token faqat shu brauzerda (localStorage) turadi.
// Kerakli fine-grained token: faqat shu repo · Contents: Read and write · (ixtiyoriy) Actions: Read and write.
import { state } from './storage.js';

const K_GH = 'ccm.gh.v1';
const API = 'https://api.github.com';

let MEM = '';   // Laoshi Zhuli Kabinetidan kelgan kalit (faqat xotirada)
export function setMemGh(t) { MEM = String(t || '').trim(); }
export function getGh() { try { return localStorage.getItem(K_GH) || MEM; } catch { return MEM; } }
export function setGh(t) { try { localStorage.setItem(K_GH, String(t).trim()); } catch { /* storage yo'q */ } }
export function clearGh() { try { localStorage.removeItem(K_GH); } catch { /* */ } }
export function hasGh() { return Boolean(getGh()); }

function repoPath() {
  const s = state.settings;
  if (!s.owner || !s.repo) throw new Error("Sozlamalarda GitHub foydalanuvchi va repo nomini kiriting");
  return `${API}/repos/${encodeURIComponent(s.owner)}/${encodeURIComponent(s.repo)}`;
}
const branch = () => state.settings.branch || 'main';

async function gh(url, init = {}) {
  const token = getGh();
  if (!token) throw new Error('GitHub token kiritilmagan (Sozlamalar)');
  const r = await fetch(url, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(init.headers || {}) },
  });
  if (r.status === 401) throw new Error("Token noto'g'ri yoki muddati tugagan");
  if (r.status === 403) throw new Error("Tokenga bu amal uchun ruxsat yo'q (Contents yoki Actions: Read and write kerak)");
  return r;
}

function b64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
function unb64(s) {
  const bin = atob(String(s).replace(/\n/g, ''));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

/** Tokenni tekshirish: repo'ni ko'radimi va yoza oladimi */
export async function testGh() {
  const r = await gh(repoPath());
  if (r.status === 404) throw new Error("Repo topilmadi — token shu repo uchun ochilganini tekshiring");
  const j = await r.json();
  return { name: j.full_name, push: await canWrite() };
}

/** Token haqiqatan yoza oladimi? (repo.permissions tokenning emas, hisobning huquqini ko'rsatadi — unga ishonib bo'lmaydi.)
 *  Ataylab noto'g'ri sha bilan yozib ko'ramiz: huquq bo'lsa GitHub 409 (sha mos emas) qaytaradi, bo'lmasa 403. Hech narsa o'zgarmaydi. */
async function canWrite() {
  const url = `${repoPath()}/contents/data/config.json`;
  const cur = await gh(`${url}?ref=${encodeURIComponent(branch())}`);
  if (!cur.ok) return false;
  const j = await cur.json();
  try {
    const r = await gh(url, { method: 'PUT', body: JSON.stringify({ message: 'probe', content: String(j.content).replace(/\n/g, ''), branch: branch(), sha: '0'.repeat(40) }), headers: { 'Content-Type': 'application/json' } });
    return r.status === 409 || r.status === 422;
  } catch (e) { if (/ruxsat yo'q/.test(e.message)) return false; throw e; }
}

/** Faylning hozirgi sha'si (katta fayllar uchun ham — papka ro'yxatidan) */
async function shaOf(path) {
  const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
  const name = path.slice(path.lastIndexOf('/') + 1);
  const r = await gh(`${repoPath()}/contents/${dir}?ref=${encodeURIComponent(branch())}`);
  if (!r.ok) return null;
  const it = (await r.json()).find((x) => x.name === name);
  return it ? it.sha : null;
}

/** Kichik JSON faylni o'qish (Pages keshisiz, hozirgi holat) */
export async function readJSON(path, fallback = null) {
  const r = await gh(`${repoPath()}/contents/${path}?ref=${encodeURIComponent(branch())}`);
  if (r.status === 404) return { data: fallback, sha: null };
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
  const j = await r.json();
  return { data: JSON.parse(unb64(j.content)), sha: j.sha };
}

/** Faylni yozish (commit). sha berilmasa — hozirgisi olinadi (ya'ni oxirgi versiya ustidan yoziladi) */
export async function writeFile(path, text, message, sha) {
  const body = { message, content: b64(text), branch: branch() };
  const cur = sha === undefined ? await shaOf(path) : sha;
  if (cur) body.sha = cur;
  const r = await gh(`${repoPath()}/contents/${path}`, { method: 'PUT', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
  if (r.status === 409 || r.status === 422) throw Object.assign(new Error("Fayl shu orada o'zgardi — qayta urinib ko'ring"), { conflict: true });
  if (!r.ok) throw new Error(`Saqlanmadi: HTTP ${r.status}`);
  const j = await r.json();
  record(path, message, j, Boolean(cur), false);
  return j;
}

/** Rasm kabi ikkilik faylni yozish (content — tayyor base64) */
export async function writeBinary(path, contentB64, message) {
  const body = { message, content: contentB64, branch: branch() };
  const cur = await shaOf(path);
  if (cur) body.sha = cur;
  const r = await gh(`${repoPath()}/contents/${path}`, { method: 'PUT', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
  if (!r.ok) throw new Error(`Rasm yuklanmadi: HTTP ${r.status}`);
  const j = await r.json();
  record(path, message, j, Boolean(cur), true);
  return j;
}

/* ---------- 🕘 Amallar tarixi: har bir saqlash — commit. Bekor qilish / qaytarish (shu brauzerda, oxirgi 150 ta) ---------- */
const K_HIST = 'ccm.history.v1';
let SILENT = false;   // bekor qilish/qaytarishning o'zi tarixga yozilmaydi
export function getHistory() { try { return JSON.parse(localStorage.getItem(K_HIST) || '[]'); } catch { return []; } }
function saveHistory(h) { try { localStorage.setItem(K_HIST, JSON.stringify(h.slice(0, 150))); } catch { /* */ } }
function record(path, message, res, existed, bin) {
  if (SILENT || !res || !res.commit) return;
  const h = getHistory();
  h.unshift({ id: res.commit.sha.slice(0, 12) + Date.now().toString(36), t: Date.now(), msg: message, path, bin,
    before: (res.commit.parents && res.commit.parents[0] && res.commit.parents[0].sha) || null, after: res.commit.sha,
    blob: res.content ? res.content.sha : null, existed, undone: false });
  saveHistory(h);
}
export function clearHistory() { saveHistory([]); }

/** Fayl mazmuni berilgan commit holatida: matn yoki base64. Fayl bo'lmasa — null */
async function contentAt(path, ref, bin) {
  const r = await gh(`${repoPath()}/contents/${path}?ref=${encodeURIComponent(ref)}`, { headers: { Accept: 'application/vnd.github.raw' } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
  if (!bin) return { text: await r.text() };
  const buf = new Uint8Array(await r.arrayBuffer());
  let s2 = ''; for (let i = 0; i < buf.length; i += 0x8000) s2 += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return { b64: btoa(s2) };
}
async function putRaw(path, content, sha, message) {   // content: {text} | {b64} | null (o'chirish)
  if (!content) {
    if (!sha) return null;
    const r = await gh(`${repoPath()}/contents/${path}`, { method: 'DELETE', body: JSON.stringify({ message, sha, branch: branch() }), headers: { 'Content-Type': 'application/json' } });
    if (!r.ok) throw new Error(`O'chirilmadi: HTTP ${r.status}`);
    return null;
  }
  const body = { message, content: content.b64 || b64(content.text), branch: branch() };
  if (sha) body.sha = sha;
  const r = await gh(`${repoPath()}/contents/${path}`, { method: 'PUT', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
  if (!r.ok) throw new Error(`Saqlanmadi: HTTP ${r.status}`);
  const j = await r.json();
  return j.content ? j.content.sha : null;
}

/** ↩️ Bekor qilish (redo=false) yoki ↪️ qaytarish (redo=true). force — fayl keyin o'zgargan bo'lsa ham */
export async function undoRedo(id, redo = false, force = false) {
  const h = getHistory();
  const e = h.find((x) => x.id === id);
  if (!e) throw new Error('Amal topilmadi');
  if (e.undone === !redo) throw new Error(redo ? 'Bu amal bekor qilinmagan' : 'Bu amal allaqachon bekor qilingan');
  const cur = await shaOf(e.path);
  const expect = redo ? (e.undoBlob ?? null) : e.blob;
  if (!force && (cur || null) !== (expect || null)) {
    throw Object.assign(new Error("Fayl bu amaldan keyin yana o'zgargan (boshqa amal, bot yoki avtomatika). Avval keyingi amallarni bekor qiling yoki baribir bajaring."), { changed: true });
  }
  const content = redo ? await contentAt(e.path, e.after, e.bin) : (e.existed && e.before ? await contentAt(e.path, e.before, e.bin) : null);
  SILENT = true;
  try {
    const sha = await putRaw(e.path, content, cur, `${redo ? '↪️ Qaytarildi' : '↩️ Bekor qilindi'}: ${e.msg}`);
    if (redo) { e.undone = false; e.blob = sha; } else { e.undone = true; e.undoBlob = sha; }
    e.tu = Date.now();
    saveHistory(h);
  } finally { SILENT = false; }
  return e;
}

/** Kichik JSON holatni o'zgartirish: fn(data) → true bo'lsa saqlaydi; to'qnashuvda qayta urinadi */
export async function updateJSON(path, fn, message, fallback = {}, indent = 2, newline = true) {
  for (let i = 0; i < 3; i++) {
    const { data, sha } = await readJSON(path, fallback);
    const d = data || fallback;
    if (!fn(d)) return d;
    try {
      await writeFile(path, JSON.stringify(d, null, indent) + (newline ? '\n' : ''), message, sha);
      return d;
    } catch (e) {
      if (!e.conflict || i === 2) throw e;
    }
  }
  return null;
}

/** Workflow'ni ishga tushirish (Actions: Read and write kerak) */
export async function dispatch(workflow, inputs = {}) {
  const r = await gh(`${repoPath()}/actions/workflows/${workflow}/dispatches`, {
    method: 'POST', body: JSON.stringify({ ref: branch(), inputs }), headers: { 'Content-Type': 'application/json' },
  });
  if (r.status !== 204) throw new Error(`Ishga tushmadi: HTTP ${r.status}`);
}

export function actionsUrl(workflow) {
  const s = state.settings;
  return `https://github.com/${s.owner}/${s.repo}/actions${workflow ? `/workflows/${workflow}` : ''}`;
}
