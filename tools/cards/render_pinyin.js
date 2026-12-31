// Pinyin jadvali rasmini chizadi: node tools/cards/render_pinyin.js assets/quick/pinyin-jadvali.jpg
const path = require('path');
const { chromium } = require('../reels/node_modules/playwright');
(async () => {
  const b = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH, args: ['--no-sandbox'] } : {});
  const p = await b.newPage({ viewport: { width: 1080, height: 1350 }, deviceScaleFactor: +(process.env.SCALE || 1.6) });
  await p.goto('file://' + path.join(__dirname, 'pinyin_jadval.html'));
  await p.evaluate(() => document.fonts.ready);
  await p.waitForTimeout(400);
  const over = await p.evaluate(() => { const o = [...document.querySelectorAll('td,.ini div,.tone,h2')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent); const n = document.querySelector('.note').getBoundingClientRect().bottom, f = document.querySelector('.foot').getBoundingClientRect().top; return { o, joy: Math.round(f - n) }; });
  console.log(JSON.stringify(over));
  await p.screenshot({ path: process.argv[2], type: 'jpeg', quality: 92 });
  await b.close();
})();
