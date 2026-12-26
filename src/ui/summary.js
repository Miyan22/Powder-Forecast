// 日別サマリー（HANDOFF §4 最上部）：横スクロールのカード。タップでタイムラインのその日へ
import * as A from '../aggregate.js';
import { point, AREAS } from '../config.js';
import { PATTERN_LABEL } from '../physics.js';
import { esc, DOW, amt, RK, gradeChip } from './format.js';
import { outlook, fmtT, fmtW } from '../outlook.js';

export function summaryHTML(ctx, sel) {
  const { r, cfg, now } = ctx, days = A.dailySummary(ctx, sel), p = point(cfg, r, sel), today = A.dayOf(now);
  if (!days.length) return '';
  const cards = days.map((d) => {
    const x = new Date(d.d), m = d.morning, s = d.skiing;
    const big = m.mean == null ? '—' : amt(m.mean);
    const rng = m.ens ? `ENS ${amt(m.ens.p50)}<small>（${amt(m.ens.p10)}–${amt(m.ens.p90)}）</small>` : m.lo != null ? `モデル ${amt(m.lo)}–${amt(m.hi)}` : '';
    const badges = [
      d.powder ? `<span class="pw ${d.powder}">${A.POWDER_LABEL[d.powder]}</span>` : '',
      d.pattern ? `<span class="pt ${d.pattern}">${PATTERN_LABEL[d.pattern]}</span>` : '',
      d.warn.rain ? '<span class="wn">雨</span>' : '', d.warn.plus ? '<span class="wn">＋℃</span>' : '',
    ].join('');
    let risk = '';
    if (d.risk) { const mx = Math.max(...Object.values(d.risk)); risk = mx ? `<span class="rk2 r${mx}">運休${RK[mx]}<small>${AREAS.filter(([a]) => d.risk[a] === mx).map(([, , sn]) => sn).join('・')}</small></span>` : '<span class="rk2 r0">運休 低</span>'; }
    const past = d.d < today;
    return `<button type="button" class="dc${past ? ' past' : ''}${d.d === today ? ' today' : ''}" data-goto="${d.d}" aria-label="${x.getUTCMonth() + 1}月${x.getUTCDate()}日">
      <span class="dd">${x.getUTCMonth() + 1}/${x.getUTCDate()}<small>${DOW[x.getUTCDay()]}</small>${gradeChip(d.grade)}</span>
      <span class="lb">朝イチ新雪</span><span class="big">${big}<small>cm${m.complete ? '' : '*'}</small></span><span class="rg">${rng}</span>
      <span class="lb">滑走中</span><span class="mid">${s.mean == null ? '—' : amt(s.mean)}<small>cm</small></span>
      <span class="bd2">${badges}</span>${risk}</button>`;
  }).join('');
  return `<section class="sumrow" aria-label="日別サマリー"><div class="sh"><b>日別</b><span>${esc(p.name)}（${esc(p.el)}m）・朝イチ＝前日15時〜8時・滑走中＝8〜15時・*は期間の一部だけ</span></div><div class="cards" id="cards">${cards}</div><div id="stn"></div>${outlookHTML(ctx, sel)}</section>`;
}

const MARK_CLS = { '◎': 'm2', '○': 'm1', '△': 'm0', '?': 'mq' };
/** 日ごとの見通し（ひとこと）。今日以降の日。行をタップでタイムラインのその日へ */
export function outlookHTML(ctx, sel) {
  const today = A.dayOf(ctx.now);
  const rows = outlook(ctx, sel).filter((o) => o.d >= today).map((o) => {
    const x = new Date(o.d);
    const sub = `朝5時→昼 ${fmtT(o.t5)}→${fmtT(o.t12)}℃・風 ${fmtW(o.w5)}→${fmtW(o.w12)}m/s`;
    return `<button type="button" class="olr" data-goto="${o.d}"><span class="old">${x.getUTCMonth() + 1}/${x.getUTCDate()}<small>${DOW[x.getUTCDay()]}</small></span>`
      + `<span class="olm ${MARK_CLS[o.mark]}" title="${o.markLabel}">${o.mark}</span><span class="olt">${esc(o.text)}<small>${sub}</small></span></button>`;
  }).join('');
  if (!rows) return '';
  return `<details class="ol" open><summary>見通し<small>◎期待できる・○ふつう・△渋い・?まだ分からない（規則で作る仮の文。見方に説明）</small></summary><div class="olb">${rows}</div></details>`;
}
