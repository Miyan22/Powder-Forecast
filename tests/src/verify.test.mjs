// tools/verify.mjs：観測点の事例の見つけ方と、予報との比較（Open-Meteo は偽の応答。実際の観測は data/obs の 12/25〜26）
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detectEvents, loadObs, verifySide, writeVerify, hourSnow, PREV, FORECAST } from '../../tools/verify.mjs';
import { stationById } from '../../src/stations.js';
import { DEF, clone, LEVELS } from '../../src/config.js';
import { tnum } from '../../src/fetch.js';
import { ROOT } from '../legacy/harness.mjs';

const DATA = path.join(ROOT, 'data');
const T = (s) => tnum(s);

describe('detectEvents（実際の観測 12/25〜26）', () => {
  const ev = (id) => detectEvents(loadObs(DATA, stationById(id)), { from: T('2026-12-25T00:00'), to: T('2026-12-27T00:00') });
  it('三俣：0→50cm、積もり始め 3時（前の6時間の最小より 2cm 増えた時刻）、最大 16時', () => {
    expect(ev('300229')).toEqual([{ baseT: T('2026-12-26T01:00'), base: 0, onsetT: T('2026-12-26T03:00'), peakT: T('2026-12-26T16:00'), peak: 50, increase: 50 }]);
  });
  it('浅貝：前夜の 4cm を基準に +12（12/25 夕方の小さな増加とはまとめない）', () => {
    expect(ev('300232').map((e) => [e.base, e.peak, e.increase])).toEqual([[4, 16, 12]]);
  });
  it('武尊高原：2→22cm（±1cm の揺れでは始まらない）。最大のあとの横ばいを別の事例にしない', () => {
    const e = ev('200071');
    expect(e).toHaveLength(1);
    expect([e[0].base, e[0].peak, new Date(e[0].onsetT).toISOString().slice(11, 13)]).toEqual([2, 22, '02']);
  });
});

/** 偽の Open-Meteo：降水 2mm/h（窓の間）、地上 −2℃・湿度 95%、上空は高いほど冷たい（暖気なし） */
function fakeFetch({ prcp = 2, temp = -2, failModel = 'cma_grapes_global' } = {}) {
  const calls = [];
  const fn = async (url) => {
    calls.push(url);
    const u = new URL(url), q = u.searchParams;
    const n = q.get('latitude').split(',').length, model = q.get('models');
    if (model === failModel) return { ok: false, status: 400, json: async () => ({ error: true, reason: `Invalid model '${model}'` }) };
    const s = T(q.get('start_date') + 'T00:00'), e = T(q.get('end_date') + 'T23:00');
    const time = []; for (let t = s; t <= e; t += 36e5) time.push(new Date(t).toISOString().slice(0, 16));
    const hourly = { time };
    const els = q.get('elevation').split(',').map(Number);
    const one = (k) => {
      const h = { time };
      if (url.startsWith(PREV)) for (const v of q.get('hourly').split(',')) {
        h[v] = time.map((ts) => (v.startsWith('precipitation') ? (ts >= '2026-12-25T23:00' && ts <= '2026-12-26T10:00' ? prcp : 0) : v.startsWith('temperature') ? temp : 95));
      } else for (const l of LEVELS) {
        const z = { 1000: 110, 975: 330, 950: 560, 925: 790, 900: 1030, 850: 1500, 800: 2000, 700: 3050, 600: 4300 }[l];
        h[`geopotential_height_${l}hPa`] = time.map(() => z); h[`temperature_${l}hPa`] = time.map(() => -2 - (z - els[k]) * 0.006);
      }
      return { latitude: 0, longitude: 0, elevation: els[k], hourly: h };
    };
    const body = n > 1 ? Array.from({ length: n }, (_, k) => one(k)) : one(0);
    return { ok: true, status: 200, json: async () => body };
  };
  fn.calls = calls;
  return fn;
}

describe('verifySide（偽の予報）', () => {
  it('かぐら側：観測点ごとに直線と Kuchera の雪・実測÷予報・必要な雪水比・積もり始めのずれ・気温の誤差。参考の ENS と手入力も並べる', async () => {
    const fetchFn = fakeFetch();
    const evs = await verifySide({ fetchFn, dataDir: DATA, side: 'niigata', from: T('2026-12-25T00:00'), to: T('2026-12-27T00:00') });
    expect(evs.map((e) => e.id)).toEqual(['2026-12-26_niigata']);
    const e = evs[0];
    expect(e.stations.map((s) => [s.name, s.obs.increase_cm])).toEqual([['三俣', 50], ['二居', 35], ['浅貝', 12], ['湯沢', 20]]);
    // Previous Runs は観測点の座標と標高で取る（4地点を1回で）、上空は予報 API の過去分
    const prev = fetchFn.calls.filter((c) => c.startsWith(PREV));
    expect(prev.length).toBeGreaterThan(5);
    expect(new URL(prev[0]).searchParams.get('elevation')).toBe('633,819,998,332');
    expect(new URL(prev[0]).searchParams.get('hourly')).toContain('precipitation_previous_day2');
    expect(fetchFn.calls.some((c) => c.startsWith(FORECAST) && c.includes('temperature_850hPa'))).toBe(true);
    const mi = e.stations[0], msm = mi.models.find((m) => m.id === 'jma_msm');
    const x = msm.leads[1];
    // 窓（積もり始め 3時の12時間前〜16時）の降水 = 12時間×2mm（12/25 23時〜12/26 10時）
    expect(x.precip_mm).toBe(24);
    expect(x.snow_water_mm).toBe(24); // −2℃ なので全部雪
    const h = hourSnow(clone(DEF), 2, -2, 95, -2, 0, true);
    expect(x.snow_lin_cm).toBeCloseTo(h.lin * 12, 1);
    expect(x.obs_over_lin).toBeCloseTo(50 / (h.lin * 12), 1);
    expect(x.slr_needed).toBeCloseTo(50 * 10 / 24, 1);
    expect(x.snow_kuchera_cm).toBeTypeOf('number');
    expect(x.temp_bias).toBeTypeOf('number');
    // 9時まで：三俣は 0→40cm、予報は窓の始まり〜9時（降水は 10時まで）
    expect(mi.obs.increase_to_9am_cm).toBe(40);
    expect(x.to9_lin_cm).toBeCloseTo(h.lin * 11, 1);
    expect(x.to9_obs_over_lin).toBeCloseTo(40 / (h.lin * 11), 1);
    // 予報の雪が 1cm に達したのは 12/25 23時台 → 実測の積もり始め（3時）より早い
    expect(x.onset_shift_h).toBeLessThan(0);
    // 取得に失敗したモデルは理由を残す
    expect(mi.models.find((m) => m.id === 'cma_grapes_global').err).toMatch(/Invalid model/);
    // 参考：12/25 9時台のスナップショットの朝イチ ENS と比べる（三俣の朝イチの増加 34cm はみつまたの p90 を超える）
    expect(mi.ens_reference.issued).toMatch(/^2026-12-25T09/);
    const mitsu = mi.ens_reference.rows.find((r) => r.tier === 'みつまた');
    expect([mitsu.obs_increase, mitsu.above_p90]).toEqual([34, true]);
    // 参考の手入力に観測の代わりのモデル値（assumed）は入れない
    expect(e.reports.some((r) => r.source_type === 'model')).toBe(false);
    expect(e.reports.some((r) => r.area === 'かぐらエリア' && r.new_snow_cm === 40)).toBe(true);

    // 出力と集計（事例の数を出す）
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-verify-'));
    const r = writeVerify(out, evs, { keepOld: false });
    expect(r.events).toBe(1);
    expect(r.summary.niigata.events).toBe(1);
    expect(r.summary.niigata.reference_only_events).toBe(0);
    expect(r.summary.niigata.station_events).toBe(2); // 正解（verify）は三俣と二居
    expect(r.summary.gunma.events).toBe(0);
    const md = fs.readFileSync(path.join(out, 'verify/README.md'), 'utf8');
    expect(md).toContain('かぐら側（新潟・湯沢町）：事例 1 件（正解の観測点×事例 2）');
    expect(md).toContain('前日時点の予報ではない');
  });
});
