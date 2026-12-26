// 観測点の実測カード（日別カードのすぐ下）：積雪・24時間の増加・気温と、積雪の3日間の推移
import { esc } from './format.js';

const H = 36e5, VW = 340, VH = 70;
const md = (t) => { const x = new Date(t); return `${x.getUTCMonth() + 1}/${x.getUTCDate()}`; };
const hr = (t) => `${new Date(t).getUTCHours()}時`;
const zero = (v) => (Object.is(v, -0) ? 0 : v);

function chart(s) {
  const t1 = s.last, t0 = t1 - 72 * H, x = (t) => (t - t0) / (t1 - t0) * VW, mx = Math.max(10, ...s.points.map((p) => p.depth)) * 1.12, y = (v) => VH - v / mx * (VH - 14);
  // 3時間より長い欠測では線をつながない
  const segs = [];
  s.points.forEach((p, i) => { if (!i || p.t - s.points[i - 1].t > 3 * H) segs.push([]); segs.at(-1).push(p); });
  const line = (g) => g.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.depth).toFixed(1)}`).join('');
  let days = '';
  for (let t = Math.ceil(t0 / (24 * H)) * 24 * H; t <= t1; t += 24 * H) days += `<line x1="${x(t).toFixed(1)}" y1="0" x2="${x(t).toFixed(1)}" y2="${VH}" class="stday"/><text x="${(x(t) + 3).toFixed(1)}" y="10" class="sttx">${new Date(t).getUTCDate()}日</text>`;
  return `<svg class="stsvg" viewBox="0 0 ${VW} ${VH}" role="img" aria-label="積雪の3日間の推移">${days}`
    + segs.map((g) => `<path d="${line(g)}L${x(g.at(-1).t).toFixed(1)},${VH}L${x(g[0].t).toFixed(1)},${VH}Z" class="stfill"/><path d="${line(g)}" class="stline"/>`).join('')
    + `<line x1="0" y1="${VH}" x2="${VW}" y2="${VH}" class="stday"/></svg>`;
}

export function stationHTML(st, s) {
  if (!st || !s) return '';
  const inc = s.inc24 == null ? '—' : (s.inc24 > 0 ? '+' : '') + zero(s.inc24);
  const old = s.ageH > 30;
  const tempAt = s.temp != null && s.tempLast !== s.last ? `（気温は ${md(s.tempLast)} ${hr(s.tempLast)}）` : '';
  return `<section class="stobs" aria-label="${esc(st.name)}の実測"><div class="sth"><b>実測：${esc(st.name)}</b><span>${st.el.toLocaleString('ja-JP')}m・${md(s.last)} ${hr(s.last)}の値${tempAt}</span>${old ? '<span class="wn">古い値</span>' : ''}</div>
  <div class="stg"><div><span>積雪</span><b>${zero(s.depth)}<small>cm</small></b></div><div><span>24時間の増加</span><b class="${s.inc24 > 0 ? 'up' : ''}">${inc}<small>cm</small></b></div><div><span>気温</span><b>${s.temp == null ? '—' : zero(s.temp).toFixed(1)}<small>℃</small></b></div></div>
  ${chart(s)}<p class="note">積雪は沈むので、増加は降った量より少なめ。上の予報のエリアとは場所も高さも違います。</p></section>`;
}
