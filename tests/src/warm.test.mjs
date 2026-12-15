// 上空の暖気で雪を雨にする判定（Bourgouin 2000 の融解エネルギー）。2026-12-13 夜、かぐら上部で地上は氷点下の予報なのに雨だった件
import { describe, it, expect } from 'vitest';
import { meltEnergy, meltFrac, snowOwn, snowLine } from '../../src/physics.js';
import { MODELS, ENS, RESORTS, mergeConfig } from '../../src/config.js';
import { loadResort } from '../../src/fetch.js';
import * as A from '../../src/aggregate.js';
import { sourceFetch } from './helpers.mjs';

const G = 9.80665;

describe('meltEnergy', () => {
  it('全層が氷点下なら 0、0℃をまたぐ区間は暖かい側だけを積分する', () => {
    expect(meltEnergy(1700, [{ z: 1500, t: -2 }, { z: 2000, t: -4 }, { z: 3000, t: -10 }])).toBe(0);
    // 1700m は内挿で +1.8℃、2000m で 0℃：300m・平均 0.9℃
    expect(meltEnergy(1700, [{ z: 1500, t: 3 }, { z: 2000, t: 0 }, { z: 3000, t: -6 }])).toBeCloseTo(G * 0.9 / 274.05 * 300, 3);
    // 0℃をまたぐ：2000m +2℃ → 3000m −2℃ は 2000〜2500m の 500m・平均 1℃
    const pa = meltEnergy(2000, [{ z: 1500, t: 4 }, { z: 2000, t: 2 }, { z: 3000, t: -2 }]);
    expect(pa).toBeCloseTo(G * 1 / 274.15 * 500, 3);
  });
  it('地上付近が氷点下でも、上に暖かい層があれば数える（凍雨・みぞれの形）', () => {
    expect(meltEnergy(1000, [{ z: 1000, t: -2 }, { z: 1500, t: 3 }, { z: 2500, t: -5 }])).toBeGreaterThan(13.2);
  });
  it('気圧面が足りない・エリアより上に面が無いときは null', () => {
    expect(meltEnergy(1700, [{ z: 1500, t: 2 }])).toBeNull();
    expect(meltEnergy(4000, [{ z: 1500, t: 2 }, { z: 3000, t: -5 }])).toBeNull();
  });
});

describe('meltFrac と雪の量', () => {
  const cfg = mergeConfig({});
  it('初期値はオン。5.6 J/kg 以下は影響なし、13.2 以上で全部雨、間は直線', () => {
    expect(cfg.warm).toBe(true);
    expect(meltFrac(cfg, 3)).toBe(0);
    expect(meltFrac(cfg, 9.4)).toBeCloseTo(0.5, 5);
    expect(meltFrac(cfg, 20)).toBe(1);
    expect(meltFrac(cfg, null)).toBe(0);
    expect(meltFrac(mergeConfig({ warm: false }), 20)).toBe(0);
  });
  it('溶ける割合だけ雪が減る', () => {
    expect(snowOwn(cfg, 1, -3, 90, null, null, 0.5)).toBeCloseTo(snowOwn(cfg, 1, -3, 90, null, null, 0) / 2, 6);
  });
});

describe('実データ 2026-12-14 0:47 取得：12/13 夜のかぐら', () => {
  it('上空が暖かかった夜は、雪が減って雨が増える（地上の判別だけでは全部雪）', async () => {
    const sf = sourceFetch('2026-12-14T0047');
    const r = RESORTS[0];
    const data = await loadResort(sf.fetch, mergeConfig({}), r, { models: MODELS, ens: ENS, synoptic: false });
    const night = (warm, ti) => {
      const ctx = A.makeCtx({ cfg: mergeConfig({ warm }), now: A.nowJ(sf.now), r, data, models: MODELS, ens: ENS });
      return A.periods(ctx, ti).cols.find((c) => c.c && new Date(c.d).toISOString().startsWith('2026-12-13') && c.i === 2).c;
    };
    const off = night(false, 0), on = night(true, 0);
    expect(off.sn).toBeCloseTo(3.4, 1); // MSM の重み 4（旧版の重み 3 では 3.5）
    expect(off.rn).toBeLessThan(0.2);
    expect(on.sn).toBeLessThan(off.sn * 0.75);
    expect(on.rn).toBeGreaterThan(1.5);
    // みつまた（900m）はほぼ全部雨
    expect(night(true, 2).sn).toBeLessThan(0.1);
  });
});

describe('推定雪線（+1℃ の高さ）', () => {
  it('+1℃ をまたぐ高さ。上空に暖かい層があれば一番高い所', () => {
    expect(snowLine([{ z: 1000, t: 3 }, { z: 2000, t: -1 }])).toBeCloseTo(1500, 6);
    // 1000m −1℃・1500m +3℃・2500m −5℃：+1℃ をまたぐのは 1250m と 1750m → 高い方
    expect(snowLine([{ z: 1000, t: -1 }, { z: 1500, t: 3 }, { z: 2500, t: -5 }])).toBeCloseTo(1750, 6);
  });
  it('実データ：12/13 夜のかぐらは雪線が上部（1700m）より上、翌日の午後には下がる', async () => {
    const sf = sourceFetch('2026-12-14T0047');
    const r = RESORTS[0];
    const data = await loadResort(sf.fetch, mergeConfig({}), r, { models: MODELS, ens: ENS, synoptic: false });
    const ctx = A.makeCtx({ cfg: mergeConfig({}), now: A.nowJ(sf.now), r, data, models: MODELS, ens: ENS });
    const col = (day, i) => A.periods(ctx, 0).cols.find((c) => c.c && new Date(c.d).toISOString().startsWith(day) && c.i === i).c;
    expect(col('2026-12-13', 2).sl).toBeGreaterThan(1700);
    expect(col('2026-12-13', 2).slWet).toBe(true);
    expect(col('2026-12-14', 1).sl).toBeLessThan(1000);
    const d14 = A.dailySummary(ctx, 0).find((d) => new Date(d.d).toISOString().startsWith('2026-12-14'));
    expect(d14.morning.snowLine).toBeGreaterThan(1700);
  });
});

describe('断面（時間×高さの気温）', () => {
  it('3時間ごと・300〜3000m の格子。12/14 0時のかぐら上空は 1700m が +、2500m が −、雪線と 0℃高度もそろう', async () => {
    const sf = sourceFetch('2026-12-14T0047');
    const r = RESORTS[0];
    const data = await loadResort(sf.fetch, mergeConfig({}), r, { models: MODELS, ens: ENS, synoptic: false });
    const ctx = A.makeCtx({ cfg: mergeConfig({}), now: A.nowJ(sf.now), r, data, models: MODELS, ens: ENS });
    const s = A.section(ctx, 0);
    expect(s.zs[0]).toBe(300);
    expect(s.zs.at(-1)).toBe(3000);
    expect(s.times[1] - s.times[0]).toBe(3 * 36e5);
    const k = s.times.findIndex((t) => new Date(t).toISOString().startsWith('2026-12-14T00'));
    const at = (z) => s.T[k][s.zs.indexOf(z)];
    expect(at(1700)).toBeGreaterThan(0);
    expect(at(2500)).toBeLessThan(0);
    expect(s.sl[k]).toBeGreaterThan(1700);
    expect(s.fl[k]).toBeGreaterThan(s.sl[k]);
    // 気温は高いほど低い（この時刻は逆転なし）
    expect(at(1000)).toBeGreaterThan(at(2000));
  });
});
