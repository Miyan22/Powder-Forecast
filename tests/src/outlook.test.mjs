// 日ごとの見通し（規則で作る文）。2026-12-14 0:47 取得の実データ
import { describe, it, expect, beforeAll } from 'vitest';
import { MODELS, ENS, RESORTS, mergeConfig } from '../../src/config.js';
import { loadResort } from '../../src/fetch.js';
import * as A from '../../src/aggregate.js';
import { outlook } from '../../src/outlook.js';
import { sourceFetch } from './helpers.mjs';

let ctx;
beforeAll(async () => {
  const sf = sourceFetch('2026-12-14T0047');
  const r = RESORTS[0];
  const data = await loadResort(sf.fetch, mergeConfig({}), r, { models: MODELS, ens: ENS, synoptic: false });
  ctx = A.makeCtx({ cfg: mergeConfig({}), now: A.nowJ(sf.now), r, data, models: MODELS, ens: ENS });
});
const day = (os, s) => os.find((o) => new Date(o.d).toISOString().startsWith(s));

describe('outlook', () => {
  it('日ごとに記号・雪質・朝5時と昼の気温と風を出す', () => {
    const os = outlook(ctx, 0);
    expect(os.length).toBeGreaterThanOrEqual(8);
    for (const o of os) {
      expect(['◎', '○', '△', '?']).toContain(o.mark);
      expect(o.text.startsWith(o.quality)).toBe(true);
    }
    const d14 = day(os, '2026-12-14');
    expect(d14.t5).toBeTypeOf('number');
    expect(d14.w12).toBeTypeOf('number');
  });
  it('12/14 朝（昨夜の雨）：湿った重い雪で途中で雨、雪線が上部より上なので「上まで雨の心配」', () => {
    const d14 = day(outlook(ctx, 0), '2026-12-14');
    expect(d14.quality).toBe('湿った重い雪（途中で雨）');
    expect(d14.words.some((w) => w.startsWith('上まで雨の心配'))).toBe(true);
    expect(d14.snowLine).toBeGreaterThan(1700);
  });
  it('信頼度 C の日は ?、記号の決め方は規則どおり', () => {
    const os = outlook(ctx, 0), days = A.dailySummary(ctx, 0);
    for (const o of os) {
      const d = days.find((x) => x.d === o.d);
      if (d.grade === 'C') expect(o.mark).toBe('?');
      else if (d.powder) expect(o.mark).toBe('◎');
      else expect(o.mark).toBe((d.morning.mean ?? 0) >= 5 ? '○' : '△');
    }
  });
});
