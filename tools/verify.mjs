// 予報の検証（HANDOFF §5.2 verify、§6.3、§7）。GitHub Actions の verify.yml から毎日。出力は data/verify/。
//
// 正解：観測点の積雪の増加（src/stations.js のうち side のある地点。data/obs/station/ と data/obs/amedas/）。
//       スキー場の発表と手入力（data/obs/daily）は参考として別に並べる。ERA5 と assumed_cm（観測の代わりのモデル値）は使わない。
// 予報：Open-Meteo の Previous Runs API で、観測点の座標と標高について取る。最新（0日前）・1日前・2日前の予報を比べる。
//       Previous Runs API は気圧面の値を返さないので、Kuchera 法と上空の暖気の判定に使う上空の気温は
//       通常の予報 API の過去分（各時刻の最新の予報をつないだもの）から取る。＝前日時点の予報ではない。結果にもそう書く。
// 側：かぐら側（新潟）と川場側（群馬）は山を挟んで降り方が違うので、分けて集計する。係数を1つにまとめない。
// 重みや設定は自動で書き換えない。事例の数を必ず出す。
//
// 出すもの：事例（events/）、毎朝8時区切りの24時間（daily/。降雪の弱い日・無い日も入れる）、側ごとの集計（summary.json）、要約（README.md）。
// 欠測の扱いと、観測側の計算は tools/verify-obs.mjs。正解の観測点が欠測の事例は件数に入れない。
//
//   node tools/verify.mjs [--data data] [--from 2026-12-25] [--to 2026-12-27] [--min 5]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MODELS, LEVELS, DEF, clone } from '../src/config.js';
import { STATIONS, SIDES } from '../src/stations.js';
import { snowOwn, snowFrac, meltFrac, meltEnergy } from '../src/physics.js';
import { tnum } from '../src/fetch.js';
import { H, DAY_MS, DIR16, loadObs, detectEvents, depthAt, hourlyGain, truthStatus, obsDay, dayClass, judgeDay, windTurn } from './verify-obs.mjs';

export { loadObs, detectEvents };
export const PREV = 'https://previous-runs-api.open-meteo.com/v1/forecast?';
export const FORECAST = 'https://api.open-meteo.com/v1/forecast?';
export const LEADS = [0, 1, 2]; // 0＝最新、1＝1日前、2＝2日前の予報
const sfx = (k) => (k ? `_previous_day${k}` : '');
const UPPER_VARS = LEVELS.flatMap((l) => [`geopotential_height_${l}hPa`, `temperature_${l}hPa`]).join(',');
const iso = (t) => new Date(t).toISOString().slice(0, 16); // JST を UTC として数えた値 → "YYYY-MM-DDTHH:MM"（JST）
const r1 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 10) / 10);
const r2 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);

// ---------- 予報 ----------
async function getJSON(fetchFn, url) {
  const res = await fetchFn(url);
  let j; try { j = await res.json(); } catch { throw new Error('HTTP ' + res.status); }
  if (!res.ok || j.error) throw new Error(j.reason || ('HTTP ' + res.status));
  return Array.isArray(j) ? j : [j];
}
const locParams = (sts) => ({ latitude: sts.map((s) => s.lat).join(','), longitude: sts.map((s) => s.lon).join(','), elevation: sts.map((s) => s.el).join(',') });

/**
 * 1モデル・複数観測点の予報。戻り値 {used, upperUsed, err, upperErr, locs:[{time:[t], lead:{0:{p,t,rh},1:..,2:..}, tc:[], wpa:[]}]}
 * 降水・気温・湿度は Previous Runs API（リードごと）、上空は予報 API の過去分（リードによらず同じ）。
 */
export async function fetchModelAt(fetchFn, m, sts, startDate, endDate) {
  const vars = ['precipitation', 'temperature_2m', 'relative_humidity_2m'];
  const hourly = vars.flatMap((v) => LEADS.map((k) => v + sfx(k))).join(',');
  let arr = null, used = null, err = null;
  for (const id of m.ids || [m.id]) {
    try { arr = await getJSON(fetchFn, PREV + new URLSearchParams({ ...locParams(sts), models: id, timezone: 'Asia/Tokyo', start_date: startDate, end_date: endDate, hourly })); used = id; break; }
    catch (e) { err = e.message; }
  }
  if (!arr) return { err, locs: null };
  let up = null, upperUsed = null, upperErr = null;
  for (const id of m.upperIds || [used]) {
    try { up = await getJSON(fetchFn, FORECAST + new URLSearchParams({ ...locParams(sts), models: id, timezone: 'Asia/Tokyo', start_date: startDate, end_date: endDate, hourly: UPPER_VARS })); upperUsed = id; break; }
    catch (e) { upperErr = e.message; }
  }
  const locs = arr.map((loc, k) => {
    const h = loc.hourly || {}, g = (v) => h[v] || h[`${v}_${used}`] || [];
    const time = (h.time || []).map(tnum);
    const lead = {};
    for (const kk of LEADS) lead[kk] = { p: g('precipitation' + sfx(kk)), t: g('temperature_2m' + sfx(kk)), rh: g('relative_humidity_2m' + sfx(kk)) };
    // 上空：観測点の標高より上で一番暖かい気温（Kuchera）と、暖気層の融解エネルギー
    const uh = up && up[k] && up[k].hourly, el = sts[k].el;
    const ui = uh ? new Map((uh.time || []).map((ts, i) => [tnum(ts), i])) : new Map();
    const ug = (v) => (uh ? uh[v] || uh[`${v}_${upperUsed}`] || [] : []);
    const lv = LEVELS.map((l) => ({ z: ug(`geopotential_height_${l}hPa`), t: ug(`temperature_${l}hPa`) }));
    const tc = [], wpa = [], hasUp = [];
    time.forEach((t, i) => {
      const j = ui.get(t);
      if (j == null) { tc.push(null); wpa.push(null); hasUp.push(false); return; }
      const at = lv.map((o) => ({ z: o.z[j], t: o.t[j] })).filter((o) => o.z != null && o.t != null);
      let mx = null; for (const o of at) if (o.z >= el) mx = mx == null ? o.t : Math.max(mx, o.t);
      tc.push(mx); wpa.push(at.length >= 2 ? meltEnergy(el, at) : null); hasUp.push(at.length >= 2);
    });
    return { time, lead, tc, wpa, hasUp };
  });
  return { used, upperUsed, err: null, upperErr: up ? null : upperErr, locs };
}

/**
 * 1時刻の雪（直線・Kuchera）と雪になる水量。tcol は地上気温と上空の一番暖かい気温の大きい方（Kuchera 法）。
 * 上空の気温が無ければ Kuchera は出さず、暖気の判定もしない。
 */
export function hourSnow(cfg, p, t, rh, tcUp, wpa, hasUp) {
  if (p == null || t == null) return null;
  const melt = hasUp ? meltFrac(cfg, wpa) : 0, sf = snowFrac(cfg, t, rh) * (1 - melt);
  const tcol = tcUp == null ? t : Math.max(t, tcUp);
  return { p, sw: p * sf, lin: snowOwn({ ...cfg, slrMode: 'lin' }, p, t, rh, tcol, null, melt), ku: hasUp ? snowOwn({ ...cfg, slrMode: 'kuchera' }, p, t, rh, tcol, null, melt) : null };
}

/** 1モデル・1地点・リード kk の毎時の予報：Map<t, {p, sw, lin, ku}> */
export function hourlyFc(cfg, loc, kk) {
  const L = loc.lead[kk], out = new Map();
  loc.time.forEach((t, i) => { const x = hourSnow(cfg, L.p[i], L.t[i], L.rh[i], loc.tc[i], loc.wpa[i], loc.hasUp[i]); if (x) out.set(t, x); });
  return out;
}
/**
 * 今の重みをかけた平均（時刻ごと。データの無いモデルは除いて配り直す）。重みは本番と同じ形（36h まで w、72h から wl）で、
 * 予報時間は リード×24＋12 時間とみなす。Kuchera は上空の気温があるモデルだけの平均。
 */
export function meanFc(cfg, byModel, kk) {
  const lead = kk * 24 + 12, k = Math.min(1, Math.max(0, (lead - 36) / 36)), acc = new Map();
  for (const [id, mp] of byModel) {
    const a = +cfg.weights[id] || 0, w = a + ((+cfg.wlong[id] || 0) - a) * k;
    if (!w) continue;
    for (const [t, x] of mp) {
      const o = acc.get(t) || { w: 0, p: 0, sw: 0, lin: 0, wk: 0, ku: 0 };
      o.w += w; o.p += w * x.p; o.sw += w * x.sw; o.lin += w * x.lin; if (x.ku != null) { o.wk += w; o.ku += w * x.ku; }
      acc.set(t, o);
    }
  }
  return new Map([...acc].map(([t, o]) => [t, { p: o.p / o.w, sw: o.sw / o.w, lin: o.lin / o.w, ku: o.wk ? o.ku / o.wk : null }]));
}
/** 窓 (from, to] の予報の合計と、積もり始めの時刻（窓の始めからの雪が 1cm に達した時刻）。only を渡すとその時刻だけ足す */
export function sumFc(mp, from, to, only = null) {
  let p = 0, sw = 0, lin = 0, ku = 0, kuOk = true, n = 0, all = 0, cum = 0, onset = null;
  for (let t = from + H; t <= to; t += H) {
    if (only && !only(t)) continue;
    all++;
    const x = mp.get(t);
    if (!x) continue;
    n++; p += x.p; sw += x.sw; lin += x.lin; if (x.ku == null) kuOk = false; else ku += x.ku;
    cum += x.lin; if (onset == null && cum >= 1) onset = t;
  }
  return all && n >= all * 0.9 ? { p, sw, lin, ku: kuOk ? ku : null, onset, hours: n } : null;
}

/**
 * 「水の量」と「雪水比」の分解（降水量を使える観測点だけ。湯沢など）。
 * 窓は積もり始める直前（base の時刻）〜最大。実測の降水がある時刻だけを、実測も予報も足す。
 *   実測の雪 ÷ 予報の雪 ＝（実測の降水 ÷ 予報の降水）×（実測の 雪cm÷降水mm ÷ 予報の 雪cm÷降水mm）
 * 左の項が水の量、右の項が雪水比（雨雪の判別の違いも含む）の過不足。1 より大きいほど予報が足りない。
 * 雨量計は雪を取りこぼすことがあり（水を少なく、雪水比を多く見せる）、積雪は沈む（雪水比を少なく見せる）。
 */
export function splitObs(series, e) {
  let p = 0, n = 0, hours = 0;
  for (let t = e.baseT + H; t <= e.peakT; t += H) { hours++; const o = series.get(t); if (o && o.prcp != null) { p += o.prcp; n++; } }
  // 降る時間のずれを見る広い窓（12時間前〜6時間後）
  const wide = { from: e.baseT - 12 * H, to: e.peakT + 6 * H }; let wp = 0, wn = 0;
  for (let t = wide.from + H; t <= wide.to; t += H) { const o = series.get(t); if (o && o.prcp != null) { wp += o.prcp; wn++; } }
  const g = hourlyGain(series, e.baseT, e.peakT);
  return { wide: wn >= (wide.to - wide.from) / H * 0.9 ? { ...wide, p: wp } : null, p, hours, missing: hours - n, usable: n >= hours * 0.9 && p >= 1 && e.quality.missing_h <= hours * 0.25, // まだ降っている事例も、そこまでの値として出す
     inc: e.increase, gain: g.gain + g.gapGain, only: (t) => series.get(t)?.prcp != null };
}
export function splitRatio(o, w, ww = null) {
  if (!o.usable || !w || w.p < 1) return null;
  const wide = o.wide && ww && ww.p >= 1 ? r2(o.wide.p / ww.p) : null, sf = w.sw / w.p;
  // 予報の半分以上が雨なら、雪水比ではなく雨雪の判別の外れなので、雪水比は出さない
  if (sf < 0.5 || w.lin < 0.5) return { precip_mm: r1(w.p), snow_lin_cm: r1(w.lin), snow_frac: r2(sf), water: r2(o.p / w.p), water_wide: wide, rain_forecast: true };
  const water = o.p / w.p, eff = (cm, mm) => cm * 10 / mm;
  return { precip_mm: r1(w.p), snow_lin_cm: r1(w.lin), snow_kuchera_cm: r1(w.ku), snow_frac: r2(sf), cm10_per_mm_lin: r1(eff(w.lin, w.p)),
    water: r2(water), water_wide: wide, slr_lin: r2(eff(o.inc, o.p) / eff(w.lin, w.p)), slr_kuchera: w.ku > 0.5 ? r2(eff(o.inc, o.p) / eff(w.ku, w.p)) : null,
    slr_lin_gain: r2(eff(o.gain, o.p) / eff(w.lin, w.p)), total_lin: r2(o.inc / w.lin) };
}

/** 窓の地上気温の誤差（予報−観測）：平均と平均絶対誤差 */
export function tempError(loc, kk, series, from, to) {
  const L = loc.lead[kk]; let s = 0, a = 0, n = 0;
  loc.time.forEach((t, i) => { if (t <= from || t > to) return; const o = series.get(t); if (!o || o.temp == null || L.t[i] == null) return; const d = L.t[i] - o.temp; s += d; a += Math.abs(d); n++; });
  return n ? { bias: s / n, mae: a / n, n } : null;
}

// ---------- 参考：スナップショットの ENS・スキー場の発表と手入力 ----------
/** t より前に発表された最新のスナップショット（ファイル名の時刻で絞ってから読む） */
function snapshotsBefore(dataDir, t) {
  const dir = path.join(dataDir, 'forecast', 'snapshots');
  if (!fs.existsSync(dir)) return null;
  const files = fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}_\d{2}\.json$/.test(f)).sort()
    .filter((f) => tnum(`${f.slice(0, 10)}T${f.slice(11, 13)}:00`) < t);
  for (const f of files.reverse()) { const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); if (tnum(j.issued.slice(0, 16)) < t) return { file: f, j }; }
  return null;
}
/** 朝イチ（前日15時〜当日8時）の窓で、観測点の増加とスキー場のエリアの ENS 分位点を並べる */
export function ensCompare(dataDir, side, st, series, day) {
  const from = day - 9 * H, to = day + 8 * H;
  const d0 = depthAt(series, from), d1 = depthAt(series, to);
  if (d0 == null || d1 == null) return null;
  const snap = snapshotsBefore(dataDir, from);
  if (!snap) return null;
  const rows = [];
  for (const s of snap.j.snapshots.filter((x) => st.resorts.includes(x.resort))) {
    const e = s.periods.find((p) => p.window === '朝イチ' && p.model === 'ens' && tnum(p.start.slice(0, 16)) === from);
    const mean = s.periods.find((p) => p.window === '朝イチ' && p.model === 'mean' && tnum(p.start.slice(0, 16)) === from);
    if (!e) continue;
    const obs = d1 - d0;
    rows.push({ resort: s.resort, tier: s.tier_name, tier_el: s.el, mean: mean ? mean.snow_cm : null, p10: e.p10, p50: e.p50, p90: e.p90,
      obs_increase: obs, in_p10_p90: obs >= e.p10 && obs <= e.p90, above_p90: obs > e.p90 });
  }
  return rows.length ? { snapshot: snap.file, issued: snap.j.issued, window: `${iso(from)}〜${iso(to)}`, station_el: st.el, rows,
    note: 'エリア（予報の地点）と観測点は場所も標高も違う。参考として並べるだけで、検証の数字には使わない' } : null;
}
function reportsFor(dataDir, resorts, days) {
  const out = [];
  for (const d of days) {
    const f = path.join(dataDir, 'obs', 'daily', `${new Date(d).toISOString().slice(0, 10)}.json`);
    if (!fs.existsSync(f)) continue;
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    for (const o of j.obs || []) {
      if (!resorts.includes(o.resort) || o.source_type === 'model' || o.assumed_cm != null) continue; // 観測の代わりのモデル値は使わない
      if (o.new_snow_cm == null && o.depth_cm == null && o.depth_lo_cm == null) continue;
      out.push({ date: j.date, resort: o.resort, area: o.area, elev_m: o.elev_m ?? null, new_snow_cm: o.new_snow_cm, depth_cm: o.depth_cm, source_type: o.source_type, note: (o.note || '').slice(0, 120) });
    }
  }
  return out;
}

// ---------- 本体 ----------
const MEAN = { id: 'mean', name: '重み付き平均' };
const dayStr = (t) => new Date(t).toISOString().slice(0, 10);
const qualityOut = (q) => ({ onset_gap_h: q.onset_gap_h, missing_h: q.missing_h, ended: q.ended, usable: q.usable });

/**
 * 1つの側の検証。戻り値 {events, daily, fetched}。
 *   events：事例（観測点ごとの増加と、モデル・リードごとの比較）。daily：毎朝8時区切りの24時間（全観測点）。
 *   fetched：予報を取れたモデルの数（少なければ書き出さず、次回に回す）
 * fetchFn：Open-Meteo への fetch。cfg：計算の設定（初期値）。from・to・now は JST を UTC として数えた ms。
 */
export async function verifySide({ fetchFn, dataDir, side, from, to, now = to, min = 5, cfg = clone(DEF), log = () => {} }) {
  const sts = STATIONS.filter((s) => s.side === side && s.resorts.length);
  const series = new Map(STATIONS.map((s) => [s.id, sts.includes(s) || s.windShift ? loadObs(dataDir, s) : new Map()]));
  // 観測点ごとの事例を、時間が重なるものでまとめて「降雪の事例」にする。まとめてから from・to で絞る（期間の境目で同じ雪を二重に数えないため）
  const found = [];
  for (const s of sts) for (const e of detectEvents(series.get(s.id), { min })) found.push({ st: s, ...e });
  found.sort((a, b) => a.onsetT - b.onsetT);
  const all = [];
  for (const e of found) {
    const g = all.find((x) => e.onsetT <= x.end + 6 * H && e.peakT >= x.start - 6 * H);
    if (g) { g.items.push(e); g.start = Math.min(g.start, e.onsetT); g.end = Math.max(g.end, e.peakT); } else all.push({ start: e.onsetT, end: e.peakT, items: [e] });
  }
  const groups = all.filter((g) => g.start >= from && g.start <= to);
  const days = [];
  for (let d = Math.floor(from / DAY_MS) * DAY_MS; d + 8 * H <= Math.min(to, now); d += DAY_MS) if (sts.some((s) => depthAt(series.get(s.id), d + 8 * H) != null || depthAt(series.get(s.id), d - 16 * H) != null)) days.push(d);
  if (!groups.length && !days.length) return { events: [], daily: [], fetched: null };

  // 予報は期間全体を1回で取る（モデルごとに、全観測点をまとめて）
  const t0 = Math.min(...groups.map((g) => g.start - 36 * H), ...days.map((d) => d - 16 * H)), t1 = Math.max(...groups.map((g) => g.end + 24 * H), ...days.map((d) => d + 8 * H));
  const fc = {};
  for (const m of MODELS) { fc[m.id] = await fetchModelAt(fetchFn, m, sts, dayStr(t0), dayStr(t1)); log(`${SIDES[side]} ${m.name}：${fc[m.id].err ? '失敗 ' + fc[m.id].err : 'ok'}`); }
  const ok = MODELS.filter((m) => fc[m.id].locs);
  // 毎時の予報：hr[地点の番号][リード] = Map<モデル id | 'mean', Map<t, {p,sw,lin,ku}>>
  const hr = sts.map((_, k) => Object.fromEntries(LEADS.map((kk) => { const mp = new Map(ok.map((m) => [m.id, hourlyFc(cfg, fc[m.id].locs[k], kk)])); mp.set('mean', meanFc(cfg, mp, kk)); return [kk, mp]; })));

  const events = groups.map((g) => {
    g.items.sort((a, b) => sts.indexOf(a.st) - sts.indexOf(b.st));
    const stations = g.items.map((e) => {
      const k = sts.indexOf(e.st), ser = series.get(e.st.id), q = e.quality;
      // 比べる窓：観測の積もり始めの12時間前〜最大の時刻（予報の降り始めが早くても拾えるように）
      const wFrom = e.onsetT - 12 * H, wTo = e.peakT;
      // 朝9時まで（積もり始めの日の9時が、積もり始めと最大の間にあるとき）：朝の判断に近い窓
      const t9 = Math.floor(e.onsetT / DAY_MS) * DAY_MS + 9 * H, s9 = depthAt(ser, t9), has9 = s9 != null && t9 > e.onsetT && t9 < e.peakT;
      const so = e.st.prcpUsable ? splitObs(ser, e) : null;
      const leadOf = (id, kk, loc) => {
        const mp = hr[k][kk].get(id), w = sumFc(mp, wFrom, wTo);
        if (!w) return null;
        const te = loc ? tempError(loc, kk, ser, wFrom, wTo) : null;
        const x = { precip_mm: r1(w.p), snow_water_mm: r1(w.sw), snow_lin_cm: r1(w.lin), snow_kuchera_cm: r1(w.ku),
          obs_over_lin: w.lin > 0.5 ? r2(e.increase / w.lin) : null, obs_over_kuchera: w.ku > 0.5 ? r2(e.increase / w.ku) : null,
          slr_needed: w.sw > 0.5 ? r1(e.increase * 10 / w.sw) : null,
          onset_fc: w.onset == null ? null : iso(w.onset), onset_shift_h: w.onset == null || q.onset_gap_h > 0 ? null : (w.onset - e.onsetT) / H, // 積もり始めの直前が欠測なら、ずれは出さない
          temp_bias: r1(te && te.bias), temp_mae: r1(te && te.mae), temp_n: te ? te.n : 0 };
        const w9 = has9 ? sumFc(mp, wFrom, t9) : null;
        if (w9) Object.assign(x, { to9_lin_cm: r1(w9.lin), to9_kuchera_cm: r1(w9.ku), to9_obs_over_lin: w9.lin > 0.5 ? r2((s9 - e.base) / w9.lin) : null, to9_obs_over_kuchera: w9.ku > 0.5 ? r2((s9 - e.base) / w9.ku) : null });
        if (so) x.split = splitRatio(so, sumFc(mp, e.baseT, e.peakT, so.only), so.wide && sumFc(mp, so.wide.from, so.wide.to, so.only));
        return x;
      };
      const models = [MEAN, ...MODELS].map((m) => {
        const F = m === MEAN ? null : fc[m.id];
        if (F && !F.locs) return { id: m.id, name: m.name, err: F.err };
        const leads = Object.fromEntries(LEADS.map((kk) => [kk, leadOf(m.id, kk, F && F.locs[k])]));
        return F ? { id: m.id, name: m.name, used: F.used, upper: F.upperUsed, upper_err: F.upperErr, leads } : { id: m.id, name: m.name, leads };
      });
      const gn = hourlyGain(ser, e.baseT, e.peakT);
      return { id: e.st.id, name: e.st.name, el: e.st.el, role: e.st.role, source: e.st.source,
        obs: { base_time: iso(e.baseT), base_cm: e.base, onset: iso(e.onsetT), peak_time: iso(e.peakT), peak_cm: e.peak, increase_cm: e.increase, hourly_gain_cm: gn.gain, gap_gain_cm: gn.gapGain, depth_9am_cm: s9, increase_to_9am_cm: has9 ? s9 - e.base : null },
        quality: qualityOut(q),
        water: so ? { window: `${iso(e.baseT)}〜${iso(e.peakT)}`, usable: so.usable, ongoing: !q.ended, precip_mm: r1(so.p), missing_h: so.missing, cm10_per_mm: so.usable ? r1(so.inc * 10 / so.p) : null, cm10_per_mm_gain: so.usable ? r1(so.gain * 10 / so.p) : null } : null,
        window: `${iso(wFrom)}〜${iso(wTo)}`, models,
        ens_reference: ensCompare(dataDir, side, e.st, ser, Math.floor((e.onsetT + 16 * H) / DAY_MS) * DAY_MS) };
    });
    const resorts = [...new Set(sts.flatMap((s) => s.resorts))];
    // 正解の観測点が1つでも使えるときだけ件数に入れる。使えない理由を残す
    const truth = sts.filter((s) => s.role === 'verify').map((s) => ({ id: s.id, name: s.name, status: truthStatus(series.get(s.id), g.items.find((x) => x.st === s), g.start - 6 * H, g.end) }));
    const wind = STATIONS.filter((s) => s.windShift).map((s) => { const w = windTurn(series.get(s.id), g.start - 24 * H, g.start + 12 * H, g.start);
      return { id: s.id, name: s.name, turn: w ? { time: iso(w.t), dir: DIR16[w.dir], ms: w.ws, temp: w.temp, before: DIR16[w.prevDir], missing_before_h: w.prevMissing } : null }; });
    return { id: `${dayStr(g.start)}_${side}`, side, side_name: SIDES[side], start: iso(g.start), end: iso(g.end), counted: truth.some((t) => t.status === 'ok'), truth, wind, stations,
      reports: reportsFor(dataDir, resorts, [Math.floor(g.start / DAY_MS) * DAY_MS, Math.floor(g.end / DAY_MS) * DAY_MS].filter((v, i, a) => a.indexOf(v) === i)),
      notes: [
        '正解は観測点の積雪の増加（積雪は沈むので、実際に降った量より少なく出る）。スキー場の発表・手入力（reports）は参考',
        '予報は観測点の座標と標高で取った値（Previous Runs API）。リード 0＝最新、1＝1日前、2＝2日前の予報。mean は今の重みをかけた平均',
        '上空の気温（Kuchera・暖気の判定）は予報 API の過去分で、前日時点の予報ではない',
        '積もり始め＝前の6時間の最小より 2cm 以上積雪が増えた最初の時刻。比べる窓はその12時間前から最大の時刻まで。積もり始めのずれは、予報の雪がその窓で 1cm に達した時刻との差（負＝予報が早い）',
        'split：water＝実測の降水÷予報の降水、slr_*＝雪cm÷降水mm の実測÷予報（1 より大きいほど予報が足りない。積は total_lin）。雨量計の取りこぼしは water を小さく、積雪の沈みは slr を小さく見せる',
        'counted=false：正解の観測点が欠測・記録が途中・増加 5cm 未満（truth）。件数と集計に入れない',
        '重みや設定はこの結果で自動に書き換えない',
      ] };
  });

  const began = new Map(sts.map((s) => [s.id, Math.min(...series.get(s.id).keys())])); // 記録が始まる前の日は「欠測」と数えず、並べない
  const daily = days.map((d) => ({ date: dayStr(d), window: `${iso(d - 16 * H)}〜${iso(d + 8 * H)}`, stations: sts.map((s, k) => [s, k]).filter(([s]) => began.get(s.id) <= d - 16 * H).map(([s, k]) => {
    const o = obsDay(series.get(s.id), d), f = {};
    for (const m of [MEAN, ...ok]) {
      f[m.id] = LEADS.map((kk) => { const w = sumFc(hr[k][kk].get(m.id), o.from, o.to); return w ? { lin: r1(w.lin), ku: r1(w.ku), p: r1(w.p), judge: judgeDay(o, w.lin), judge_ku: judgeDay(o, w.ku) } : null; });
    }
    return { id: s.id, name: s.name, el: s.el, side, role: s.role, usable: o.usable, missing_h: o.missing,
      obs: { depth_from: o.d0, depth_to: o.d1, net_cm: o.net, hourly_gain_cm: o.gain, gap_gain_cm: o.gapGain, temp: r1(o.temp), precip_mm: s.prcpUsable ? r1(o.prcp) : null, class: o.usable ? dayClass(o) : null }, fc: f };
  }) }));
  return { events, daily, fetched: ok.length };
}

const med = (a) => { const b = a.filter((v) => v != null).sort((x, y) => x - y); if (!b.length) return null; const m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; };
const SHOWN = [MEAN, ...MODELS];

/** 側ごとの集計（事例の数と、モデル・リードごとの 実測÷予報 の中央値など）。正解（role=verify）で、欠測のない観測点だけ */
export function summarize(allEvents) {
  const out = {};
  for (const side of Object.keys(SIDES)) {
    const evs = allEvents.filter((e) => e.side === side), cnt = evs.filter((e) => e.counted);
    const items = cnt.flatMap((e) => e.stations.filter((s) => s.role === 'verify' && s.quality.usable));
    const models = SHOWN.map((m) => {
      const leads = {};
      for (const kk of LEADS) {
        const xs = items.map((s) => s.models.find((x) => x.id === m.id)?.leads?.[kk]).filter(Boolean);
        leads[kk] = { n: xs.length, obs_over_lin_median: r2(med(xs.map((x) => x.obs_over_lin))), obs_over_kuchera_median: r2(med(xs.map((x) => x.obs_over_kuchera))),
          slr_needed_median: r1(med(xs.map((x) => x.slr_needed))), onset_shift_h_median: med(xs.map((x) => x.onset_shift_h)), temp_bias_median: r1(med(xs.map((x) => x.temp_bias))) };
      }
      return { id: m.id, name: m.name, leads };
    });
    const not = evs.filter((e) => !e.counted), why = (e) => (e.truth.some((t) => t.status === 'incomplete') ? 'incomplete' : e.truth.some((t) => t.status === 'missing') ? 'missing' : 'small');
    out[side] = { side_name: SIDES[side], events: cnt.length, station_events: items.length,
      not_counted: { missing: not.filter((e) => why(e) === 'missing').length, incomplete: not.filter((e) => why(e) === 'incomplete').length, small: not.filter((e) => why(e) === 'small').length }, models };
  }
  return out;
}

/** 24時間の集計：観測点・モデルごとの日数と、多すぎ／少なすぎの日数（リードごと、直線と Kuchera） */
export function summarizeDaily(days) {
  const out = [];
  for (const s of STATIONS.filter((x) => x.side && x.resorts.length)) {
    const all = days.flatMap((d) => d.stations.filter((x) => x.id === s.id)), rows = all.filter((x) => x.usable);
    if (!all.length) continue;
    const cls = (c) => rows.filter((x) => x.obs.class === c).length;
    const models = SHOWN.map((m) => ({ id: m.id, name: m.name, leads: Object.fromEntries(LEADS.map((kk) => {
      const xs = rows.map((x) => ({ x, f: x.fc[m.id]?.[kk] })).filter((o) => o.f && o.f.lin != null), n = (k, j) => xs.filter((o) => o.f[k] === j).length;
      const sum = (fn) => r1(xs.reduce((a, o) => a + fn(o), 0));
      return [kk, { n: xs.length, over: n('judge', 'over'), under: n('judge', 'under'), over_ku: n('judge_ku', 'over'), under_ku: n('judge_ku', 'under'), n_ku: xs.filter((o) => o.f.ku != null).length,
        over_on_weak: xs.filter((o) => o.f.judge === 'over' && o.x.obs.class !== 'strong').length, fc_lin_cm: sum((o) => o.f.lin), obs_net_cm: sum((o) => Math.max(0, o.x.obs.net_cm)), obs_gain_cm: sum((o) => (o.x.obs.hourly_gain_cm || 0) + o.x.obs.gap_gain_cm) }];
    })) }));
    out.push({ id: s.id, name: s.name, el: s.el, side: s.side, role: s.role, days: rows.length, days_missing: all.length - rows.length, none: cls('none'), weak: cls('weak'), strong: cls('strong'), models });
  }
  return out;
}

// ---------- 読みやすい要約（Markdown） ----------
const v = (x) => x ?? '—', hm = (s) => s.slice(5).replace('T', ' ').replace(':00', '時');
const TRUTH = { ok: '使える', incomplete: '記録が途中か欠測が多い', missing: '欠測', small: '増加 5cm 未満' };
const JUDGE = { over: '多い', under: '少ない', ok: '' };

function eventMarkdown(e, L) {
  L.push(`## 事例 ${e.id}（${e.side_name}、${hm(e.start)}〜${hm(e.end)}）${e.counted ? '' : '※件数に入れない'}`, '');
  if (!e.counted) L.push(`正解の観測点：${e.truth.map((t) => `${t.name}＝${TRUTH[t.status]}`).join('、')}`, '');
  const turns = e.wind.map((w) => (w.turn ? `${w.name} ${hm(w.turn.time)}（${w.turn.before}→${w.turn.dir} ${w.turn.ms}m/s${w.turn.missing_before_h ? `、直前 ${w.turn.missing_before_h} 時間は欠測` : ''}）` : `${w.name} はっきりした変化なし`));
  L.push('| 風が北西〜北に変わった時刻 | 積もり始め |', '|---|---|', `| ${turns.join('<br>')} | ${[...e.stations].sort((a, b) => a.obs.onset.localeCompare(b.obs.onset)).map((s) => `${s.name} ${hm(s.obs.onset)}${s.quality.onset_gap_h ? `（直前 ${s.quality.onset_gap_h} 時間は欠測）` : ''}`).join('<br>')} |`, '');
  for (const s of e.stations) {
    const o = s.obs, q = s.quality;
    L.push(`### ${s.name}（${s.el}m、${s.role === 'verify' ? '正解' : '参考'}）：${o.base_cm}→${o.peak_cm}cm（+${o.increase_cm}、1時間ごとの増加の合計 ${o.hourly_gain_cm}${o.gap_gain_cm ? `＋欠測をまたぐ分 ${o.gap_gain_cm}` : ''}、最大 ${hm(o.peak_time)}、9時 ${v(o.depth_9am_cm)}cm${o.increase_to_9am_cm != null ? `＝+${o.increase_to_9am_cm}` : ''}）`, '');
    if (!q.usable) L.push(`**集計に入れない**：${[!q.ended && '最大のあとの記録が足りない（まだ降っているか、欠測）', q.missing_h && `途中の欠測 ${q.missing_h} 時間`].filter(Boolean).join('、')}`, '');
    L.push(`窓 ${s.window}。0／1／2日前の予報の雪（直線/Kuchera cm）。「9時まで」は同じ窓の始まりから積もり始めの日の9時まで`, '');
    L.push('| モデル | 0日前 | 1日前 | 2日前 | 実測÷直線(1日前) | 9時まで(1日前) | 必要な雪水比(1日前) | 始まりのずれ h(1日前) | 気温の誤差(1日前) |', '|---|---|---|---|---|---|---|---|---|');
    for (const m of s.models) {
      if (m.err) { L.push(`| ${m.name} | 取得失敗：${m.err.slice(0, 40)} |||||||| `); continue; }
      const f = (kk) => (m.leads[kk] ? `${v(m.leads[kk].snow_lin_cm)}/${v(m.leads[kk].snow_kuchera_cm)}` : '—'), x = m.leads[1] || {};
      L.push(`| ${m.name} | ${f(0)} | ${f(1)} | ${f(2)} | ${v(x.obs_over_lin)} | ${x.to9_lin_cm != null ? `${x.to9_lin_cm}/${v(x.to9_kuchera_cm)}` : '—'} | ${v(x.slr_needed)} | ${v(x.onset_shift_h)} | ${v(x.temp_bias)} |`);
    }
    if (s.water && s.water.usable) {
      L.push('', `**水の量と雪水比${s.water.ongoing ? '（途中の値）' : ''}**（${s.water.window}）：実測は降水 ${s.water.precip_mm}mm で +${o.increase_cm}cm ＝ 1mm あたり ${r2(s.water.cm10_per_mm / 10)}cm（雪水比 ${s.water.cm10_per_mm}）。1 より大きいほど予報が足りない。1日前の予報`, '');
      L.push('| モデル | 予報の降水 mm | 水の量（実測÷予報） | 同（12時間前〜6時間後） | 雪水比（実測÷直線） | 雪水比（実測÷Kuchera） | 予報の雪の割合 |', '|---|---|---|---|---|---|---|');
      for (const m of s.models) { const x = m.leads?.[1]?.split; if (x) L.push(`| ${m.name} | ${x.precip_mm} | ${x.water} | ${v(x.water_wide)} | ${x.rain_forecast ? '雨の予報' : x.slr_lin} | ${v(x.slr_kuchera)} | ${x.snow_frac} |`); }
    }
    if (s.ens_reference) {
      const er = s.ens_reference;
      L.push('', `参考：${er.issued} のスナップショット、朝イチ（${er.window}）。観測点の増加 ${er.rows[0].obs_increase}cm（${s.el}m）とエリアの ENS（場所も標高も違う）：` +
        er.rows.map((r) => `${r.tier}（${r.tier_el}m）p10/50/90＝${r.p10}/${r.p50}/${r.p90}${r.above_p90 ? '→p90 超え' : r.in_p10_p90 ? '→範囲内' : '→p10 未満'}`).join('、'));
    }
    L.push('');
  }
  if (e.reports.length) { L.push('参考：スキー場の発表と手入力（正解には使わない）', ''); for (const r of e.reports) L.push(`- ${r.date} ${r.resort} ${r.area}${r.elev_m ? `（${r.elev_m}m）` : ''}：新雪 ${v(r.new_snow_cm)}cm・積雪 ${v(r.depth_cm)}cm（${r.source_type}）`); L.push(''); }
}

function dailyMarkdown(days, sd, L, { show = 14 } = {}) {
  L.push('## 毎朝8時区切りの24時間（降らなかった日も入れる）', '');
  L.push('実測は「積雪の差／1時間ごとの増加の合計」。差は沈む分だけ少なめ、合計は ±1cm の揺れの分だけ多めに出るので、実際の降雪はおおよそその間。予報は1日前の直線の雪 cm。',
    '「多い」＝合計より 2cm か3割の大きい方を超えて多い、「少ない」＝差より同じだけ少ない（境は仮）。欠測が3時間を超える日と、両端の値が無い日は数えない。', '');
  L.push('### 観測点ごとの日数（1日前の予報）', '', '| 観測点 | 数えた日 | 欠測の日 | 降雪 なし/弱/強 | モデル | 多すぎた日 | 少なすぎた日 | 予報の合計 cm | 実測の合計 cm（差／増加） |', '|---|---|---|---|---|---|---|---|---|');
  for (const s of sd) for (const id of ['mean', 'jma_msm', 'ecmwf_ifs025']) {
    const m = s.models.find((x) => x.id === id), x = m && m.leads[1];
    if (!x || (!x.n && id !== 'mean')) continue;
    L.push(id === 'mean' ? `| ${s.name}（${s.role === 'verify' ? '正解' : '参考'}） | ${s.days} | ${s.days_missing} | ${s.none}/${s.weak}/${s.strong} | ${m.name} | ${x.over} | ${x.under} | ${x.fc_lin_cm} | ${x.obs_net_cm}／${x.obs_gain_cm} |` : `| | | | | ${m.name} | ${x.over} | ${x.under} | ${x.fc_lin_cm} | |`);
  }
  L.push('', '全モデルと Kuchera は `summary.json` の `daily`、日ごとの全部の値は `daily/`。', '', `### 直近 ${show} 日`, '', '| 日 | 観測点 | 実測 差／増加 cm | 欠測 h | 気温 | 重み付き平均 直線/Ku | MSM | ECMWF | 判定（重み付き平均） |', '|---|---|---|---|---|---|---|---|---|');
  for (const d of [...days].sort((a, b) => b.date.localeCompare(a.date)).slice(0, show)) {
    const quiet = d.stations.length && d.stations.every((s) => s.usable && s.obs.class === 'none' && !((s.fc.mean?.[1]?.lin ?? 9) >= 2));
    if (quiet) { L.push(`| ${d.date.slice(5)} | 全 ${d.stations.length} 地点 | 降雪なし |  |  | どこも 2cm 未満 |  |  |  |`); continue; }
    for (const s of d.stations) {
    const o = s.obs, f = (id) => s.fc[id]?.[1], m = f('mean');
    L.push(`| ${d.date.slice(5)} | ${s.name} | ${s.usable ? `${o.net_cm}／${o.hourly_gain_cm + o.gap_gain_cm}` : '数えない'} | ${s.missing_h || ''} | ${v(o.temp)} | ${m ? `${m.lin}/${v(m.ku)}` : '—'} | ${v(f('jma_msm')?.lin)} | ${v(f('ecmwf_ifs025')?.lin)} | ${m && m.judge ? JUDGE[m.judge] : '—'} |`);
    }
  }
  L.push('');
}

export function toMarkdown(allEvents, summary, days = [], sd = []) {
  const L = [];
  L.push('# 予報の検証（自動。重みや設定は書き換えない）', '');
  L.push('正解は観測点の積雪の増加（沈む分、実際の降雪より少なく出る）。予報は観測点の座標と標高で取った値。Kuchera と暖気の判定に使う上空の気温は予報 API の過去分で、前日時点の予報ではない。「重み付き平均」は今の重みを観測点の予報にかけたもの。', '');
  for (const s of Object.values(summary)) {
    const nc = s.not_counted, out = [[nc.missing, '正解の観測点が欠測（記録の始まる前を含む）'], [nc.incomplete, '記録が途中'], [nc.small, '正解の観測点では増加 5cm 未満']].filter(([n]) => n).map(([n, w]) => `${w} ${n} 件`);
    L.push(`## ${s.side_name}：事例 ${s.events} 件（正解の観測点×事例 ${s.station_events}${out.length ? `。数えない事例：${out.join('、')}` : ''}）`, '');
    if (!s.station_events) { L.push('まだ事例がない。', ''); continue; }
    L.push('実測÷予報の中央値（直線／Kuchera）・必要だった雪水比・積もり始めのずれ（時間、負＝予報が早い）・気温の誤差（℃、予報−観測）。リード 1＝1日前の予報。', '');
    L.push('| モデル | n | 実測÷直線 | 実測÷Kuchera | 必要な雪水比 | 始まりのずれ h | 気温の誤差 |', '|---|---|---|---|---|---|---|');
    for (const m of s.models) { const x = m.leads[1]; L.push(`| ${m.name} | ${x.n} | ${v(x.obs_over_lin_median)} | ${v(x.obs_over_kuchera_median)} | ${v(x.slr_needed_median)} | ${v(x.onset_shift_h_median)} | ${v(x.temp_bias_median)} |`); }
    L.push('');
  }
  if (days.length) dailyMarkdown(days, sd, L);
  for (const e of [...allEvents].sort((a, b) => b.start.localeCompare(a.start))) eventMarkdown(e, L);
  return L.join('\n') + '\n';
}

// ---------- 書き出し ----------
const readAll = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))) : []);
/**
 * 出力：data/verify/events/<id>.json、daily/<日>.json、summary.json、README.md（要約）。
 * ranges：今回調べ直した [{side, from, to}]。その期間に始まる古い事例で今回見つからなかったものは消す（積もり始めが変わって id が変わったもの）。
 */
export function writeVerify(dataDir, { events, daily }, { ranges = [] } = {}) {
  const dir = path.join(dataDir, 'verify'), edir = path.join(dir, 'events'), ddir = path.join(dir, 'daily');
  fs.mkdirSync(edir, { recursive: true }); fs.mkdirSync(ddir, { recursive: true });
  for (const e of readAll(edir)) if (!events.some((x) => x.id === e.id) && ranges.some((r) => r.side === e.side && tnum(e.start) >= r.from && tnum(e.start) <= r.to)) fs.unlinkSync(path.join(edir, `${e.id}.json`));
  for (const e of events) fs.writeFileSync(path.join(edir, `${e.id}.json`), JSON.stringify(e, null, 1) + '\n');
  // 1日1ファイル・1観測点1行。もう一方の側の行は残す
  for (const d of daily) {
    const f = path.join(ddir, `${d.date}.json`), old = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')).stations : [];
    const byId = new Map([...old, ...d.stations].map((s) => [s.id, s])), sts = STATIONS.filter((s) => byId.has(s.id)).map((s) => byId.get(s.id));
    fs.writeFileSync(f, `{"date":"${d.date}","window":"${d.window}","leads":["0日前","1日前","2日前"],"stations":[\n${sts.map((s) => JSON.stringify(s)).join(',\n')}\n]}\n`);
  }
  const all = readAll(edir).filter((e) => e.truth), days = readAll(ddir), summary = summarize(all), sd = summarizeDaily(days);
  fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify({ updated: new Date(Date.now() + 9 * H).toISOString().slice(0, 16) + '+09:00', events: all.map((e) => e.id), sides: summary, daily: sd }, null, 1) + '\n');
  fs.writeFileSync(path.join(dir, 'README.md'), toMarkdown(all, summary, days, sd));
  return { events: all.length, days: days.length, summary, daily: sd };
}

async function main() {
  const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, all) => (x.startsWith('--') ? [...a, [x.slice(2), all[i + 1]]] : a), []));
  const dataDir = path.resolve(args.data || 'data');
  const nowJ = Date.now() + 9 * H;
  // 既定：過去7日に始まった事例と24時間。まだ降っている事例も書くが、記録がそろうまで件数には入れない
  const from = args.from ? tnum(args.from + 'T00:00') : Math.floor(nowJ / DAY_MS) * DAY_MS - 7 * DAY_MS;
  const to = args.to ? Math.min(nowJ, tnum(args.to + 'T00:00') + DAY_MS) : nowJ;
  const out = { events: [], daily: [] }, ranges = []; let failed = 0;
  for (const side of Object.keys(SIDES)) {
    const r = await verifySide({ fetchFn: (u) => fetch(u), dataDir, side, from, to, now: nowJ, min: +(args.min || 5), log: console.log });
    for (const e of r.events) console.log(`事例 ${e.id}${e.counted ? '' : '（件数に入れない）'}：${e.stations.map((s) => `${s.name} +${s.obs.increase_cm}cm`).join('、')}`);
    // 半分も取れなかったら、前の結果を上書きせず次回に回す
    if (r.fetched != null && r.fetched < MODELS.length / 2) { console.log(`${SIDES[side]}：予報を ${r.fetched} モデルしか取れなかったので書かない（次回に回す）`); failed++; continue; }
    out.events.push(...r.events); out.daily.push(...r.daily); ranges.push({ side, from, to });
  }
  if (failed === Object.keys(SIDES).length) { process.exitCode = 1; return; }
  const r = writeVerify(dataDir, out, { ranges });
  console.log(`data/verify：事例 ${r.events} 件・24時間 ${r.days} 日`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((e) => { console.error(e); process.exitCode = 1; });
}
