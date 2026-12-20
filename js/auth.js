// Panel paroli: parolning o'zi saqlanmaydi, faqat PBKDF2-SHA256 xeshi.
// Parolni almashtirish: scripts/set_password.py "YANGI_PAROL" → shu fayl yangilanadi.
const SALT = 'a4e535ceaa1a79df3f1995aae97df3da';
const ITER = 210000;
const HASH = '1606672e86ed198aad0e723dfe6f841ca7d270ff55becd120be55f9bbf7aa46a';

const K_AUTH = 'ccm.auth.v1';
import { zhuliBridge } from './bridge.js';
import { setMemGh } from './github.js';

function hex(buf) { return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join(''); }
function unhex(s) { return new Uint8Array(s.match(/../g).map((x) => parseInt(x, 16))); }

async function derive(password) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: unhex(SALT), iterations: ITER }, key, 256));
}

function stored() {
  try { return localStorage.getItem(K_AUTH) || sessionStorage.getItem(K_AUTH); } catch { return null; }
}

export function isUnlocked() { return stored() === HASH; }

export function lock() {
  try { localStorage.removeItem(K_AUTH); sessionStorage.removeItem(K_AUTH); } catch { /* */ }
  location.reload();
}

/** Parol oynasi: to'g'ri kiritilguncha kutadi */
export async function requireUnlock() {
  // Laoshi Zhuli Kabineti ichida: admin u yerda kirgan — parol so'ralmaydi, GitHub kaliti Kabinetdan keladi
  const z = await zhuliBridge();
  if (z && z.gh) setMemGh(z.gh);
  if (z && z.ok) { document.body.classList.remove('locked'); return; }
  return requireUnlockPw();
}
function requireUnlockPw() {
  if (isUnlocked()) { document.body.classList.remove('locked'); return Promise.resolve(); }
  document.body.classList.add('locked');
  return new Promise((resolve) => {
    const box = document.createElement('div');
    box.className = 'lock-screen';
    box.innerHTML = `<form class="lock-card" autocomplete="on">
      <span class="seal">中</span>
      <h2>Content Manager</h2>
      <p class="muted">Davom etish uchun parolni kiriting</p>
      <input type="text" name="username" value="content-manager" autocomplete="username" hidden>
      <input type="password" name="pw" placeholder="Parol" autocomplete="current-password" required autofocus>
      <label class="check"><input type="checkbox" name="remember" checked> Bu qurilmada eslab qolish</label>
      <div class="lock-msg" aria-live="polite"></div>
      <button class="btn primary" type="submit">Kirish</button>
    </form>`;
    document.body.appendChild(box);
    const form = box.querySelector('form');
    const msg = box.querySelector('.lock-msg');
    let fails = 0;
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = form.querySelector('button');
      btn.disabled = true; msg.textContent = 'Tekshirilmoqda…';
      const h = await derive(form.pw.value);
      if (h === HASH) {
        try { (form.remember.checked ? localStorage : sessionStorage).setItem(K_AUTH, HASH); } catch { /* */ }
        box.remove();
        document.body.classList.remove('locked');
        resolve();
        return;
      }
      fails++;
      form.pw.value = '';
      const wait = Math.min(2 ** fails, 30);
      msg.textContent = `❌ Parol noto'g'ri. ${wait} soniyadan keyin qayta urining.`;
      setTimeout(() => { btn.disabled = false; msg.textContent = "❌ Parol noto'g'ri"; form.pw.focus(); }, wait * 1000);
    });
  });
}
