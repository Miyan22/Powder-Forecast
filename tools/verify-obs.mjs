// 検証の観測側（tools/verify.mjs から使う）。観測点の積雪から、事例・毎朝8時区切りの24時間・風向の変化を出す。純粋な計算だけ。
//
// 欠測の扱い（2027-01-01 Mi の指示）
//   - 値の無い時刻を「降雪なし」と数えない（欠測の時間数を必ず残す）
//   - 1時間ごとの増加は、前の時刻も今の時刻も値があるときだけ数える。欠測をまたぐ増加は1時間の降雪とせず gap_gain として別に置く
//   - 途中で記録が切れた・欠測が多い事例は usable=false（件数と集計に入れない）。積もり始めの直前が欠測なら、増えた量は使い、始まりの時刻の比較だけしない
import fs from 'node:fs';
import path from 'node:path';
import { stationDir } from '../src/stations.js';
import { tnum } from '../src/fetch.js';

export const H = 36e5;
const DAY = 24 * H;
const num = (v) => (v === '' || v == null ? null : Number.isFinite(+v) ? +v : null);

/** 境目。どれも仮で、予報の計算には使わない */
export const OBS_RULE = {
  missShare: 0.25,  // 事例（積もり始めの前〜最大）のうち欠測がこの割合まで
  endMissH: 2,      // 最大のあとの6時間で、欠測がこの時間数まで（多いと、そこが最大か分からない）
  dayMissH: 3,      // 24時間のうち欠測がこの時間数まで
  noSnow: 2, strong: 10, // 24時間の1時間ごとの増加の合計（cm）：2 未満＝なし、10 未満＝弱い、以上＝強い
  marginCm: 2, marginShare: 0.3, // 予報が多すぎ／少なすぎと言う余裕：2cm か実測の3割の大きい方
};

// ---------- 読み込み ----------
/** CSV → [{...}]（ヘッダ行つき、引用符は source 列だけなので単純に分ける） */
function readCSV(f) {
  const [head, ...lines] = fs.readFileSync(f, 'utf8').replace(/^\ufeff/, '').trim().split('\n');
  const cols = head.split(',');
  return lines.filter(Boolean).map((l) => { const v = l.split(','); return Object.fromEntries(cols.map((c, i) => [c, v[i] ?? ''])); });
}

/** 観測点の毎時の値：Map<t, {depth, temp, prcp, dir, ws}>（t は JST を UTC として数えた ms。dir は 0＝静穏、1＝北北東…16＝北。アメダスだけ） */
export function loadObs(dataDir, st) {
  const dir = path.join(dataDir, 'obs', stationDir(st));
  const out = new Map();
  if (!fs.existsSync(dir)) return out;
  const am = st.source === 'amedas';
  for (const f of fs.readdirSync(dir).filter((x) => /^\d{4}-\d{2}\.csv$/.test(x)).sort()) {
    for (const r of readCSV(path.join(dir, f))) {
      out.set(tnum(r.time), am
        ? { depth: num(r.snow), temp: num(r.temp), prcp: num(r.precipitation1h), dir: num(r.windDirection), ws: num(r.wind) }
        : { depth: num(r.depth_cm), temp: num(r.temp_c), prcp: num(r.prcp_mm), dir: null, ws: num(r.wind_ms) });
    }
  }
  return out;
}

const has = (series, t) => { const o = series.get(t); return !!o && o.depth != null; };
/** (from, to] の正時のうち積雪の値が無い時間数 */
export function missingHours(series, from, to) { let n = 0; for (let t = from + H; t <= to; t += H) if (!has(series, t)) n++; return n; }
/** 時刻 t の積雪（その時刻の値。無ければ前後1時間まで） */
export const depthAt = (series, t) => { for (const d of [0, -H, H]) if (has(series, t + d)) return series.get(t + d).depth; return null; };

/**
 * (from, to] の1時間ごとの増加の合計。gain＝前の時刻と続けて値があるときの増加だけの合計、
 * gapGain＝欠測をまたいで増えた分（いつ降ったか分からないので分ける）、pairs＝続けて値があった時間数。
 */
export function hourlyGain(series, from, to) {
  let gain = 0, gapGain = 0, pairs = 0, prev = has(series, from) ? { t: from, d: series.get(from).depth } : null;
  for (let t = from + H; t <= to; t += H) {
    if (!has(series, t)) continue;
    const d = series.get(t).depth;
    if (prev) { const up = Math.max(0, d - prev.d); if (t - prev.t === H) { gain += up; pairs++; } else gapGain += up; }
    prev = { t, d };
  }
  return { gain, gapGain, pairs };
}

// ---------- 事例 ----------
/**
 * 積雪が増えた事例を探す。series：Map<t,{depth}>。
 * 積もり始め（onset）＝前の6時間の最小値（base）より 2cm 以上多くなった最初の時刻（±1cm の揺れを拾わないため）。
 * 終わり＝最大値（peak）。最大値を更新しないまま 6 時間たったら終わり。増加（peak−base）が min 以上のものだけ。
 * 次の候補は、前の候補の最大より後の6時間を基準にする（増加が min 未満で事例にならなかった候補も含む）。
 * 探すのは記録の全体で、from・to は積もり始めの時刻で絞るだけ（from の時刻に降り続いていた雪を、新しい事例と数えないため）。
 * 積雪は沈むので、増加は実際に降った量より少なく出る。quality は欠測の扱い（OBS_RULE）。
 */
export function detectEvents(series, { from = -Infinity, to = Infinity, min = 5, rise = 2 } = {}) {
  const pts = [...series].filter(([, o]) => o.depth != null).sort((a, b) => a[0] - b[0]);
  const out = [];
  let i = 0, lastPeakT = -Infinity;
  while (i < pts.length) {
    const [t] = pts[i];
    // 前の候補の最大より後だけを基準の6時間に使う（最大のあとの横ばいや、前の小さな増加を拾い直さない）
    if (t - 6 * H < lastPeakT) { i++; continue; }
    const prev = pts.slice(Math.max(0, i - 6), i).filter(([u]) => u >= t - 6 * H);
    if (!prev.length) { i++; continue; } // 欠測が6時間以上続いたあと：基準が無いので始まりと数えない
    const base = Math.min(...prev.map(([, o]) => o.depth));
    if (pts[i][1].depth - base < rise) { i++; continue; }
    const baseT = Math.max(...prev.filter(([, o]) => o.depth === base).map(([u]) => u));
    let peak = pts[i][1].depth, peakT = t, pk = i, j = i + 1;
    while (j < pts.length && pts[j][0] - peakT <= 6 * H) { if (pts[j][1].depth > peak) { peak = pts[j][1].depth; peakT = pts[j][0]; pk = j; } j++; }
    if (peak - base >= min && t >= from && t <= to) {
      const onsetGap = (t - prev.at(-1)[0]) / H - 1, miss = missingHours(series, baseT, peakT), hours = (peakT - baseT) / H;
      const ended = missingHours(series, peakT, peakT + 6 * H) <= OBS_RULE.endMissH;
      out.push({ baseT, base, onsetT: t, peakT, peak, increase: peak - base,
        quality: { onset_gap_h: onsetGap, missing_h: miss, ended, usable: ended && miss <= hours * OBS_RULE.missShare } });
    }
    lastPeakT = peakT;
    i = pk + 1; // 最大の次から探し直す
  }
  return out;
}

/** 正解の観測点の、その事例での状態：ok｜incomplete（記録が途中・欠測が多い）｜missing（欠測）｜small（値はあるが増加が小さい） */
export function truthStatus(series, item, from, to) {
  if (item) return item.quality.usable ? 'ok' : 'incomplete';
  return missingHours(series, from, to) > ((to - from) / H) * OBS_RULE.missShare ? 'missing' : 'small';
}

// ---------- 毎朝8時区切りの24時間 ----------
/**
 * day（その日の 0時）の前日8時〜当日8時。net＝積雪の差、gain＝1時間ごとの増加の合計（沈む分を含まないので net 以上）。
 * 両端のどちらかが無い（前後1時間にも無い）、または欠測が多い日は usable=false。
 */
export function obsDay(series, day) {
  const from = day - 16 * H, to = day + 8 * H;
  const d0 = depthAt(series, from), d1 = depthAt(series, to), g = hourlyGain(series, from, to), miss = missingHours(series, from, to);
  let ts = 0, tn = 0, p = 0, pn = 0;
  for (let t = from + H; t <= to; t += H) { const o = series.get(t); if (!o) continue; if (o.temp != null) { ts += o.temp; tn++; } if (o.prcp != null) { p += o.prcp; pn++; } }
  return { from, to, d0, d1, net: d0 == null || d1 == null ? null : d1 - d0, gain: g.pairs ? g.gain : null, gapGain: g.gapGain, missing: miss,
    temp: tn >= 18 ? ts / tn : null, prcp: pn >= 24 - OBS_RULE.dayMissH ? p : null, usable: d0 != null && d1 != null && miss <= OBS_RULE.dayMissH };
}
/** その日の実測の強さ：none｜weak｜strong（1時間ごとの増加の合計と積雪の差の大きい方） */
export const dayClass = (o) => { const v = dayRange(o)[1]; return v < OBS_RULE.noSnow ? 'none' : v < OBS_RULE.strong ? 'weak' : 'strong'; };
/** 実際の降雪のおおよその幅：積雪の差（沈む分だけ少なめ）〜1時間ごとの増加の合計（±1cm の揺れの分だけ多め） */
export const dayRange = (o) => { const lo = Math.max(0, o.net); return [lo, Math.max(lo, (o.gain || 0) + o.gapGain)]; };
/** 予報 fc（cm）の判定：over（多すぎ）｜under（少なすぎ）｜ok */
export function judgeDay(o, fc) {
  if (!o.usable || fc == null) return null;
  const [lo, hi] = dayRange(o), m = (v) => Math.max(OBS_RULE.marginCm, v * OBS_RULE.marginShare);
  return fc > hi + m(hi) ? 'over' : fc < lo - m(lo) ? 'under' : 'ok';
}

// ---------- 風向の変化 ----------
export const DIR16 = ['静穏', '北北東', '北東', '東北東', '東', '東南東', '南東', '南南東', '南', '南南西', '南西', '西南西', '西', '西北西', '北西', '北北西', '北'];
const NW_N = (d) => d >= 14 && d <= 16;
const KEEP = (d) => (d >= 13 && d <= 16) || d === 1; // 続いているかは西北西〜北北東まで認める（湯沢は谷で西北西と北西を行き来する）
/**
 * 風が北西〜北に変わった時刻。その時刻が北西・北北西・北で、そこから4時間のうち3時間以上が西北西〜北北東・1m/s 以上、
 * かつ直前に値のある時刻がそうでないもの。center に一番近いものを返す。無ければ null。
 * prevMissing：直前の何時間が欠測か（変わったのはその間かもしれない）。
 */
export function windTurn(series, from, to, center) {
  const ok = (t) => { const o = series.get(t); return !!o && o.dir != null && KEEP(o.dir) && o.ws >= 1; };
  const known = (t) => series.get(t)?.dir != null;
  let best = null;
  for (let t = from; t <= to; t += H) {
    const o = series.get(t);
    if (!ok(t) || !NW_N(o.dir) || [1, 2, 3].filter((k) => ok(t + k * H)).length < 2) continue;
    let u = t - H; while (u >= t - 6 * H && !known(u)) u -= H;
    if (!known(u) || (ok(u) && NW_N(series.get(u).dir))) continue;
    if (best && Math.abs(best.t - center) <= Math.abs(t - center)) continue;
    best = { t, dir: o.dir, ws: o.ws, temp: o.temp, prevDir: series.get(u).dir, prevMissing: (t - u) / H - 1 };
  }
  return best;
}
export const DAY_MS = DAY;
