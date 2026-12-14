// 日ごとの見通し：計算済みの値から決まった規則で、パウの見込み（◎○△?）・雪質・ひとことを作る。
// 言葉の境目はすべて仮（実績を見て直す）。AI に書かせるのではなく、同じ入力なら必ず同じ文になる。
import { point } from './config.js';
import * as A from './aggregate.js';

const H = A.H;

/** 仮の境目。まとめてここで直す */
export const OUTLOOK = {
  newMin: 2, // これ未満の朝イチ新雪は「新雪なし」扱い
  goodNew: 5, // ○：朝イチ新雪 5cm 以上
  light: -6, heavy: -2, // 降雪時の地上気温：−6℃以下で軽い、−2℃より高いと湿って重い
  rainMm: 1, // 窓の雨がこれ以上で「雨」と言う
  cold: -8, // 最低気温がこれ以下で「冷え込む」
};

export const fmtT = (v) => (v == null ? '—' : (Math.round(v * 10) / 10 || 0).toFixed(1));
export const fmtW = (v) => (v == null ? '—' : String(Math.round(v)));
const z50 = (z) => Math.round(z / 50) * 50;

/**
 * 詳細エリア ti の日ごとの見通し。
 * 戻り値 [{d, mark:'◎'|'○'|'△'|'?', markLabel, quality, words:[文], text, t5, t12, w5, w12, snowLine, tmin}]
 */
export function outlook(ctx, ti) {
  const { r, cfg } = ctx, mp = A.ensHourly(ctx, ti), days = A.dailySummary(ctx, ti);
  const els = r.tiers.map((_, i) => +point(cfg, r, i).el), el = els[ti], elTop = Math.max(...els), elLow = Math.min(...els);
  const sum = (from, to, k) => { let s = 0; for (let t = from + H; t <= to; t += H) { const o = mp.get(t); if (o && o[k]) s += o[k]; } return s; };
  const at = (t, k) => { const o = mp.get(t); return o && o[k] != null ? o[k] : null; };
  return days.map((day) => {
    const d = day.d, [mf, mt] = A.windowRange(d, 'morning'), [sf, st] = A.windowRange(d, 'skiing');
    const nw = day.morning.mean ?? 0, ski = day.skiing.mean ?? 0;
    const rainM = sum(mf, mt, 'rain'), rainS = sum(sf, st, 'rain'), rainPrev = sum(d - 24 * H, d, 'rain');
    // 朝イチの窓の降雪時の地上気温（雪の量で重み付け）と最低気温
    let ts = 0, tw = 0, tmin = null;
    for (let t = mf + H; t <= mt; t += H) {
      const o = mp.get(t); if (!o) continue;
      if (o.temp != null && o.snow) { ts += o.temp * o.snow; tw += o.snow; }
      if (o.temp != null) tmin = tmin == null ? o.temp : Math.min(tmin, o.temp);
    }
    const tSnow = tw ? ts / tw : null;
    const sl = day.morning.snowLine;
    const C = OUTLOOK;

    // 雪質（朝イチの面）
    let quality;
    if (nw >= C.newMin) {
      quality = tSnow == null ? '新雪' : tSnow <= C.light ? '軽い雪' : tSnow <= C.heavy ? 'ふつうの雪' : '湿った重い雪';
      if (rainM >= C.rainMm) quality += '（途中で雨）';
    } else if (rainPrev >= C.rainMm && tmin != null && tmin <= -2) quality = '雨のあとの冷え込みで固い面';
    else if (rainM >= C.rainMm) quality = '雨';
    else if (rainS >= C.rainMm || ski >= 1) quality = '朝の新雪はほぼなし';
    else quality = '整地中心';

    const words = [];
    // 雪線：降っている時間の雪線がエリアの高さとどう重なるか
    if (sl != null && rainM + nw >= 1) {
      if (sl >= elTop) words.push(`上まで雨の心配（雪線 約${z50(sl)}m）`);
      else if (sl > elLow) words.push(`下は雨（雪線 約${z50(sl)}m）`);
    }
    if (rainS >= C.rainMm) words.push('日中は雨');
    else if (ski >= C.goodNew) words.push(`日中も雪（${Math.round(ski)}cm）`);
    if (tmin != null && tmin <= C.cold) words.push(`冷え込む（最低 ${Math.round(tmin)}℃）`);
    if (day.risk) { const mx = Math.max(...Object.values(day.risk)); if (mx >= 2) words.push('強風で運休の心配'); else if (mx === 1) words.push('風に注意'); }
    if (day.grade === 'C') words.push('まだ変わりやすい');

    // パウの見込み：?＝信頼度 C、◎＝パウダー判定（本命・候補）、○＝朝イチ新雪 5cm 以上、△＝それ以外
    const mark = day.grade === 'C' ? '?' : day.powder ? '◎' : nw >= C.goodNew ? '○' : '△';
    const markLabel = { '◎': '期待できる', '○': 'ふつう', '△': '渋い', '?': 'まだ分からない' }[mark];
    return {
      d, mark, markLabel, quality, words, text: [quality, ...words].join('。'), snowLine: sl, tmin,
      t5: at(d + 5 * H, 'temp'), t12: at(d + 12 * H, 'temp'), w5: at(d + 5 * H, 'w'), w12: at(d + 12 * H, 'w'),
    };
  });
}

export const OUTLOOK_HELP = '見通しの規則（仮）：◎＝パウダー判定（本命・候補）、○＝朝イチ新雪 5cm 以上、△＝それ以外、?＝信頼度 C。雪質は朝イチの降雪時の地上気温で、−6℃以下「軽い雪」、−2℃まで「ふつうの雪」、それより高いと「湿った重い雪」。新雪が 2cm 未満で前日に雨があり冷え込む日は「固い面」、日中に降る日は「朝の新雪はほぼなし」、降らない日は「整地中心」。雪線がエリアの高さより上なら「雨の心配」。';
