// 🔗 Laoshi Zhuli Kabineti ichida ochilganda: kirish va GitHub kalitini Kabinetdan olish.
// Faqat https://darsliklar.github.io dan kelgan javob qabul qilinadi; so'rov ham faqat o'sha manzilga yuboriladi.
// Kalit shu sahifa xotirasida (o'zgaruvchida) turadi va hech qayerga yozilmaydi.
export const ZHULI = 'https://darsliklar.github.io';
let cache = null;
export const embedded = () => { try { return window.parent !== window; } catch { return true; } };
export function zhuliBridge(timeout = 2500) {
  if (cache) return Promise.resolve(cache);
  if (!embedded()) return Promise.resolve(null);
  return new Promise((resolve) => {
    let done = false;
    const on = (e) => {
      if (e.origin !== ZHULI || !e.data || e.data.type !== 'ccm:auth') return;
      done = true; window.removeEventListener('message', on);
      cache = { ok: !!e.data.ok, gh: typeof e.data.gh === 'string' ? e.data.gh : '' };
      resolve(cache);
    };
    window.addEventListener('message', on);
    try { window.parent.postMessage({ type: 'ccm:hello' }, ZHULI); } catch { /* */ }
    setTimeout(() => { if (!done) { window.removeEventListener('message', on); resolve(null); } }, timeout);
  });
}
