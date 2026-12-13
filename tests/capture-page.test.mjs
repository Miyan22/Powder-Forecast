// capture.html（スマホでの取得ページ）が、旧版がテストで送るのと同じリクエストをすべて記録し、
// 取り込んだデータから旧版の正解値がそのまま再現できることを確かめる（API は合成応答）。
import { it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { ROOT, OM_RE } from './legacy/harness.mjs';
import { synthResponse } from '../tools/synth-openmeteo.mjs';
import { importBundle } from '../tools/import-capture.mjs';
import { SYNTH_NOW, goldenPath, extractAll } from './legacy/extract.mjs';
import { firstDiff } from './legacy/diff.mjs';

const BASE = 'https://pages.local/Powder-Forecast/'; // https でないと crypto.subtle が使えない

it('capture.html：上限にかかったスキー場を取り直し、全リクエストを記録して、取り込み後に正解値を再現できる', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 800 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    const seenKandatsu = new Set();
    await page.route('**/*', (route) => {
      const url = route.request().url();
      if (url.startsWith(BASE + 'capture.html')) return route.fulfill({ contentType: 'text/html; charset=utf-8', body: fs.readFileSync(path.join(ROOT, 'capture.html')) });
      // 本番の index.html の代わりに旧版を配信（取り込み時に一致を確かめる）
      if (url.startsWith(BASE + 'index.html')) return route.fulfill({ contentType: 'text/html; charset=utf-8', body: fs.readFileSync(path.join(ROOT, 'legacy/index.html')) });
      // 2つ目のスキー場（神立）は、各 URL の1回目だけ「1分あたりの上限」を返す（待って取り直す処理の確認）
      if (OM_RE.test(url) && url.includes('latitude=36.962') && !seenKandatsu.has(url)) {
        seenKandatsu.add(url);
        return route.fulfill({ status: 429, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' }, body: JSON.stringify({ error: true, reason: 'Minutely API request limit exceeded. Please try again in one minute.' }) });
      }
      if (OM_RE.test(url)) { const r = synthResponse(url, SYNTH_NOW); return route.fulfill({ status: r.status, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' }, body: r.body }); }
      return route.abort();
    });
    await page.clock.setFixedTime(new Date(SYNTH_NOW));
    await page.goto(BASE + 'capture.html?gap=300'); // 待ち時間を短くする
    await page.click('#go');
    await page.waitForSelector('#done:not([hidden])', { timeout: 240000 });
    const bundle = await page.evaluate(() => window.__bundle);
    expect(errors).toEqual([]);
    expect(bundle.retriedAfterLimit).toBeGreaterThan(0);
    expect(await page.textContent('#log')).toContain('神立：1分あたりの上限');
    expect(bundle.idcheck.forecast.length).toBe(13);
    expect(bundle.idcheck.ensemble.length).toBe(6);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-capture-'));
    const { manifest, shaMatch } = importBundle(bundle, { fixtureRoot: tmp, name: 'phone' });
    expect(shaMatch).toBe(true);
    expect(manifest.requests.length).toBeGreaterThan(100);
    // 取り込んだデータで旧版を再生すると、合成データの正解値（初期設定）と一致する
    // （時計は合成データの時刻に固定して取得したので、時刻もそろう）
    const run = await extractAll(path.join(tmp, 'phone'), { variants: ['default'] });
    expect(run.missing).toEqual([]);
    expect(run.jsErrors).toEqual([]);
    const golden = JSON.parse(fs.readFileSync(goldenPath('synthetic', 'default'), 'utf8'));
    expect(firstDiff(JSON.parse(JSON.stringify(run.result.default)), golden)).toBeNull();
  } finally {
    await browser.close();
  }
});
