// src/ の単体テスト：物理関数は旧版の正解値（functions.json）と照合、新しい機能は仕様（HANDOFF §3）どおりか
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import * as P from '../../src/physics.js';
import * as A from '../../src/aggregate.js';
import { DEF, MODELS, ENS, RESORTS, clone, mergeConfig } from '../../src/config.js';
import { fetchModel, loadResort } from '../../src/fetch.js';
import { GOLDEN_ROOT } from '../legacy/extract.mjs';
import { synthResponse } from '../../tools/synth-openmeteo.mjs';

const G = JSON.parse(fs.readFileSync(path.join(GOLDEN_ROOT, 'functions.json'), 'utf8'));
const rd = (v) => (v == null || Number.isNaN(v) ? null : Math.round(v * 1e9) / 1e9);

describe('物理関数（旧版と一致）', () => {
  it('湿球温度', () => { for (const [t, rh, v] of G.wetbulb) expect(rd(P.wetbulb(t, rh))).toBe(v); });
  it('雪の割合', () => {
    const c = clone(DEF);
    for (const [t, rh, v] of G.snowFrac_wb) expect(rd(P.snowFrac(c, t, rh))).toBe(v);
    c.tmode = 't';
    for (const [t, v] of G.snowFrac_t) expect(rd(P.snowFrac(c, t, 80))).toBe(v);
  });
  it('雪水比', () => {
    const c = clone(DEF);
    for (const [t, v] of G.slr_lin) expect(rd(P.slrOf(c, t, null))).toBe(v);
    c.slrMode = 'kuchera';
    for (const [t, tc, v] of G.slr_kuchera) expect(rd(P.slrOf(c, t, tc))).toBe(v);
  });
  it('自前換算の雪', () => { for (const [p, t, rh, tc, v] of G.snowOwn) expect(rd(P.snowOwn(clone(DEF), p, t, rh, tc))).toBe(v); });
  it('0℃高度', () => {
    const prof = {
      cross: [[110, 4], [540, 1.5], [990, -1], [1460, -4], [3010, -14]], inversion2: [[110, -2], [320, 1], [540, 2], [990, -1], [1460, -5]],
      allNeg: [[110, -3], [540, -5], [990, -8], [1460, -11]], allNegFlat: [[110, -3], [540, -3], [990, -3]], allPos: [[110, 12], [540, 10], [990, 8], [1460, 6]],
      exactZero: [[110, 3], [540, 0], [990, -2]], one: [[540, -2]], withNulls: [[null, 3], [540, null], [990, -1], [1460, -4]], unsorted: [[1460, -4], [110, 4], [990, -1]],
    };
    for (const [k, a] of Object.entries(prof)) expect(rd(P.freezeAt(a.map(([z, t]) => ({ z, t }))))).toBe(G.freezeAt[k]);
  });
  it('風の内挿', () => {
    const w = [{ z: 770, s: 6, d: 200 }, { z: 1460, s: 12, d: 250 }, { z: 3010, s: 20, d: 280 }, { z: null, s: 5, d: 10 }];
    for (const [el, s, d] of G.windAt) expect(P.windAt(el, w).map(rd)).toEqual([s, d]);
    expect(P.windAt(1000, [{ z: 100, s: null, d: 10 }])).toEqual(G.windAt_empty);
  });
  it('運休リスクの段階', () => { for (const [k, v, d, lv] of G.lvlA) expect(P.riskLevel(clone(DEF), k, v, d)).toBe(lv); });
  it('予報時間の重み', () => {
    const now = A.nowJ(Date.UTC(2026, 11, 13, 6, 20)), m = MODELS.find((x) => x.id === 'ecmwf_ifs025');
    const ctx = { cfg: clone(DEF), now };
    for (const [h, v] of G.W_ecmwf) expect(rd(A.W(ctx, m, now + h * 36e5))).toBe(v);
  });
  it('営業時間', () => { for (const [h, v] of G.isOpenHour) expect(A.isOpenHour(Date.UTC(2026, 11, 13, h))).toBe(v); });
});

describe('新しい計算（HANDOFF §3）', () => {
  it('風による雪水比の減衰（初期値オフ）', () => {
    const c = clone(DEF);
    expect(P.slrOf(c, -5, null, 20)).toBe(11);
    c.windSlr = true;
    expect(P.slrOf(c, -5, null, 8)).toBe(11);
    expect(P.slrOf(c, -5, null, 13)).toBeCloseTo(11 * 0.85, 10);
    expect(P.slrOf(c, -5, null, 30)).toBeCloseTo(11 * 0.6, 10);
  });
  it('雪の型', () => {
    expect(P.snowPattern(300, -8)).toBe('winter');
    expect(P.snowPattern(10, -4)).toBe('weakWinter');
    expect(P.snowPattern(225, -6)).toBe('winter');
    expect(P.snowPattern(200, 0)).toBe('warm');
    expect(P.snowPattern(60, -10)).toBe('east');
    expect(P.snowPattern(15, -10)).toBe('east');
    expect(P.snowPattern(270, 0)).toBe('other');
    expect(P.snowPattern(180, -8)).toBe('other');
    expect(P.snowPattern(null, -8)).toBe(null);
  });
  it('パウダー判定', () => {
    expect(A.powderJudge(30, -6)).toBe('honmei');
    expect(A.powderJudge(30, -5)).toBe('kouho');
    expect(A.powderJudge(20, -3)).toBe('kouho');
    expect(A.powderJudge(19.9, -10)).toBe(null);
    expect(A.powderJudge(40, -2)).toBe(null);
  });
  it('気圧配置の指標', () => {
    const mk = (msl, z) => ({ time: ['2026-12-10T00:00', '2026-12-13T00:00'], msl, z500: z });
    const s = A.synopticSeries({ west: mk([1030, 1036], [0, 0]), east: mk([1010, 1008], [0, 0]), center: mk([0, 0], [5600, 5480]), siberia: mk([1050, 1055], [0, 0]) });
    const o = s.get(Date.UTC(2026, 11, 13, 0));
    expect(o).toEqual({ dp: 28, z500: 5480, dz500_72: -120, sib: 1055 });
    expect(s.get(Date.UTC(2026, 11, 10, 0)).dz500_72).toBe(null);
  });
});

describe('取得', () => {
  it('ECMWF は雪系を ecmwf_ifs、上空を ecmwf_ifs025 から取る', async () => {
    const now = Date.UTC(2026, 11, 13, 6, 20), asked = [];
    const fetchFn = async (url) => {
      const u = new URL(url), id = u.searchParams.get('models'); asked.push(id + (u.searchParams.get('hourly').startsWith('snowfall') ? ':snow' : ':upper'));
      // ecmwf_ifs は雪系は返すが、上空は全部 null（実 API と同じ）
      const r = synthResponse(url.replace('models=ecmwf_ifs&', 'models=ecmwf_ifs025&'), now);
      if (id === 'ecmwf_ifs' && !u.searchParams.get('hourly').startsWith('snowfall')) {
        const j = JSON.parse(r.body); for (const L of j) for (const k of Object.keys(L.hourly)) if (k !== 'time') L.hourly[k] = L.hourly[k].map(() => null);
        return { ok: true, status: 200, json: async () => j };
      }
      return { ok: r.status === 200, status: r.status, json: async () => JSON.parse(r.body) };
    };
    const m = MODELS.find((x) => x.id === 'ecmwf_ifs025');
    const locs = await fetchModel(fetchFn, clone(DEF), RESORTS[0], m);
    expect(locs.used).toBe('ecmwf_ifs');
    expect(locs.upperUsed).toBe('ecmwf_ifs025');
    expect(asked).toEqual(['ecmwf_ifs:snow', 'ecmwf_ifs025:upper']);
    expect(locs[0].wz.filter((x) => x != null).length).toBeGreaterThan(100);
    expect(locs[0].t850.filter((x) => x != null).length).toBeGreaterThan(100);
  });
});

describe('日ごとの要約（合成データ）', async () => {
  const now = Date.UTC(2026, 11, 13, 6, 20);
  const fetchFn = async (url) => { const r = synthResponse(url, now); return { ok: r.status === 200, status: r.status, json: async () => JSON.parse(r.body) }; };
  const cfg = mergeConfig({});
  const data = await loadResort(fetchFn, cfg, RESORTS[0], { models: MODELS, ens: ENS });
  const ctx = A.makeCtx({ cfg, now: A.nowJ(now), r: RESORTS[0], data, models: MODELS, ens: ENS });

  it('朝イチ（前日15時〜当日8時）と滑走中（8〜15時）がモデル平均の毎時の合計と一致', () => {
    const mp = A.ensHourly(ctx, 0), days = A.dailySummary(ctx, 0);
    const d = days[3];
    let m = 0; for (let t = d.d - 9 * 36e5 + 36e5; t <= d.d + 8 * 36e5; t += 36e5) m += mp.get(t).snow || 0;
    expect(d.morning.mean).toBeCloseTo(m, 9);
    let s = 0; for (let t = d.d + 9 * 36e5; t <= d.d + 15 * 36e5; t += 36e5) s += mp.get(t).snow || 0;
    expect(d.skiing.mean).toBeCloseTo(s, 9);
    expect(d.morning.complete && d.skiing.complete).toBe(true);
    expect(d.morning.ens.n).toBeGreaterThanOrEqual(10);
    expect(d.morning.ens.p10).toBeLessThanOrEqual(d.morning.ens.p90);
  });
  it('パウダー判定・型・運休リスクが日ごとに出る', () => {
    const days = A.dailySummary(ctx, 0);
    expect(days.some((d) => d.powder)).toBe(true);
    expect(days.some((d) => d.pattern === 'winter')).toBe(true);
    expect(days.some((d) => d.risk && Object.values(d.risk).some((x) => x > 0))).toBe(true);
  });
  it('雪の後の雨・プラス気温の警戒は、直前24時間に3cm以上積もった後だけ', () => {
    const mp = A.ensHourly(ctx, 2), w = A.warnHourly(ctx, 2);
    for (const [t, o] of w) {
      let s24 = 0; for (let k = 1; k <= 24; k++) s24 += mp.get(t - k * 36e5)?.snow || 0;
      expect(s24).toBeGreaterThanOrEqual(3);
      expect(o.rain || o.plus).toBe(true);
    }
  });
  it('時間帯のモデル内訳', () => {
    const pers = A.periods(ctx, 0), col = pers.cols.find((c) => c.c && c.c.sn > 3 && !c.past);
    const b = A.breakdown(ctx, 0, col.key);
    expect(b.rows.length).toBe(MODELS.length);
    expect(b.rows.find((r) => r.id === 'cma_grapes_global').ok).toBe(false);
    expect(b.hist.reduce((s, h) => s + h.p, 0)).toBeCloseTo(1, 9);
    expect(b.rows.filter((r) => r.full).length).toBeGreaterThan(3);
  });
});

describe('初期値の変更の反映（DEF_CHANGES）', () => {
  it('MSM の重みは新しい初期値 4。古い保存（版なし・3 のまま）は 4 に、自分で変えた値と新しい版の保存はそのまま', () => {
    expect(mergeConfig({}).weights.jma_msm).toBe(4);
    expect(mergeConfig({ weights: { jma_msm: 3 } }).weights.jma_msm).toBe(4);
    expect(mergeConfig({ weights: { jma_msm: 5 } }).weights.jma_msm).toBe(5);
    expect(mergeConfig({ rev: 2, weights: { jma_msm: 3 } }).weights.jma_msm).toBe(3);
    expect(mergeConfig({ weights: { jma_msm: 3 } }).rev).toBe(2);
  });
});
