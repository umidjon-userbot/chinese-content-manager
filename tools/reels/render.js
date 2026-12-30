// reel.html (yoki story.html) kadrlarini ketma-ket suratga olib, ffmpeg'ga uzatadi.  node render.js reel.json out.mp4 [--shots 0.5,3,...]
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { chromium } = require('playwright');
const { pinyin } = require('pinyin-pro');
const FPS = 30;

const flat = (s) => s.normalize('NFD').replace(/[\u0300\u0301\u0304\u030c]/g, '').normalize('NFC').toLowerCase();
/** Gapni pinyin so'zlari bo'yicha bo'ladi: [{zh, py}]. Mos kelmasa — null (unda har belgi alohida, pinyinsiz) */
function align(zh, py) {
  const words = py.normalize('NFC').split(/\s+/).filter(Boolean); const out = []; const ch = [...zh]; let i = 0;
  for (const w of words) {
    let rest = flat(w).replace(/[^a-zü]/g, ''); let han = '';
    while (rest && i < ch.length) {
      const c = ch[i];
      if (!/\p{Script=Han}/u.test(c)) { if (han) han += c; else if (out.length) out[out.length - 1].zh += c; else han += c; i++; continue; }
      if (c === '儿' && rest === 'r') { han += c; rest = ''; i++; break; }
      const o = pinyin(c, { toneType: 'none', multiple: true, type: 'array' }).map((x) => x.replace(/v/g, 'ü')).sort((a, b) => b.length - a.length).find((x) => rest.startsWith(x));
      if (!o) return null;
      han += c; rest = rest.slice(o.length); i++;
    }
    if (rest) return null;
    out.push({ zh: han, py: w.replace(/[.,!?;:"“”。，！？]/g, '') });
  }
  for (; i < ch.length; i++) { if (/\p{Script=Han}/u.test(ch[i]) || !out.length) return null; out[out.length - 1].zh += ch[i]; }
  return out;
}

(async () => {
  const [, , inF, outF, ...opt] = process.argv;
  const d = JSON.parse(fs.readFileSync(inF, 'utf8'));
  d.tokens = d.ex_zh ? align(d.ex_zh, d.ex_py) || [...d.ex_zh].map((zh) => ({ zh, py: '' })) : [];
  // Karaoke: har bo'lak qaysi soniyada aytiladi (chars — har bir belgining [boshi, oxiri])
  let pos = 0; const at = (d.ex_zh || '').indexOf(d.hanzi); const len = (d.hanzi || '').length;
  for (const k of d.tokens) {
    const cs = d.chars.slice(pos, pos + k.zh.length).filter(Boolean);
    k.s = cs.length ? cs[0][0] : 0; k.e = cs.length ? cs[cs.length - 1][1] : 0;
    k.hit = at >= 0 && pos < at + len && pos + k.zh.length > at; pos += k.zh.length;
  }
  const b = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH, args: ['--no-sandbox'] } : {});
  const page = await b.newPage({ viewport: { width: 1080, height: 1920 } });
  page.on('console', (m) => m.type() === 'error' && console.error('sahifa:', m.text()));
  page.on('pageerror', (e) => { console.error('sahifa xatosi:', e.message); process.exitCode = 1; });
  await page.goto('file://' + path.join(__dirname, d.page || 'reel.html'));
  await page.evaluate((x) => window.setup(x), d);
  const shot = (t) => page.evaluate((x) => { window.seek(x); }, t).then(() => page.screenshot({ type: 'jpeg', quality: 93 }));
  const si = opt.indexOf('--shots');
  if (opt.includes('--still')) { fs.writeFileSync(outF, await shot(0)); await b.close(); return; }
  if (si >= 0) {
    for (const t of opt[si + 1].split(',')) fs.writeFileSync(outF.replace(/\.\w+$/, '') + `_${t}.jpg`, await shot(Number(t)));
  } else {
    const N = Math.round(d.t.end * FPS);
    const ff = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'mjpeg', '-i', '-', '-i', d.audio,
      '-c:v', 'libx264', '-preset', 'medium', '-crf', '19', '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-r', String(FPS), '-c:a', 'aac', '-b:a', '128k', '-ar', '48000',
      '-t', String(d.t.end), '-movflags', '+faststart', outF], { stdio: ['pipe', 'inherit', 'inherit'] });
    const done = new Promise((r, j) => ff.on('close', (c) => (c ? j(new Error('ffmpeg ' + c)) : r())));
    for (let i = 0; i < N; i++) if (!ff.stdin.write(await shot(i / FPS))) await new Promise((r) => ff.stdin.once('drain', r));
    ff.stdin.end(); await done; console.log(`${N} kadr, ${d.t.end} s`);
  }
  await b.close();
})().catch((e) => { console.error(e); process.exit(1); });
