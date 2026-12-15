// 新しいモジュール（src/）の計算結果が、旧版の正解値（tests/golden/legacy）と一致することを確かめる。
// 取得は旧版と同じ（MODELS_LEGACY、気圧配置なし）。表示を作り直しても、ここで比べる数値は変わらない。
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { MODELS_LEGACY, ENS, RESORTS, DEF, mergeConfig, point } from '../../src/config.js';
import { loadResort } from '../../src/fetch.js';
import * as A from '../../src/aggregate.js';
import { dir8 } from '../../src/physics.js';
import { listSources, goldenPath, VARIANTS } from '../legacy/extract.mjs';
import { firstDiff } from '../legacy/diff.mjs';
import { sourceFetch } from './helpers.mjs';

const rd = (v) => (v == null || Number.isNaN(v) ? null : Math.round(v * 1e6) / 1e6);
const TOL = 2e-6;

// 旧版の表示の書式
const f1 = (v) => (v == null ? '—' : v.toFixed(1));
const fmtFL = (z) => (z <= 0 ? '0' : String(Math.round(z / 50) * 50));
const RK = ['低', '中', '高'];
const short = { tashiro: '田', upper: '上', mitsu: 'み' };
const riskText = (lv) => (lv ? ['tashiro', 'upper', 'mitsu'].map((a) => `${short[a]}|${RK[lv[a] ?? 0]}`).join('|') : '営業外');

function timelineTexts(ctx, sel) {
  const pers = A.periods(ctx, sel), ov = A.overview(ctx), selArea = ctx.r.tiers[sel].risk, cfg = ctx.cfg;
  const rows = {};
  const per = (fn) => pers.cols.map((col) => (col.c ? fn(col.c, col) : ''));
  rows['天気'] = null; // アイコンのみ
  rows['信頼度'] = per((c, col) => `${col.grade.g}|${col.grade.ens ? 'ENS' + col.grade.n : col.grade.n + 'モデル'}`);
  if (pers.hasEns) {
    const f = (v) => (v >= 10 ? v.toFixed(0) : v.toFixed(1));
    rows['ENS 雪 cm'] = per((c, col) => (col.ens ? `${col.ens.p50 < 0.05 && col.ens.p90 < 0.05 ? '-' : f(col.ens.p50)}|${f(col.ens.p10)}–${f(col.ens.p90)}` : ''));
    rows[`${cfg.pthr}cm以上`] = per((c, col) => { if (!col.ens) return ''; const pp = col.ens.prob * 100; return pp < 5 ? '<5%' : Math.round(pp) + '%'; });
  }
  rows['雪 cm'] = per((c) => (c.sn >= 0.05 ? c.sn.toFixed(c.sn >= 10 ? 0 : 1) : '-'));
  rows['雨 mm'] = per((c) => (c.rn >= 0.05 ? c.rn.toFixed(c.rn >= 10 ? 0 : 1) : '-'));
  rows['最高 ℃'] = per((c) => (c.tmax == null ? '' : c.tmax.toFixed(0)));
  rows['最低 ℃'] = per((c) => (c.tmin == null ? '' : c.tmin.toFixed(0)));
  rows['湿度 %'] = per((c) => (c.rhn ? String(Math.round(c.rh / c.rhn)) : '—'));
  rows['風 m/s'] = per((c) => (c.w == null ? '—' : [c.w.toFixed(0), dir8(c.wd)].filter(Boolean).join('|')));
  rows['風level'] = per((c) => (c.w == null ? null : 'l' + (c.lv && selArea ? c.lv[selArea] : 0)));
  if (ctx.r.wind) rows['運休リスク'] = per((c) => riskText(c.lv));
  rows['0℃高度 m'] = per((c) => (c.fl == null ? '—' : fmtFL(c.fl) + (c.flLo != null ? `|${fmtFL(c.flLo)}–${fmtFL(c.flHi)}` : '')));
  rows['past'] = pers.cols.map((col) => col.past);
  const overview = ov.cells.map((row) => row.map((c) => (c ? { lab: c.sn >= 0.5 ? c.sn.toFixed(c.sn >= 10 ? 0 : 1) : c.rn >= 0.5 ? c.rn.toFixed(c.rn >= 10 ? 0 : 1) : '', hs: (c.sn / ov.mx * 40).toFixed(1), hr: (c.rn / ov.mx * 40).toFixed(1) } : null)));
  return { rows, overview, mx: ov.mx, days: A.timelineFrame(ctx).days };
}

function goldenTimeline(tl) {
  const tb = tl.tables[0];
  const days = tb[0].slice(1).map((c) => c.day);
  const overview = tb.slice(1, 4).map((row) => row.slice(1).map((c) => {
    if (!c.s) return null;
    const hs = c.s.match(/height:([\d.]+)px/g).map((x) => x.match(/[\d.]+/)[0]);
    return { lab: c.t, hs: hs[0], hr: hs[1] };
  }));
  const mx = +tb[4][0].t.match(/＝(\d+)/)[1];
  const rows = {};
  for (const row of tb.slice(5)) {
    const lab = row[0].t.split('|')[0];
    rows[lab] = row.slice(1).map((c) => c.t);
    if (lab === '風 m/s') rows['風level'] = row.slice(1).map((c) => (c.c ? (c.c.match(/l\d/) || [null])[0] : null));
    if (lab === '雪 cm') rows['past'] = row.slice(1).map((c) => !!(c.c && c.c.includes('pp')));
  }
  return { rows, overview, mx, days };
}

function gridTexts(ctx, ti) {
  const g = A.grid3h(ctx, ti);
  const sum = g.sum.map((s) => `${s.label}|${s.value == null ? '—' : s.value.toFixed(0)}|cm|幅 ${s.lo != null ? `${s.lo.toFixed(0)}〜${s.hi.toFixed(0)}` : '—'}`);
  const rows = g.rows.map((r) => [...r.cells.map((c) => (c ? c.v.toFixed(1) : '')),
    [`${r.total.toFixed(0)}${r.partial ? '*' : ''}`, `${r.hi == null ? '—' : r.lo.toFixed(0) + '–' + r.hi.toFixed(0)}${r.split ? ' 割れ' : ''}`, r.nModels ? r.nModels + 'モデル' : ''].filter(Boolean).join('|')]);
  const models = g.models.map((m) => (m.ok ? m.vals.map(f1) : 'err'));
  const wind = g.wind && g.wind.map((r) => [...r.cells.map((c) => (c ? [c.w.toFixed(0), dir8(c.d)].filter(Boolean).join('|') + '#' + c.level : '')),
    r.worst ? ['tashiro', 'upper', 'mitsu'].map((a) => `${{ tashiro: '田代', upper: '上部', mitsu: 'みつ' }[a]}|${RK[r.worst[a]]}`).join('|') : '—']);
  return { sum, rows, models, wind };
}
function goldenGrid(gr, hasWind) {
  const lvOf = (c) => (c.c && c.c.includes('w3') ? 2 : c.c && c.c.includes('w2') ? 1 : 0);
  return {
    sum: gr.sum.map((c) => c.t),
    rows: gr.tables[0].slice(1).map((row) => row.slice(1).map((c) => c.t)),
    models: gr.tables[hasWind ? 2 : 1].slice(1).map((row) => (row[1].c && row[1].c.includes('err') ? 'err' : row.slice(1, 6).map((c) => c.t))),
    wind: hasWind ? gr.tables[1].slice(1).map((row) => [...row.slice(1, 9).map((c) => (c.t ? c.t + '#' + lvOf(c) : '')), row[9].t]) : null,
  };
}

const sources = listSources().filter((s) => fs.existsSync(goldenPath(s, 'default')));

describe.each(sources)('src と旧版の一致: %s', (source) => {
  const loaded = {};
  let fx;
  beforeAll(async () => {
    fx = sourceFetch(source);
    // 取得は設定によらない（URL が変わらない設定だけを使っている）ので1回だけ
    for (const r of RESORTS) loaded[r.id] = await loadResort(fx.fetch, mergeConfig({}), r, { models: MODELS_LEGACY, ens: ENS, synoptic: false });
  });

  it('保存していない URL を要求しない', () => { expect(fx.missing).toEqual([]); });

  // 旧版に無い新しい判定（上空の暖気で雨にする）は切り、旧版の初期値（MSM の重み 3）で比べる
  it.each(Object.keys(VARIANTS))('設定 %s', (v) => {
    const { __resorts, ...patch } = VARIANTS[v];
    const golden = JSON.parse(fs.readFileSync(goldenPath(source, v), 'utf8'));
    for (const rid of Object.keys(golden)) {
      const G = golden[rid], r = RESORTS.find((x) => x.id === rid);
      const ctx = A.makeCtx({ cfg: mergeConfig({ ...patch, rev: DEF.rev, weights: { jma_msm: 3, ...(patch.weights || {}) }, warm: false }), now: G.now, r, data: loaded[rid], models: MODELS_LEGACY, ens: ENS });
      const at = `${v}/${rid}`;
      // 取得状況
      const fetchNew = Object.fromEntries(MODELS_LEGACY.map((m) => { const d = ctx.data.models[m.id]; return [m.id, d.ok ? { used: d.locs.used } : { err: d.err }]; }));
      expect(firstDiff(fetchNew, G.fetch, at + '.fetch')).toBeNull();
      r.tiers.forEach((_, ti) => {
        const T = G.tiers[ti];
        const eh = [...A.ensHourly(ctx, ti)].sort((a, b) => a[0] - b[0]).map(([t, o]) => [t, ...['snow', 'rain', 'temp', 'rh', 'w', 'd', 'fl', 'flLo', 'flHi'].map((k) => rd(o[k]))]);
        expect(firstDiff(eh, T.hourly, `${at}.tier${ti}.hourly`, TOL)).toBeNull();
        const se = [...A.series(ctx, ti).ens].sort((a, b) => a[0] - b[0]).map(([t, x]) => [t, rd(x)]);
        expect(firstDiff(se, T.seriesEns, `${at}.tier${ti}.seriesEns`, TOL)).toBeNull();
        if (T.perModel) {
          const pm = Object.fromEntries(Object.entries(A.series(ctx, ti).per).map(([id, mp]) => [id, [...mp].sort((a, b) => a[0] - b[0]).map(([t, x]) => [t, rd(x)])]));
          expect(firstDiff(pm, T.perModel, `${at}.tier${ti}.perModel`, TOL)).toBeNull();
          const wpm = {};
          for (const m of MODELS_LEGACY) { const D = ctx.data.models[m.id]; if (!D.ok) continue; const L = D.locs[ti]; wpm[m.id] = L.time.map((ts, i) => [Date.UTC(+ts.slice(0, 4), +ts.slice(5, 7) - 1, +ts.slice(8, 10), +ts.slice(11, 13)), rd(L.wz[i]), rd(L.dz[i]), rd(L.fl[i]), L.flSrc[i], rd(L.tc[i])]); }
          expect(firstDiff(wpm, T.windPerModel, `${at}.tier${ti}.windPerModel`, TOL)).toBeNull();
        }
        // アンサンブルの時間帯分布
        const EP = A.ensWindows(ctx, ti, (s) => { const [d, i] = A.periodKey(s); return d + '_' + i; }, A.timelineFrame(ctx).t0);
        const ensP = {};
        for (const [k, arr] of [...EP].sort()) {
          const i = +k.split('_')[1], ea = arr.filter((o) => o.n >= A.periodHours(i) * 0.8), tw = ea.reduce((s, o) => s + o.w, 0);
          ensP[k] = { n: arr.length, nOk: ea.length, v: ea.length ? [0.1, 0.5, 0.9].map((q) => rd(A.wq(ea, 'v', q))) : null,
            rn: ea.length ? [0.1, 0.5, 0.9].map((q) => rd(A.wq(ea, 'rn', q))) : null, prob: tw ? rd(ea.filter((o) => o.v >= +ctx.cfg.pthr).reduce((s, o) => s + o.w, 0) / tw) : null };
        }
        expect(firstDiff(ensP, T.ensP, `${at}.tier${ti}.ensP`, TOL)).toBeNull();
      });
      const risk = [...A.riskHourly(ctx)].sort((a, b) => a[0] - b[0]).map(([t, o]) => [t, o.tashiro ?? null, o.upper ?? null, o.mitsu ?? null]);
      expect(firstDiff(risk, G.risk, at + '.risk')).toBeNull();
      // タイムラインの表示値（詳細エリアごと）
      r.tiers.forEach((_, sel) => {
        const mine = timelineTexts(ctx, sel), gold = goldenTimeline(G.timeline[sel]);
        for (const k of Object.keys(mine.rows)) if (mine.rows[k] === null) { delete mine.rows[k]; delete gold.rows[k]; }
        expect(firstDiff(mine, gold, `${at}.timeline${sel}`)).toBeNull();
      });
      // 3時間表
      r.tiers.forEach((_, ti) => {
        const mine = gridTexts(ctx, ti), gold = goldenGrid(G.grid[ti], !!(r.wind && ti === 0));
        expect(firstDiff(mine, gold, `${at}.grid${ti}`)).toBeNull();
      });
    }
  });
});

it('エリアの代表点は設定で上書きできる', () => {
  const cfg = mergeConfig({ pts: { kagura: [{ el: 1750 }] } });
  expect(point(cfg, RESORTS[0], 0).el).toBe(1750);
  expect(point(cfg, RESORTS[0], 0).lat).toBe(36.858);
});
