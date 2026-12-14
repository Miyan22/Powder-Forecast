// Open-Meteo からの取得（HANDOFF §1.2, §1.3）。DOM に依存しない（ブラウザと Node の両方で使う）。
// URL の組み立ては旧版と同じ順・同じパラメータにしている（保存した応答をテストで再生できるように）。
import { LEVELS, SYNOPTIC, SNOWLINE_T, point } from './config.js';
import { windAt, freezeAt, meltEnergy, snowLine } from './physics.js';

const FORECAST = 'https://api.open-meteo.com/v1/forecast?';
const ENSEMBLE = 'https://ensemble-api.open-meteo.com/v1/ensemble?';

/** fetch して JSON。失敗は reason つきの Error。配列（複数地点）にそろえて返す */
export async function getJSON(fetchFn, url) {
  const res = await fetchFn(url);
  let j;
  try { j = await res.json(); } catch { throw new Error('HTTP ' + res.status); }
  if (!res.ok || j.error) throw new Error(j.reason || ('HTTP ' + res.status));
  return Array.isArray(j) ? j : [j];
}

export const tnum = (s) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10), +s.slice(11, 13));

const UPPER_VARS = LEVELS.flatMap((l) => [`wind_speed_${l}hPa`, `wind_direction_${l}hPa`, `geopotential_height_${l}hPa`, `temperature_${l}hPa`]).join(',') + ',freezing_level_height';
const UPPER_850 = 'wind_speed_850hPa,wind_direction_850hPa,geopotential_height_850hPa';

function baseParams(cfg, pts, mid, maxDays) {
  return {
    latitude: pts.map((p) => p.lat).join(','), longitude: pts.map((p) => p.lon).join(','), elevation: pts.map((p) => p.el).join(','),
    models: mid, timezone: 'Asia/Tokyo', forecast_days: String(Math.min(maxDays, (+cfg.fdays || 7) + 1)), past_days: String(+cfg.pdays || 0),
  };
}

/** 上空系：全層→失敗したら 850hPa のみ→それも失敗なら null（雪系は残す） */
async function fetchUpper(fetchFn, base) {
  try { return await getJSON(fetchFn, FORECAST + new URLSearchParams({ ...base, wind_speed_unit: 'ms', hourly: UPPER_VARS })); } catch {}
  try { return await getJSON(fetchFn, FORECAST + new URLSearchParams({ ...base, wind_speed_unit: 'ms', hourly: UPPER_850 })); } catch {}
  return null;
}

/**
 * 1モデル・3地点の毎時データ。戻り値は地点ごとの L：
 * {time, snow, prcp, temp, rh, wz, dz, fl, flSrc, tc, t850, d850, s850, wpa}（wz/dz はエリア標高の風、tc は Kuchera 用の最も暖かい気温、
 *  wpa はエリア標高より上の暖気層の融解エネルギー J/kg、sl は推定雪線 m、prof は気圧面の [高さ m, 気温℃] の列。上空のデータが無ければ null）
 */
export async function fetchModel(fetchFn, cfg, r, m) {
  const pts = r.tiers.map((_, i) => point(cfg, r, i));
  let last;
  for (const id of m.ids || [m.id]) {
    let arr;
    try { arr = await getJSON(fetchFn, FORECAST + new URLSearchParams({ ...baseParams(cfg, pts, id, 16), hourly: 'snowfall,precipitation,temperature_2m,relative_humidity_2m' })); }
    catch (e) { last = e; continue; }
    // 上空系：upperIds があればそちらから（ECMWF は ecmwf_ifs が気圧面を返さないため）
    let warr = null, upperUsed = null;
    for (const uid of m.upperIds || [id]) {
      warr = await fetchUpper(fetchFn, baseParams(cfg, pts, uid, 16));
      if (warr) { upperUsed = uid; break; }
    }
    const locs = arr.map((loc, k) => parseLoc(loc, warr && warr[k], id, upperUsed, pts[k].el));
    locs.used = id;
    locs.upperUsed = upperUsed;
    return locs;
  }
  throw last;
}

function parseLoc(loc, wloc, mid, uid, el) {
  const h = loc.hourly, g = (v) => h[v] || h[v + '_' + mid] || [];
  const wh = wloc && wloc.hourly;
  const wg = (v) => {
    if (!wh) return [];
    const a = wh[v] || wh[v + '_' + uid] || [];
    // 時刻がずれていたら雪側の時刻に合わせる
    if (wh.time && h.time && wh.time[0] !== h.time[0]) { const mp = new Map(wh.time.map((t, i) => [t, a[i]])); return h.time.map((t) => mp.get(t) ?? null); }
    return a;
  };
  const L = { time: h.time, snow: g('snowfall'), prcp: g('precipitation'), temp: g('temperature_2m'), rh: g('relative_humidity_2m'),
    wz: [], dz: [], fl: [], flSrc: [], tc: [], t850: [], d850: [], s850: [], wpa: [], sl: [], prof: [] };
  const lv = LEVELS.map((l) => ({ l, s: wg(`wind_speed_${l}hPa`), d: wg(`wind_direction_${l}hPa`), z: wg(`geopotential_height_${l}hPa`), t: wg(`temperature_${l}hPa`) }));
  const fln = wg('freezing_level_height');
  const i850 = LEVELS.indexOf(850);
  (h.time || []).forEach((_, i) => {
    const at = lv.map((o) => ({ s: o.s[i], d: o.d[i], z: o.z[i], t: o.t[i] }));
    const [sp, dr] = windAt(el, at);
    L.wz.push(sp); L.dz.push(dr);
    let mx = L.temp[i];
    for (const o of at) if (o.t != null && o.z != null && o.z >= el) mx = mx == null ? o.t : Math.max(mx, o.t);
    L.tc.push(mx);
    if (fln[i] != null) { L.fl.push(fln[i]); L.flSrc.push(1); } else { L.fl.push(freezeAt(at)); L.flSrc.push(0); }
    L.wpa.push(meltEnergy(el, at));
    L.sl.push(wh ? snowLine(at, SNOWLINE_T) : null);
    // 断面図用：気圧面の [高さ, 気温]（低い順）
    L.prof.push(wh ? at.filter((o) => o.z != null && o.t != null).map((o) => [o.z, o.t]).sort((a, b) => a[0] - b[0]) : null);
    L.t850.push(at[i850].t ?? null); L.d850.push(at[i850].d ?? null); L.s850.push(at[i850].s ?? null);
  });
  return L;
}

/** アンサンブル 1系統・3地点：{time, mem:[{p,t,rh}]} の配列 */
export async function fetchEns(fetchFn, cfg, r, e) {
  const pts = r.tiers.map((_, i) => point(cfg, r, i));
  let last;
  for (const id of e.ids) {
    try {
      const arr = await getJSON(fetchFn, ENSEMBLE + new URLSearchParams({
        latitude: pts.map((p) => p.lat).join(','), longitude: pts.map((p) => p.lon).join(','), elevation: pts.map((p) => p.el).join(','),
        models: id, timezone: 'Asia/Tokyo', forecast_days: String(Math.min(15, (+cfg.fdays || 7) + 1)), past_days: String(+cfg.pdays || 0),
        hourly: 'precipitation,temperature_2m,relative_humidity_2m' }));
      const locs = arr.map(parseEnsLoc);
      if (!locs[0] || !locs[0].mem.length) throw new Error('メンバーなし');
      locs.used = id;
      return locs;
    } catch (err) { last = err; }
  }
  throw last;
}

export function parseEnsLoc(loc) {
  const h = loc.hourly, mem = [];
  for (const k of Object.keys(h)) {
    if (k === 'time') continue;
    const v = ['precipitation', 'temperature_2m', 'relative_humidity_2m'].find((x) => k === x || k.startsWith(x + '_'));
    if (!v) continue;
    const mm = k.match(/_member(\d+)/), ix = mm ? +mm[1] : 0;
    const o = mem[ix] || (mem[ix] = { p: null, t: null, rh: null });
    o[v === 'precipitation' ? 'p' : v === 'temperature_2m' ? 't' : 'rh'] = h[k];
  }
  return { time: h.time, mem: mem.filter((o) => o && o.p && o.t) };
}

/** 気圧配置の指標の元データ（GFS 格子点の海面気圧と 500hPa 高度）。失敗しても他は残す */
export async function fetchSynoptic(fetchFn, cfg) {
  const P = SYNOPTIC.points;
  const arr = await getJSON(fetchFn, FORECAST + new URLSearchParams({
    latitude: P.map((p) => p.lat).join(','), longitude: P.map((p) => p.lon).join(','),
    models: SYNOPTIC.model, timezone: 'Asia/Tokyo', forecast_days: String(Math.min(16, (+cfg.fdays || 7) + 1)),
    past_days: String(Math.max(3, +cfg.pdays || 0)), hourly: 'pressure_msl,geopotential_height_500hPa' }));
  const out = {};
  P.forEach((p, k) => { const h = arr[k].hourly; out[p.key] = { time: h.time, msl: h.pressure_msl || [], z500: h.geopotential_height_500hPa || [] }; });
  return out;
}

/**
 * 1スキー場ぶんを取得。戻り値 {models:{id:{ok,locs}|{ok:false,err}}, ens:{key:...}, synoptic}
 * opts.models：使うモデル表（回帰テストでは MODELS_LEGACY）。opts.synoptic=false で気圧配置を取らない
 */
export async function loadResort(fetchFn, cfg, r, { models, ens, synoptic = true } = {}) {
  const out = { models: {}, ens: {}, synoptic: null, synopticErr: null };
  const det = Promise.all(models.map(async (m) => {
    try { out.models[m.id] = { ok: true, locs: await fetchModel(fetchFn, cfg, r, m) }; } catch (e) { out.models[m.id] = { ok: false, err: e.message }; }
  }));
  const ensP = cfg.ens ? Promise.all(ens.map(async (e) => {
    try { out.ens[e.key] = { ok: true, locs: await fetchEns(fetchFn, cfg, r, e) }; } catch (err) { out.ens[e.key] = { ok: false, err: err.message }; }
  })) : Promise.resolve();
  const syn = synoptic ? fetchSynoptic(fetchFn, cfg).then((s) => { out.synoptic = s; }, (e) => { out.synopticErr = e.message; }) : Promise.resolve();
  await Promise.all([det, ensP, syn]);
  return out;
}
