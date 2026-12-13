// 旧版の計算結果を JSON に取り出す（回帰テストの正解値）。
// 取り出すもの（スキー場×設定の組ごと）：
//   hourly   … エリアごとの毎時の重み付き平均（雪・雨・気温・湿度・風速・風向・0℃高度とモデル間の幅）、
//              3時間表で使う雪の加重平均（series.ens）、モデル別の毎時の雪
//   risk     … かぐらの毎時の運休リスク
//   ensP     … 時間帯（午前・午後・夜）ごとのアンサンブル分位点と確率
//   timeline … タイムライン表示の表（詳細エリア 0/1/2 それぞれ）と、1日分の1時間表
//   grid     … 3時間表ビューのエリアカード（要約・3時間表・風とリスク・モデル別合計）
// 表は「セルの文字（子要素ごとに | 区切り）＋意味のある class ＋ style」で保存する。
import fs from 'node:fs';
import path from 'node:path';
import { openLegacy, waitRendered, fixtureApi, FIXTURE_ROOT, ROOT } from './harness.mjs';
import { synthResponse } from '../../tools/synth-openmeteo.mjs';

export const GOLDEN_ROOT = path.join(ROOT, 'tests/golden/legacy');
export const SYNTH_NOW = Date.UTC(2026, 11, 13, 6, 20); // 2026-12-13 15:20 JST

// 設定の組（旧版の設定画面で選べるものを一通り）
export const VARIANTS = {
  default: {},
  prTop: { prMode: 'top' },
  prOwn: { prMode: 'own' },
  orog5: { orog: 5 },
  omSnow: { method: 'om' },
  kuchera: { slrMode: 'kuchera' },
  airTemp: { tmode: 't', tsnow: 0.5, train: 2, slr0: 8, slr10: 14 },
  weights: {
    weights: { jma_msm: 0, ecmwf_ifs025: 4 }, wlong: { jma_msm: 0, gfs_seamless: 2 },
    bias: { ecmwf_ifs025: 1.2, gfs_seamless: 0.8 }, pthr: 10, ensW: { gem: 0, icon: 2 },
  },
  noEns: { ensW: { ecmwf: 0, gfs: 0, icon: 0, gem: 0 } },
  lowThr: {
    thr: { tashiro: { sW: 3, sS: 5, oW: 4, oS: 7 }, upper: { sW: 4, sS: 6, oW: 5, oS: 8 }, mitsu: { sW: 5, sS: 8, oW: 6, oS: 9 } },
    __resorts: ['kagura'],
  },
};
// 毎時のモデル別の値まで残すのは初期設定だけ（容量のため）
const FULL_VARIANTS = new Set(['default']);

/** 正解値を作る元：'synthetic' または tests/fixtures/openmeteo/<名前> */
export function listSources() {
  const real = fs.existsSync(FIXTURE_ROOT)
    ? fs.readdirSync(FIXTURE_ROOT).filter((d) => d !== 'synthetic' && fs.existsSync(path.join(FIXTURE_ROOT, d, 'manifest.json'))).sort()
    : [];
  return ['synthetic', ...real];
}

function sourceApi(source) {
  if (source === 'synthetic') return { now: SYNTH_NOW, handle: async (url) => synthResponse(url, SYNTH_NOW), missing: [] };
  const fx = fixtureApi(path.isAbsolute(source) ? source : path.join(FIXTURE_ROOT, source));
  return { now: fx.manifest.capturedAt, handle: fx.handle, missing: fx.missing };
}

// ---- ページ内で実行する部分 ----
function inPage({ rid, patch, full }) {
  const L = window.__legacy;
  const H = 36e5;
  const rd = (v) => (v == null || Number.isNaN(v) ? null : Math.round(v * 1e6) / 1e6);
  // 設定：旧版の読み込み処理と同じく、入れ子の項目は初期値に重ねる
  const c = L.clone(L.DEF);
  const p = JSON.parse(JSON.stringify(patch));
  delete p.__resorts;
  for (const k of ['weights', 'wlong', 'bias', 'ensW']) if (p[k]) { Object.assign(c[k], p[k]); delete p[k]; }
  if (p.thr) { for (const a of Object.keys(p.thr)) Object.assign(c.thr[a], p.thr[a]); delete p.thr; }
  Object.assign(c, p);
  L.cfg = c;

  const KEEP = new Set(['pp', 'p', 'past', 'c1', 'c2', 'c3', 'c4', 'w2', 'w3', 'flw', 'split', 'gA', 'gB', 'gC', 'r0', 'r1', 'r2', 'l0', 'l1', 'l2', 'on', 'sel', 'err', 'note', 'risk']);
  const cell = (el) => {
    const texts = [];
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = w.nextNode())) { const s = n.nodeValue.replace(/\s+/g, ' ').trim(); if (s) texts.push(s); }
    const cls = new Set(), st = [];
    for (const e of [el, ...el.querySelectorAll('*')]) {
      for (const k of e.classList) if (KEEP.has(k)) cls.add(k);
      const s = e.getAttribute('style'); if (s) st.push(s);
    }
    const o = { t: texts.join('|') };
    if (cls.size) o.c = [...cls].sort().join(' ');
    if (st.length) o.s = st.join(';');
    if (el.getAttribute('colspan')) o.span = +el.getAttribute('colspan');
    for (const a of ['data-day', 'data-tier']) if (el.hasAttribute(a)) o[a.slice(5)] = +el.getAttribute(a);
    return o;
  };
  const parse = (html) => {
    const div = document.createElement('div');
    div.innerHTML = html;
    return {
      head: [...div.querySelectorAll('.th')].map((e) => cell(e).t),
      sum: [...div.querySelectorAll('.sum>div')].map(cell),
      tables: [...div.querySelectorAll('table')].map((tb) => [...tb.rows].map((tr) => [...tr.cells].map(cell))),
    };
  };

  return (async () => {
    const r = L.RESORTS.find((x) => x.id === rid);
    const data = await L.load(r, false);
    L.adjPrecip(r, data);
    const out = { resort: rid, now: L.nowJ(), tiers: [] };
    // 取得状況
    out.fetch = Object.fromEntries(L.MODELS.map((m) => { const d = data[m.id]; return [m.id, d && d.ok ? { used: d.locs.used } : { err: d ? d.err : null }]; }));
    out.ensFetch = Object.fromEntries(L.ENS.map((e) => { const d = data.__ens && data.__ens[e.key]; return [e.key, d && d.ok ? { used: d.locs.used, members: d.locs[0].mem.length } : { err: d ? d.err : null }]; }));

    const eh0 = L.ensHourly(data, 0);
    const allT = [...eh0.keys()];
    const t0 = Math.min(...allT);
    // タイムラインの時間帯の割り当て（timelineHTML 内の pkey と同じ）
    const dayOf = (t) => { const d = new Date(t); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()); };
    const pkey = (s) => { const d = new Date(s), h = d.getUTCHours(), day = dayOf(s); return h < 6 ? [day - 24 * H, 2] : h < 12 ? [day, 0] : h < 18 ? [day, 1] : [day, 2]; };

    r.tiers.forEach((_, ti) => {
      const T = {};
      const eh = L.ensHourly(data, ti);
      T.hourly = [...eh].sort((a, b) => a[0] - b[0]).map(([t, o]) => [t, ...['snow', 'rain', 'temp', 'rh', 'w', 'd', 'fl', 'flLo', 'flHi'].map((k) => rd(o[k]))]);
      T.hourlyCols = ['t', 'snow', 'rain', 'temp', 'rh', 'w', 'd', 'fl', 'flLo', 'flHi'];
      const se = L.series(data, ti);
      T.seriesEns = [...se.ens].sort((a, b) => a[0] - b[0]).map(([t, v]) => [t, rd(v)]);
      if (full) {
        T.perModel = {};
        for (const [mid, mp] of Object.entries(se.per)) T.perModel[mid] = [...mp].sort((a, b) => a[0] - b[0]).map(([t, v]) => [t, rd(v)]);
        T.windPerModel = {};
        for (const m of L.MODELS) {
          const D = data[m.id]; if (!D || !D.ok) continue; const Lc = D.locs[ti];
          T.windPerModel[m.id] = Lc.time.map((ts, i) => [L.tnum(ts), rd(Lc.wz[i]), rd(Lc.dz[i]), rd(Lc.fl[i]), Lc.flSrc[i], rd(Lc.tc[i])]);
        }
      }
      // アンサンブルの時間帯ごとの分布（表示と同じ条件：時間数が8割以上のメンバー、10以上で有効）
      const EP = L.ensPeriods(r, data, ti, pkey, t0);
      T.ensP = {};
      for (const [k, arr] of [...EP].sort()) {
        const i = +k.split('_')[1], need = i === 2 ? 12 : 6;
        const ea = arr.filter((o) => o.n >= need * 0.8);
        const tw = ea.reduce((s, o) => s + o.w, 0);
        T.ensP[k] = {
          n: arr.length, nOk: ea.length,
          v: ea.length ? [0.1, 0.5, 0.9].map((q) => rd(L.wq(ea, 'v', q))) : null,
          rn: ea.length ? [0.1, 0.5, 0.9].map((q) => rd(L.wq(ea, 'rn', q))) : null,
          prob: tw ? rd(ea.filter((o) => o.v >= +L.cfg.pthr).reduce((s, o) => s + o.w, 0) / tw) : null,
        };
      }
      out.tiers.push(T);
    });
    out.risk = [...L.riskHourly(r, data)].sort((a, b) => a[0] - b[0]).map(([t, o]) => [t, o.tashiro ?? null, o.upper ?? null, o.mitsu ?? null]);

    // タイムライン（詳細エリアごと）
    out.timeline = [];
    for (let s = 0; s < r.tiers.length; s++) {
      L.selTier[rid] = s;
      L.openDay[rid] = null;
      out.timeline.push(parse(L.timelineHTML(r, data)));
    }
    // 1時間表：今日の分（詳細エリア 0）
    L.selTier[rid] = 0;
    L.openDay[rid] = dayOf(L.nowJ());
    const tlh = parse(L.timelineHTML(r, data));
    out.hourlyTable = tlh.tables[1] || null;
    L.openDay[rid] = null;
    // 3時間表ビュー
    out.grid = r.tiers.map((_, ti) => parse(L.tierHTML(r, ti, data)));
    return out;
  })();
}

/** 1つの元（合成 or 保存した実応答）について、全設定・全スキー場の正解値を作る */
export async function extractAll(source, { variants = Object.keys(VARIANTS) } = {}) {
  const api = sourceApi(source);
  const { page, errors, close } = await openLegacy({ handleApi: api.handle, now: api.now, inject: true });
  try {
    await waitRendered(page, 'かぐら');
    const resorts = await page.evaluate(() => window.__legacy.RESORTS.map((r) => r.id));
    const result = {};
    for (const v of variants) {
      const patch = VARIANTS[v];
      result[v] = {};
      for (const rid of patch.__resorts || resorts) {
        result[v][rid] = await page.evaluate(inPage, { rid, patch, full: FULL_VARIANTS.has(v) });
      }
    }
    const jsErrors = errors.filter((e) => !/Failed to load resource/.test(e));
    return { result, jsErrors, missing: api.missing };
  } finally {
    await close();
  }
}

export function goldenPath(source, variant) {
  return path.join(GOLDEN_ROOT, source, `${variant}.json`);
}

/** 物理・補助関数の正解値（合成の入力の格子で） */
export async function extractFunctions() {
  const api = sourceApi('synthetic');
  const { page, close } = await openLegacy({ handleApi: api.handle, now: api.now, inject: true });
  try {
    await waitRendered(page, 'かぐら');
    return await page.evaluate(() => {
      const L = window.__legacy;
      const rd = (v) => (v == null || Number.isNaN(v) ? null : Math.round(v * 1e9) / 1e9);
      const out = {};
      const Ts = [-20, -12, -10, -7.5, -5, -3, -1.5, -1, -0.5, 0, 0.5, 1, 1.5, 2, 3, 5, 10];
      const RHs = [null, 3, 30, 50, 70, 85, 95, 100];
      out.wetbulb = Ts.flatMap((t) => RHs.filter((x) => x != null).map((rh) => [t, rh, rd(L.wetbulb(t, rh))]));
      L.cfg = L.clone(L.DEF);
      out.snowFrac_wb = Ts.flatMap((t) => RHs.map((rh) => [t, rh, rd(L.snowFrac(t, rh))]));
      L.cfg.tmode = 't';
      out.snowFrac_t = Ts.map((t) => [t, rd(L.snowFrac(t, 80))]);
      L.cfg = L.clone(L.DEF);
      out.slr_lin = Ts.map((t) => [t, rd(L.slrOf(t, null))]);
      L.cfg.slrMode = 'kuchera';
      out.slr_kuchera = Ts.flatMap((t) => [null, -15, -8, -3, -2.5, -2, 0, 2, 6].map((tc) => [t, tc, rd(L.slrOf(t, tc))]));
      L.cfg = L.clone(L.DEF);
      out.snowOwn = [[null, 0, 80, null], [1, null, 80, null], [2.4, -3, 90, null], [2.4, 0.8, 95, null], [5, -12, null, null], [0, -5, 80, null]]
        .map((a) => [...a, rd(L.snowOwn(...a))]);
      // 0℃高度：気圧面の組み合わせ
      const prof = {
        cross: [[110, 4], [540, 1.5], [990, -1], [1460, -4], [3010, -14]],
        inversion2: [[110, -2], [320, 1], [540, 2], [990, -1], [1460, -5]],
        allNeg: [[110, -3], [540, -5], [990, -8], [1460, -11]],
        allNegFlat: [[110, -3], [540, -3], [990, -3]],
        allPos: [[110, 12], [540, 10], [990, 8], [1460, 6]],
        exactZero: [[110, 3], [540, 0], [990, -2]],
        one: [[540, -2]],
        withNulls: [[null, 3], [540, null], [990, -1], [1460, -4]],
        unsorted: [[1460, -4], [110, 4], [990, -1]],
      };
      out.freezeAt = Object.fromEntries(Object.entries(prof).map(([k, a]) => [k, rd(L.freezeAt(a.map(([z, t]) => ({ z, t }))))]));
      const wprof = [{ z: 770, s: 6, d: 200 }, { z: 1460, s: 12, d: 250 }, { z: 3010, s: 20, d: 280 }, { z: null, s: 5, d: 10 }];
      out.windAt = [0, 770, 1000, 1460, 1700, 3010, 4000].map((el) => [el, ...L.windAt(el, wprof).map(rd)]);
      out.windAt_empty = L.windAt(1000, [{ z: 100, s: null, d: 10 }]);
      // 予報時間による重み（now からの時間）
      const now = L.nowJ(), m = L.MODELS.find((x) => x.id === 'ecmwf_ifs025');
      out.W_ecmwf = [-24, 0, 36, 48, 54, 72, 120].map((h) => [h, rd(L.W(m, now + h * 36e5))]);
      out.lvlA = [];
      for (const k of ['tashiro', 'upper', 'mitsu']) for (const v of [null, 5, 8, 10, 11, 12, 13, 15, 16, 17, 19, 25]) for (const d of [null, 90, 135, 200, 247.4, 247.5, 300]) out.lvlA.push([k, v, d, L.lvlA(k, v, d)]);
      out.isOpenHour = [...Array(24)].map((_, h) => [h, L.isOpenHour(Date.UTC(2026, 11, 13, h))]);
      return out;
    });
  } finally {
    await close();
  }
}
