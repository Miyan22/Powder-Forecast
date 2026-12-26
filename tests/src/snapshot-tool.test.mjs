// tools/snapshot.mjs（Actions の予報保存）：保存した応答で動かし、出力の形と上限時のふるまいを確かめる
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { collect, writeOutputs, savedForSlot } from '../../tools/snapshot.mjs';
import { sourceFetch } from './helpers.mjs';
import { RESORTS } from '../../src/config.js';

const tmpdir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pf-snap-'));
const quiet = () => {};
const noSleep = async () => {};
const limitResp = (reason) => ({ ok: false, status: 429, json: async () => ({ error: true, reason }) });

describe('tools/snapshot.mjs', () => {
  for (const source of ['synthetic', '2026-12-14T0047']) {
    it(`${source}：全スキー場のスナップショットと latest.json を書く`, async () => {
      const sf = sourceFetch(source);
      const res = await collect({ fetchFn: sf.fetch, nowMs: sf.now, gap: 0, log: quiet, sleepFn: noSleep });
      expect(res.failed).toEqual([]);
      const out = tmpdir();
      const name = writeOutputs(out, res);
      const snap = JSON.parse(fs.readFileSync(path.join(out, 'forecast/snapshots', name), 'utf8'));
      expect(snap.format).toBe('powder-forecast-snapshot/1');
      expect(snap.snapshots.length).toBe(RESORTS.reduce((a, r) => a + r.tiers.length, 0));
      for (const s of snap.snapshots) {
        expect(s.issued).toBe(snap.issued);
        const ws = new Set(s.periods.map((p) => p.window));
        for (const w of ['午前', '午後', '夜', '朝イチ', '滑走中']) expect(ws).toContain(w);
        const models = new Set(s.periods.map((p) => p.model));
        expect(models).toContain('mean');
        expect(models).toContain('ens');
        // 72時間より先の時間帯は入れない
        const last = Math.max(...s.periods.map((p) => Date.parse(p.start)));
        expect(last - Date.parse(snap.issued)).toBeLessThan(72 * 36e5);
      }
      const latest = JSON.parse(fs.readFileSync(path.join(out, 'latest.json'), 'utf8'));
      expect(Object.keys(latest.resorts)).toEqual(RESORTS.map((r) => r.id));
      expect(latest.resorts.kagura.tiers[0].days.length).toBeGreaterThanOrEqual(5);
      expect(latest.snapshot).toBe('data/forecast/snapshots/' + name);
      if (source === 'synthetic') expect(latest.synoptic.length).toBeGreaterThan(0);
      else expect(snap.synoptic_error).toBeTruthy(); // 旧版の取得には気圧配置が無い
    });
  }

  it('1分の上限は待って取り直し、1日の上限なら残りをやめて、latest.json は前回の値を残す', async () => {
    const sf = sourceFetch('synthetic');
    const out = tmpdir();
    writeOutputs(out, await collect({ fetchFn: sf.fetch, nowMs: sf.now, gap: 0, log: quiet, sleepFn: noSleep }));

    // 神立は各 URL の1回目だけ1分の上限、石打丸山から先は1日の上限
    const seen = new Set();
    let sleeps = 0;
    const fetchFn = async (url) => {
      if (url.includes('latitude=36.962') && !seen.has(url)) { seen.add(url); return limitResp('Minutely API request limit exceeded. Please try again in one minute.'); }
      if (/latitude=(36\.978|36\.763)/.test(url)) return limitResp('Daily API request limit exceeded. Please try again tomorrow.');
      return sf.fetch(url);
    };
    const res = await collect({ fetchFn, nowMs: sf.now + 12 * 36e5, gap: 1, log: quiet, sleepFn: async () => { sleeps++; } });
    expect(res.ctxs.map((c) => c.r.id)).toEqual(['kagura', 'kandatsu', 'maiko']);
    expect(res.failed.map((f) => f.resort)).toEqual(['ishiuchi', 'kawaba']);
    expect(res.failed[0].reason).toMatch(/Daily/);
    expect(sleeps).toBe(4); // 神立の前・神立の取り直し・舞子の前・石打丸山の前（川場は取りに行かない）
    writeOutputs(out, res);
    const latest = JSON.parse(fs.readFileSync(path.join(out, 'latest.json'), 'utf8'));
    expect(latest.resorts.kagura.stale).toBeUndefined();
    expect(latest.resorts.ishiuchi.stale).toBe(true);
    expect(latest.resorts.ishiuchi.issued).toBe('2026-12-13T15:20+09:00');
    expect(fs.readdirSync(path.join(out, 'forecast/snapshots')).length).toBe(2);

    // 全部だめなら何も書かない
    const none = await collect({ fetchFn: async () => limitResp('Daily API request limit exceeded.'), nowMs: sf.now + 24 * 36e5, gap: 1, log: quiet, sleepFn: noSleep });
    expect(writeOutputs(out, none)).toBe(false);
  });
});

describe('politeFetch', () => {
  it('同時数を絞り、切断と "Too many concurrent requests" は再試行する', async () => {
    const { politeFetch } = await import('../../tools/snapshot.mjs');
    let active = 0, peak = 0;
    const tries = new Map();
    const base = async (url) => {
      active++; peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      const n = (tries.get(url) || 0) + 1; tries.set(url, n);
      if (url.endsWith('/net') && n === 1) throw new TypeError('fetch failed');
      if (url.endsWith('/busy') && n <= 2) return new Response(JSON.stringify({ error: true, reason: 'Too many concurrent requests' }), { status: 429 });
      if (url.endsWith('/dead')) throw new TypeError('fetch failed');
      return new Response(JSON.stringify({ ok: url }), { status: 200 });
    };
    const f = politeFetch(base, { concurrency: 3, retries: 2, sleepFn: async () => {} });
    const urls = [...Array(10)].map((_, i) => 'u/' + i).concat(['u/net', 'u/busy']);
    const res = await Promise.all(urls.map((u) => f(u).then((r) => r.json())));
    expect(res.map((r) => r.ok)).toEqual(urls);
    expect(peak).toBeLessThanOrEqual(3);
    expect(tries.get('u/busy')).toBe(3);
    await expect(f('u/dead')).rejects.toThrow('fetch failed');
    expect(tries.get('u/dead')).toBe(3);
  });
});

describe('スナップショットの検証用の項目（2026-12-26 追加）', () => {
  it('各時間帯・各モデルに降水・雪になる水量・平均気温・直線と Kuchera の雪。既存の項目はそのまま', async () => {
    const sf = sourceFetch('2026-12-14T0047');
    const res = await collect({ fetchFn: sf.fetch, nowMs: sf.now, gap: 0, log: quiet, sleepFn: noSleep });
    const out = tmpdir();
    const name = writeOutputs(out, res);
    const snap = JSON.parse(fs.readFileSync(path.join(out, 'forecast/snapshots', name), 'utf8'));
    const kag = snap.snapshots.find((s) => s.resort === 'kagura' && s.tier === 0);
    const rows = kag.periods.filter((p) => ['午前', '午後', '夜'].includes(p.window) && p.model !== 'ens');
    expect(rows.length).toBeGreaterThan(20);
    for (const p of rows) {
      for (const k of ['snow_cm', 'rain_mm', 'precip_mm', 'snow_water_mm', 'temp_mean', 'snow_lin_cm']) expect(p[k], `${p.model} ${p.start} ${k}`).toBeTypeOf('number');
      expect(p.snow_water_mm).toBeLessThanOrEqual(p.precip_mm + 1e-6);
      // 初期値は自前換算・直線なので、表示の雪と直線の雪は同じ
      expect(p.snow_lin_cm).toBeCloseTo(p.snow_cm, 1);
      // 雨＋雪になる水量＝降水
      expect(p.rain_mm + p.snow_water_mm).toBeCloseTo(p.precip_mm, 1);
    }
    // 上空の気温があるモデルは Kuchera、無いモデルは空
    expect(rows.find((p) => p.model === 'jma_msm').snow_kuchera_cm).toBeTypeOf('number');
    // 朝イチの窓（平均の行）にも足す
    const am = kag.periods.find((p) => p.window === '朝イチ' && p.model === 'mean');
    expect(am.precip_mm).toBeTypeOf('number');
    // latest.json の形は変えない
    const latest = JSON.parse(fs.readFileSync(path.join(out, 'latest.json'), 'utf8'));
    expect(Object.keys(latest.resorts.kagura.tiers[0].days[0].morning).sort()).toEqual(['complete', 'mean', 'median', 'p10', 'p50', 'p90', 'snow_line_m', 't850']);
  });
});

describe('savedForSlot（遅れて始まった予備の定期実行）', () => {
  const at = (s) => Date.parse(s + '+09:00');
  const dirWith = (issued, failed = []) => {
    const out = tmpdir(), d = path.join(out, 'forecast/snapshots');
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, `${issued.slice(0, 10)}_${issued.slice(11, 13)}.json`), JSON.stringify({ issued: issued + '+09:00', failed }));
    return out;
  };
  it('夕方の分が 17:47 に保存済みなら、翌 1:40 に始まった 18:23 の予備は何もしない', () => {
    expect(savedForSlot(dirWith('2026-12-26T17:50'), at('2026-12-27T01:40'), '18:23')).toBe('2026-12-26_17.json');
  });
  it('その枠の保存が無い・失敗したスキー場がある・枠の指定が無いなら保存する', () => {
    expect(savedForSlot(dirWith('2026-12-26T09:08'), at('2026-12-27T01:40'), '18:23')).toBeNull();
    expect(savedForSlot(dirWith('2026-12-26T17:50', [{ resort: 'kawaba' }]), at('2026-12-27T01:40'), '18:23')).toBeNull();
    expect(savedForSlot(dirWith('2026-12-26T17:50'), at('2026-12-26T18:00'), undefined)).toBeNull();
    // 朝の枠：前夜の保存では済んだことにしない
    expect(savedForSlot(dirWith('2026-12-26T17:50'), at('2026-12-27T09:08'), '05:23')).toBeNull();
    expect(savedForSlot(tmpdir(), at('2026-12-27T09:08'), '05:23')).toBeNull();
  });
});
