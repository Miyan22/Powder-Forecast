// 実績まわりの道具：アメダス取り込み（tools/amedas.mjs）、記録の書き出し（tools/obs-daily.mjs）、まとめ（tools/obs-all.mjs）
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { rowsOf, mergeRows, importAmedas, STATIONS, BASE } from '../../tools/amedas.mjs';
import { readDocs, writeDaily, sourceType, writeStations } from '../../tools/obs-daily.mjs';
import { buildAll } from '../../tools/obs-all.mjs';
import { ROOT } from '../legacy/harness.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pf-obs-'));
const SAMPLE = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/jma/54841_20261214_00.json'), 'utf8')); // 湯沢 2026-12-14 0〜2時（実データ）

describe('tools/amedas.mjs', () => {
  it('10分ごとの値から正時の行だけを取り、品質フラグが 0 でない値は空にして qc に残す', () => {
    const rows = rowsOf(SAMPLE);
    expect(rows.map((r) => r.time)).toEqual(['2026-12-14T00:00', '2026-12-14T01:00']);
    expect(rows[0]).toMatchObject({ snow: 0, snow1h: 0, snow24h: 0, temp: 5.4, humidity: 92 });
    const bad = rowsOf({ '20261214030000': { snow: [12, 0], snow1h: [null, 5], temp: [-1.2, 1] } });
    expect(bad[0]).toEqual({ time: '2026-12-14T03:00', snow: 12, qc: 'snow1h temp' });
  });

  it('月ごとの CSV に合わせ、同じ時刻は新しい値で上書きする', () => {
    const dir = tmp();
    mergeRows(dir, [{ time: '2026-11-30T23:00', snow: 1 }, { time: '2026-12-01T00:00', snow: 2 }]);
    mergeRows(dir, [{ time: '2026-12-01T00:00', snow: 3 }, { time: '2026-12-01T01:00', snow: 4, qc: 'temp' }]);
    expect(fs.readdirSync(dir).sort()).toEqual(['2026-11.csv', '2026-12.csv']);
    const dec = fs.readFileSync(path.join(dir, '2026-12.csv'), 'utf8').trim().split('\n');
    expect(dec).toHaveLength(3);
    expect(dec[1].startsWith('2026-12-01T00:00,3,')).toBe(true);
    expect(dec[2].endsWith(',temp')).toBe(true);
  });

  it('過去 days 日分を全地点で取り、404 のファイルは飛ばし、失敗した地点は残りに影響しない', async () => {
    const seen = [];
    const fetchFn = async (url) => {
      seen.push(url);
      if (url.includes('/42121/')) return { ok: false, status: 503 };
      if (!url.endsWith('20261214_00.json')) return { ok: false, status: 404 };
      return { ok: true, status: 200, json: async () => SAMPLE };
    };
    const out = tmp();
    const res = await importAmedas({ fetchFn, outDir: out, nowMs: Date.UTC(2026, 11, 13, 17, 0), days: 2, log: () => {}, pause: 0 });
    expect(seen.filter((u) => u.includes('/54841/')).map((u) => u.slice(BASE.length + 6))).toEqual(
      ['20261213_00.json', '20261213_03.json', '20261213_06.json', '20261213_09.json', '20261213_12.json', '20261213_15.json', '20261213_18.json', '20261213_21.json',
        '20261214_00.json', '20261214_03.json', '20261214_06.json', '20261214_09.json', '20261214_12.json', '20261214_15.json', '20261214_18.json', '20261214_21.json']);
    expect(res.filter((r) => r.ok).length).toBe(STATIONS.length - 1);
    expect(res.find((r) => r.code === '42121').ok).toBe(false);
    expect(fs.existsSync(path.join(out, 'obs/amedas/54841_湯沢/2026-12.csv'))).toBe(true);
  });
});

describe('tools/obs-daily.mjs と obs-all.mjs', () => {
  const line = (data, updatedAt) => JSON.stringify({ notice: '…', data, id: 'x', version: 1, updatedAt });
  const obs = [
    line({ date: '2026-12-04', resort: 'kagura', area: 'みつまた', depth: 50, depthDiff: 0, newSnow: 2, status: '営業中', source: 'https://www.e-yuzawa.gr.jp/sys/ski-print/', reportedAt: '12/04 07:13', note: 'a', recordedBy: 'mi' }, '2026-12-04T00:08:56Z'),
    line({ date: '2026-12-04', resort: 'kagura', area: 'かぐら上部', depth: null, newSnow: 5, status: '営業中', source: 'Mi（手入力）', recordedBy: 'mi' }, '2026-12-04T00:08:50Z'),
    line({ date: '2026-12-14', resort: 'kagura', area: 'かぐら上部', status: '休業中', precipType: '雨', precipTypeTopM: 1700, precipTypeWindow: '12/13夜〜12/14朝', source: 'Mi（手入力）：かぐらライブカメラの目視', recordedBy: 'mi' }, '2026-12-13T19:30:00Z'),
    line({ date: '2026-12-15', resort: 'kagura', area: '1400m付近', elevM: 1400, depth: null, depthLo: 2, depthHi: 3, status: '休業中', source: 'Mi（手入力）：現地情報の目視', recordedBy: 'mi' }, '2026-12-15T00:50:00Z'),
    line({ date: '2026-12-15', resort: 'kagura', area: '1700m（MSM）', elevM: 1700, assumedCm: 2.7, assumedFrom: 'JMA MSM 5km', assumedWindow: '昨晩', status: '休業中', source: 'JMA MSM 5km（Open-Meteo）', recordedBy: 'mi' }, '2026-12-15T01:00:00Z'),
    line({ date: '2026-12-05', resort: 'kagura', area: '全体', depth: 50, depthDiff: 0, newSnow: null, status: '営業中', source: 'https://surfsnow.jp/guide/htm/r0070we.htm', recordedBy: 'claude' }, '2026-12-05T00:22:43Z'),
  ].join('\n');
  const check = [line({ date: '2026-12-04', result: '確認できず', checkedAt: '2026-12-04T14:25:00+09:00', source: 's', note: 'n', recordedBy: 'claude' }, '2026-12-04T05:22:29Z')].join('\n');

  it('HANDOFF §5.3 の形で日ごとに書き、渡さなかったコレクションは既存の値を残す', () => {
    const out = tmp();
    expect(writeDaily(out, { obs: readDocs(obs), lift: [], liftcheck: readDocs(check) })).toEqual(['2026-12-04', '2026-12-05', '2026-12-14', '2026-12-15']);
    const o15 = JSON.parse(fs.readFileSync(path.join(out, 'obs/daily/2026-12-15.json'), 'utf8')).obs;
    expect(o15.find((o) => o.area === '1400m付近')).toMatchObject({ elev_m: 1400, depth_cm: null, depth_lo_cm: 2, depth_hi_cm: 3, assumed_cm: null, source_type: 'manual' });
    expect(o15.find((o) => o.area === '1700m（MSM）')).toMatchObject({ elev_m: 1700, depth_cm: null, assumed_cm: 2.7, assumed_from: 'JMA MSM 5km', source_type: 'model' });
    const rain = JSON.parse(fs.readFileSync(path.join(out, 'obs/daily/2026-12-14.json'), 'utf8')).obs[0];
    expect(rain).toMatchObject({ status: '休業中', precip_type: '雨', precip_type_top_m: 1700, precip_type_window: '12/13夜〜12/14朝', source_type: 'manual', new_snow_cm: null });
    const d = JSON.parse(fs.readFileSync(path.join(out, 'obs/daily/2026-12-04.json'), 'utf8'));
    expect(Object.keys(d)).toEqual(['date', 'recorded_at', 'obs', 'lift', 'liftcheck']);
    expect(d.recorded_at).toBe('2026-12-04T14:22:29+09:00');
    expect(d.obs.map((o) => [o.area, o.new_snow_cm, o.depth_cm, o.source_type, o.recorded_by])).toEqual([['かぐら上部', 5, null, 'manual', 'mi'], ['みつまた', 2, 50, 'other', 'mi']]);
    expect(d.liftcheck[0]).toMatchObject({ resort: 'kagura', result: '確認できず', checked_at: '2026-12-04T14:25:00+09:00' });
    // 積雪だけ渡し直しても、運行確認は消えない。中身が同じなら書かない
    expect(writeDaily(out, { obs: readDocs(obs) })).toEqual([]);
    expect(JSON.parse(fs.readFileSync(path.join(out, 'obs/daily/2026-12-04.json'), 'utf8')).liftcheck).toHaveLength(1);
    // since より前の日は触らない
    expect(writeDaily(out, { obs: readDocs(obs).map((o) => ({ ...o, note: 'changed' })) }, { since: '2026-12-05' })).toEqual(['2026-12-05', '2026-12-14', '2026-12-15']);

    const all = buildAll(out);
    expect(all.days).toBe(4);
    expect(all.rows).toBe(7);
    expect(all.csv).toMatch(/2026-12-14,obs,kagura,かぐら上部,,,,,,,,,,,休業中,雨,1700,12\/13夜〜12\/14朝,/);
    expect(all.csv).toMatch(/2026-12-15,obs,kagura,1400m付近,1400,,,,2,3,,,,,休業中,/);
    expect(all.csv).toMatch(/2026-12-15,obs,kagura,1700m（MSM）,1700,,,,,,,2\.7,JMA MSM 5km,昨晩,休業中,/);
    expect(all.csv.split('\n')[1]).toMatch(/^2026-12-04,obs,kagura,かぐら上部,,5,/);
  });

  it('source_type の判定', () => {
    expect(sourceType('https://surfsnow.jp/guide/htm/r0070we.htm')).toBe('surfsnow');
    expect(sourceType('Mi（手入力）', 'mi')).toBe('manual');
    expect(sourceType('https://www.princehotels.co.jp/ski/kagura/')).toBe('official');
    expect(sourceType('https://www.e-yuzawa.gr.jp/sys/ski-print/', 'claude')).toBe('other');
  });
});

describe('tools/obs-daily.mjs --station', () => {
  const doc = (o, updatedAt) => JSON.stringify({ data: o, id: `${o.date}_${o.stationId}`, version: 1, updatedAt });
  it('powdersearch の観測点だけを月ごとの CSV に。同じ時刻は上書き、欠けた時刻は空欄（0 にしない）、アメダスは書かない', async () => {
    const out = tmp();
    const d1 = { date: '2026-12-26', stationId: '300229', name: '三俣', elevM: 633, depth: { 1: 0, 2: 1, 6: 24 }, temp: { 1: 0.5, 2: -0.4, 6: -2.1 }, source: 'https://powdersearch.jp/x', recordedBy: 'claude' };
    const yz = { date: '2026-12-26', stationId: '54841', name: '湯沢', depth: { 6: 6 }, source: 'https://powdersearch.jp/y' };
    let r = writeStations(out, readDocs([doc(d1, '2026-12-26T00:00:00Z'), doc(yz, '2026-12-26T00:00:00Z')].join('\n')));
    expect(r.written.map((f) => path.relative(out, f))).toEqual(['obs/station/300229_三俣/2026-12.csv']);
    expect(r.skipped[0]).toMatch(/54841 湯沢：アメダス/);
    // 後から同じ日の続き（8時）と 6時の訂正。2時の気温は新しい文書に無いので前の値を残す
    const d2 = { ...d1, depth: { 6: 25, 8: 34 }, temp: { 8: -3 } };
    r = writeStations(out, readDocs(doc(d2, '2026-12-26T02:00:00Z')));
    const lines = fs.readFileSync(path.join(out, 'obs/station/300229_三俣/2026-12.csv'), 'utf8').trim().split('\n');
    expect(lines[0]).toBe('time,depth_cm,temp_c,prcp_mm,wind_dir,wind_ms,source');
    expect(lines.slice(1)).toEqual([
      '2026-12-26T01:00,0,0.5,,,,https://powdersearch.jp/x',
      '2026-12-26T02:00,1,-0.4,,,,https://powdersearch.jp/x',
      '2026-12-26T06:00,25,-2.1,,,,https://powdersearch.jp/x',
      '2026-12-26T08:00,34,-3,,,,https://powdersearch.jp/x',
    ]);
    // 同じ内容なら書かない
    expect(writeStations(out, readDocs(doc(d2, '2026-12-26T02:00:00Z'))).written).toEqual([]);
  });
});
