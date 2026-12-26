// 観測点の実測（data/obs/station/<ID>_<名前>/YYYY-MM.csv）を画面用に読む。DOM に依存しない。
// 予報の計算には使わない（並べて見るだけ）。
import { STATIONS, stationDir } from './stations.js';
import { tnum } from './fetch.js';

const H = 36e5;
const num = (v) => (v === '' || v == null || !Number.isFinite(+v) ? null : +v);

/** そのスキー場の画面に出す観測点（かぐら＝三俣、川場＝武尊高原。無ければ null） */
export const cardStation = (resortId) => STATIONS.find((s) => s.card === resortId) || null;

/** CSV → [{t, depth, temp}]（時刻順。t は JST を UTC として数えた ms） */
export function parseStation(text) {
  const [head, ...lines] = text.replace(/^\ufeff/, '').trim().split('\n');
  const c = head.split(','), it = c.indexOf('time'), id = c.indexOf('depth_cm'), ip = c.indexOf('temp_c');
  return lines.filter(Boolean).map((l) => { const v = l.split(','); return { t: tnum(v[it]), depth: num(v[id]), temp: num(v[ip]) }; }).sort((a, b) => a.t - b.t);
}

/** 今月と、月初めの4日間は先月の CSV も読む。1つも読めなければ例外 */
export async function loadStation(fetchFn, st, now) {
  const months = [now, now - 4 * 24 * H].map((t) => new Date(t).toISOString().slice(0, 7)).filter((m, i, a) => a.indexOf(m) === i);
  const got = await Promise.all(months.map(async (m) => {
    try { const r = await fetchFn(encodeURI(`data/obs/${stationDir(st)}/${m}.csv`)); return r.ok ? parseStation(await r.text()) : null; } catch { return null; }
  }));
  if (got.every((x) => !x)) throw new Error('観測点の記録を読めませんでした');
  return got.filter(Boolean).flat().sort((a, b) => a.t - b.t);
}

/** 今までの実測の要約。{last, depth, inc24, tempLast, temp, points}。積雪の値が1つも無ければ null */
export function summarizeStation(rows, now, { hours = 72 } = {}) {
  const past = rows.filter((r) => r.t <= now), ds = past.filter((r) => r.depth != null);
  if (!ds.length) return null;
  const last = ds.at(-1);
  // 24時間前の値。欠測なら前後1時間まで
  const at = (t) => { for (const d of [0, -H, H]) { const x = ds.find((r) => r.t === t + d); if (x) return x.depth; } return null; };
  const b = at(last.t - 24 * H), tp = past.filter((r) => r.temp != null).at(-1) || null;
  return { last: last.t, depth: last.depth, inc24: b == null ? null : last.depth - b, tempLast: tp && tp.t, temp: tp && tp.temp,
    ageH: Math.round((now - last.t) / H), points: ds.filter((r) => r.t >= last.t - hours * H) };
}
