// tools/verify.mjs：観測点の事例の見つけ方と、予報との比較（Open-Meteo は偽の応答。実際の観測は data/obs の 12/25〜26）
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detectEvents, loadObs, verifySide, writeVerify, hourSnow, splitObs, splitRatio, PREV, FORECAST } from '../../tools/verify.mjs';
import { hourlyGain, obsDay, dayClass, judgeDay, truthStatus, windTurn, DIR16 } from '../../tools/verify-obs.mjs';
import { stationById, stationDir } from '../../src/stations.js';
import { DEF, clone, LEVELS } from '../../src/config.js';
import { tnum } from '../../src/fetch.js';
import { ROOT } from '../legacy/harness.mjs';

const DATA = path.join(ROOT, 'data');
const T = (s) => tnum(s);

describe('detectEvents（実際の観測 12/25〜26）', () => {
  const ev = (id) => detectEvents(loadObs(DATA, stationById(id)), { from: T('2026-12-25T00:00'), to: T('2026-12-27T00:00') });
  it('三俣：0→50cm、積もり始め 3時（前の6時間の最小より 2cm 増えた時刻）、最大 16時', () => {
    expect(ev('300229')).toEqual([{ baseT: T('2026-12-26T01:00'), base: 0, onsetT: T('2026-12-26T03:00'), peakT: T('2026-12-26T16:00'), peak: 50, increase: 50,
      quality: { onset_gap_h: 0, missing_h: 1, ended: true, usable: true } }]); // 13時は欠測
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

/** 積雪の並び（null＝欠測）→ Map。1つ目が start の時刻 */
const ser = (start, depths, extra = {}) => new Map(depths.map((d, i) => [T(start) + i * 36e5, { depth: d, temp: null, prcp: null, dir: null, ws: null, ...(extra[i] || {}) }]));

describe('欠測の扱い', () => {
  const S = '2027-01-10T00:00';
  it('欠測をまたぐ増加を1時間の降雪と数えない。欠測の時間数を残す', () => {
    const g = hourlyGain(ser(S, [10, 11, null, null, 20, 19, 21]), T(S), T('2027-01-10T06:00'));
    expect(g).toEqual({ gain: 3, gapGain: 9, pairs: 3 });
  });
  it('欠測が事例の4分の1を超えたら使わない', () => {
    const e = detectEvents(ser(S, [10, 10, 10, null, null, 20, 22, 23, 23, 23, 23, 23, 23, 23]));
    expect(e[0].quality).toEqual({ onset_gap_h: 2, missing_h: 2, ended: true, usable: false });
  });
  it('二居 12/26：積もり始めの直前2時間が欠測。増えた量は使うが、始まりの時刻は正確でない', () => {
    const e = detectEvents(loadObs(DATA, stationById('300230')), { from: T('2026-12-26T00:00'), to: T('2026-12-27T00:00') });
    expect([e[0].increase, e[0].quality.onset_gap_h, e[0].quality.usable]).toEqual([35, 2, true]);
  });
  it('6時間以上欠測したあとの値は、前の値と比べて増えていても事例にしない', () => {
    expect(detectEvents(ser(S, [10, 10, ...Array(8).fill(null), 40, 40, 40, 40, 40, 40, 40, 40]))).toEqual([]);
  });
  it('降っている途中で欠測・記録の終わりになった事例は usable=false', () => {
    const e = detectEvents(ser(S, [10, 10, 12, 15, 20, 25, null, null, null, null, null, null]));
    expect([e[0].increase, e[0].quality.ended, e[0].quality.usable]).toEqual([15, false, false]);
    expect(detectEvents(ser(S, [10, 10, 12, 15, 20, 25]))[0].quality.usable).toBe(false);
  });
  it('正解の観測点の状態：欠測と「増加が小さい」を区別する', () => {
    const a = ser(S, [10, 10, 11, 11, 11, 11]), b = ser(S, [10, null, null, null, null, null]), to = T('2027-01-10T05:00');
    expect([truthStatus(a, null, T(S), to), truthStatus(b, null, T(S), to), truthStatus(a, { quality: { usable: false } }, T(S), to)]).toEqual(['small', 'missing', 'incomplete']);
  });
  it('from の時刻に降り続いている雪を、新しい事例と数えない', () => {
    const d = Array.from({ length: 30 }, (_, i) => (i < 12 ? 10 : Math.min(40, 10 + (i - 11) * 2)));
    expect(detectEvents(ser(S, d))).toHaveLength(1);
    expect(detectEvents(ser(S, d), { from: T('2027-01-10T18:00') })).toEqual([]);
  });
  it('実際の欠測：三俣は 12/31 1時で切れる。12/31 8時と 1/1 8時の24時間は数えない', () => {
    const mi = loadObs(DATA, stationById('300229')), day = (d) => obsDay(mi, T(d + 'T00:00'));
    expect([day('2026-12-30').usable, day('2026-12-31').usable, day('2027-01-01').usable]).toEqual([true, false, false]);
    expect([day('2026-12-31').net, judgeDay(day('2026-12-31'), 20)]).toEqual([null, null]);
  });
});

describe('毎朝8時区切りの24時間', () => {
  it('三俣 12/30：差 33cm、1時間ごとの増加の合計はそれより多い（沈む分）', () => {
    const o = obsDay(loadObs(DATA, stationById('300229')), T('2026-12-30T00:00'));
    expect([o.d0, o.d1, o.net, o.missing]).toEqual([35, 68, 33, 2]); // 12/29 10・11時が欠測
    expect(o.gain).toBe(42);
    expect(dayClass(o)).toBe('strong');
  });
  it('降雪が無い日に予報が多すぎた日・沈みだけの日・少なすぎた日を見分ける', () => {
    const flat = obsDay(ser('2027-01-09T08:00', Array(25).fill(30)), T('2027-01-10T00:00'));
    expect([dayClass(flat), judgeDay(flat, 5), judgeDay(flat, 1)]).toEqual(['none', 'over', 'ok']);
    const settle = obsDay(ser('2027-01-09T08:00', Array.from({ length: 25 }, (_, i) => (i < 9 ? 30 + i : 38 - Math.floor((i - 8) / 2)))), T('2027-01-10T00:00'));
    expect([settle.net, settle.gain, dayClass(settle)]).toEqual([0, 8, 'weak']);
    expect([judgeDay(settle, 8), judgeDay(settle, 12)]).toEqual(['ok', 'over']);
    const big = obsDay(ser('2027-01-09T08:00', Array.from({ length: 25 }, (_, i) => 30 + i)), T('2027-01-10T00:00'));
    expect([judgeDay(big, 10), judgeDay(big, 20)]).toEqual(['under', 'ok']);
  });
});

describe('水の量と雪水比の分解', () => {
  it('実測÷予報の雪 ＝ 水の量 × 雪水比。降水が欠測の時刻は両方から除く', () => {
    const s = ser('2027-01-10T00:00', [0, 0, 4, 8, 12, 12, 12, 12, 12, 12, 12], Object.fromEntries([1, 2, 3, 4].map((i) => [i, { prcp: 4 }])));
    const [e] = detectEvents(s), o = splitObs(s, e);
    expect([o.p, o.inc, o.usable]).toEqual([12, 12, true]); // 1→4時、4mm×3
    const x = splitRatio(o, { p: 8, sw: 8, lin: 5.6, ku: 8 });
    expect([x.water, x.slr_lin, x.slr_kuchera, x.total_lin]).toEqual([1.5, 1.43, 1, 2.14]);
    expect(x.water * x.slr_lin).toBeCloseTo(x.total_lin, 1);
    // 雨の予報だったモデルは、雪水比の比を出さない
    expect(splitRatio(o, { p: 20, sw: 1, lin: 0.7, ku: 0.7 })).toMatchObject({ water: 0.6, rain_forecast: true });
    expect(splitRatio(o, { p: 20, sw: 1, lin: 0.7, ku: 0.7 }).slr_lin).toBeUndefined();
  });
});

describe('風が北西〜北に変わった時刻（アメダスの実測）', () => {
  const turn = (id, c) => { const w = windTurn(loadObs(DATA, stationById(id)), T(c) - 24 * 36e5, T(c) + 12 * 36e5, T(c)); return w && [new Date(w.t).toISOString().slice(5, 13), DIR16[w.dir], w.prevMissing]; };
  it('12/26：柏崎・長岡 1時 → 湯沢 2時（三俣の積もり始めは 3時）', () => {
    expect([turn('54541', '2026-12-26T03:00'), turn('54501', '2026-12-26T03:00'), turn('54841', '2026-12-26T03:00')]).toEqual([['12-26T01', '北西', 0], ['12-26T01', '北西', 0], ['12-26T02', '北北西', 0]]);
  });
  it('1/1：湯沢は 12時が欠測なので、13時の直前が欠測と分かるようにする', () => {
    expect(turn('54841', '2027-01-01T13:00')).toEqual(['01-01T13', '北北西', 1]);
  });
  it('風向がはっきり変わらなければ null（12/28 夜の小さな降雪）', () => { expect(turn('54501', '2026-12-28T21:00')).toBeNull(); });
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
    const { events: evs, daily } = await verifySide({ fetchFn, dataDir: DATA, side: 'niigata', from: T('2026-12-25T00:00'), to: T('2026-12-27T00:00') });
    expect(evs.map((e) => e.id)).toEqual(['2026-12-26_niigata']);
    const e = evs[0];
    expect(e.stations.map((s) => [s.name, s.obs.increase_cm])).toEqual([['三俣', 50], ['二居', 35], ['浅貝', 12], ['湯沢', 30]]);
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
    // 24時間：12/25・12/26 の朝8時まで。降雪の無い 12/25 も入る
    expect(daily.map((d) => d.date)).toEqual(['2026-12-25', '2026-12-26']);
    expect(daily[0].stations.map((s) => s.name)).toEqual(['三俣', '二居', '浅貝', '湯沢']);
    const d26 = daily[1].stations[0];
    expect([d26.name, d26.obs.net_cm, d26.obs.class, d26.fc.mean[1].judge]).toEqual(['三俣', 34, 'strong', 'under']);
    expect(d26.fc.mean[1].lin).toBeCloseTo(h.lin * 10, 1); // 全モデルが同じ値なので平均も同じ（23時〜8時）
    // 風向と、湯沢の水の量・雪水比
    expect(e.wind.map((w) => [w.name, w.turn.time.slice(5, 13)])).toEqual([['湯沢', '12-26T02'], ['長岡', '12-26T01'], ['柏崎', '12-26T01']]);
    const yz = e.stations.find((s) => s.name === '湯沢');
    expect(yz.water.usable).toBe(true);
    const sp = yz.models.find((m) => m.id === 'mean').leads[1].split;
    expect(sp.water * sp.slr_lin).toBeCloseTo(sp.total_lin, 1);
    expect(e.stations[1].models.find((m) => m.id === 'jma_msm').leads[1].onset_shift_h).toBeNull(); // 二居は積もり始めの直前が欠測
    expect([e.counted, e.truth.map((t) => t.status)]).toEqual([true, ['ok', 'ok']]);
    // 期間の途中から調べても、降り続いている雪を新しい事例にしない
    expect((await verifySide({ fetchFn, dataDir: DATA, side: 'niigata', from: T('2026-12-26T06:00'), to: T('2026-12-27T00:00') })).events).toEqual([]);

    const r = writeVerify(out, { events: evs, daily });
    expect(r.events).toBe(1);
    expect(r.summary.niigata.events).toBe(1);
    expect(r.summary.niigata.not_counted).toEqual({ missing: 0, incomplete: 0, small: 0 });
    expect(r.daily.find((x) => x.name === '三俣').days).toBe(2);
    expect(r.summary.niigata.station_events).toBe(2); // 正解（verify）は三俣と二居
    expect(r.summary.gunma.events).toBe(0);
    const md = fs.readFileSync(path.join(out, 'verify/README.md'), 'utf8');
    expect(md).toContain('かぐら側（新潟・湯沢町）：事例 1 件（正解の観測点×事例 2）');
    expect(md).toContain('前日時点の予報ではない');
    expect(md).toContain('水の量（実測÷予報）'); expect(md).toContain('毎朝8時区切りの24時間');
    // 調べ直した期間に、今回見つからなかった古い事例が残っていれば消す。期間の外は残す
    const ed = path.join(out, 'verify/events'), old = (id, start) => fs.writeFileSync(path.join(ed, id + '.json'), JSON.stringify({ ...e, id, start }));
    old('2026-12-25_niigata', '2026-12-25T22:00'); old('2026-12-20_niigata', '2026-12-20T16:00');
    writeVerify(out, { events: evs, daily }, { ranges: [{ side: 'niigata', from: T('2026-12-25T00:00'), to: T('2026-12-27T00:00') }] });
    expect(fs.readdirSync(ed)).toEqual(['2026-12-20_niigata.json', '2026-12-26_niigata.json']);
  });
  it('正解の観測点がすべて欠測の事例（1/1〜 のかぐら側）は、書くが件数に入れない', async () => {
    // 実際の記録を 1/1 18時で切って使う（あとから記録が増えても結果が変わらないように）
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-verify-data-'));
    for (const id of ['300229', '300230', '54841']) for (const m of ['2026-12', '2027-01']) {
      const rel = path.join('obs', stationDir(stationById(id)), m + '.csv');
      if (!fs.existsSync(path.join(DATA, rel))) continue;
      const [head, ...rows] = fs.readFileSync(path.join(DATA, rel), 'utf8').trim().split('\n');
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), [head, ...rows.filter((l) => l.slice(0, 16) <= '2027-01-01T18:00')].join('\n') + '\n');
    }
    const { events } = await verifySide({ fetchFn: fakeFetch(), dataDir: dir, side: 'niigata', from: T('2027-01-01T00:00'), to: T('2027-01-01T18:00') });
    expect(events).toHaveLength(1);
    expect([events[0].counted, events[0].truth.map((t) => t.status)]).toEqual([false, ['missing', 'missing']]);
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-verify-')), r = writeVerify(out, { events, daily: [] });
    expect([r.summary.niigata.events, r.summary.niigata.not_counted.missing]).toEqual([0, 1]);
  });
});
