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
//   node tools/verify.mjs [--data data] [--from 2026-12-25] [--to 2026-12-27] [--min 5]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MODELS, LEVELS, DEF, clone } from '../src/config.js';
import { STATIONS, SIDES, stationDir } from '../src/stations.js';
import { snowOwn, snowFrac, meltFrac, meltEnergy } from '../src/physics.js';
import { tnum } from '../src/fetch.js';

const H = 36e5;
export const PREV = 'https://previous-runs-api.open-meteo.com/v1/forecast?';
export const FORECAST = 'https://api.open-meteo.com/v1/forecast?';
export const LEADS = [0, 1, 2]; // 0＝最新、1＝1日前、2＝2日前の予報
const sfx = (k) => (k ? `_previous_day${k}` : '');
const UPPER_VARS = LEVELS.flatMap((l) => [`geopotential_height_${l}hPa`, `temperature_${l}hPa`]).join(',');
const iso = (t) => new Date(t).toISOString().slice(0, 16); // JST を UTC として数えた値 → "YYYY-MM-DDTHH:MM"（JST）
const r1 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 10) / 10);
const r2 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);

// ---------- 観測 ----------
/** CSV → [{...}]（ヘッダ行つき、引用符は source 列だけなので単純に分ける） */
function readCSV(f) {
  if (!fs.existsSync(f)) return [];
  const [head, ...lines] = fs.readFileSync(f, 'utf8').replace(/^\ufeff/, '').trim().split('\n');
  const cols = head.split(',');
  return lines.filter(Boolean).map((l) => { const v = l.split(','); return Object.fromEntries(cols.map((c, i) => [c, v[i] ?? ''])); });
}
const num = (v) => (v === '' || v == null ? null : Number.isFinite(+v) ? +v : null);

/** 観測点の毎時の積雪・気温：Map<t, {depth, temp}>（t は JST を UTC として数えた ms） */
export function loadObs(dataDir, st) {
  const dir = path.join(dataDir, 'obs', stationDir(st));
  const out = new Map();
  if (!fs.existsSync(dir)) return out;
  for (const f of fs.readdirSync(dir).filter((x) => /^\d{4}-\d{2}\.csv$/.test(x)).sort()) {
    for (const r of readCSV(path.join(dir, f))) {
      const t = tnum(r.time);
      const depth = st.source === 'amedas' ? num(r.snow) : num(r.depth_cm);
      const temp = st.source === 'amedas' ? num(r.temp) : num(r.temp_c);
      out.set(t, { depth, temp });
    }
  }
  return out;
}

/**
 * 積雪が増えた事例を探す。series：Map<t,{depth}>。
 * 積もり始め（onset）＝前の6時間の最小値（base）より 2cm 以上多くなった最初の時刻（±1cm の揺れを拾わないため）。
 * 終わり＝最大値（peak）。最大値を更新しないまま 6 時間たったら終わり。増加（peak−base）が min 以上のものだけ。
 * 次の候補は、前の候補の最大より後の6時間を基準にする（増加が min 未満で事例にならなかった候補も含む）。
 * 積雪は沈むので、増加は実際に降った量より少なく出る。
 */
export function detectEvents(series, { from = -Infinity, to = Infinity, min = 5, rise = 2 } = {}) {
  const pts = [...series].filter(([t, o]) => t >= from - 6 * H && t <= to && o.depth != null).sort((a, b) => a[0] - b[0]);
  const out = [];
  let i = 0, lastPeakT = -Infinity;
  while (i < pts.length) {
    const [t] = pts[i];
    // 前の候補の最大より後だけを基準の6時間に使う（最大のあとの横ばいや、前の小さな増加を拾い直さない）
    if (t < from || t - 6 * H < lastPeakT) { i++; continue; }
    const prev = pts.filter(([u]) => u >= t - 6 * H && u < t);
    if (!prev.length) { i++; continue; }
    const base = Math.min(...prev.map(([, o]) => o.depth));
    if (pts[i][1].depth - base < rise) { i++; continue; }
    const baseT = Math.max(...prev.filter(([, o]) => o.depth === base).map(([u]) => u));
    let peak = pts[i][1].depth, peakT = t, pk = i, j = i + 1;
    while (j < pts.length && pts[j][0] - peakT <= 6 * H) { if (pts[j][1].depth > peak) { peak = pts[j][1].depth; peakT = pts[j][0]; pk = j; } j++; }
    if (peak - base >= min) out.push({ baseT, base, onsetT: t, peakT, peak, increase: peak - base });
    lastPeakT = peakT;
    i = pk + 1; // 最大の次から探し直す
  }
  return out;
}

/** 時刻 t の積雪（その時刻の値。無ければ前後1時間まで） */
const depthAt = (series, t) => { for (const d of [0, -H, H]) { const o = series.get(t + d); if (o && o.depth != null) return o.depth; } return null; };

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

/** 窓 (from, to] の予報の合計と、積もり始めの時刻（窓の始めからの雪が 1cm に達した時刻） */
export function forecastWindow(cfg, loc, kk, from, to) {
  const L = loc.lead[kk];
  let p = 0, sw = 0, lin = 0, ku = 0, kuOk = true, n = 0, cum = 0, onset = null;
  loc.time.forEach((t, i) => {
    if (t <= from || t > to) return;
    const x = hourSnow(cfg, L.p[i], L.t[i], L.rh[i], loc.tc[i], loc.wpa[i], loc.hasUp[i]);
    if (!x) return;
    n++; p += x.p; sw += x.sw; lin += x.lin; if (x.ku == null) kuOk = false; else ku += x.ku;
    cum += x.lin; if (onset == null && cum >= 1) onset = t;
  });
  const hours = Math.round((to - from) / H);
  return n >= hours * 0.9 ? { p, sw, lin, ku: kuOk ? ku : null, onset, hours: n } : null;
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
/**
 * 1つの側の検証。戻り値は事例（観測点ごとの増加と、モデル・リードごとの比較）の配列。
 * fetchFn：Open-Meteo への fetch。cfg：計算の設定（初期値）。
 */
export async function verifySide({ fetchFn, dataDir, side, from, to, min = 5, cfg = clone(DEF), log = () => {} }) {
  const sts = STATIONS.filter((s) => s.side === side && s.resorts.length);
  const series = new Map(sts.map((s) => [s.id, loadObs(dataDir, s)]));
  // 観測点ごとの事例を、時間が重なるものでまとめて「降雪の事例」にする
  const found = [];
  for (const s of sts) for (const e of detectEvents(series.get(s.id), { from, to, min })) found.push({ st: s, ...e });
  if (!found.length) return [];
  found.sort((a, b) => a.onsetT - b.onsetT);
  const groups = [];
  for (const e of found) {
    const g = groups.find((x) => e.onsetT <= x.end + 6 * H && e.peakT >= x.start - 6 * H);
    if (g) { g.items.push(e); g.start = Math.min(g.start, e.onsetT); g.end = Math.max(g.end, e.peakT); } else groups.push({ start: e.onsetT, end: e.peakT, items: [e] });
  }
  const events = [];
  for (const g of groups) {
    // 予報の取得範囲：事例の前日〜翌日（窓の前12時間を含める）
    const startDate = new Date(g.start - 36 * H).toISOString().slice(0, 10), endDate = new Date(g.end + 24 * H).toISOString().slice(0, 10);
    const fc = {};
    for (const m of MODELS) { fc[m.id] = await fetchModelAt(fetchFn, m, sts, startDate, endDate); log(`${SIDES[side]} ${m.name}：${fc[m.id].err ? '失敗 ' + fc[m.id].err : 'ok'}`); }
    g.items.sort((a, b) => sts.indexOf(a.st) - sts.indexOf(b.st));
    const stations = g.items.map((e) => {
      const k = sts.indexOf(e.st);
      // 比べる窓：観測の積もり始めの12時間前〜最大の時刻（予報の降り始めが早くても拾えるように）
      const wFrom = e.onsetT - 12 * H, wTo = e.peakT;
      const models = MODELS.map((m) => {
        const F = fc[m.id];
        if (!F.locs) return { id: m.id, name: m.name, err: F.err };
        const loc = F.locs[k], leads = {};
        for (const kk of LEADS) {
          const w = forecastWindow(cfg, loc, kk, wFrom, wTo);
          if (!w) { leads[kk] = null; continue; }
          const te = tempError(loc, kk, series.get(e.st.id), wFrom, wTo);
          leads[kk] = { precip_mm: r1(w.p), snow_water_mm: r1(w.sw), snow_lin_cm: r1(w.lin), snow_kuchera_cm: r1(w.ku),
            obs_over_lin: w.lin > 0.5 ? r2(e.increase / w.lin) : null, obs_over_kuchera: w.ku > 0.5 ? r2(e.increase / w.ku) : null,
            slr_needed: w.sw > 0.5 ? r1(e.increase * 10 / w.sw) : null,
            onset_fc: w.onset == null ? null : iso(w.onset), onset_shift_h: w.onset == null ? null : (w.onset - e.onsetT) / H,
            temp_bias: r1(te && te.bias), temp_mae: r1(te && te.mae), temp_n: te ? te.n : 0 };
        }
        return { id: m.id, name: m.name, used: F.used, upper: F.upperUsed, upper_err: F.upperErr, leads };
      });
      // 朝9時まで（積もり始めの日の9時が、積もり始めと最大の間にあるとき）：朝の判断に近い窓
      const t9 = Math.floor(e.onsetT / (24 * H)) * 24 * H + 9 * H;
      const s9 = depthAt(series.get(e.st.id), t9);
      const has9 = s9 != null && t9 > e.onsetT && t9 < e.peakT;
      if (has9) for (const mm of models) {
        if (!mm.leads) continue;
        const loc = fc[mm.id].locs[k];
        for (const kk of LEADS) {
          if (!mm.leads[kk]) continue;
          const w9 = forecastWindow(cfg, loc, kk, wFrom, t9);
          if (!w9) continue;
          Object.assign(mm.leads[kk], { to9_lin_cm: r1(w9.lin), to9_kuchera_cm: r1(w9.ku), to9_obs_over_lin: w9.lin > 0.5 ? r2((s9 - e.base) / w9.lin) : null, to9_obs_over_kuchera: w9.ku > 0.5 ? r2((s9 - e.base) / w9.ku) : null });
        }
      }
      return { id: e.st.id, name: e.st.name, el: e.st.el, role: e.st.role, source: e.st.source,
        obs: { base_time: iso(e.baseT), base_cm: e.base, onset: iso(e.onsetT), peak_time: iso(e.peakT), peak_cm: e.peak, increase_cm: e.increase, depth_9am_cm: s9, increase_to_9am_cm: has9 ? s9 - e.base : null },
        window: `${iso(wFrom)}〜${iso(wTo)}`, models,
        ens_reference: ensCompare(dataDir, side, e.st, series.get(e.st.id), Math.floor((e.onsetT + 16 * H) / (24 * H)) * 24 * H) };
    });
    const day = new Date(g.start).toISOString().slice(0, 10);
    const resorts = [...new Set(sts.flatMap((s) => s.resorts))];
    events.push({ id: `${day}_${side}`, side, side_name: SIDES[side], start: iso(g.start), end: iso(g.end), stations,
      reports: reportsFor(dataDir, resorts, [Math.floor(g.start / (24 * H)) * 24 * H, Math.floor(g.end / (24 * H)) * 24 * H].filter((v, i, a) => a.indexOf(v) === i)),
      notes: [
        '正解は観測点の積雪の増加（積雪は沈むので、実際に降った量より少なく出る）。スキー場の発表・手入力（reports）は参考',
        '予報は観測点の座標と標高で取った値（Previous Runs API）。リード 0＝最新、1＝1日前、2＝2日前の予報',
        '上空の気温（Kuchera・暖気の判定）は予報 API の過去分で、前日時点の予報ではない',
        '積もり始め＝前の6時間の最小より 2cm 以上積雪が増えた最初の時刻。比べる窓はその12時間前から最大の時刻まで。積もり始めのずれは、予報の雪がその窓で 1cm に達した時刻との差（負＝予報が早い）',
        '重みや設定はこの結果で自動に書き換えない',
      ] });
  }
  return events;
}

/** 側ごとの集計（事例の数と、モデル・リードごとの 実測÷予報 の中央値など）。role=verify の観測点だけ */
export function summarize(allEvents) {
  const med = (a) => { const b = a.filter((v) => v != null).sort((x, y) => x - y); if (!b.length) return null; const m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; };
  const out = {};
  for (const side of Object.keys(SIDES)) {
    const evs = allEvents.filter((e) => e.side === side);
    const items = evs.flatMap((e) => e.stations.filter((s) => s.role === 'verify').map((s) => ({ e, s })));
    const models = MODELS.map((m) => {
      const leads = {};
      for (const kk of LEADS) {
        const xs = items.map(({ s }) => s.models.find((x) => x.id === m.id)?.leads?.[kk]).filter(Boolean);
        leads[kk] = { n: xs.length, obs_over_lin_median: r2(med(xs.map((x) => x.obs_over_lin))), obs_over_kuchera_median: r2(med(xs.map((x) => x.obs_over_kuchera))),
          slr_needed_median: r1(med(xs.map((x) => x.slr_needed))), onset_shift_h_median: med(xs.map((x) => x.onset_shift_h)), temp_bias_median: r1(med(xs.map((x) => x.temp_bias))) };
      }
      return { id: m.id, name: m.name, leads };
    });
    const withVerify = evs.filter((e) => e.stations.some((s) => s.role === 'verify'));
    out[side] = { side_name: SIDES[side], events: withVerify.length, reference_only_events: evs.length - withVerify.length, station_events: items.length, models };
  }
  return out;
}

/** 読みやすい要約（Markdown） */
export function toMarkdown(allEvents, summary) {
  const L = [];
  L.push('# 予報の検証（自動。重みや設定は書き換えない）', '');
  L.push('正解は観測点の積雪の増加（沈む分、実際の降雪より少なく出る）。予報は観測点の座標と標高で取った値。Kuchera と暖気の判定に使う上空の気温は予報 API の過去分で、前日時点の予報ではない。', '');
  for (const [side, s] of Object.entries(summary)) {
    L.push(`## ${s.side_name}：事例 ${s.events} 件（正解の観測点×事例 ${s.station_events}${s.reference_only_events ? `。参考の観測点だけの事例 ${s.reference_only_events} 件は数えない` : ''}）`, '');
    if (!s.station_events) { L.push('まだ事例がない。', ''); continue; }
    L.push('実測÷予報の中央値（直線／Kuchera）・必要だった雪水比・積もり始めのずれ（時間、負＝予報が早い）・気温の誤差（℃、予報−観測）。リード 1＝1日前の予報。', '');
    L.push('| モデル | n | 実測÷直線 | 実測÷Kuchera | 必要な雪水比 | 始まりのずれ h | 気温の誤差 |', '|---|---|---|---|---|---|---|');
    for (const m of s.models) { const x = m.leads[1]; L.push(`| ${m.name} | ${x.n} | ${x.obs_over_lin_median ?? '—'} | ${x.obs_over_kuchera_median ?? '—'} | ${x.slr_needed_median ?? '—'} | ${x.onset_shift_h_median ?? '—'} | ${x.temp_bias_median ?? '—'} |`); }
    L.push('');
  }
  for (const e of allEvents) {
    L.push(`## 事例 ${e.id}（${e.side_name}、${e.start}〜${e.end}）`, '');
    for (const s of e.stations) {
      const o = s.obs;
      L.push(`### ${s.name}（${s.el}m、${s.role === 'verify' ? '正解' : '参考'}）：${o.base_cm}→${o.peak_cm}cm（+${o.increase_cm}、積もり始め ${o.onset.slice(5)}、最大 ${o.peak_time.slice(5)}、9時 ${o.depth_9am_cm ?? '—'}cm${o.increase_to_9am_cm != null ? `＝+${o.increase_to_9am_cm}` : ''}）`, '');
      L.push(`窓 ${s.window}。リード 0／1／2日前の予報の雪（直線・Kuchera cm）と実測÷直線。「9時まで」は同じ窓の始まりから積もり始めの日の9時まで`, '');
      L.push('| モデル | 0日前 直線/Ku | 1日前 直線/Ku | 2日前 直線/Ku | 実測÷直線(1日前) | 9時まで 直線/Ku(1日前) | 必要な雪水比(1日前) | 始まりのずれ h(1日前) | 気温の誤差(1日前) |', '|---|---|---|---|---|---|---|---|---|');
      for (const m of s.models) {
        if (m.err) { L.push(`| ${m.name} | 取得失敗：${m.err.slice(0, 40)} |||||||| `); continue; }
        const f = (kk) => (m.leads[kk] ? `${m.leads[kk].snow_lin_cm ?? '—'}/${m.leads[kk].snow_kuchera_cm ?? '—'}` : '—');
        const x = m.leads[1] || {};
        L.push(`| ${m.name} | ${f(0)} | ${f(1)} | ${f(2)} | ${x.obs_over_lin ?? '—'} | ${x.to9_lin_cm != null ? `${x.to9_lin_cm}/${x.to9_kuchera_cm ?? '—'}` : '—'} | ${x.slr_needed ?? '—'} | ${x.onset_shift_h ?? '—'} | ${x.temp_bias ?? '—'} |`);
      }
      if (s.ens_reference) {
        const er = s.ens_reference;
        L.push('', `参考：${er.issued} のスナップショット、朝イチ（${er.window}）。観測点の増加 ${er.rows[0].obs_increase}cm（${s.el}m）とエリアの ENS（場所も標高も違う）：` +
          er.rows.map((r) => `${r.tier}（${r.tier_el}m）p10/50/90＝${r.p10}/${r.p50}/${r.p90}${r.above_p90 ? '→p90 超え' : r.in_p10_p90 ? '→範囲内' : '→p10 未満'}`).join('、'));
      }
      L.push('');
    }
    if (e.reports.length) { L.push('参考：スキー場の発表と手入力（正解には使わない）', ''); for (const r of e.reports) L.push(`- ${r.date} ${r.resort} ${r.area}${r.elev_m ? `（${r.elev_m}m）` : ''}：新雪 ${r.new_snow_cm ?? '—'}cm・積雪 ${r.depth_cm ?? '—'}cm（${r.source_type}）`); L.push(''); }
  }
  return L.join('\n') + '\n';
}

/** 出力：data/verify/events/<id>.json、summary.json、README.md（要約） */
export function writeVerify(dataDir, events, { keepOld = true } = {}) {
  const dir = path.join(dataDir, 'verify'), edir = path.join(dir, 'events');
  fs.mkdirSync(edir, { recursive: true });
  for (const e of events) fs.writeFileSync(path.join(edir, `${e.id}.json`), JSON.stringify(e, null, 1) + '\n');
  const all = keepOld ? fs.readdirSync(edir).filter((f) => f.endsWith('.json')).sort().map((f) => JSON.parse(fs.readFileSync(path.join(edir, f), 'utf8'))) : events;
  const summary = summarize(all);
  fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify({ updated: new Date(Date.now() + 9 * H).toISOString().slice(0, 16) + '+09:00', events: all.map((e) => e.id), sides: summary }, null, 1) + '\n');
  fs.writeFileSync(path.join(dir, 'README.md'), toMarkdown(all, summary));
  return { events: all.length, summary };
}

async function main() {
  const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, all) => (x.startsWith('--') ? [...a, [x.slice(2), all[i + 1]]] : a), []));
  const dataDir = path.resolve(args.data || 'data');
  const nowJ = Date.now() + 9 * H;
  // 既定：過去7日に始まった事例（終わってから 6 時間以上たったものだけ確定として扱う）
  const from = args.from ? tnum(args.from + 'T00:00') : Math.floor(nowJ / (24 * H)) * 24 * H - 7 * 24 * H;
  const to = args.to ? tnum(args.to + 'T00:00') : nowJ - 6 * H;
  const all = [];
  for (const side of Object.keys(SIDES)) {
    const evs = await verifySide({ fetchFn: (u) => fetch(u), dataDir, side, from, to, min: +(args.min || 5), log: console.log });
    for (const e of evs) console.log(`事例 ${e.id}：${e.stations.map((s) => `${s.name} +${s.obs.increase_cm}cm`).join('、')}`);
    all.push(...evs);
  }
  const r = writeVerify(dataDir, all);
  console.log(`data/verify：事例 ${r.events} 件`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((e) => { console.error(e); process.exitCode = 1; });
}
