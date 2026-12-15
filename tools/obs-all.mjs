// data/obs/daily/*.json をまとめて data/obs/all.csv（読み手向け。Actions が毎回作り直す。HANDOFF §5.3）
// 1行＝1件。kind 列で obs（積雪）・lift（強風運休）・liftcheck（運行状況の確認）を分ける。
//
//   node tools/obs-all.mjs [--data data]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const COLS = ['date', 'kind', 'resort', 'area', 'elev_m', 'new_snow_cm', 'new_snow_window', 'depth_cm', 'depth_lo_cm', 'depth_hi_cm', 'depth_diff_cm', 'assumed_cm', 'assumed_from', 'assumed_window', 'status', 'precip_type', 'precip_type_top_m', 'precip_type_window', 'result', 'lift_kind', 'areas', 'stated_dir', 'decided', 'lifts', 'period',
  'source_type', 'source', 'reported_at', 'checked_at', 'recorded_by', 'note'];

const q = (v) => { if (v == null) return ''; const s = Array.isArray(v) ? v.join('・') : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

export function buildAll(dataDir) {
  const dir = path.join(dataDir, 'obs', 'daily');
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort() : [];
  const lines = [COLS.join(',')];
  for (const f of files) {
    const d = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    const rows = [
      ...(d.obs || []).map((o) => ({ kind: 'obs', ...o })),
      ...(d.lift || []).map((o) => ({ kind: 'lift', ...o, lift_kind: o.kind })),
      ...(d.liftcheck || []).map((o) => ({ kind: 'liftcheck', ...o })),
    ];
    for (const r of rows) lines.push(COLS.map((c) => q(c === 'date' ? d.date : c === 'kind' ? r.kind : r[c])).join(','));
  }
  return { csv: lines.join('\n') + '\n', days: files.length, rows: lines.length - 1 };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, all) => (x.startsWith('--') ? [...a, [x.slice(2), all[i + 1]]] : a), []));
  const dataDir = path.resolve(args.data || 'data');
  const { csv, days, rows } = buildAll(dataDir);
  fs.writeFileSync(path.join(dataDir, 'obs', 'all.csv'), '﻿' + csv); // Excel で文字化けしないよう BOM
  console.log(`all.csv：${days} 日・${rows} 行`);
}
