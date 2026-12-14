// 3時間表ビュー（旧版の表示を残す）：エリアごとのカード（要約・3時間ごとの雪・かぐらの風と運休リスク・モデル別の合計）
import * as A from '../aggregate.js';
import { point } from '../config.js';
import { isSouth, dir8 } from '../physics.js';
import { esc, mdw, f1, cls3, RK } from './format.js';

const HOURS = [0, 3, 6, 9, 12, 15, 18, 21];

export function gridHTML(ctx) {
  return ctx.r.tiers.map((_, ti) => tierCard(ctx, ti)).join('');
}

function tierCard(ctx, ti) {
  const { r, cfg } = ctx, p = point(cfg, r, ti), g = A.grid3h(ctx, ti);
  if (!g) return `<section class="tier card"><div class="th"><h2>${esc(p.name)}</h2></div><p class="err">データを取得できませんでした。</p></section>`;
  const sum = g.sum.map((s) => `<div class="${s.past ? 'past' : ''}"><span>${s.label}</span><b>${s.value == null ? '—' : s.value.toFixed(0)}<small> cm</small></b><span>幅 ${s.lo != null ? `${s.lo.toFixed(0)}〜${s.hi.toFixed(0)}` : '—'}</span></div>`).join('');
  const rows = g.rows.map((rw) => `<tr><td>${mdw(rw.day)}</td>${rw.cells.map((c) => (c ? `<td class="${c.past ? 'p ' : ''}${cls3(c.v)}">${c.v.toFixed(1)}</td>` : '<td></td>')).join('')}
    <td class="day${rw.split ? ' split' : ''}"><b>${rw.total.toFixed(0)}${rw.partial ? '*' : ''}</b><small>${rw.hi == null ? '—' : rw.lo.toFixed(0) + '–' + rw.hi.toFixed(0)}${rw.split ? ' 割れ' : ''}</small><small>${rw.nModels ? rw.nModels + 'モデル' : ''}</small></td></tr>`).join('');
  // 取得に使った model id が既定と違う・上空を別の id から取ったモデルは、名前に ※n を付けて表の下に注記（表の幅を広げない）
  const foot = [];
  const mrows = g.models.map((m) => {
    if (!m.ok) return `<tr><td>${esc(m.name)}</td><td colspan="5" class="err">取得失敗: ${esc(m.err)}</td></tr>`;
    const ids = [m.usedId !== m.id ? `雪は ${m.usedId}` : '', m.upperId && m.upperId !== m.usedId ? `上空の風・気温は ${m.upperId}` : ''].filter(Boolean);
    let mark = '';
    if (ids.length) { foot.push(`※${foot.length + 1} ${esc(m.name)}：${esc(ids.join('、'))} から取得`); mark = `<sup class="fn">※${foot.length}</sup>`; }
    return `<tr><td>${esc(m.name)}${mark}${m.used ? '' : ' <span class="note">(除外)</span>'}</td>${m.vals.map((v) => `<td>${f1(v)}</td>`).join('')}<td class="barc"><span class="bar" style="width:${Math.min(120, (m.v72 || 0) * 2)}px"></span></td></tr>`;
  }).join('');
  const footHTML = foot.length ? `<p class="note mfoot">${foot.join('<br>')}</p>` : '';
  return `<section class="tier card"><div class="th"><h2>${esc(p.name)}</h2><span class="el">代表標高 ${esc(p.el)}m・${esc(p.range)}</span></div>
  <div class="sum">${sum}</div>
  <div class="scroll"><table class="grid"><thead><tr><th>日付</th>${HOURS.map((h) => `<th>${h}時</th>`).join('')}<th class="day">日計</th></tr></thead><tbody>${rows}</tbody></table></div>
  ${g.wind ? windBlock(ctx, g.wind) : ''}
  <details><summary>モデル別の合計（cm）</summary><div class="scroll"><table class="models"><thead><tr><th>モデル</th><th>過去<br>24h</th><th>昨夕〜<br>今朝</th><th>翌朝<br>9時</th><th>24h</th><th>72h</th><th class="barc"></th></tr></thead><tbody>${mrows}</tbody></table></div>${footHTML}</details></section>`;
}

function windBlock(ctx, wt) {
  const { r, cfg } = ctx;
  const rows = wt.map((rw) => `<tr><td>${mdw(rw.day)}</td>${rw.cells.map((c) => (c ? `<td class="${c.past ? 'p ' : ''}${c.level === 2 ? 'w3' : c.level === 1 ? 'w2' : ''}">${c.w.toFixed(0)}<small class="${isSouth(c.d) ? 'south' : ''}">${dir8(c.d)}</small></td>` : '<td></td>')).join('')}
    <td class="day" style="text-align:left">${rw.worst ? [['tashiro', '田代'], ['upper', '上部'], ['mitsu', 'みつ']].map(([k, n]) => `<small>${n} <b class="risk r${rw.worst[k]}">${RK[rw.worst[k]]}</b></small>`).join('') : '<small>—</small>'}</td></tr>`).join('');
  return `<div class="wh"><b>かぐらの風と運休リスク（仮）</b><span>数字＝かぐら上部（${esc(point(cfg, r, 0).el)}m）の高さの風速の3時間内最大 m/s・方角は吹いてくる向き（<span class="south">橙</span>＝南寄り）・色と右列は営業時間（8〜17時）の判定</span></div>
  <div class="scroll"><table class="grid wind"><thead><tr><th>日付</th>${HOURS.map((h) => `<th>${h}時</th>`).join('')}<th class="day">営業中</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}
