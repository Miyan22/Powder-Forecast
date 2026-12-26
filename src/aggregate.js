// 集計（HANDOFF §2, §3）。旧版 legacy/index.html の計算を、設定・現在時刻・データを引数で受け取る形に移したもの。
// 足し算の順序まで旧版と同じにしている（回帰テストで正解値と一致させるため）。
import { point, AREAS, OPEN } from './config.js';
import { snowFrac, snowOwn, meltFrac, wetbulb, riskLevel, snowPattern } from './physics.js';
import { tnum } from './fetch.js';

export const H = 36e5;
export const dayOf = (t) => { const d = new Date(t); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()); };
/** 現在時刻（JST の時単位、Date.UTC 形式） */
export const nowJ = (ms = Date.now()) => { const d = new Date(ms + 9 * H); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours()); };

/**
 * 計算の文脈。data は fetch.loadResort の戻り値。作るときに降水量のエリア共通化（adjPrecip）を行う。
 * @param {{cfg:object, now:number, r:object, data:object, models:object[], ens:object[]}} o now は nowJ() の値
 */
export function makeCtx({ cfg, now, r, data, models, ens }) {
  const ctx = { cfg, now, r, data, models, ens, _cache: new Map() };
  adjPrecip(ctx);
  return ctx;
}
const memo = (ctx, key, fn) => { if (!ctx._cache.has(key)) ctx._cache.set(key, fn()); return ctx._cache.get(key); };

const els = (ctx) => ctx.r.tiers.map((_, i) => +point(ctx.cfg, ctx.r, i).el);
const refEl = (ctx) => { const e = els(ctx); return ctx.cfg.prMode === 'top' ? e[0] : e.reduce((a, b) => a + b, 0) / e.length; };

/** 降水量のエリア間の扱い（平均／最上段／エリアごと）と標高補正。L.pa に補正後の降水量、L.bias に補正係数 */
function adjPrecip(ctx) {
  const { cfg, data } = ctx, e = els(ctx), ref = refEl(ctx);
  for (const m of ctx.models) {
    const D = data.models[m.id]; if (!D || !D.ok) continue;
    const locs = D.locs;
    locs.forEach((L) => { L.bias = +(cfg.bias[m.id] ?? 1); });
    locs.forEach((L, k) => {
      if (cfg.prMode === 'own') { L.pa = null; return; }
      const f = Math.max(0, 1 + (+cfg.orog || 0) / 100 * (e[k] - ref) / 100);
      L.pa = (L.time || []).map((_, i) => {
        let b;
        if (cfg.prMode === 'top') b = locs[0].prcp[i];
        else { const v = locs.map((x) => x.prcp[i]).filter((x) => x != null); b = v.length ? v.reduce((a, c) => a + c, 0) / v.length : null; }
        return b == null ? null : b * f;
      });
    });
  }
}

/** 予報時間で変わる重み：36時間先まで w、72時間先から wl、その間は直線（過去は w） */
export function W(ctx, m, t) {
  const a = +ctx.cfg.weights[m.id] || 0, b = +ctx.cfg.wlong[m.id] || 0, lead = (t - ctx.now) / H;
  if (lead <= 36) return a;
  if (lead >= 72) return b;
  return a + (b - a) * (lead - 36) / 36;
}
export const useM = (ctx, m) => (+ctx.cfg.weights[m.id] || 0) > 0 || (+ctx.cfg.wlong[m.id] || 0) > 0;
const pr = (L, i) => { const v = L.pa ? L.pa[i] : L.prcp[i]; return v == null ? null : v * (L.bias ?? 1); };
const omSnow = (L, i) => {
  const b = L.bias ?? 1;
  if (!L.pa) return L.snow[i] == null ? null : L.snow[i] * b;
  const p = L.prcp[i], s0 = L.snow[i];
  if (s0 == null) return null;
  if (!p) return 0;
  return s0 * (L.pa[i] ?? 0) / p * b;
};
/** モデル1つ・1時刻の、上空の暖気で溶ける割合（cfg.warm が無効、または上空のデータが無ければ 0） */
export const meltAt = (cfg, L, i) => meltFrac(cfg, L.wpa ? L.wpa[i] : null);
/** モデル1つ・1時刻の雪の割合（地上の判別 ×（1 − 上空で溶ける割合）） */
export const sfAt = (cfg, L, i) => snowFrac(cfg, L.temp[i], L.rh[i]) * (1 - meltAt(cfg, L, i));
/** モデル1つ・1時刻の雪（cm） */
export const snowAt = (cfg, L, i) => (cfg.method === 'om' ? omSnow(L, i)
  : snowOwn(cfg, pr(L, i), L.temp[i], L.rh[i], L.tc ? L.tc[i] : null, cfg.windSlr && L.wz ? L.wz[i] : null, meltAt(cfg, L, i)));
/**
 * 検証用：モデル1つ・1時刻の降水 mm、雪になる分の水量 mm、気温、直線と Kuchera それぞれの雪 cm（自前換算）。
 * 表示の雪（snowAt）は設定の方式に従うが、こちらは方式によらず両方を出す。取得済みの値だけで計算する。
 */
export function extrasAt(ctx, L, i) {
  const cfg = ctx.cfg, p = pr(L, i), T = L.temp[i];
  if (p == null || T == null) return null;
  const lin = ctx._cfgLin || (ctx._cfgLin = { ...cfg, slrMode: 'lin' }), ku = ctx._cfgKu || (ctx._cfgKu = { ...cfg, slrMode: 'kuchera' });
  const tc = L.tc ? L.tc[i] : null, wind = cfg.windSlr && L.wz ? L.wz[i] : null, melt = meltAt(cfg, L, i);
  const hasUpper = !!(L.prof && L.prof[i]); // 上空の気温が無いモデルは Kuchera を出さない（地上気温だけでは Kuchera にならない）
  return { p, sw: p * sfAt(cfg, L, i), t: T, lin: snowOwn(lin, p, T, L.rh[i], tc, wind, melt), ku: hasUpper ? snowOwn(ku, p, T, L.rh[i], tc, wind, melt) : null };
}
/** モデル1つ・1時刻の雨（mm） */
export const rainAt = (cfg, L, i) => { const p = pr(L, i), T = L.temp[i]; return p == null || T == null ? null : p * (1 - sfAt(cfg, L, i)); };

const okLocs = (ctx, m, ti) => { const D = ctx.data.models[m.id]; if (!D || !D.ok) return null; const L = D.locs[ti]; return L && L.time ? L : null; };

/** 1エリア分：モデルごとの時刻→雪 Map と、重み付き平均（3時間表で使う） */
export function series(ctx, ti) {
  return memo(ctx, 'series' + ti, () => {
    const per = {}, times = new Set();
    for (const m of ctx.models) {
      const L = okLocs(ctx, m, ti); if (!L) continue;
      const mp = new Map();
      L.time.forEach((t, i) => { const v = snowAt(ctx.cfg, L, i); if (v != null) { mp.set(tnum(t), v); times.add(tnum(t)); } });
      per[m.id] = mp;
    }
    const ens = new Map();
    for (const t of times) {
      let sw = 0, s = 0;
      for (const m of ctx.models) { const w = W(ctx, m, t), v = per[m.id] && per[m.id].get(t); if (w > 0 && v != null) { sw += w; s += w * v; } }
      if (sw > 0) ens.set(t, s / sw);
    }
    return { per, ens };
  });
}
/** (from, to] の合計。欠けた時刻があれば null */
export function total(mp, from, to) { let s = 0; for (let t = from + H; t <= to; t += H) { const v = mp.get(t); if (v == null) return null; s += v; } return s; }

/** エリアの標高の風を重み付き平均（風向はベクトル平均）：Map<t,{w,d}> */
export function windSeries(ctx, ti) {
  return memo(ctx, 'wind' + ti, () => {
    const acc = new Map();
    for (const m of ctx.models) {
      if (!useM(ctx, m)) continue; const L = okLocs(ctx, m, ti); if (!L) continue;
      L.time.forEach((ts, i) => {
        const sp = L.wz[i], dr = L.dz[i]; if (sp == null) return;
        const t = tnum(ts), w = W(ctx, m, t); if (!w) return;
        const a = acc.get(t) || { s: 0, sw: 0, u: 0, v: 0 };
        a.s += w * sp; a.sw += w;
        if (dr != null) { const rr = dr * Math.PI / 180; a.u += w * sp * Math.sin(rr); a.v += w * sp * Math.cos(rr); }
        acc.set(t, a);
      });
    }
    const out = new Map();
    for (const [t, a] of acc) out.set(t, { w: a.s / a.sw, d: a.u || a.v ? (Math.atan2(a.u, a.v) * 180 / Math.PI + 360) % 360 : null });
    return out;
  });
}

/** 時刻 t の値の時間帯（(t−1h, t] の始まりの時）が営業時間か */
export const isOpenHour = (t) => { const h = new Date(t - H).getUTCHours(); return h >= OPEN[0] && h < OPEN[1]; };

/** かぐらの毎時の運休リスク Map<t,{tashiro,upper,mitsu}>（営業時間外は含めない） */
export function riskHourly(ctx) {
  return memo(ctx, 'risk', () => {
    const out = new Map(); if (!ctx.r.wind) return out;
    ctx.r.tiers.forEach((tr, ti) => {
      if (!tr.risk) return;
      for (const [t, o] of windSeries(ctx, ti)) {
        if (!isOpenHour(t)) continue;
        const c = out.get(t) || {}; c[tr.risk] = riskLevel(ctx.cfg, tr.risk, o.w, o.d); out.set(t, c);
      }
    });
    return out;
  });
}

/** 重み付き分位点 */
export function wq(arr, key, q) {
  const a = arr.slice().sort((x, y) => x[key] - y[key]), tw = a.reduce((s, o) => s + o.w, 0);
  let c = 0;
  for (const o of a) { c += o.w; if (c >= q * tw) return o[key]; }
  return a.length ? a[a.length - 1][key] : null;
}

/**
 * アンサンブルのメンバーごとの窓の合計（雪cm・雨mm）を、プール用の重み付きで返す：Map<key,[{v,rn,n,w}]>。
 * keyOf(s)：時間の始まり s → 窓のキー（null なら数えない）。t0 より前の始まりは数えない。
 */
export function ensWindows(ctx, ti, keyOf, t0) {
  const E = ctx.data.ens, out = new Map(), cfg = ctx.cfg; if (!E) return out;
  const e = els(ctx), fo = Math.max(0, 1 + (+cfg.orog || 0) / 100 * (e[ti] - refEl(ctx)) / 100);
  for (const en of ctx.ens) {
    const D = E[en.key], ew = +cfg.ensW[en.key] || 0; if (!D || !D.ok || !ew) continue;
    const L = D.locs[ti]; if (!L) continue; const M = L.mem.length;
    L.mem.forEach((mb, mi) => {
      const acc = new Map();
      L.time.forEach((ts, i) => {
        const t = tnum(ts); if (t - H < t0) return;
        let p = mb.p[i];
        if (cfg.prMode !== 'own') { const vs = D.locs.map((x) => x.mem[mi] && x.mem[mi].p[i]).filter((v) => v != null); p = vs.length ? (cfg.prMode === 'top' ? D.locs[0].mem[mi]?.p[i] : vs.reduce((a, b) => a + b, 0) / vs.length) * fo : null; }
        const T = mb.t[i], rh = mb.rh ? mb.rh[i] : null; if (p == null || T == null) return;
        const k = keyOf(t - H); if (k == null) return;
        const o = acc.get(k) || { v: 0, rn: 0, n: 0 };
        o.v += snowOwn(cfg, p, T, rh, null) || 0; o.rn += p * (1 - snowFrac(cfg, T, rh)); o.n++; acc.set(k, o);
      });
      for (const [k, o] of acc) { const a = out.get(k) || []; a.push({ v: o.v, rn: o.rn, n: o.n, w: ew / M }); out.set(k, a); }
    });
  }
  return out;
}

/** 窓のメンバー配列を、時間数が8割以上そろったものに絞る。10メンバー未満なら null */
export function ensFilter(arr, hours) { const a = (arr || []).filter((o) => o.n >= hours * 0.8); return a.length >= 10 ? a : null; }
/** 分布の要約 */
export function ensStats(ea, pthr) {
  if (!ea) return null;
  const tw = ea.reduce((s, o) => s + o.w, 0);
  return { n: ea.length, p10: wq(ea, 'v', 0.1), p50: wq(ea, 'v', 0.5), p90: wq(ea, 'v', 0.9),
    rn50: wq(ea, 'rn', 0.5), prob: ea.filter((o) => o.v >= +pthr).reduce((s, o) => s + o.w, 0) / tw };
}

/** 毎時の重み付き平均：Map<t,{snow,rain,temp,rh,w,d,fl,flLo,flHi,t850,d850,melt,sl}> */
export function ensHourly(ctx, ti) {
  return memo(ctx, 'eh' + ti, () => {
    const acc = new Map(), cfg = ctx.cfg;
    for (const m of ctx.models) {
      if (!useM(ctx, m)) continue; const L = okLocs(ctx, m, ti); if (!L) continue;
      L.time.forEach((ts, i) => {
        const t = tnum(ts), w = W(ctx, m, t); if (!w) return;
        const a = acc.get(t) || { sn: 0, snw: 0, rn: 0, rnw: 0, tp: 0, tpw: 0, rh: 0, rhw: 0, fl: 0, flw: 0, fls: [], t8: 0, t8w: 0, u8: 0, v8: 0, ml: 0, mlw: 0, sl: 0, slw: 0, pr: 0, sw: 0, xw: 0, li: 0, ku: 0, kuw: 0 };
        const p = pr(L, i), T = L.temp[i], rh = L.rh[i];
        const sv = snowAt(cfg, L, i);
        if (sv != null) { a.sn += w * sv; a.snw += w; }
        if (p != null && T != null) { a.rn += w * p * (1 - sfAt(cfg, L, i)); a.rnw += w; }
        const ml = meltAt(cfg, L, i); if (L.wpa && L.wpa[i] != null) { a.ml += w * ml; a.mlw += w; }
        if (T != null) { a.tp += w * T; a.tpw += w; }
        if (rh != null) { a.rh += w * rh; a.rhw += w; }
        const fz = L.fl && L.fl[i]; if (fz != null) { a.fl += w * fz; a.flw += w; a.fls.push(fz); }
        const sl = L.sl && L.sl[i]; if (sl != null) { a.sl += w * sl; a.slw += w; }
        const x = extrasAt(ctx, L, i); if (x) { a.pr += w * x.p; a.sw += w * x.sw; a.li += w * x.lin; a.xw += w; if (x.ku != null) { a.ku += w * x.ku; a.kuw += w; } }
        const t8 = L.t850 && L.t850[i]; if (t8 != null) { a.t8 += w * t8; a.t8w += w; }
        const d8 = L.d850 && L.d850[i], s8 = L.s850 && L.s850[i];
        if (d8 != null && s8 != null) { const rr = d8 * Math.PI / 180; a.u8 += w * s8 * Math.sin(rr); a.v8 += w * s8 * Math.cos(rr); }
        acc.set(t, a);
      });
    }
    const ws = windSeries(ctx, ti), out = new Map();
    for (const [t, a] of acc) {
      const x = ws.get(t);
      out.set(t, { snow: a.snw ? a.sn / a.snw : null, rain: a.rnw ? a.rn / a.rnw : null, temp: a.tpw ? a.tp / a.tpw : null, rh: a.rhw ? a.rh / a.rhw : null,
        w: x ? x.w : null, d: x ? x.d : null, fl: a.flw ? a.fl / a.flw : null,
        flLo: a.fls.length > 1 ? Math.min(...a.fls) : null, flHi: a.fls.length > 1 ? Math.max(...a.fls) : null,
        t850: a.t8w ? a.t8 / a.t8w : null, d850: a.u8 || a.v8 ? (Math.atan2(a.u8, a.v8) * 180 / Math.PI + 360) % 360 : null,
        melt: a.mlw ? a.ml / a.mlw : null, // melt：上空の暖気で溶ける割合（モデルの重み付き平均）
        sl: a.slw ? a.sl / a.slw : null, // sl：推定雪線 m
        // 検証用：降水 mm・雪になる分の水量 mm・直線と Kuchera の雪 cm（重み付き平均）
        prcp: a.xw ? a.pr / a.xw : null, sw: a.xw ? a.sw / a.xw : null, snLin: a.xw ? a.li / a.xw : null, snKu: a.kuw ? a.ku / a.kuw : null });
    }
    return out;
  });
}

// ---------- タイムライン（午前6–12・午後12–18・夜18–翌6） ----------
export const PERIOD_NAMES = ['午前', '午後', '夜'];
const PB = [[6, 9], [12, 15], [18, 21, 24, 27]];
/** 時間の始まり s → [日, 時間帯]（夜の 0〜6時は前日の夜） */
export const periodKey = (s) => { const h = new Date(s).getUTCHours(), day = dayOf(s); return h < 6 ? [day - 24 * H, 2] : h < 12 ? [day, 0] : h < 18 ? [day, 1] : [day, 2]; };
const pk = (s) => { const [d, i] = periodKey(s); return d + '_' + i; };
export const periodHours = (i) => (i === 2 ? 12 : 6);

/** タイムラインの基準：t0（最上段の最初の時刻）と日の並び */
export function timelineFrame(ctx) {
  return memo(ctx, 'frame', () => {
    const allT = [...ensHourly(ctx, 0).keys()];
    if (!allT.length) return null;
    const t0 = Math.min(...allT);
    const days = [...new Set(allT.filter((t) => t - H >= t0).map((t) => dayOf(t - H)))].sort((a, b) => a - b);
    return { t0, days };
  });
}

/** 上段の棒：エリアごとの [日][時間帯] の雪・雨と、縮尺の天井 mx */
export function overview(ctx) {
  return memo(ctx, 'overview', () => {
    const f = timelineFrame(ctx); if (!f) return null;
    const { t0, days } = f;
    const bin3 = ctx.r.tiers.map((_, ti) => {
      const b = new Map();
      for (const [t, o] of ensHourly(ctx, ti)) {
        if (t - H < t0) continue;
        const s = t - H, k = dayOf(s) + Math.floor(new Date(s).getUTCHours() / 3) * 3 * H;
        const c = b.get(k) || { sn: 0, rn: 0 }; c.sn += o.snow || 0; c.rn += o.rain || 0; b.set(k, c);
      }
      return b;
    });
    const psum = (ti, d, i) => { let sn = 0, rn = 0, any = false; for (const h of PB[i]) { const c = bin3[ti].get(d + h * H); if (c) { sn += c.sn; rn += c.rn; any = true; } } return any ? { sn, rn } : null; };
    const cells = ctx.r.tiers.map((_, ti) => days.flatMap((d) => [0, 1, 2].map((i) => psum(ti, d, i))));
    let mx = 0;
    for (const row of cells) for (const c of row) if (c) mx = Math.max(mx, c.sn + c.rn);
    mx = [5, 10, 15, 20, 30, 40, 50, 75, 100, 150, 200].find((x) => x >= mx) || Math.ceil(mx / 50) * 50;
    return { cells, mx };
  });
}

/** 標準偏差÷(平均+1) による A/B/C */
const gradeOf = (R) => (R <= 0.35 ? 'A' : R <= 0.7 ? 'B' : 'C');

/**
 * 詳細エリア ti の時間帯ごとの集計。戻り値 {cols:[{d,i,key,c,grade,ens,past}], byKey}
 * c：{sn,rn,tmax,tmin,rh,rhn,w,wd,lv,n,end,fl,flLo,flHi,t850,d850,pattern,warn,sl,slWet}
 * sl：推定雪線（降水のある時間はその量で重み付けした平均、降水がほぼ無ければ単純平均。slWet＝降水時の値か）
 */
export function periods(ctx, ti) {
  return memo(ctx, 'periods' + ti, () => {
    const f = timelineFrame(ctx); if (!f) return null;
    const { t0, days } = f, cfg = ctx.cfg, mp = ensHourly(ctx, ti), rk = riskHourly(ctx), warnH = warnHourly(ctx, ti);
    const P = new Map();
    for (const [t, o] of mp) {
      if (t - H < t0) continue;
      const k = pk(t - H);
      const c = P.get(k) || { sn: 0, rn: 0, tmax: null, tmin: null, rh: 0, rhn: 0, w: null, wd: null, lv: null, n: 0, end: 0, fl: null, flLo: null, flHi: null,
        t8s: 0, t8w: 0, t8min: null, d8u: 0, d8v: 0, warn: null, slp: 0, slpw: 0, sls: 0, sln: 0, pr: 0, sw: 0, lin: 0, ku: 0, kun: 0, tsum: 0, tn: 0 };
      c.sn += o.snow || 0; c.rn += o.rain || 0; c.n++; c.end = Math.max(c.end, t);
      if (o.temp != null) { c.tmax = c.tmax == null ? o.temp : Math.max(c.tmax, o.temp); c.tmin = c.tmin == null ? o.temp : Math.min(c.tmin, o.temp); c.tsum += o.temp; c.tn++; }
      c.pr += o.prcp || 0; c.sw += o.sw || 0; c.lin += o.snLin || 0; if (o.snKu != null) { c.ku += o.snKu; c.kun++; }
      if (o.rh != null) { c.rh += o.rh; c.rhn++; }
      if (o.fl != null && (c.fl == null || o.fl > c.fl)) { c.fl = o.fl; c.flLo = o.flLo; c.flHi = o.flHi; }
      if (o.sl != null) { const pp = (o.snow || 0) + (o.rain || 0); c.sls += o.sl; c.sln++; if (pp >= 0.05) { c.slp += o.sl * pp; c.slpw += pp; } }
      if (o.w != null && (c.w == null || o.w > c.w)) { c.w = o.w; c.wd = o.d; }
      const x = rk.get(t);
      if (x) { c.lv = c.lv || { tashiro: 0, upper: 0, mitsu: 0 }; for (const [a] of AREAS) c.lv[a] = Math.max(c.lv[a], x[a] ?? 0); }
      // 850hPa：時間帯の平均気温と最低、風向は時間ごとの向きの平均
      if (o.t850 != null) { c.t8s += o.t850; c.t8w++; c.t8min = c.t8min == null ? o.t850 : Math.min(c.t8min, o.t850); }
      if (o.d850 != null) { const rr = o.d850 * Math.PI / 180; c.d8u += Math.sin(rr); c.d8v += Math.cos(rr); }
      const wn = warnH.get(t);
      if (wn) { c.warn = c.warn || { rain: false, plus: false }; c.warn.rain ||= wn.rain; c.warn.plus ||= wn.plus; }
      P.set(k, c);
    }
    for (const c of P.values()) {
      c.t850 = c.t8w ? c.t8s / c.t8w : null;
      c.d850 = c.d8u || c.d8v ? (Math.atan2(c.d8u, c.d8v) * 180 / Math.PI + 360) % 360 : null;
      c.pattern = snowPattern(c.d850, c.t850);
      c.tmean = c.tn ? c.tsum / c.tn : null; c.kuOk = c.kun === c.n; // Kuchera は全時刻に上空の気温があるときだけ
      c.slWet = c.slpw >= 0.3;
      c.sl = c.slWet ? c.slp / c.slpw : c.sln ? c.sls / c.sln : null;
    }
    // 信頼度用：モデルごとの時間帯の量
    const MPm = new Map();
    for (const m of ctx.models) {
      if (!useM(ctx, m)) continue; const L = okLocs(ctx, m, ti); if (!L) continue;
      L.time.forEach((ts, ix) => {
        const t = tnum(ts); if (t - H < t0) return;
        const p = pr(L, ix), T = L.temp[ix], rh = L.rh[ix]; if (p == null || T == null) return;
        const sv = snowAt(cfg, L, ix), rv = p * (1 - sfAt(cfg, L, ix));
        const k = pk(t - H), a = MPm.get(k) || new Map(), o = a.get(m.id) || { sn: 0, rn: 0, n: 0, p: 0, sw: 0, ts: 0, lin: 0, ku: 0, kun: 0 };
        o.sn += sv || 0; o.rn += rv; o.n++;
        const x = extrasAt(ctx, L, ix); if (x) { o.p += x.p; o.sw += x.sw; o.ts += x.t; o.lin += x.lin || 0; if (x.ku != null) { o.ku += x.ku; o.kun++; } }
        a.set(m.id, o); MPm.set(k, a);
      });
    }
    const EP = ensWindows(ctx, ti, pk, t0);
    const ensOf = (k, i) => ensFilter(EP.get(k), periodHours(i));
    const grade = (k, i, c) => {
      const ea = c && ensOf(k, i);
      if (ea) {
        const tw = ea.reduce((s, o) => s + o.w, 0);
        const useSnow = c.sn >= 0.5 || wq(ea, 'v', 0.5) >= 0.5, useRain = !useSnow && (c.rn >= 0.5 || wq(ea, 'rn', 0.5) >= 0.5);
        if (!useSnow && !useRain) { const wet = ea.filter((o) => o.v >= 1 || o.rn >= 1).reduce((s, o) => s + o.w, 0) / tw; return { g: wet <= 0.1 ? 'A' : wet <= 0.34 ? 'B' : 'C', n: ea.length, ens: true, why: `${Math.round(wet * 100)}%が降らせる` }; }
        const kk = useSnow ? 'v' : 'rn', mu = ea.reduce((s, o) => s + o.w * o[kk], 0) / tw, sd = Math.sqrt(ea.reduce((s, o) => s + o.w * (o[kk] - mu) ** 2, 0) / tw), R = sd / (mu + 1);
        return { g: gradeOf(R), n: ea.length, ens: true, why: `ばらつき${Math.round(R * 100)}%` };
      }
      const vals = [...(MPm.get(k) || new Map()).values()].filter((o) => o.n === periodHours(i)), n = vals.length;
      if (!c || n < 2) return { g: 'C', n, why: 'モデル不足' };
      const useSnow = c.sn >= 0.5, useRain = !useSnow && c.rn >= 0.5;
      if (!useSnow && !useRain) { const wet = vals.filter((o) => o.sn >= 1 || o.rn >= 1).length / n; return { g: wet === 0 ? 'A' : wet <= 0.34 ? 'B' : 'C', n, why: wet === 0 ? '全モデル降らない' : `${Math.round(wet * n)}/${n}モデルが降らせる` }; }
      const xs = vals.map((o) => (useSnow ? o.sn : o.rn)), mu = xs.reduce((a, b) => a + b, 0) / n, sd = Math.sqrt(xs.reduce((a, b) => a + (b - mu) ** 2, 0) / n), R = sd / (mu + 1);
      return { g: gradeOf(R), n, why: `ばらつき${Math.round(R * 100)}%` };
    };
    const cols = days.flatMap((d) => [0, 1, 2].map((i) => {
      const key = d + '_' + i, c = P.get(key) || null;
      return { d, i, key, c, past: !!(c && c.end <= ctx.now), grade: c ? grade(key, i, c) : null, ens: c ? ensStats(ensOf(key, i), cfg.pthr) : null, models: MPm.get(key) || new Map() };
    }));
    return { cols, byKey: new Map(cols.map((x) => [x.key, x])), hasEns: EP.size > 0 };
  });
}

/**
 * 雪の後の雨・プラス気温の警戒（HANDOFF §3-2）：Map<t,{rain,plus}>。
 * 直前24時間に 3cm 以上積もった後、雨 ≥0.3mm/h、または湿球温度 >0℃ かつ気温 >0℃ の時間。
 */
export function warnHourly(ctx, ti) {
  return memo(ctx, 'warn' + ti, () => {
    const mp = ensHourly(ctx, ti), out = new Map();
    for (const [t, o] of mp) {
      let s24 = 0;
      for (let k = 1; k <= 24; k++) { const x = mp.get(t - k * H); if (x && x.snow) s24 += x.snow; }
      if (s24 < 3) continue;
      const rain = o.rain != null && o.rain >= 0.3;
      const plus = o.temp != null && o.temp > 0 && o.rh != null && wetbulb(o.temp, o.rh) > 0;
      if (rain || plus) out.set(t, { rain, plus });
    }
    return out;
  });
}

// ---------- 1日単位：朝イチ新雪（前日15時〜当日8時）と滑走中（8〜15時） ----------
export const DAY_WINDOWS = {
  morning: { name: '朝イチ', from: -9, to: 8, hours: 17 }, // 前日15時〜当日8時
  skiing: { name: '滑走中', from: 8, to: 15, hours: 7 },
};
/** 日 d の窓 (from, to] の時刻（値の時刻 T で数える） */
export const windowRange = (d, w) => [d + DAY_WINDOWS[w].from * H, d + DAY_WINDOWS[w].to * H];

/** 時間の始まり s → その時間を含む窓の日（無ければ null）。値の時刻 T=s+1h が (日+from, 日+to] に入る日 */
function windowKeyFn(w) {
  const { from, to } = DAY_WINDOWS[w];
  return (s) => {
    const T = s + H, x = T - to * H;
    let D = dayOf(x); if (D < x) D += 24 * H;
    return T > D + from * H ? D : null;
  };
}

/**
 * 日ごとの要約（エリア ti）。各日 {d, morning:{mean,ens,median,lo,hi,nModels,t850,complete}, skiing:{...}, powder, pattern, warn, risk, grade}
 */
export function dailySummary(ctx, ti) {
  return memo(ctx, 'daily' + ti, () => {
    const f = timelineFrame(ctx); if (!f) return [];
    const cfg = ctx.cfg, mp = ensHourly(ctx, ti), pers = periods(ctx, ti), rk = riskHourly(ctx);
    const out = [];
    const winEns = {};
    for (const w of Object.keys(DAY_WINDOWS)) winEns[w] = ensWindows(ctx, ti, windowKeyFn(w), -Infinity);
    for (const d of f.days) {
      const day = { d };
      for (const w of Object.keys(DAY_WINDOWS)) {
        const [from, to] = windowRange(d, w), hrs = DAY_WINDOWS[w].hours;
        let mean = 0, n = 0, t8s = 0, t8w = 0, slp = 0, slpw = 0, prs = 0, sws = 0, lis = 0, kus = 0, kun = 0, tss = 0, tsn = 0;
        for (let t = from + H; t <= to; t += H) {
          const o = mp.get(t); if (!o) continue;
          mean += o.snow || 0; n++;
          // 降雪時の 850hPa：雪の量で重み付け
          if (o.t850 != null && (o.snow || 0) > 0) { t8s += o.t850 * o.snow; t8w += o.snow; }
          prs += o.prcp || 0; sws += o.sw || 0; lis += o.snLin || 0; if (o.snKu != null) { kus += o.snKu; kun++; } if (o.temp != null) { tss += o.temp; tsn++; }
          // 降水時の推定雪線：降水量で重み付け（雪 cm は雪水比 10 前後なのでほぼ mm 相当として足す）
          const pp = (o.snow || 0) + (o.rain || 0); if (o.sl != null && pp >= 0.05) { slp += o.sl * pp; slpw += pp; }
        }
        // モデルごとの窓の合計（そろっているモデルだけ）→ 中央値と幅
        const tots = [];
        for (const m of ctx.models) {
          if (!useM(ctx, m)) continue; const L = okLocs(ctx, m, ti); if (!L) continue;
          const idx = new Map(L.time.map((ts, i) => [tnum(ts), i]));
          let s = 0, ok = true;
          for (let t = from + H; t <= to; t += H) { const i = idx.get(t); const v = i == null ? null : snowAt(cfg, L, i); if (v == null) { ok = false; break; } s += v; }
          if (ok) tots.push(s);
        }
        tots.sort((a, b) => a - b);
        const median = tots.length ? (tots.length % 2 ? tots[(tots.length - 1) / 2] : (tots[tots.length / 2 - 1] + tots[tots.length / 2]) / 2) : null;
        day[w] = { mean: n ? mean : null, complete: n === hrs, past: to <= ctx.now, ens: ensStats(ensFilter(winEns[w].get(d), hrs), cfg.pthr),
          median, lo: tots.length > 1 ? tots[0] : null, hi: tots.length > 1 ? tots[tots.length - 1] : null, nModels: tots.length,
          t850: t8w ? t8s / t8w : null, snowLine: slpw >= 0.3 ? slp / slpw : null,
          prcp: n ? prs : null, sw: n ? sws : null, snLin: n ? lis : null, snKu: n && kun === n ? kus : null, tmean: tsn ? tss / tsn : null };
      }
      // パウダー判定（HANDOFF §3-5）：朝イチ新雪のモデル中央値と、降雪時の 850hPa 気温
      day.powder = powderJudge(day.morning.median, day.morning.t850);
      // その日の時間帯から：型（雪の多い時間帯を優先）、警戒、運休リスク、信頼度の最悪
      const cs = [0, 1, 2].map((i) => pers.byKey.get(d + '_' + i)).filter((x) => x && x.c);
      const pats = cs.map((x) => x.c.pattern).filter(Boolean);
      const snowiest = cs.filter((x) => x.c.pattern).sort((a, b) => b.c.sn - a.c.sn)[0];
      day.pattern = snowiest && snowiest.c.sn >= 0.5 ? snowiest.c.pattern : pats[0] || null;
      day.patterns = [...new Set(pats)];
      day.warn = cs.reduce((a, x) => (x.c.warn ? { rain: a.rain || x.c.warn.rain, plus: a.plus || x.c.warn.plus } : a), { rain: false, plus: false });
      if (ctx.r.wind) {
        const lv = { tashiro: 0, upper: 0, mitsu: 0 }; let any = false;
        for (let t = d + H; t <= d + 24 * H; t += H) { const x = rk.get(t); if (x) { any = true; for (const [a] of AREAS) lv[a] = Math.max(lv[a], x[a] ?? 0); } }
        day.risk = any ? lv : null;
      }
      // 信頼度：朝イチ新雪に重なる時間帯（前日の夜と当日の午前）のうち悪い方
      const gs = [pers.byKey.get((d - 24 * H) + '_2'), pers.byKey.get(d + '_0')].map((x) => x && x.grade && x.grade.g).filter(Boolean);
      day.grade = gs.length ? gs.sort().slice(-1)[0] : null;
      out.push(day);
    }
    return out;
  });
}

/** 候補＝中央値 20cm 以上かつ降雪時の 850hPa ≤ −3℃、本命＝30cm 以上かつ ≤ −6℃ */
export function powderJudge(snow, t850) {
  if (snow == null || t850 == null) return null;
  if (snow >= 30 && t850 <= -6) return 'honmei';
  if (snow >= 20 && t850 <= -3) return 'kouho';
  return null;
}
export const POWDER_LABEL = { honmei: '本命', kouho: '候補' };

// ---------- 気圧配置（HANDOFF §3-4） ----------
/** Map<t,{dp, z500, dz500_72, sib}>。dp＝西(38N130E)−東(38N146E) の海面気圧差 hPa */
export function synopticSeries(syn) {
  const out = new Map(); if (!syn || !syn.west) return out;
  const idx = (o) => new Map(o.time.map((ts, i) => [tnum(ts), i]));
  const iw = idx(syn.west), ie = idx(syn.east), ic = idx(syn.center), is = idx(syn.siberia);
  const get = (o, ix, t, k) => { const i = ix.get(t); return i == null ? null : o[k][i] ?? null; };
  for (const t of iw.keys()) {
    const w = get(syn.west, iw, t, 'msl'), e = get(syn.east, ie, t, 'msl'), z = get(syn.center, ic, t, 'z500'), z72 = get(syn.center, ic, t - 72 * H, 'z500');
    out.set(t, { dp: w != null && e != null ? w - e : null, z500: z, dz500_72: z != null && z72 != null ? z - z72 : null, sib: get(syn.siberia, is, t, 'msl') });
  }
  return out;
}
/** 時間帯ごとの気圧配置（時間帯の平均） */
export function synopticPeriods(ctx) {
  return memo(ctx, 'synP', () => {
    const s = synopticSeries(ctx.data.synoptic), f = timelineFrame(ctx), out = new Map(); if (!f || !s.size) return out;
    const acc = new Map();
    for (const [t, o] of s) {
      if (t - H < f.t0) continue;
      const k = pk(t - H), a = acc.get(k) || { dp: [], z500: [], dz: [], sib: [] };
      if (o.dp != null) a.dp.push(o.dp); if (o.z500 != null) a.z500.push(o.z500); if (o.dz500_72 != null) a.dz.push(o.dz500_72); if (o.sib != null) a.sib.push(o.sib);
      acc.set(k, a);
    }
    const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
    for (const [k, a] of acc) out.set(k, { dp: avg(a.dp), z500: avg(a.z500), dz500_72: avg(a.dz), sib: avg(a.sib) });
    return out;
  });
}

// ---------- 時間帯のモデル内訳（HANDOFF §3-6） ----------
/** 時間帯 key のモデル別の雪・雨と、その時間帯の中ほどの時刻での重み、アンサンブル分布 */
export function breakdown(ctx, ti, key) {
  const pers = periods(ctx, ti); if (!pers) return null;
  const col = pers.byKey.get(key); if (!col || !col.c) return null;
  const [d, i] = key.split('_').map(Number);
  const mid = d + (i === 0 ? 9 : i === 1 ? 15 : 24) * H; // 午前9時・午後15時・夜0時
  const rows = ctx.models.map((m) => {
    const D = ctx.data.models[m.id], o = col.models.get(m.id);
    return { id: m.id, name: m.name, ok: !!(D && D.ok), err: D && !D.ok ? D.err : null, used: useM(ctx, m), w: W(ctx, m, mid),
      sn: o ? o.sn : null, rn: o ? o.rn : null, lin: o ? o.lin : null, ku: o && o.kun === o.n ? o.ku : null, hours: o ? o.n : 0, full: !!o && o.n === periodHours(i) };
  });
  const EP = ensWindows(ctx, ti, pk, timelineFrame(ctx).t0);
  const ea = ensFilter(EP.get(key), periodHours(i));
  let hist = null;
  if (ea) {
    const edges = [0, 0.5, 1, 2, 3, 5, 10, 15, 20, 30, Infinity], tw = ea.reduce((s, o) => s + o.w, 0);
    hist = edges.slice(0, -1).map((lo, k) => ({ lo, hi: edges[k + 1], p: ea.filter((o) => o.v >= lo && o.v < edges[k + 1]).reduce((s, o) => s + o.w, 0) / tw }));
  }
  const bySys = ctx.ens.map((en) => {
    const D = ctx.data.ens && ctx.data.ens[en.key];
    return { key: en.key, name: en.name, ok: !!(D && D.ok), w: +ctx.cfg.ensW[en.key] || 0, members: D && D.ok ? D.locs[ti].mem.length : 0 };
  });
  return { key, d, i, mid, col, rows, ens: col.ens, hist, bySys };
}

// ---------- 3時間表 ----------
/** エリア ti の3時間表のデータ（旧版の3時間表ビューと同じ内容） */
export function grid3h(ctx, ti) {
  const { per, ens } = series(ctx, ti);
  if (!ens.size) return null;
  const now = ctx.now, d0 = new Date(now);
  let am = Date.UTC(d0.getUTCFullYear(), d0.getUTCMonth(), d0.getUTCDate(), 9); if (am <= now) am += 24 * H;
  const td9 = Date.UTC(d0.getUTCFullYear(), d0.getUTCMonth(), d0.getUTCDate(), 9);
  const wins = [['過去24時間', now - 24 * H, now, 1], ['昨夕17時〜今朝9時', td9 - 16 * H, td9, 1], ['翌朝9時まで', now, am], ['今後24時間', now, now + 24 * H], ['今後72時間', now, now + 72 * H]];
  const sum = wins.map(([label, from, to, past]) => {
    const e = total(ens, from, to);
    const ms = ctx.models.map((m) => (per[m.id] && useM(ctx, m) ? total(per[m.id], from, to) : null)).filter((v) => v != null);
    return { label, past: !!past, value: e, lo: ms.length > 1 ? Math.min(...ms) : null, hi: ms.length > 1 ? Math.max(...ms) : null };
  });
  const bins = new Map(), t0 = Math.min(...ens.keys());
  for (const [t, v] of ens) { if (t - H < t0) continue; const s = t - H, d = new Date(s), b = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), Math.floor(d.getUTCHours() / 3) * 3); bins.set(b, (bins.get(b) || 0) + v); }
  const days = [...new Set([...bins.keys()].map((b) => b - new Date(b).getUTCHours() * H))].sort((a, b) => a - b);
  const dayOfV = (t) => dayOf(t - H);
  const mday = ctx.models.filter((m) => per[m.id] && useM(ctx, m)).map((m) => { const a = new Map(); for (const [t, v] of per[m.id]) { if (t - H < t0) continue; const k = dayOfV(t), o = a.get(k) || { s: 0, n: 0 }; o.s += v; o.n++; a.set(k, o); } return a; });
  const rows = days.map((day) => {
    let e = 0, n = 0;
    for (const [t, v] of ens) if (t - H >= t0 && dayOfV(t) === day) { e += v; n++; }
    const ms = mday.map((a) => a.get(day)).filter((o) => o && o.n === 24).map((o) => o.s);
    const lo = ms.length > 1 ? Math.min(...ms) : null, hi = ms.length > 1 ? Math.max(...ms) : null;
    return { day, cells: [0, 3, 6, 9, 12, 15, 18, 21].map((h) => { const b = day + h * H, v = bins.get(b); return v == null ? null : { v, past: b + 3 * H <= now }; }),
      total: e, partial: n < 24, lo, hi, nModels: ms.length, split: hi != null && hi >= 5 && (hi - lo) > e + 3 };
  });
  const models = ctx.models.map((m) => {
    const D = ctx.data.models[m.id];
    if (!D || !D.ok) return { id: m.id, name: m.name, ok: false, err: D ? D.err : '—' };
    const vals = wins.map(([, from, to]) => (per[m.id] ? total(per[m.id], from, to) : null));
    return { id: m.id, name: m.name, ok: true, used: useM(ctx, m), usedId: D.locs.used, upperId: D.locs.upperUsed, vals, v72: vals[4] ?? vals[3] };
  });
  return { sum, rows, models, t0, wind: ctx.r.wind && ti === 0 ? windTable(ctx, t0) : null };
}

/** かぐら上部の高さの風（3時間内最大）と、営業時間のエリア別リスク */
export function windTable(ctx, t0) {
  const top = windSeries(ctx, 0), rk = riskHourly(ctx), bins = new Map(), now = ctx.now;
  for (const [t, o] of top) {
    if (t - H < t0) continue;
    const d = new Date(t - H), b = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), Math.floor(d.getUTCHours() / 3) * 3);
    const c = bins.get(b) || { w: null, d: null, lv: { tashiro: 0, upper: 0, mitsu: 0 }, open: false };
    if (c.w == null || o.w > c.w) { c.w = o.w; c.d = o.d; }
    const x = rk.get(t); if (x) { c.open = true; for (const [a] of AREAS) c.lv[a] = Math.max(c.lv[a], x[a] ?? 0); }
    bins.set(b, c);
  }
  if (!bins.size) return null;
  const days = [...new Set([...bins.keys()].map((b) => b - new Date(b).getUTCHours() * H))].sort((a, b) => a - b);
  return days.map((day) => {
    const worst = { tashiro: 0, upper: 0, mitsu: 0 }; let any = false;
    const cells = [0, 3, 6, 9, 12, 15, 18, 21].map((h) => {
      const b = day + h * H, c = bins.get(b); if (!c) return null;
      const l = c.open ? Math.max(c.lv.tashiro, c.lv.upper, c.lv.mitsu) : 0;
      if (c.open) { any = true; for (const [a] of AREAS) worst[a] = Math.max(worst[a], c.lv[a]); }
      return { w: c.w, d: c.d, level: l, past: b + 3 * H <= now };
    });
    return { day, cells, worst: any ? worst : null };
  });
}

// ---------- 時間×高さの断面（気温）：断面図用 ----------
/** 断面図の高さの格子（海抜 m） */
export const SECTION_Z = Array.from({ length: 28 }, (_, i) => 300 + i * 100); // 300〜3000m（それより下は一部のモデルの最下層より低い）
/**
 * 詳細エリア ti の断面：3時間ごと・高さ 100m ごとに、各モデルの気圧面の気温を線形内挿してモデルの重みで平均。
 * 戻り値 {times:[t], zs, T:[[℃|null]]（times×zs）, fl:[m], sl:[m], sn:[cm], rn:[mm]（その時刻までの3時間）}
 * 気圧面の範囲の外（地表より下・600hPa より上）は null。
 */
export function section(ctx, ti, step = 3) {
  return memo(ctx, 'section' + ti + '_' + step, () => {
    const f = timelineFrame(ctx); if (!f) return null;
    const mp = ensHourly(ctx, ti), zs = SECTION_Z;
    const last = Math.max(...mp.keys());
    const times = [];
    for (let t = f.days[0] + step * H; t <= last; t += step * H) times.push(t);
    const T = times.map(() => zs.map(() => [0, 0]));
    const ix = new Map(times.map((t, k) => [t, k]));
    for (const m of ctx.models) {
      if (!useM(ctx, m)) continue; const L = okLocs(ctx, m, ti); if (!L || !L.prof) continue;
      L.time.forEach((ts, i) => {
        const t = tnum(ts), k = ix.get(t); if (k == null) return;
        const pr = L.prof[i]; if (!pr || pr.length < 2) return;
        const w = W(ctx, m, t); if (!w) return;
        let j = 0;
        zs.forEach((z, q) => {
          if (z < pr[0][0] || z > pr[pr.length - 1][0]) return;
          while (j < pr.length - 2 && pr[j + 1][0] < z) j++;
          const [z0, t0] = pr[j], [z1, t1] = pr[j + 1];
          const v = z1 === z0 ? t0 : t0 + (t1 - t0) * (z - z0) / (z1 - z0);
          T[k][q][0] += w * v; T[k][q][1] += w;
        });
      });
    }
    const sum3 = (t, key) => { let s = 0; for (let h = 0; h < step; h++) { const o = mp.get(t - h * H); if (o && o[key]) s += o[key]; } return s; };
    return {
      times, zs, step,
      T: T.map((row) => row.map(([s, w]) => (w ? s / w : null))),
      fl: times.map((t) => mp.get(t)?.fl ?? null), sl: times.map((t) => mp.get(t)?.sl ?? null),
      sn: times.map((t) => sum3(t, 'snow')), rn: times.map((t) => sum3(t, 'rain')),
    };
  });
}
