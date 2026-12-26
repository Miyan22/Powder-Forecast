// 新しい画面のスモークテスト（幅 360px）：エラーなし・横にはみ出さない・主要な行と操作・タップ領域
import { describe, it, expect } from 'vitest';
import { openApp, waitApp } from './serve.mjs';
import { RESORTS } from '../../src/config.js';

const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

for (const source of ['synthetic', '2026-12-14T0047']) {
  describe(`新しい画面（${source}）`, () => {
    it('5スキー場とも表示でき、主要な行があり、360px で横にはみ出さない', async () => {
      const app = await openApp({ source });
      try {
        const { page } = app;
        await waitApp(page, RESORTS[0].name);
        const text = await page.textContent('#out');
        for (const w of ['朝イチ', '滑走中', '信頼度', '5cm以上', '0℃高度', '雪線', '雪の型', '運休リスク', '東西気圧差', '見通し']) expect(text).toContain(w);
        expect(await page.locator('.ol .olr').count()).toBeGreaterThanOrEqual(5);
        expect(await page.locator('section.sec svg.secsvg rect').count()).toBeGreaterThan(500);
        expect(await page.locator('#cards .dc').count()).toBeGreaterThanOrEqual(7);
        expect(await overflow(page)).toBe(0);
        for (const r of RESORTS.slice(1)) {
          await page.click(`#tabs button[data-id="${r.id}"]`);
          await waitApp(page, r.name);
          expect(await overflow(page)).toBe(0);
        }
        expect(app.errors).toEqual([]);
        if (source !== 'synthetic') {
          // 実応答は旧版の取得なので、新しい版だけが使う応答（ECMWF 上空・気圧配置）は無い。無くても表示が崩れないこと
          expect(app.missing.every((u) => /ecmwf_ifs025|pressure_msl/.test(u))).toBe(true);
          expect(await page.textContent('#stamp')).toContain('気圧配置なし');
          expect(await page.textContent('#stamp')).toMatch(/^0:47 取得/); // 取得時刻は JST（ブラウザのタイムゾーンによらない）
        }
      } finally { await app.close(); }
    });

    it('内訳・1時間ごと・3時間表・設定の操作', async () => {
      const app = await openApp({ source });
      try {
        const { page } = app;
        await waitApp(page, RESORTS[0].name);
        await page.locator('#tlscroll tr.ov td[data-cell]').nth(4).click();
        await page.waitForSelector('#panel');
        expect(await page.textContent('#panel')).toContain('モデル内訳');
        expect(await page.textContent('#panel')).toContain('重み付き平均');
        await page.locator('#tlscroll th[data-day]').nth(1).click();
        await page.waitForFunction(() => document.getElementById('panel')?.textContent.includes('1時間ごと'));
        expect(await page.locator('#panel .htab tbody tr').count()).toBe(24);
        await page.click('#viewbar button[data-v="grid"]');
        await page.waitForFunction(() => document.getElementById('out').textContent.includes('風と運休リスク'));
        expect(await overflow(page)).toBe(0);
        await page.click('#viewbar button[data-v="tl"]');
        await page.waitForSelector('#tlscroll');
        // 設定を変えると描き直し、保存される
        await page.locator('#settings > summary').click();
        await page.locator('#settings .sg summary', { hasText: '雪の計算' }).click();
        const before = await page.textContent('#cards');
        await page.selectOption('#slrMode', 'kuchera');
        await page.waitForFunction((b) => document.getElementById('cards').textContent !== b, before);
        expect(JSON.parse(await page.evaluate(() => localStorage.getItem('yuzawa-snow-v2'))).slrMode).toBe('kuchera');
        // タップする所は 44px 以上
        const small = await page.evaluate(() => [...document.querySelectorAll('header button, header select, nav button, #cards .dc, #settings summary')]
          .filter((e) => e.offsetParent && e.getBoundingClientRect().height < 44).map((e) => e.id || e.textContent.trim().slice(0, 12)));
        expect(small).toEqual([]);
        expect(app.errors).toEqual([]);
      } finally { await app.close(); }
    });
  });
}

describe('PC（幅 1440px）', () => {
  it('中央寄せで横にはみ出さず、日別カードは1列に並び、タイムラインの列が広がる。3時間表はエリアが横に並ぶ', async () => {
    const app = await openApp({ source: '2026-12-14T0047', viewport: { width: 1440, height: 900 } });
    try {
      const { page } = app;
      await waitApp(page, RESORTS[0].name);
      expect(await overflow(page)).toBe(0);
      const tops = await page.$$eval('#cards .dc', (els) => [...new Set(els.map((e) => e.getBoundingClientRect().top))]);
      expect(tops).toHaveLength(1);
      expect(await page.$eval('#tlscroll col:nth-child(2)', (e) => e.style.width)).toBe('68px');
      const [t, v] = await page.$$eval('#tabs, #viewbar', (els) => els.map((e) => e.getBoundingClientRect().top));
      expect(Math.abs(t - v)).toBeLessThan(4);
      await page.click('#viewbar button[data-v="grid"]');
      await page.waitForSelector('section.tier');
      const xs = await page.$$eval('section.tier', (els) => els.map((e) => e.getBoundingClientRect().left));
      expect(new Set(xs).size).toBeGreaterThan(1);
      expect(await overflow(page)).toBe(0);
      expect(app.errors).toEqual([]);
    } finally { await app.close(); }
  });
});

it('3時間表のモデル別の合計は 360px に収まる（id の注記は表の下）', async () => {
  const app = await openApp({ source: 'synthetic' });
  try {
    const { page } = app;
    await waitApp(page, RESORTS[0].name);
    await page.click('#viewbar button[data-v="grid"]');
    const d = page.locator('section.tier details').first();
    await d.locator('summary').click();
    const [sw, cw] = await d.locator('.scroll').evaluate((e) => [e.scrollWidth, e.clientWidth]);
    expect(sw).toBeLessThanOrEqual(cw);
    expect(await d.locator('.mfoot').textContent()).toMatch(/※1 .+から取得/);
  } finally { await app.close(); }
});

it('観測点の実測カードと、内訳の Kuchera の列（360px に収まる）', async () => {
  // 時計は 12/14 なので、12/13〜14 の値を持つ CSV を返す
  const head = 'time,depth_cm,temp_c,prcp_mm,wind_dir,wind_ms,source';
  const csv = [head, '2026-12-12T23:00,3,1,,,,x', '2026-12-13T00:00,3,1,,,,x', '2026-12-13T12:00,5,0,,,,x', '2026-12-14T00:00,8,-1.5,,,,x'].join('\n');
  const app = await openApp({ source: '2026-12-14T0047', fileHook: (rel) => (rel.startsWith('data/obs/station/') ? csv : null) });
  try {
    const { page } = app;
    await waitApp(page, RESORTS[0].name);
    await page.waitForSelector('.stobs');
    const t = await page.textContent('.stobs');
    for (const w of ['実測：三俣', '633m', '8cm', '+5cm', '-1.5℃']) expect(t).toContain(w);
    await page.locator('#tlscroll tr.ov td[data-cell]').nth(4).click();
    await page.waitForSelector('#panel');
    expect(await page.textContent('#panel thead')).toContain('Kuchera');
    const [sw, cw] = await page.locator('#panel .scroll').evaluate((e) => [e.scrollWidth, e.clientWidth]);
    expect(sw).toBeLessThanOrEqual(cw);
    expect(await overflow(page)).toBe(0);
    await page.click('#tabs button[data-id="maiko"]');
    await waitApp(page, '舞子');
    expect(await page.locator('.stobs').count()).toBe(0);
    expect(app.errors).toEqual([]);
  } finally { await app.close(); }
});
