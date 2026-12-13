// アメダスの毎時値（積雪深など）を data/obs/amedas/<地点>/YYYY-MM.csv に取り込む（Actions の obs.yml から毎日。HANDOFF §5.3）
// 気象庁のサイトが表示に使っている JSON（https://www.jma.go.jp/bosai/amedas/data/point/<地点>/<YYYYMMDD>_<HH>.json）。
// 約8日分しか残らないので毎日取り、過去 --days 日分を取り直して上書きする（取り逃しの補完）。
//
//   node tools/amedas.mjs [--out data] [--days 3]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const BASE = 'https://www.jma.go.jp/bosai/amedas/data/point/';
/** 積雪計のある近くの地点。スキー場の麓〜周辺（川場は藤原・みなかみ）。沼田は積雪計が無いので外した */
export const STATIONS = [
  { code: '54841', name: '湯沢', el: 340 },
  { code: '54836', name: '津南', el: 452 },
  { code: '54676', name: '十日町', el: 170 },
  { code: '54616', name: '小出', el: 98 },
  { code: '42046', name: '藤原', el: 700 },
  { code: '42091', name: 'みなかみ', el: 524 },
  { code: '42121', name: '草津', el: 1223 },
];
/** CSV の列（time は JST・正時。値は品質フラグ 0（正常）のときだけ入れ、それ以外は空にして qc 列に要素名を残す） */
export const ELEMS = ['snow', 'snow1h', 'snow6h', 'snow12h', 'snow24h', 'temp', 'precipitation1h', 'wind', 'windDirection', 'humidity'];
export const COLS = ['time', ...ELEMS, 'qc'];

const H = 36e5;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ymd = (t) => new Date(t).toISOString().slice(0, 10).replace(/-/g, '');

/** 1ファイル（3時間ぶん・10分ごと）の JSON → 正時の行 [{time:'2026-12-14T03:00', snow:..}] */
export function rowsOf(json) {
  const rows = [];
  for (const [k, v] of Object.entries(json)) {
    if (k.slice(10, 14) !== '0000') continue; // 正時だけ（積雪は正時にしか入らない）
    const time = `${k.slice(0, 4)}-${k.slice(4, 6)}-${k.slice(6, 8)}T${k.slice(8, 10)}:00`;
    const row = { time }, qc = [];
    for (const e of ELEMS) {
      const x = v[e];
      if (!Array.isArray(x)) continue;
      if (x[1] === 0 && x[0] != null) row[e] = x[0]; else qc.push(e);
    }
    if (qc.length) row.qc = qc.join(' ');
    rows.push(row);
  }
  return rows;
}

/** 地点・JST の日（YYYYMMDD）の8ファイル。無い（404）ファイルは飛ばす */
export async function fetchDay(fetchFn, code, day, { pause = 200, sleepFn = sleep } = {}) {
  const rows = [];
  for (let h = 0; h < 24; h += 3) {
    const url = `${BASE}${code}/${day}_${String(h).padStart(2, '0')}.json`;
    const res = await fetchFn(url);
    if (res.status === 404) continue;
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    rows.push(...rowsOf(await res.json()));
    if (pause) await sleepFn(pause);
  }
  return rows;
}

const parseCSV = (s) => {
  const [head, ...lines] = s.trim().split('\n');
  const cols = head.split(',');
  return lines.filter(Boolean).map((l) => Object.fromEntries(l.split(',').map((v, i) => [cols[i], v === '' ? undefined : cols[i] === 'time' || cols[i] === 'qc' ? v : +v])));
};
const toCSV = (rows) => [COLS.join(','), ...rows.map((r) => COLS.map((c) => (r[c] == null ? '' : r[c])).join(','))].join('\n') + '\n';

/** 行を月ごとの CSV にまとめて書く（同じ時刻は新しい値で上書き）。書いたファイルの一覧 */
export function mergeRows(dir, rows) {
  const byMonth = new Map();
  for (const r of rows) { const m = r.time.slice(0, 7); if (!byMonth.has(m)) byMonth.set(m, []); byMonth.get(m).push(r); }
  const written = [];
  for (const [m, rs] of byMonth) {
    const f = path.join(dir, `${m}.csv`);
    const all = new Map();
    if (fs.existsSync(f)) for (const r of parseCSV(fs.readFileSync(f, 'utf8'))) all.set(r.time, r);
    for (const r of rs) all.set(r.time, r);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(f, toCSV([...all.values()].sort((a, b) => (a.time < b.time ? -1 : 1))));
    written.push(f);
  }
  return written;
}

/** nowMs：実時刻。今日を含めて days 日分（JST）を取り込む。地点ごとの成否を返す */
export async function importAmedas({ fetchFn, outDir, nowMs = Date.now(), days = 3, log = console.log, pause = 200, sleepFn = sleep }) {
  const today = Math.floor((nowMs + 9 * H) / (24 * H)) * 24 * H; // JST の今日の 0時（UTC として数えた値）
  const result = [];
  for (const s of STATIONS) {
    try {
      const rows = [];
      for (let k = days - 1; k >= 0; k--) rows.push(...await fetchDay(fetchFn, s.code, ymd(today - k * 24 * H), { pause, sleepFn }));
      const dir = path.join(outDir, 'obs', 'amedas', `${s.code}_${s.name}`);
      mergeRows(dir, rows);
      const last = rows.filter((r) => r.snow != null).at(-1);
      log(`${s.name}：${rows.length} 時間${last ? `・積雪 ${last.snow}cm（${last.time}）` : ''}`);
      result.push({ code: s.code, ok: true, hours: rows.length });
    } catch (e) {
      log(`${s.name}：失敗（${e.message}）`);
      result.push({ code: s.code, ok: false, err: e.message });
    }
  }
  return result;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, all) => (x.startsWith('--') ? [...a, [x.slice(2), all[i + 1]]] : a), []));
  importAmedas({ fetchFn: (u) => fetch(u), outDir: path.resolve(args.out || 'data'), days: +(args.days || 3) })
    .then((r) => { if (r.every((x) => !x.ok)) process.exitCode = 1; })
    .catch((e) => { console.error(e); process.exitCode = 1; });
}
