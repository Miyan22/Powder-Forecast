// 時間帯のモデル内訳（HANDOFF §3-6）：モデル別の雪・雨の棒、その時刻の重み、アンサンブルの分布
import * as A from '../aggregate.js';
import { point } from '../config.js';
import { esc, mdw, amt, SNOWC, RAINC } from './format.js';

export function breakdownHTML(ctx, ti, key) {
  const b = A.breakdown(ctx, ti, key); if (!b) return '';
  const { r, cfg } = ctx, p = point(cfg, r, ti), c = b.col.c;
  // 右端の参考の列：本番の値（雪 cm）とは別の雪水比で出した値。ふだんは Kuchera、設定で Kuchera を本番にしているときは直線
  const alt = cfg.method === 'own' && cfg.slrMode === 'kuchera' ? { name: '直線', row: (x) => x.lin, mean: c.lin } : { name: 'Kuchera', row: (x) => x.ku, mean: c.kuOk ? c.ku : null };
  const altCell = (v) => `<td class="num alt">${v == null ? '—' : amt(v)}</td>`;
  const mx = Math.max(1, ...b.rows.map((x) => (x.sn || 0) + (x.rn || 0)), b.ens ? b.ens.p90 : 0);
  const sc = (v) => (v / mx * 100).toFixed(1);
  const totalW = b.rows.filter((x) => x.full && x.w > 0).reduce((s, x) => s + x.w, 0);
  const rows = b.rows.map((x) => {
    if (!x.ok) return `<tr class="off"><td>${esc(x.name)}</td><td colspan="4" class="err">取得失敗${x.err ? '：' + esc(x.err) : ''}</td></tr>`;
    if (x.sn == null) return `<tr class="off"><td>${esc(x.name)}</td><td colspan="4"><small>この時間帯のデータなし</small></td></tr>`;
    const share = x.full && x.w > 0 && totalW ? Math.round(x.w / totalW * 100) + '%' : x.w > 0 ? '欠け' : '除外';
    return `<tr class="${x.w > 0 ? '' : 'off'}"><td>${esc(x.name)}</td><td class="num">${x.w ? +x.w.toFixed(2) : 0}<small>${share}</small></td>`
      + `<td class="barc"><span class="hb"><i style="width:${sc(x.sn)}%;background:${SNOWC}"></i><i style="width:${sc(x.rn)}%;background:${RAINC}"></i></span></td>`
      + `<td class="num">${amt(x.sn)}<small>${x.rn >= 0.05 ? '雨' + amt(x.rn) : ''}${x.full ? '' : ` ${x.hours}h`}</small></td>${altCell(alt.row(x))}</tr>`;
  }).join('');
  const meanRow = `<tr class="mean"><td>重み付き平均</td><td></td><td class="barc"><span class="hb"><i style="width:${sc(c.sn)}%;background:${SNOWC}"></i><i style="width:${sc(c.rn)}%;background:${RAINC}"></i></span></td><td class="num">${amt(c.sn)}<small>${c.rn >= 0.05 ? '雨' + amt(c.rn) : ''}</small></td>${altCell(alt.mean)}</tr>`;
  let ens = '<p class="note">アンサンブルはこの時間帯に十分なメンバーがありません。</p>';
  if (b.ens && b.hist) {
    const hm = Math.max(...b.hist.map((h) => h.p));
    ens = `<div class="ensb"><p><b>アンサンブル</b> ${b.ens.n}メンバー：中央 <b>${amt(b.ens.p50)}</b> cm（10–90%：${amt(b.ens.p10)}–${amt(b.ens.p90)}）・${esc(cfg.pthr)}cm以上 ${Math.round(b.ens.prob * 100)}%</p>
      <div class="hist" role="img" aria-label="アンサンブルの雪の分布">${b.hist.map((h) => `<div><i style="height:${(h.p / hm * 48).toFixed(1)}px"></i><span>${h.hi === Infinity ? h.lo + '+' : h.lo}</span><small>${h.p >= 0.005 ? Math.round(h.p * 100) + '%' : ''}</small></div>`).join('')}</div>
      <p class="note">系統の重み：${b.bySys.map((s) => `${esc(s.name)} ${s.ok ? `${s.w}（${s.members}）` : '取得失敗'}`).join('・')}。横軸は雪 cm の区切り。</p></div>`;
  }
  return `<div class="panel" id="panel"><div class="ph2"><h3>${mdw(b.d)} ${A.PERIOD_NAMES[b.i]}のモデル内訳</h3><span class="el">${esc(p.name)}（${esc(p.el)}m）・重みは ${mdw(A.dayOf(b.mid))} ${new Date(b.mid).getUTCHours()}時の値（予報時間で変わる）</span><button type="button" class="close" data-cell-close="1">閉じる</button></div>
  <div class="scroll"><table class="bd"><thead><tr><th>モデル</th><th>重み</th><th></th><th class="num">雪 cm</th><th class="num">${alt.name}</th></tr></thead><tbody>${rows}${meanRow}</tbody></table></div><p class="note altn">右端の ${alt.name} は、雪水比の出し方だけを変えた参考の雪 cm。合計・判定・グラフには使いません。— のモデルは上空の気温が無く、右端の平均にも入りません。</p>${ens}</div>`;
}
