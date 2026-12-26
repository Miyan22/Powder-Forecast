// 記録アーティファクト「湯沢降雪実績ログ」のデータベース（obs・lift・liftcheck）を
// data/obs/daily/YYYY-MM-DD.json（HANDOFF §5.3 の形）に書き出す。書き手は Claude（定期実行と手作業）。
//
//   node tools/obs-daily.mjs --obs <obs.jsonl> --lift <lift.jsonl> --liftcheck <liftcheck.jsonl> [--station <station.jsonl>] [--out data] [--since 2026-12-10]
//
// --station：観測点の1時間値（station コレクション、パス station/{date}_{stationId}）を
// data/obs/station/<ID>_<名前>/YYYY-MM.csv に書き出す。対象は src/stations.js の powdersearch の観測点だけ
// （アメダスは data/obs/amedas/ に Actions が取り込むので二重に保存しない）。同じ日時は上書き、欠測は空欄（0 にしない）。
//
// 入力は db_list の as_file の出力（1行1文書：{data, id, version, updatedAt}）か、その配列の JSON。
// 入力にある日付のファイルだけを作り直す。渡さなかったコレクションの欄は既存ファイルの値を残す。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stationById, stationDir } from '../src/stations.js';

export const COLLECTIONS = ['obs', 'lift', 'liftcheck'];

/** db_list の出力（JSONL か JSON 配列）→ data の配列（updatedAt を補う） */
export function readDocs(text) {
  const t = text.trim();
  if (!t) return [];
  const items = t.startsWith('[') ? JSON.parse(t) : t.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
  return items.map((x) => ({ ...(x.data || x), _updatedAt: x.updatedAt || (x.data || x).updatedAt || null }));
}

/** 情報源の URL・文言 → source_type（official|surfsnow|manual|amedas|other） */
export function sourceType(src, recordedBy, assumed) {
  if (assumed) return 'model';
  const s = String(src || '');
  if (/surfsnow\.jp/.test(s)) return 'surfsnow';
  if (/jma\.go\.jp|アメダス/.test(s)) return 'amedas';
  if (/princehotels|kagura|kandatsu|maiko|ishiuchi|kawaba/i.test(s) && /^https?:/.test(s)) return 'official';
  if (/手入力|^Mi/.test(s) || (!/^https?:/.test(s) && recordedBy === 'mi')) return 'manual';
  return 'other'; // 湯沢町観光協会など
}

const nul = (v) => (v === undefined ? null : v);
const jstISO = (s) => { if (!s) return null; const t = Date.parse(s); return Number.isNaN(t) ? null : new Date(t + 9 * 36e5).toISOString().slice(0, 19) + '+09:00'; };

export const mapObs = (d) => ({
  resort: d.resort, area: d.area, elev_m: nul(d.elevM), new_snow_cm: nul(d.newSnow), new_snow_window: d.newSnowWindow || '', depth_cm: nul(d.depth),
  // 幅で報告された積雪（例「2〜3cm」）は depth_cm を null にして下限・上限に分ける
  depth_lo_cm: nul(d.depthLo), depth_hi_cm: nul(d.depthHi), depth_diff_cm: nul(d.depthDiff),
  // 観測の代わりに置いたモデルの値（例：Mi が「現地とほぼ同じ」と判断した MSM）。観測ではないので検証で区別する
  assumed_cm: nul(d.assumedCm), assumed_from: d.assumedFrom || '', assumed_window: d.assumedWindow || '',
  status: d.status,
  // 雨か雪か（HANDOFF §5.3 に追加。上空の暖気の判定の検証用）。precip_type：雨|雪|みぞれ、top_m：その種類だったと言える上限の高さ、window：いつ
  precip_type: d.precipType || '', precip_type_top_m: nul(d.precipTypeTopM), precip_type_window: d.precipTypeWindow || '',
  source_type: sourceType(d.source, d.recordedBy, d.assumedFrom), source: d.source || '', reported_at: d.reportedAt || '', note: d.note || '', recorded_by: d.recordedBy || 'claude',
});
export const mapLift = (d) => ({
  resort: d.resort || 'kagura', kind: d.kind, areas: d.areas || [], stated_dir: d.statedDir || '記載なし', decided: d.decided || '不明',
  lifts: d.lifts || '', period: d.period || '', cause: d.cause || '強風', source: d.source || '', note: d.note || '', recorded_by: d.recordedBy || 'claude',
});
export const mapCheck = (d) => ({
  resort: d.resort || 'kagura', result: d.result, checked_at: jstISO(d.checkedAt) || d.checkedAt || '', source: d.source || '', note: d.note || '', recorded_by: d.recordedBy || 'claude',
});
const MAP = { obs: mapObs, lift: mapLift, liftcheck: mapCheck };
const ORDER = { obs: (a, b) => (a.resort + a.area).localeCompare(b.resort + b.area), lift: (a, b) => a.resort.localeCompare(b.resort), liftcheck: (a, b) => a.resort.localeCompare(b.resort) };

/**
 * @param {{obs?:object[], lift?:object[], liftcheck?:object[]}} docs 渡したコレクションだけ置き換える
 * @returns {string[]} 書いた日付
 */
export function writeDaily(outDir, docs, { since } = {}) {
  const dir = path.join(outDir, 'obs', 'daily');
  const byDate = new Map();
  for (const c of COLLECTIONS) for (const d of docs[c] || []) {
    if (!d.date || (since && d.date < since)) continue;
    if (!byDate.has(d.date)) byDate.set(d.date, { obs: [], lift: [], liftcheck: [], times: [] });
    const e = byDate.get(d.date);
    e[c].push(MAP[c](d));
    e.times.push(d.updatedAt || d._updatedAt);
  }
  fs.mkdirSync(dir, { recursive: true });
  const written = [];
  for (const [date, e] of [...byDate].sort()) {
    const f = path.join(dir, `${date}.json`);
    let old = {};
    try { old = JSON.parse(fs.readFileSync(f, 'utf8')); } catch {}
    const out = { date };
    for (const c of COLLECTIONS) out[c] = docs[c] ? e[c].sort(ORDER[c]) : old[c] || [];
    const times = [...e.times, old.recorded_at].map((t) => Date.parse(t)).filter((t) => !Number.isNaN(t)); // 残した欄の時刻も含める
    out.recorded_at = times.length ? jstISO(new Date(Math.max(...times)).toISOString()) : old.recorded_at || null;
    const ordered = { date: out.date, recorded_at: out.recorded_at, obs: out.obs, lift: out.lift, liftcheck: out.liftcheck };
    const text = JSON.stringify(ordered, null, 1) + '\n';
    if (!fs.existsSync(f) || fs.readFileSync(f, 'utf8') !== text) { fs.writeFileSync(f, text); written.push(date); }
  }
  return written;
}

// ---------- 観測点の1時間値 ----------
export const STATION_COLS = ['time', 'depth_cm', 'temp_c', 'prcp_mm', 'wind_dir', 'wind_ms', 'source'];
const FIELDS = [['depth_cm', 'depth'], ['temp_c', 'temp'], ['prcp_mm', 'prcp'], ['wind_dir', 'windDir'], ['wind_ms', 'windMs']];
const csvq = (v) => (v == null ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
function parseStationCSV(text) {
  const [head, ...lines] = text.replace(/^\ufeff/, '').trim().split('\n');
  const cols = head.split(',');
  return lines.filter(Boolean).map((l) => {
    const vals = []; let cur = '', q = false;
    for (let i = 0; i < l.length; i++) { const ch = l[i]; if (q) { if (ch === '"' && l[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; } else if (ch === '"') q = true; else if (ch === ',') { vals.push(cur); cur = ''; } else cur += ch; }
    vals.push(cur);
    return Object.fromEntries(cols.map((c, i) => [c, vals[i] ?? '']));
  });
}

/** station の文書 → 正時の行（時刻は JST の "YYYY-MM-DDTHH:00"。値の無い時刻は行に含めるが欄は空） */
export function stationRows(d) {
  const hours = new Set();
  for (const [, k] of FIELDS) for (const h of Object.keys(d[k] || {})) hours.add(+h);
  return [...hours].filter((h) => h >= 0 && h <= 23).sort((a, b) => a - b).map((h) => {
    const row = { time: `${d.date}T${String(h).padStart(2, '0')}:00`, source: d.source || '' };
    for (const [col, k] of FIELDS) { const v = d[k] ? d[k][String(h)] : undefined; row[col] = v == null || v === '' ? '' : v; }
    return row;
  });
}

/**
 * station の文書を観測点ごと・月ごとの CSV に書く。戻り値 {written:[ファイル], skipped:[理由]}
 * 同じ時刻は新しい文書の値で上書き。新しい文書に無い時刻（まだ記録されていない時刻）は前の値を残す。
 */
export function writeStations(outDir, docs, { since } = {}) {
  const groups = new Map(), skipped = [];
  for (const d of docs) {
    if (!d.date || !d.stationId || (since && d.date < since)) continue;
    const st = stationById(d.stationId);
    if (!st) { skipped.push(`${d.stationId}：src/stations.js に無い観測点`); continue; }
    if (st.source !== 'powdersearch') { skipped.push(`${d.stationId} ${st.name}：アメダスは data/obs/amedas/ にあるので書かない`); continue; }
    const f = path.join(outDir, 'obs', stationDir(st), `${d.date.slice(0, 7)}.csv`);
    if (!groups.has(f)) groups.set(f, []);
    groups.get(f).push(d);
  }
  const written = [];
  for (const [f, ds] of groups) {
    const all = new Map();
    if (fs.existsSync(f)) for (const r of parseStationCSV(fs.readFileSync(f, 'utf8'))) all.set(r.time, r);
    for (const d of ds.sort((a, b) => String(a._updatedAt).localeCompare(String(b._updatedAt)))) {
      for (const r of stationRows(d)) {
        const old = all.get(r.time) || {};
        // その文書に値がある欄だけ上書き（無い欄は前の値を残す）
        const merged = { ...old, time: r.time };
        for (const [col] of FIELDS) if (r[col] !== '') merged[col] = r[col]; else if (!(col in merged)) merged[col] = '';
        merged.source = r.source || old.source || '';
        all.set(r.time, merged);
      }
    }
    const text = [STATION_COLS.join(','), ...[...all.values()].sort((a, b) => (a.time < b.time ? -1 : 1)).map((r) => STATION_COLS.map((c) => csvq(r[c])).join(','))].join('\n') + '\n';
    fs.mkdirSync(path.dirname(f), { recursive: true });
    if (!fs.existsSync(f) || fs.readFileSync(f, 'utf8') !== text) { fs.writeFileSync(f, text); written.push(f); }
  }
  return { written, skipped: [...new Set(skipped)] };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, all) => (x.startsWith('--') ? [...a, [x.slice(2), all[i + 1]]] : a), []));
  const docs = {};
  for (const c of COLLECTIONS) if (args[c]) docs[c] = readDocs(fs.readFileSync(args[c], 'utf8'));
  if (!Object.keys(docs).length && !args.station) { console.error('--obs / --lift / --liftcheck / --station のどれかを渡してください'); process.exit(1); }
  const outDir = path.resolve(args.out || 'data');
  if (Object.keys(docs).length) {
    const written = writeDaily(outDir, docs, { since: args.since });
    console.log(written.length ? `更新：${written.join(', ')}` : '変更なし');
  }
  if (args.station) {
    const { written, skipped } = writeStations(outDir, readDocs(fs.readFileSync(args.station, 'utf8')), { since: args.since });
    for (const s of skipped) console.log('飛ばした：' + s);
    console.log(written.length ? `観測点：${written.map((f) => path.relative(outDir, f)).join(', ')}` : '観測点：変更なし');
  }
}
