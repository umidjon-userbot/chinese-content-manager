// Post → Telegram HTML matni. scripts/publish.py dagi format_post() bilan AYNAN bir xil natija beradi.
import { esc } from './utils.js';

export const TG_LIMIT = 4096;
export const CAPTION_LIMIT = 1024; // rasm ostidagi matn chegarasi

export const TYPES = {
  vocabulary:   { emoji: '📚', zh: '今日词汇', uz: "Kun so'zi",          slot: 'am' },
  grammar:      { emoji: '📐', zh: '语法',     uz: 'Grammatika',          slot: 'pm' },
  chengyu:      { emoji: '🐉', zh: '成语故事', uz: 'Chengyu hikoyasi',    slot: 'pm' },
  culture:      { emoji: '🏮', zh: '中国文化', uz: 'Xitoy madaniyati',    slot: 'pm' },
  characters:   { emoji: '✍️', zh: '汉字',     uz: 'Ieroglif sirlari',    slot: 'am' },
  conversation: { emoji: '💬', zh: '日常对话', uz: 'Kundalik suhbat',     slot: 'am' },
  slang:        { emoji: '😎', zh: '流行语',   uz: 'Xitoycha slang',      slot: 'pm' },
  facts:        { emoji: '💡', zh: '趣味知识', uz: 'Qiziqarli faktlar',   slot: 'am' },
  hsk:          { emoji: '🎯', zh: 'HSK词汇',  uz: "HSK so'zlari",        slot: 'am' },
  internet:     { emoji: '🌐', zh: '网络用语', uz: 'Internet tili',       slot: 'pm' },
};

/** Seriyalar (data/series/*.json) — tahrirlanmaydi, faqat ko'rinadi */
export const SERIES_TYPES = {
  dialog: { emoji: '💬', zh: '每日对话', uz: 'Kunlik dialog' },
  farq:   { emoji: '🤔', zh: '有什么区别', uz: 'Farqi nima?' },
  xato:      { emoji: '❌', zh: '常见错误', uz: "O'zbeklar ko'p qiladigan xato" },
  bushou:    { emoji: '🔤', zh: '部首', uz: 'Ieroglif kaliti' },
  ohang:     { emoji: '🎧', zh: '声调练习', uz: 'Ohang mashqi' },
  liangci:   { emoji: '📏', zh: '量词', uz: "O'lchov so'zlari" },
  yizi:      { emoji: '🀄', zh: '一字多词', uz: "Bir ieroglif, ko'p so'z" },
  mnemonika: { emoji: '🧠', zh: '汉字故事', uz: 'Ieroglif hikoyasi' },
  fanyi:     { emoji: '↔️', zh: '反义词·近义词', uz: 'Antonim va sinonim' },
  komiks:    { emoji: '🐶', zh: '狗狗漫画', uz: 'Doggy komiksi' },
  toc:       { emoji: '📚', zh: '目录', uz: 'Kanal mundarijasi' },
  tarix:     { emoji: '📜', zh: '历史', uz: 'Tarix' },
  kino:      { emoji: '🎬', zh: '电影台词', uz: 'Kinodan bir ibora' },
  vaziyat:   { emoji: '🗣', zh: '情景汉语', uz: 'Vaziyatli iboralar' },
};

/** 📜 Tarix ishonchlilik belgisi — publish.py TARIX_STATUS bilan bir xil */
export const TARIX_STATUS = {
  tasdiqlangan: ['✅', 'Tasdiqlangan', 'tarixiy manbalar va olimlar bir xil gapiradi'],
  munozarali: ['⚖️', 'Munozarali', 'olimlar orasida bahs bor'],
  taxmin: ['🤔', 'Taxmin', "ehtimoli bor, lekin aniq dalil yo'q"],
  afsona: ['❌', 'Afsona', "keng tarqalgan, lekin noto'g'ri"],
};

export const STATUSES = ['Draft', 'Approved', 'Scheduled', 'Paused', 'Published', 'Failed'];
export const STATUS_UZ = {
  Draft: 'Qoralama',
  Approved: 'Tasdiqlangan',
  Scheduled: 'Rejalashtirilgan',
  Published: 'Nashr qilingan',
  Failed: 'Xato',
  Paused: "To'xtatilgan",
  Skipped: "O'tkazib yuborilgan",
};

/** Post ostidagi tugmalar — scripts/publish.py → pick_buttons() bilan bir xil qoida */
export const DEFAULT_BUTTONS = [{ text: "🎮 Bugungi HSK chellenj — bepul o'yin", url: 'https://darsliklar.github.io/laoshi-zhuli/hsk-xotira/#dc', on: true,
  types: ['hsk', 'vocabulary', 'dialog', 'farq', 'xato', 'bushou', 'ohang', 'liangci', 'yizi', 'mnemonika', 'fanyi', 'tarix', 'kino', 'vaziyat', 'soha', 'duoyin'] }];
export function postButtons(p, cfg = CONFIG) {
  const kind = p.type === 'vocabulary' ? 'hsk' : p.type;
  let out = (Array.isArray(cfg.post_buttons) ? cfg.post_buttons : DEFAULT_BUTTONS)
    .filter((b) => b && String(b.text || '').trim() && b.on !== false && /^https:\/\/\S+$/.test(b.url || '') && (!(b.types || []).length || b.types.includes(kind)));
  if (cfg.button_mode === 'rotate' && out.length) out = [out[[...String(p.id || '')].reduce((a, c) => a + c.codePointAt(0), 0) % out.length]];
  return out.slice(0, 8).map((b) => ({ text: [...String(b.text).trim()].slice(0, 64).join(''), url: b.url }));
}

/** Telegram HTML uchun escape: faqat & < > */
export function tgEscape(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function hashtag(s) {
  return String(s ?? '').replace(/[^\p{L}\p{N}_]/gu, '');
}

/** data/config.json: { channel_link, footer_text } — har bir post ostiga havola qo'shiladi */
let CONFIG = { channel_link: '', footer_text: '' };
export function setConfig(cfg) {
  CONFIG = { channel_link: '', footer_text: '', ...(cfg || {}) };
}
export function getConfig() {
  return CONFIG;
}

export function footerLine() {
  const url = String(CONFIG.channel_link || '').trim();
  if (!url) return '';
  const text = String(CONFIG.footer_text || '').trim() || url;
  const href = url.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  return `👉 <a href="${href}">${tgEscape(text)}</a>`;
}

export function formatPost(p) {
  const body = formatBody(p);
  const foot = footerLine();
  return foot ? `${body}\n\n${foot}` : body;
}

function formatDialog(p) {
  const e = tgEscape;
  const L = ['💬 <b>每日对话 | Kunlik dialog</b>',
    `📗 HSK ${p.hsk_level} · ${p.lesson}-dars · ${p.text_number}/${p.text_count}-matn — 《${e(p.lesson_title)}》`, ''];
  if (p.context_zh) L.push(`📍 ${e(p.context_zh)}`);
  if (p.context_uz) L.push(`<i>${e(p.context_uz)}</i>`);
  const seen = new Set(); const cast = [];
  for (const x of p.lines || []) if (!seen.has(x.speaker)) { seen.add(x.speaker); cast.push(`${e(x.speaker)} (${e(x.speaker_uz || '')})`); }
  if (cast.length) L.push('', '👥 ' + cast.join(', '));
  for (const x of p.lines || []) L.push('', `<b>${e(x.speaker)}:</b> ${e(x.zh)}`, `<i>${e(x.pinyin || '')}</i>`, `🇺🇿 ${e(x.uz || '')}`);
  L.push('', '🔊 Ovozli dialog — pastda', '', (p.tags || []).map((t) => '#' + hashtag(t)).join(' '));
  return L.join('\n');
}

function formatFarq(p) {
  const e = tgEscape;
  const ws = p.words || [];
  const nums = ['1️⃣', '2️⃣', '3️⃣', '4️⃣'];
  const L = ['🤔 <b>有什么区别？ | Farqi nima?</b>', '', '<b>' + ws.map((w) => e(w.hanzi)).join(' · ') + '</b>'];
  if (p.intro) L.push(e(p.intro));
  ws.forEach((w, i) => {
    L.push('', `${nums[i] || '▫️'} <b>${e(w.hanzi)}</b> <i>${e(w.pinyin || '')}</i> — ${e(w.uz || '')}`);
    if (w.use) L.push(`📌 ${e(w.use)}`);
    for (const x of w.ex || []) {
      L.push(`✏️ ${e(x.zh)}`);
      if (x.pinyin) L.push(`<i>${e(x.pinyin)}</i>`);
      if (x.uz) L.push(`🇺🇿 ${e(x.uz)}`);
    }
  });
  const m = p.mistake || {};
  if (m.wrong || m.right) {
    L.push('', "⚠️ <b>Ko'p uchraydigan xato</b>", `❌ ${e(m.wrong)}`, `✅ ${e(m.right)}`);
    if (m.why) L.push(`💬 ${e(m.why)}`);
  }
  if (p.tip) L.push('', `💡 <b>Eslab qoling:</b> ${e(p.tip)}`);
  if (p.quiz) L.push('', "🧠 Pastdagi testda o'zingizni sinang!");
  L.push('', (p.tags || []).map((t) => '#' + hashtag(t)).join(' '));
  return L.join('\n');
}

// ---------- Yangi seriyalar — scripts/publish.py dagi format_* bilan bir xil bo'lishi shart ----------
const sHead = (p) => { const t = SERIES_TYPES[p.type]; return `${t.emoji} <b>${tgEscape(t.zh)} | ${tgEscape(t.uz)}</b>`; };
const sWord = (w, lead = '▫️') => {
  const e = tgEscape;
  let s = `${lead} <b>${e(w.hanzi || w.zh || '')}</b> <i>${e(w.pinyin || '')}</i>`;
  return w.uz ? `${s} — ${e(w.uz)}` : s;
};
const sSent = (x, lead = '✏️') => {
  const e = tgEscape; const o = [`${lead} ${e(x.zh || '')}`];
  if (x.pinyin) o.push(`<i>${e(x.pinyin)}</i>`);
  if (x.uz) o.push(`🇺🇿 ${e(x.uz)}`);
  return o;
};
const sTail = (p) => {
  const L = [];
  if (p.tip) L.push('', `💡 <b>Eslab qoling:</b> ${tgEscape(p.tip)}`);
  if (p.quiz) L.push('', "🧠 Pastdagi testda o'zingizni sinang!");
  const tags = (p.tags || []).map((t) => '#' + hashtag(t)).join(' ');
  return tags ? [...L, '', tags] : L;
};
const SERIES_FMT = {
  vaziyat(p) {
    const e = tgEscape;
    const L = [sHead(p), '', `${e(p.emoji || '📍')} <b>${e(p.title_uz)}</b> · ${e(p.place_zh || '')} <i>${e(p.place_pinyin || '')}</i>`, '', '🔑 <b>Tayyor iboralar:</b>'];
    for (const x of p.phrases || []) L.push(`▫️ <b>${e(x.zh)}</b>`, `<i>${e(x.pinyin || '')}</i> — ${e(x.uz || '')}`);
    if (p.dialog) { L.push('', '💬 <b>Qisqa dialog:</b>'); for (const x of p.dialog) L.push(`<b>${e(x.who || '')}:</b> ${e(x.zh)}`, `<i>${e(x.pinyin || '')}</i>`, `🇺🇿 ${e(x.uz || '')}`); }
    return [...L, ...sTail(p)].join('\n');
  },
  kino(p) {
    const e = tgEscape;
    const kind = { serial: 'serial', multfilm: 'multfilm' }[p.kind] || 'film';
    const L = [sHead(p), '', `🎞 <b>《${e(p.film_zh)}》</b> <i>${e(p.film_pinyin || '')}</i>`, `${e(p.film_uz || '')} (${kind}, ${e(p.year || '')})`, '',
      `💬 <b>${e(p.line)}</b>`, `<i>${e(p.pinyin || '')}</i>`, `🇺🇿 ${e(p.uz || '')}`];
    if (p.words) L.push('', "🔑 <b>So'zlar:</b>", ...p.words.map((w) => sWord(w)));
    if (p.usage) L.push('', `📌 <b>Qachon ishlatiladi:</b> ${e(p.usage)}`);
    for (const x of p.ex || []) L.push('', ...sSent(x));
    if (p.link && p.link.url) L.push('', `▶️ <a href="${e(p.link.url)}">${e(p.link.text || 'Sahnani topish')}</a>`);
    return [...L, ...sTail(p)].join('\n');
  },
  tarix(p) {   // sources va note_admin kanalga chiqmaydi
    const e = tgEscape; const L = [sHead(p), '', `<b>${e(p.title)}</b>`];
    if (p.zh) L.push(`${e(p.zh)} <i>${e(p.zh_pinyin || '')}</i>`);
    if (p.text) L.push('', e(p.text));
    if (p.words) L.push('', "🔑 <b>So'zlar:</b>", ...p.words.map((w) => sWord(w)));
    if (p.link && p.link.url) L.push('', `🏛 <a href="${e(p.link.url)}">${e(p.link.text || p.link.url)}</a>`);
    const [em, name, expl] = TARIX_STATUS[p.trust] || TARIX_STATUS.taxmin;
    L.push('', `${em} <b>${name}</b> — ${e(p.trust_note || expl)}`);
    return [...L, ...sTail(p)].join('\n');
  },
  xato(p) {
    const e = tgEscape; const w = p.wrong || {}; const r = p.right || {};
    const L = [sHead(p), ''];
    if (p.title) L.push(`<b>${e(p.title)}</b>`, '');
    L.push(`❌ ${e(w.zh)}`, `<i>${e(w.pinyin || '')}</i>`, '', `✅ ${e(r.zh)}`, `<i>${e(r.pinyin || '')}</i>`);
    if (r.uz) L.push(`🇺🇿 ${e(r.uz)}`);
    if (p.why) L.push('', `📌 <b>Nega?</b> ${e(p.why)}`);
    if (p.more) { L.push('', "✏️ <b>Yana misollar:</b>"); p.more.forEach((x) => L.push(...sSent(x, '▫️'))); }
    return [...L, ...sTail(p)].join('\n');
  },
  bushou(p) {
    const e = tgEscape;
    const L = [sHead(p), '', `<b>${e(p.radical)}</b>  ${e(p.name_zh || '')} <i>${e(p.pinyin || '')}</i>`];
    if (p.from) L.push(`🌱 Kelib chiqishi: ${e(p.from)}`);
    if (p.meaning) L.push(`📖 Ma'nosi: ${e(p.meaning)}`);
    if (p.note) L.push('', e(p.note));
    if (p.words) L.push('', '🔎 <b>Shu kalitli ierogliflar:</b>', ...p.words.map((w) => sWord(w)));
    return [...L, ...sTail(p)].join('\n');
  },
  mnemonika(p) {
    const e = tgEscape;
    const L = [sHead(p), '', `<b>${e(p.char)}</b> <i>${e(p.pinyin || '')}</i> — ${e(p.uz || '')}`, ''];
    if ((p.parts || []).length) L.push('🧩 ' + p.parts.map((x) => `${e(x.part)} (${e(x.uz || '')})`).join(' + ') + ` = <b>${e(p.char)}</b>`);
    if (p.story) L.push('', `📖 ${e(p.story)}`);
    if (p.words) L.push('', "✏️ <b>So'zlarda:</b>", ...p.words.map((w) => sWord(w)));
    return [...L, ...sTail(p)].join('\n');
  },
  yizi(p) {
    const e = tgEscape;
    const L = [sHead(p), '', `<b>${e(p.char)}</b> <i>${e(p.pinyin || '')}</i> — ${e(p.uz || '')}`];
    if (p.note) L.push(e(p.note));
    if (p.words) L.push('', `🌳 <b>${e(p.char)} + ? =</b>`, ...p.words.map((w) => sWord(w)));
    (p.ex || []).forEach((x) => L.push('', ...sSent(x)));
    return [...L, ...sTail(p)].join('\n');
  },
  ohang(p) {
    const e = tgEscape; const L = [sHead(p), ''];
    if (p.title) L.push(`<b>${e(p.title)}</b>`);
    if (p.intro) L.push(e(p.intro));
    (p.pairs || []).forEach((x) => L.push('', sWord(x.a || {}, '🔹'), sWord(x.b || {}, '🔸')));
    L.push('', "🔊 Pastdagi audioda juftliklar o'qiladi. Eng oxirida bitta so'z yana aytiladi — qaysi biri ekanini testda toping!");
    return [...L, ...sTail(p)].join('\n');
  },
  liangci(p) {
    const e = tgEscape;
    const L = [sHead(p), '', `<b>${e(p.mw)}</b> <i>${e(p.pinyin || '')}</i> — ${e(p.uz || '')}`];
    if (p.use) L.push(`📌 ${e(p.use)}`);
    if (p.nouns) L.push('', `📦 <b>${e(p.mw)} bilan sanaladi:</b>`, ...p.nouns.map((w) => sWord(w)));
    (p.ex || []).forEach((x) => L.push('', ...sSent(x)));
    const m = p.mistake || {};
    if (Object.keys(m).length) {
      L.push('', "⚠️ <b>Ko'p uchraydigan xato</b>", `❌ ${e(m.wrong)}`, `✅ ${e(m.right)}`);
      if (m.why) L.push(`💬 ${e(m.why)}`);
    }
    return [...L, ...sTail(p)].join('\n');
  },
  fanyi(p) {
    const e = tgEscape; const L = [sHead(p)];
    if (p.title) L.push('', `<b>${e(p.title)}</b>`);
    (p.pairs || []).forEach((x) => {
      const a = x.a || {}; const b = x.b || {};
      const sign = x.kind === 'ant' ? '⇄ <b>antonim</b>' : '≈ <b>sinonim</b>';
      L.push('', `${e(a.hanzi)} ${sign} ${e(b.hanzi)}`, sWord(a), sWord(b));
      if (x.note) L.push(`📌 ${e(x.note)}`);
    });
    (p.ex || []).forEach((x) => L.push('', ...sSent(x)));
    return [...L, ...sTail(p)].join('\n');
  },
  komiks(p) {
    const e = tgEscape;
    const L = [sHead(p), '', `<b>《${e(p.title_zh)}》</b> <i>${e(p.title_pinyin || '')}</i>`];
    if (p.title_uz) L.push(`🇺🇿 ${e(p.title_uz)}`);
    (p.panels || []).forEach((x, i) => { L.push('', `${i + 1}️⃣ ${e(x.zh)}`); if (x.uz) L.push(`🇺🇿 ${e(x.uz)}`); });
    if (p.vocab) L.push('', "📚 <b>Lug'at:</b>", ...p.vocab.map((w) => sWord(w)));
    return [...L, ...sTail(p)].join('\n');
  },
  toc(p) {
    const e = tgEscape; const L = [sHead(p), ''];
    if (p.intro) L.push(e(p.intro), '');
    (p.items || []).forEach((x) => { L.push(`${x.emoji || '▫️'} <b>${e(x.title)}</b> — #${hashtag(x.tag)}`); if (x.when) L.push(`<i>${e(x.when)}</i>`); });
    if (p.outro) L.push('', e(p.outro));
    return L.join('\n');
  },
};

/** Seriya postining qisqa nomi (ro'yxatlar uchun) — publish.py post_title bilan bir xil */
export function seriesTitle(p) {
  if (p.type === 'vaziyat') return `${p.emoji || ''} ${p.title_uz || ''} · ${p.place_zh || ''}`.trim();
  return p.hanzi || p.lesson_title || p.char || p.radical || p.mw || p.title_zh || p.title
    || (p.words || []).map((w) => w.hanzi || '').join(' · ') || (SERIES_TYPES[p.type] || {}).uz || '';
}

/** Dashboard'da yaratilgan (custom) seriya turini ro'yxatga qo'shadi — publish.py dagi register_custom bilan bir xil */
export function registerCustom(doc) {
  const key = String(doc.series || '').trim();
  if (!/^[a-z][a-z0-9_]{1,30}$/.test(key) || (SERIES_TYPES[key] && !SERIES_TYPES[key].custom)) return;
  const m = doc.meta || {};
  SERIES_TYPES[key] = { emoji: m.emoji || '📌', zh: m.zh || '', uz: m.uz || doc.title || key, custom: true, images: !!doc.images, draw: doc.draw || '' };
  SERIES_FMT[key] = (p) => {
    const e = tgEscape; const L = [sHead(p), ''];
    if (p.title) L.push(`<b>${e(p.title)}</b>`);
    if (p.zh) { L.push(`💬 <b>${e(p.zh)}</b>`); if (p.pinyin) L.push(`<i>${e(p.pinyin)}</i>`); if (p.uz) L.push(`🇺🇿 ${e(p.uz)}`); }
    if (p.text) L.push('', e(p.text));
    if (p.words) L.push('', "🔑 <b>So'zlar:</b>", ...p.words.map((w) => sWord(w)));
    for (const x of p.ex || []) L.push('', ...sSent(x));
    if (p.link && p.link.url) L.push('', `🔗 <a href="${e(p.link.url)}">${e(p.link.text || p.link.url)}</a>`);
    return [...L, ...sTail(p)].join('\n');
  };
}

function formatBody(p) {
  if (p.type === 'dialog' && p.lines) return formatDialog(p);
  if (p.type === 'farq' && p.words) return formatFarq(p);
  if (SERIES_FMT[p.type]) return SERIES_FMT[p.type](p);
  if (p.text_override && String(p.text_override).trim()) return String(p.text_override).trim();
  const t = TYPES[p.type] || TYPES.vocabulary;
  const emoji = String(p.emoji || '').trim() || t.emoji;
  const title = String(p.title_zh || '').trim() || t.zh;
  const e = tgEscape;
  const L = [];
  L.push(`${emoji} <b>${e(title)} | ${e(t.uz)}</b>`);
  L.push('');
  let head = `<b>${e(p.hanzi || '')}</b>`;
  if (p.pinyin) head += ` — <i>${e(p.pinyin)}</i>`;
  L.push(head);
  if (p.translation_uz) L.push(`🇺🇿 ${e(p.translation_uz)}`);
  if (p.explanation_uz) {
    L.push('');
    L.push(`📖 ${e(p.explanation_uz)}`);
  }
  const ex = (p.examples || []).filter((x) => x && (x.zh || x.uz));
  if (ex.length) {
    L.push('');
    L.push('✏️ <b>Misollar:</b>');
    ex.forEach((x, i) => {
      L.push(`${i + 1}. ${e(x.zh || '')}`);
      if (x.pinyin) L.push(`   <i>${e(x.pinyin)}</i>`);
      if (x.uz) L.push(`   ${e(x.uz)}`);
    });
  }
  const tags = [];
  for (const raw of [...(p.tags || []), p.type]) {
    const h = hashtag(raw);
    if (h && !tags.includes(h)) tags.push(h);
  }
  if (tags.length) {
    L.push('');
    L.push(tags.map((x) => '#' + x).join(' '));
  }
  return L.join('\n');
}

function unescapeEntities(s) {
  return s.replace(/&(#\d+|#x[0-9a-f]+|lt|gt|amp|quot);/gi, (m, g) => {
    const k = g.toLowerCase();
    if (k === 'lt') return '<';
    if (k === 'gt') return '>';
    if (k === 'amp') return '&';
    if (k === 'quot') return '"';
    if (k.startsWith('#x')) return String.fromCodePoint(parseInt(k.slice(2), 16));
    return String.fromCodePoint(parseInt(k.slice(1), 10));
  });
}

/** Telegram ko'rsatadigan belgilar soni (teglarsiz, UTF-16 birliklarda) */
export function tgLength(text) {
  return unescapeEntities(String(text).replace(/<[^>]*>/g, '')).length;
}

const ALLOWED = new Set(['b', 'strong', 'i', 'em', 'u', 'ins', 's', 'strike', 'del', 'code', 'pre', 'blockquote', 'tg-spoiler']);

/** Rasm manzili: to'liq https URL yoki repo ichidagi yo'l (assets/images/...) */
export function imageUrl(image) {
  const s = String(image || '').trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  return s.replace(/^\/+/, '');
}

/** Telegram HTML matnini xavfsiz preview HTML'ga aylantiradi */
export function renderTgPreview(text) {
  const parts = String(text).split(/(<\/?[a-zA-Z][a-zA-Z0-9-]*(?:\s[^<>]*)?>)/);
  let out = '';
  for (const part of parts) {
    if (!part) continue;
    const m = part.match(/^<(\/?)([a-zA-Z][a-zA-Z0-9-]*)(\s[^<>]*)?>$/);
    if (m) {
      const close = m[1];
      const tag = m[2].toLowerCase();
      if (tag === 'a') {
        if (close) { out += '</a>'; continue; }
        const href = (m[3] || '').match(/href\s*=\s*"([^"]*)"/i);
        const url = href ? unescapeEntities(href[1]) : '';
        out += /^https?:\/\//i.test(url) ? `<a href="${esc(url)}" target="_blank" rel="noopener">` : '<a>';
        continue;
      }
      if (tag === 'tg-spoiler') { out += close ? '</span>' : '<span class="tg-spoiler">'; continue; }
      if (ALLOWED.has(tag)) { out += `<${close}${tag}>`; continue; }
      continue; // ruxsat etilmagan teg ko'rsatilmaydi
    }
    out += esc(unescapeEntities(part));
  }
  return out;
}

/** Erkin yozilgan matnni Telegram HTML'ga aylantiradi: ruxsat etilgan teglar qoladi, qolgan < > & escape qilinadi */
export function toTgHtml(text) {
  const parts = String(text ?? '').split(/(<\/?[a-zA-Z][a-zA-Z0-9-]*(?:\s[^<>]*)?>)/);
  let out = '';
  for (const part of parts) {
    if (!part) continue;
    const m = part.match(/^<(\/?)([a-zA-Z][a-zA-Z0-9-]*)(\s[^<>]*)?>$/);
    if (m) {
      const tag = m[2].toLowerCase();
      if (tag === 'a') {
        if (m[1]) { out += '</a>'; continue; }
        const href = (m[3] || '').match(/href\s*=\s*"([^"]*)"/i);
        if (href && /^https?:\/\//i.test(href[1])) { out += `<a href="${href[1].replace(/"/g, '&quot;')}">`; continue; }
      } else if (ALLOWED.has(tag) && !m[3]) {
        out += `<${m[1]}${tag}>`;
        continue;
      }
    }
    out += part.replace(/&(?!(#\d+|#x[0-9a-f]+|lt|gt|amp|quot);)/gi, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  return out;
}
