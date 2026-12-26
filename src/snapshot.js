// 予報のスナップショット（HANDOFF §3-8, §5.3）と Muse 向けの latest.json の組み立て。DOM に依存しない（ブラウザと Node で共通）。
import { point } from './config.js';
import * as A from './aggregate.js';
import { PATTERN_LABEL } from './physics.js';

const H = A.H;
const iso = (t) => new Date(t).toISOString().slice(0, 16) + '+09:00'; // t は JST を UTC として数えた値
const r2 = (v) => (v == null || Number.isNaN(v) ? null : Math.round(v * 100) / 100);
const r1 = (v) => (v == null || Number.isNaN(v) ? null : Math.round(v * 10) / 10);

/**
 * 1スキー場・全エリアのスナップショット。今後 hours 時間に始まる時間帯（午前・午後・夜）と、朝イチ・滑走中。
 * 各時間帯に model＝mean（重み付き平均）・ens（アンサンブル）・各モデル id の行。
 */
export function buildSnapshot(ctx, { issuedMs, hours = 72 } = {}) {
  const { r, cfg, now } = ctx;
  const out = [];
  r.tiers.forEach((_, ti) => {
    const p = point(cfg, r, ti), pers = A.periods(ctx, ti); if (!pers) return;
    const periods = [];
    for (const col of pers.cols) {
      if (!col.c) continue;
      const start = col.d + [6, 12, 18][col.i] * H, end = start + A.periodHours(col.i) * H;
      if (end <= now || start >= now + hours * H) continue;
      const c = col.c, base = { start: iso(start), end: iso(end), window: A.PERIOD_NAMES[col.i] };
      periods.push({ ...base, model: 'mean', snow_cm: r2(c.sn), rain_mm: r2(c.rn), wind: r1(c.w), wind_dir: c.wd == null ? null : Math.round(c.wd), t850: r1(c.t850), fl: c.fl == null ? null : Math.round(c.fl),
        snow_line: c.sl == null ? null : Math.round(c.sl), pattern: c.pattern, grade: col.grade ? col.grade.g : null,
        precip_mm: r2(c.pr), snow_water_mm: r2(c.sw), temp_mean: r1(c.tmean), snow_lin_cm: r2(c.lin), snow_kuchera_cm: c.kuOk ? r2(c.ku) : null });
      if (col.ens) periods.push({ ...base, model: 'ens', p10: r2(col.ens.p10), p50: r2(col.ens.p50), p90: r2(col.ens.p90), prob: r2(col.ens.prob), n: col.ens.n });
      for (const [mid, o] of col.models) if (o.n === A.periodHours(col.i)) periods.push({ ...base, model: mid, snow_cm: r2(o.sn), rain_mm: r2(o.rn),
        precip_mm: r2(o.p), snow_water_mm: r2(o.sw), temp_mean: r1(o.ts / o.n), snow_lin_cm: r2(o.lin), snow_kuchera_cm: o.kun === o.n ? r2(o.ku) : null });
    }
    for (const day of A.dailySummary(ctx, ti)) {
      for (const w of ['morning', 'skiing']) {
        const x = day[w], [from, to] = A.windowRange(day.d, w);
        if (to <= now || from >= now + hours * H || x.mean == null) continue;
        const base = { start: iso(from), end: iso(to), window: A.DAY_WINDOWS[w].name };
        periods.push({ ...base, model: 'mean', snow_cm: r2(x.mean), median: r2(x.median), lo: r2(x.lo), hi: r2(x.hi), n_models: x.nModels, t850: r1(x.t850), snow_line: x.snowLine == null ? null : Math.round(x.snowLine),
          precip_mm: r2(x.prcp), snow_water_mm: r2(x.sw), temp_mean: r1(x.tmean), snow_lin_cm: r2(x.snLin), snow_kuchera_cm: r2(x.snKu),
          ...(w === 'morning' ? { powder: day.powder } : {}) });
        if (x.ens) periods.push({ ...base, model: 'ens', p10: r2(x.ens.p10), p50: r2(x.ens.p50), p90: r2(x.ens.p90), prob: r2(x.ens.prob), n: x.ens.n });
      }
    }
    out.push({ issued: iso(issuedMs + 9 * H), resort: r.id, tier: ti, tier_name: p.name, el: +p.el, periods });
  });
  return out;
}

export const CSV_COLS = ['issued', 'resort', 'tier', 'tier_name', 'el', 'start', 'end', 'window', 'model', 'snow_cm', 'rain_mm', 'p10', 'p50', 'p90', 'prob', 'median', 'lo', 'hi', 'wind', 'wind_dir', 't850', 'fl', 'snow_line', 'pattern', 'grade', 'powder',
  // 2026-12-26 追加（検証用。古いスナップショットには無い）
  'precip_mm', 'snow_water_mm', 'temp_mean', 'snow_lin_cm', 'snow_kuchera_cm'];
/** スナップショットの配列 → CSV（1行＝1時間帯×1モデル） */
export function snapshotsToCSV(snaps) {
  const q = (v) => (v == null ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  const lines = [CSV_COLS.join(',')];
  for (const s of snaps) for (const p of s.periods) lines.push(CSV_COLS.map((k) => q(k in p ? p[k] : s[k])).join(','));
  return lines.join('\n') + '\n';
}

/**
 * Muse などの読み手向けの要約（HANDOFF §5.3 latest.json）。ctxs：スキー場ごとの ctx。
 * 各スキー場・各エリアの今後数日の朝イチ新雪（平均・ENS 分位点）、パウダー判定、型、850hPa、気圧配置指標。
 */
export function buildLatest(ctxs, { issuedMs, days = 5 } = {}) {
  const resorts = {};
  let synoptic = null;
  for (const ctx of ctxs) {
    const { r, cfg, now } = ctx;
    const today = A.dayOf(now);
    resorts[r.id] = {
      name: r.name,
      tiers: r.tiers.map((_, ti) => {
        const p = point(cfg, r, ti);
        const ds = A.dailySummary(ctx, ti).filter((d) => d.d >= today && d.d < today + days * 24 * H);
        return { name: p.name, el: +p.el, days: ds.map((d) => ({
          date: new Date(d.d).toISOString().slice(0, 10),
          morning: { mean: r1(d.morning.mean), median: r1(d.morning.median), p10: r1(d.morning.ens?.p10), p50: r1(d.morning.ens?.p50), p90: r1(d.morning.ens?.p90), t850: r1(d.morning.t850), snow_line_m: d.morning.snowLine == null ? null : Math.round(d.morning.snowLine), complete: d.morning.complete },
          skiing: { mean: r1(d.skiing.mean), p50: r1(d.skiing.ens?.p50) },
          powder: d.powder, pattern: d.pattern, pattern_label: d.pattern ? PATTERN_LABEL[d.pattern] : null, grade: d.grade,
          warn: d.warn, ...(d.risk ? { kagura_risk: d.risk } : {}),
        })) };
      }),
    };
    if (!synoptic && ctx.data.synoptic) {
      const s = A.synopticSeries(ctx.data.synoptic), pick = [];
      for (const [t, o] of s) if (t >= now && t <= now + days * 24 * H && new Date(t).getUTCHours() % 6 === 3) pick.push({ time: iso(t), dp_hpa: r1(o.dp), z500_m: o.z500 == null ? null : Math.round(o.z500), dz500_72h_m: o.dz500_72 == null ? null : Math.round(o.dz500_72), siberia_hpa: r1(o.sib) });
      synoptic = pick;
    }
  }
  return {
    issued: iso(issuedMs + 9 * H),
    note: '朝イチ＝前日15時〜当日8時、滑走中＝8〜15時（JST）。mean＝決定論モデルの重み付き平均、median＝モデルの中央値、p10/p50/p90＝アンサンブル。パウダー判定は朝イチの中央値と降雪時の850hPa気温（候補 20cm・−3℃、本命 30cm・−6℃）。dp_hpa＝東西気圧差（38N130E−38N146E、大きいほど冬型が強い）',
    resorts, synoptic,
  };
}
