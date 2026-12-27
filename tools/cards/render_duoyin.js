// duoyin.html dan 多音字 kartalarini chizadi. node render_duoyin.js _tmp/duoyin.json
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

(async () => {
  const cards = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  const out = path.dirname(path.resolve(process.argv[2]));
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH, args: ['--no-sandbox'] } : {});
  const page = await browser.newPage({ viewport: { width: 1080, height: 1080 } });
  await page.goto('file://' + path.join(__dirname, 'duoyin.html'));
  for (const c of cards) {
    await page.evaluate((x) => window.renderCard(x), c);
    await page.screenshot({ path: path.join(out, `${c.id}.png`) });
  }
  await browser.close();
})();
