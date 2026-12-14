// タイムライン表示（HANDOFF §1.4, §4）：横に時間、上段はエリア別の降水の棒、下段は詳細エリアの行をグループで区切る
import * as A from '../aggregate.js';
import { point, AREAS } from '../config.js';
import { PATTERN_LABEL, wetbulb } from '../physics.js';
import { esc, DOW, mdw, amt, fmtFL, RK, icon, tcol, scls, windCell, gradeChip, SNOWC, RAINC } from './format.js';
import { breakdownHTML } from './breakdown.js';

const H = A.H;
export const COLW = 52, LABW = 78;
/** PC（幅 1024px 以上）は列を広げる */
export const WIDE = { colw: 68, labw: 124 };
/** 整数に丸める（旧版の「-0」表示は 0 にする） */
const int = (v) => String(Math.round(v) || 0);
const PAT_SHORT = { winter: '冬型', weakWinter: '弱冬', warm: '暖気', east: '東', other: '他' };

/** タイムライン全体（表＋開いている1時間表／内訳） */
export function timelineHTML(ctx, ui) {
  const { r, cfg, now } = ctx, f = A.timelineFrame(ctx);
  if (!f) return '<p class="err">データを取得できませんでした。</p>';
  const sel = Math.min(ui.sel ?? 0, r.tiers.length - 1), selArea = r.tiers[sel].risk;
  const pers = A.periods(ctx, sel), ov = A.overview(ctx), days = f.days, syn = A.synopticPeriods(ctx);
  const daily = new Map(A.dailySummary(ctx, sel).map((d) => [d.d, d]));
  const p = point(cfg, r, sel), el = +p.el;
  const od = ui.openDay, oc = ui.openCell;
  const sep = (i) => (i === 0 ? ' dsep' : '');
  const pastC = (col) => (col.past ? ' pp' : '');
  const onDay = (d) => (od === d ? ' on' : '');
  const nowCol = pers.cols.findIndex((c) => c.c && c.c.end > now && c.c.end - A.periodHours(c.i) * H <= now);

  const head = days.map((d) => { const x = new Date(d);
    return `<th colspan="3" class="dh dsep${onDay(d)}" data-day="${d}" role="button" tabindex="0" aria-label="${mdw(d)} 1時間ごと">${x.getUTCDate()}<small>${DOW[x.getUTCDay()]}</small><span class="hr">1時間▾</span></th>`; }).join('');

  // 上段：エリアごとの棒（タップでその時間帯のモデル内訳）
  const ovRows = r.tiers.map((_, ti) => {
    const tp = point(cfg, r, ti);
    return `<tr class="ov"><th scope="row" class="lab ovl${ti === sel ? ' sel' : ''}" data-tier="${ti}" role="button" tabindex="0"><b>${esc(tp.el)}m</b>${esc(tp.short || tp.name)}</th>${pers.cols.map((col, k) => {
      const c = ov.cells[ti][k];
      if (!c) return `<td class="${sep(col.i)}"></td>`;
      const hs = c.sn / ov.mx * 40, hr = c.rn / ov.mx * 40;
      const lab = c.sn >= 0.5 ? `<em class="vs">${amt(c.sn)}</em>` : c.rn >= 0.5 ? `<em class="vr">${amt(c.rn)}</em>` : '';
      const open = oc && oc.key === col.key && oc.ti === ti;
      return `<td class="bt${sep(col.i)}${onDay(col.d)}${pastC(col)}${open ? ' cellon' : ''}" data-cell="${col.key}" data-ti="${ti}" role="button" tabindex="0"><div class="bar1">${lab}<b class="sn" style="height:${hs.toFixed(1)}px"></b><b class="rn" style="height:${hr.toFixed(1)}px"></b></div></td>`;
    }).join('')}</tr>`;
  }).join('');

  // 行：fn は文字列か {html, cls, style}。tap=true のセルはタップでモデル内訳
  const row = (lab, fn, opt = {}) => `<tr><th scope="row" class="lab">${lab}</th>${pers.cols.map((col) => {
    if (!col.c) return `<td class="${sep(col.i)}"></td>`;
    let v = fn(col.c, col);
    if (v == null || typeof v !== 'object') v = { html: v ?? '' };
    const open = oc && oc.key === col.key && oc.ti === sel;
    const tap = opt.tap ? ` data-cell="${col.key}" data-ti="${sel}" role="button" tabindex="0"` : '';
    return `<td class="${v.cls || ''}${sep(col.i)}${pastC(col)}${onDay(col.d)}${opt.tap ? ' tapc' : ''}${opt.tap && open ? ' cellon' : ''}"${v.style ? ` style="${v.style}"` : ''}${tap}>${v.html}</td>`;
  }).join('')}</tr>`;
  const dayRow = (lab, fn) => `<tr class="dayrow"><th scope="row" class="lab">${lab}</th>${days.map((d) => `<td colspan="3" class="dsep${onDay(d)}">${fn(daily.get(d)) || ''}</td>`).join('')}</tr>`;
  const grp = (name) => `<tr class="grp"><th scope="rowgroup" class="lab">${name}</th><td colspan="${pers.cols.length}"></td></tr>`;

  const dayWin = (x) => {
    if (!x || x.mean == null) return '';
    const e = x.ens ? `<small>ENS ${amt(x.ens.p50)}（${amt(x.ens.p10)}–${amt(x.ens.p90)}）</small>` : '';
    return `<b class="${scls(x.mean)}">${amt(x.mean)}${x.complete ? '' : '*'}</b>${e}`;
  };

  const body = [
    grp('降雪'),
    row('信頼度', (c, col) => ({ html: `${gradeChip(col.grade.g)}<small>${col.grade.ens ? 'ENS' + col.grade.n : col.grade.n + 'モデル'}</small>` })),
    row('天気', (c) => ({ html: icon(c.sn, c.rn), cls: 'ic' })),
    // 雪：大きい数字はモデル平均（日別カードと同じ）、下に小さく ENS の中央値と 10–90%
    row(`雪 cm<small>モデル平均${pers.hasEns ? '<br>下：ENS' : ''}</small>`, (c, col) => {
      const main = c.sn >= 0.05 ? amt(c.sn) : '-';
      const e = col.ens;
      const sub = e ? `<small>ENS ${e.p50 < 0.05 && e.p90 < 0.05 ? '-' : amt(e.p50)}</small><small>${amt(e.p10)}–${amt(e.p90)}</small>` : '';
      return { html: main + sub, cls: 'snr ' + scls(c.sn) };
    }, { tap: true }),
    pers.hasEns ? row(`${esc(cfg.pthr)}cm以上<small>の確率</small>`, (c, col) => {
      if (!col.ens) return '';
      const pp = col.ens.prob * 100;
      return { html: pp < 5 ? '<small>&lt;5%</small>' : Math.round(pp) + '%', style: pp >= 5 ? `background:rgba(255,111,138,${(0.15 + pp / 100 * 0.75).toFixed(2)})` : '' };
    }) : '',
    row('雨 mm', (c) => (c.rn >= 0.05 ? amt(c.rn) : '-')),
    dayRow('朝イチ cm<small>前日15時〜8時</small>', (d) => dayWin(d && d.morning)),
    dayRow('滑走中 cm<small>8〜15時</small>', (d) => dayWin(d && d.skiing)),
    dayRow('パウダー', (d) => (d && d.powder ? `<span class="pw ${d.powder}">${A.POWDER_LABEL[d.powder]}</span>` : '')),
    grp('気温・雪質'),
    row('最高 ℃', (c) => ({ html: c.tmax == null ? '' : int(c.tmax), style: tcol(c.tmax) })),
    row('最低 ℃', (c) => ({ html: c.tmin == null ? '' : int(c.tmin), style: tcol(c.tmin) })),
    row('湿度 %', (c) => (c.rhn ? Math.round(c.rh / c.rhn) : '—')),
    row(`0℃高度 m<small>時間帯の最高</small>`, (c) => ({ html: c.fl == null ? '—' : `${fmtFL(c.fl)}${c.flLo != null ? `<small>${fmtFL(c.flLo)}–${fmtFL(c.flHi)}</small>` : ''}`, cls: 'flr' + (c.fl != null && c.fl >= el ? ' flw' : '') })),
    // 推定雪線：+1℃ の高さ。これより下は雨・みぞれの目安。橙＝このエリアより上（このエリアは雨）、薄字＝降水がほぼ無い時間帯
    row(`雪線 m<small>降水時・+1℃の高さ</small>`, (c) => ({ html: c.sl == null ? '—' : fmtFL(c.sl), cls: (c.sl != null && c.sl >= el ? 'flw' : '') + (c.sl != null && !c.slWet ? ' dimv' : '') })),
    row('上空 ℃<small>約1500m・850hPa</small>', (c) => ({ html: c.t850 == null ? '—' : int(c.t850), cls: c.t850 == null ? '' : c.t850 <= -6 ? 't8c' : c.t850 <= -3 ? 't8m' : 't8w' })),
    row('雪の型', (c) => (c.pattern ? `<span class="pt ${c.pattern}">${PAT_SHORT[c.pattern]}</span>` : '—')),
    row('警戒<small>雪の後の雨・＋℃</small>', (c) => (c.warn ? `${c.warn.rain ? '<span class="wn">雨</span>' : ''}${c.warn.plus ? '<span class="wn">＋℃</span>' : ''}` : '')),
    grp('風'),
    row(`風 m/s<small>${esc(el)}mの高さ</small>`, (c) => windCell(c.w, c.wd, c.lv && selArea ? c.lv[selArea] : 0)),
    r.wind ? row('運休リスク<small>営業8〜17時</small>', (c) => (c.lv ? `<span class="rk">${AREAS.map(([a, , sn]) => `${sn.slice(0, 1)} <b class="r${c.lv[a] ?? 0}">${RK[c.lv[a] ?? 0]}</b>`).join('<br>')}</span>` : '<small>営業外</small>')) : '',
    grp('気圧配置'),
    row('東西気圧差<small>hPa（大きいほど冬型）</small>', (c, col) => { const s = syn.get(col.key); return s && s.dp != null ? { html: s.dp.toFixed(0), cls: s.dp >= 30 ? 'dp3' : s.dp >= 20 ? 'dp2' : s.dp >= 10 ? 'dp1' : '' } : '—'; }),
    row('500hPa 高度<small>m・72h変化</small>', (c, col) => { const s = syn.get(col.key); return s && s.z500 != null ? `${Math.round(s.z500 / 10) * 10}${s.dz500_72 != null ? `<small>${s.dz500_72 >= 0 ? '+' : ''}${Math.round(s.dz500_72)}</small>` : ''}` : '—'; }),
  ].join('');

  const cols = pers.cols.length;
  const cw = ui.colw || COLW, lw = ui.labw || LABW;
  const table = `<div class="scroll" id="tlscroll" data-now="${nowCol}"><table class="tlt" style="width:${lw + cw * cols}px"><colgroup><col style="width:${lw}px">${pers.cols.map(() => `<col style="width:${cw}px">`).join('')}</colgroup>
    <thead><tr><th class="lab corner"></th>${head}</tr></thead>
    <tbody>${ovRows}
    <tr class="phr"><th scope="row" class="lab small">棒の上端<br>＝${ov.mx}cm/mm</th>${pers.cols.map((col, k) => `<td class="ph${sep(col.i)}${k === nowCol ? ' nowc' : ''}">${k === nowCol ? '▼' : ''}${A.PERIOD_NAMES[col.i]}</td>`).join('')}</tr>
    ${body}</tbody></table></div>`;

  let panel = '';
  if (oc && pers.byKey.has(oc.key)) panel = breakdownHTML(ctx, oc.ti, oc.key);
  else if (od != null && days.includes(od)) panel = hourlyHTML(ctx, sel, od);

  return `<section class="tl card" aria-label="タイムライン"><div class="th"><h2>${esc(r.name)}</h2><span class="el">詳細は <b>${esc(p.name)}（${esc(el)}m）</b>・左の標高で切替・棒や雪の数字をタップでモデル内訳・日付で1時間ごと</span></div>
  ${table}${panel}</section>`;
}

/** 1時間ごとの一覧（日付タップ） */
export function hourlyHTML(ctx, sel, od) {
  const { r, cfg, now } = ctx, mp = A.ensHourly(ctx, sel), rk = A.riskHourly(ctx), el = +point(cfg, r, sel).el, selArea = r.tiers[sel].risk, warn = A.warnHourly(ctx, sel);
  const rows = [...Array(24)].map((_, h) => {
    const t = od + (h + 1) * H, o = mp.get(t); if (!o) return '';
    const lv = rk.get(t), w = warn.get(t);
    return `<tr class="${t <= now ? 'pp' : ''}"><td>${h}時</td><td class="ic">${icon(o.snow || 0, o.rain || 0)}</td><td class="${scls((o.snow || 0) * 3)}">${(o.snow || 0) >= 0.05 ? o.snow.toFixed(1) : '-'}</td><td>${(o.rain || 0) >= 0.05 ? o.rain.toFixed(1) : '-'}</td>`
      + `<td style="${tcol(o.temp)}">${o.temp == null ? '' : o.temp.toFixed(1)}</td><td>${o.rh == null ? '' : Math.round(o.rh)}</td><td>${o.temp != null && o.rh != null ? wetbulb(o.temp, o.rh).toFixed(1) : ''}</td>`
      + `<td>${windCell(o.w, o.d, lv && selArea ? lv[selArea] ?? 0 : 0)}</td><td class="${o.fl != null && o.fl >= el ? 'flw' : ''}">${o.fl == null ? '—' : fmtFL(o.fl)}</td><td class="${o.sl != null && o.sl >= el ? 'flw' : ''}">${o.sl == null ? '—' : fmtFL(o.sl)}</td><td>${o.t850 == null ? '' : o.t850.toFixed(1)}</td>`
      + `<td>${w ? `${w.rain ? '<span class="wn">雨</span>' : ''}${w.plus ? '<span class="wn">＋℃</span>' : ''}` : ''}${o.melt != null && o.melt >= 0.5 ? '<span class="wn wm">上空暖</span>' : ''}</td>`
      + `${r.wind ? `<td>${lv ? `<span class="rk">${AREAS.map(([a, , sn]) => `${sn.slice(0, 1)} <b class="r${lv[a] ?? 0}">${RK[lv[a] ?? 0]}</b>`).join(' ')}</span>` : '<small>営業外</small>'}</td>` : ''}</tr>`;
  }).join('');
  return `<div class="panel" id="panel"><div class="ph2"><h3>${mdw(od)} 1時間ごと</h3><span class="el">${esc(point(cfg, r, sel).name)}（${esc(el)}m）・各行はその時刻から1時間</span><button type="button" class="close" data-day="${od}">閉じる</button></div>
  <div class="scroll"><table class="htab"><thead><tr><th>時刻</th><th>天気</th><th>雪cm</th><th>雨mm</th><th>気温℃</th><th>湿度%</th><th>湿球℃</th><th>風m/s</th><th>0℃高度</th><th>雪線</th><th>850hPa℃</th><th>警戒</th>${r.wind ? '<th>リスク</th>' : ''}</tr></thead><tbody>${rows}</tbody></table></div></div>`;
}

export const LEGEND = `<span><i style="background:${SNOWC}"></i>雪</span><span><i style="background:${RAINC}"></i>雨</span>`;
