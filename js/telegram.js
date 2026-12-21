// "Darhol jo'natish": postni bazaga (posts.json) saqlamasdan, brauzerdan to'g'ridan-to'g'ri
// Telegram Bot API orqali kanalga yuboradi. Token faqat SHU brauzerning localStorage'ida turadi
// (repo'ga, eksportga va zaxira fayliga tushmaydi).
import { tgLength, CAPTION_LIMIT, imageUrl } from './formatter.js';

const K_TG = 'ccm.tg.v1';

export function getTg() {
  try {
    const v = JSON.parse(localStorage.getItem(K_TG) || '{}') || {};
    return { token: String(v.token || ''), chatId: String(v.chatId || '') };
  } catch { return { token: '', chatId: '' }; }
}

export function setTg(token, chatId) {
  try { localStorage.setItem(K_TG, JSON.stringify({ token: String(token).trim(), chatId: String(chatId).trim() })); } catch { /* storage yo'q */ }
}

export function clearTg() {
  try { localStorage.removeItem(K_TG); } catch { /* storage yo'q */ }
}

export function hasTg() {
  const t = getTg();
  return Boolean(t.token && t.chatId);
}

export const TOKEN_RE = /^\d{5,}:[A-Za-z0-9_-]{30,}$/;

async function call(token, method, payload) {
  if (!TOKEN_RE.test(token)) throw new Error("Bot token formati noto'g'ri");
  let res;
  try {
    const isForm = payload instanceof FormData;
    res = await fetch(`https://api.telegram.org/bot${token}/${method}`, isForm
      ? { method: 'POST', body: payload }
      : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload || {}) });
  } catch {
    throw new Error("Telegram'ga ulanib bo'lmadi (internetni tekshiring)");
  }
  let body = null;
  try { body = await res.json(); } catch { body = null; }
  if (!body || !body.ok) {
    const code = body?.error_code || res.status;
    let d = body?.description || `HTTP ${res.status}`;
    if (code === 401) d = "Bot token noto'g'ri";
    else if (code === 400 && /chat not found/i.test(d)) d = "Kanal topilmadi — kanal ID yoki @username ni tekshiring";
    else if (code === 403) d = "Bot kanalga yoza olmaydi — botni kanalga admin qiling";
    throw new Error(d);
  }
  return body.result;
}

/** Bot va kanalni tekshirish */
export async function testTg(token, chatId) {
  const me = await call(token, 'getMe');
  const chat = await call(token, 'getChat', { chat_id: chatId });
  return { bot: me.username, chat: chat.title || chat.username || String(chat.id), username: chat.username || '' };
}

/** Repo ichidagi rasm yo'lini Telegram yuklab oladigan to'liq URL'ga aylantiradi (publish.py bilan bir xil) */
function absoluteImage(image, settings) {
  const s = imageUrl(image);
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  const path = s.split('/').map(encodeURIComponent).join('/');
  if (settings.owner && settings.repo) {
    return `https://raw.githubusercontent.com/${settings.owner}/${settings.repo}/${settings.branch || 'main'}/${path}`;
  }
  return new URL(path, location.href).href;
}

/**
 * Postni yuboradi. files — qurilmadan tanlangan rasm fayllar (File[]), ular URL'dan ustun.
 * 1 ta rasm: sendPhoto; 2–10 ta: albom (sendMediaGroup). Matn caption'ga sig'masa — alohida xabar.
 * opts: { chatId — boshqa chat (masalan, admin), silent — ovozsiz, buttons — [{text,url}] }
 */
export async function sendDirect(text, image, settings, files = [], opts = {}) {
  const { token } = getTg();
  const chatId = opts.chatId || getTg().chatId;
  if (!token || !chatId) throw new Error("Bot token va kanal ID kiritilmagan");
  const silent = opts.silent ? { disable_notification: true } : {};
  const btns = (opts.buttons || []).filter((b) => b && b.text && /^https:\/\//.test(b.url));
  const markup = btns.length ? { inline_keyboard: btns.map((b) => [{ text: b.text, url: b.url }]) } : null;
  const list = [...(files || [])].slice(0, 10);
  if (!list.length) return sendByUrl(token, chatId, text, image, settings, silent, markup);
  const fits = String(text).trim() && tgLength(text) <= CAPTION_LIMIT;
  const hasText = Boolean(String(text).trim());
  let last;
  if (list.length === 1) {
    const fd = new FormData();
    fd.append('chat_id', chatId);
    fd.append('photo', list[0], list[0].name || 'image.jpg');
    if (fits) { fd.append('caption', text); fd.append('parse_mode', 'HTML'); }
    if (opts.silent) fd.append('disable_notification', 'true');
    if (markup && (fits || !hasText)) fd.append('reply_markup', JSON.stringify(markup));
    last = await call(token, 'sendPhoto', fd);
    if (markup && !fits && !hasText) return last;
    if (fits) return last;
  } else {
    const fd = new FormData();
    fd.append('chat_id', chatId);
    if (opts.silent) fd.append('disable_notification', 'true');
    const media = list.map((f, i) => {
      fd.append(`f${i}`, f, f.name || `image${i}.jpg`);
      const m = { type: 'photo', media: `attach://f${i}` };
      if (i === 0 && fits && !markup) { m.caption = text; m.parse_mode = 'HTML'; }
      return m;
    });
    fd.append('media', JSON.stringify(media));
    const res = await call(token, 'sendMediaGroup', fd);
    last = Array.isArray(res) ? res[0] : res;
    if (fits && !markup) return last;
  }
  // Albomga tugma qo'yib bo'lmaydi — matn (yoki faqat tugma) alohida xabarda
  if (hasText || markup) {
    last = await call(token, 'sendMessage', {
      chat_id: chatId, text: hasText ? text : '👇', parse_mode: 'HTML', link_preview_options: { is_disabled: true },
      ...silent, ...(markup ? { reply_markup: markup } : {}),
    });
  }
  return last;
}

/** Postni yuboradi. Rasm bo'lsa — sendPhoto (matn sig'sa caption), aks holda sendMessage. Oxirgi xabarni qaytaradi */
async function sendByUrl(token, chatId, text, image, settings, silent = {}, markup = null) {
  const photo = absoluteImage(image, settings);
  const rm = markup ? { reply_markup: markup } : {};
  if (photo) {
    if (tgLength(text) <= CAPTION_LIMIT) {
      return call(token, 'sendPhoto', { chat_id: chatId, photo, caption: text, parse_mode: 'HTML', ...silent, ...rm });
    }
    await call(token, 'sendPhoto', { chat_id: chatId, photo, ...silent });
  }
  return call(token, 'sendMessage', {
    chat_id: chatId, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...silent, ...rm,
  });
}

/** Kanalga yuborilgan xabar havolasi (faqat ochiq kanal uchun) */
export function messageLink(msg) {
  const u = msg?.chat?.username;
  return u && msg.message_id ? `https://t.me/${u}/${msg.message_id}` : '';
}
