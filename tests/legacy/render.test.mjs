// 旧版を 360px 幅で各スキー場・両方の表示に切り替え、エラーなく主要な行が出ることを確かめる（描画のスモークテスト）。
import { it, expect } from 'vitest';
import { openLegacy, waitRendered } from './harness.mjs';
import { synthResponse } from '../../tools/synth-openmeteo.mjs';
import { SYNTH_NOW } from './extract.mjs';

it('旧版：全スキー場・タイムラインと3時間表が描画できる', async () => {
  const { page, errors, close } = await openLegacy({ handleApi: async (u) => synthResponse(u, SYNTH_NOW), now: SYNTH_NOW });
  try {
    await page.setViewportSize({ width: 360, height: 800 });
    const resorts = await page.$$eval('#tabs button', (bs) => bs.map((b) => ({ id: b.dataset.id, name: b.textContent })));
    expect(resorts.map((r) => r.id)).toEqual(['kagura', 'kandatsu', 'maiko', 'ishiuchi', 'kawaba']);
    for (const r of resorts) {
      await page.click(`#tabs button[data-id="${r.id}"]`);
      await waitRendered(page, r.name);
      for (const v of ['tl', 'grid']) {
        await page.click(`#viewbar button[data-v="${v}"]`);
        const labels = await page.$$eval(v === 'tl' ? '.tl td.lab' : '.tier h2', (es) => es.map((e) => e.textContent));
        if (v === 'tl') {
          for (const want of ['天気', '信頼度', 'ENS 雪 cm', '雪 cm', '雨 mm', '最高 ℃', '最低 ℃', '湿度 %', '風 m/s', '0℃高度 m']) expect(labels.some((l) => l.startsWith(want))).toBe(true);
          expect(labels.some((l) => l.startsWith('運休リスク'))).toBe(r.id === 'kagura');
        } else {
          expect(labels.length).toBe(3);
        }
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow).toBeLessThanOrEqual(0);
      }
    }
    expect(errors.filter((e) => !/Failed to load resource/.test(e))).toEqual([]);
  } finally {
    await close();
  }
});
