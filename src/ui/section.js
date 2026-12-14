// 時間×高さの断面図：横＝時間（3時間ごと）、縦＝海抜。色＝気温（モデルの重み付き平均）、
// 点線＝0℃高度、黄の線＝推定雪線、横線＝3エリアの高さ、下の帯＝雪（赤）と雨（青）。
import * as A from '../aggregate.js';
import { point } from '../config.js';
import { esc, DOW } from './format.js';

// 気温の色（暗い背景用）：寒い＝青、0℃付近＝白っぽい、暖かい＝橙〜赤
const STOPS = [[-15, [27, 58, 138]], [-8, [47, 111, 192]], [-3, [127, 180, 255]], [0, [217, 230, 245]], [2, [243, 179, 107]], [6, [224, 96, 58]], [12, [168, 40, 42]]];
export function tColor(v) {
  if (v == null) return 'none';
  if (v <= STOPS[0][0]) return `rgb(${STOPS[0][1]})`;
  for (let i = 1; i < STOPS.length; i++) {
    const [a, ca] = STOPS[i - 1], [b, cb] = STOPS[i];
    if (v <= b) { const k = (v - a) / (b - a); return `rgb(${ca.map((c, j) => Math.round(c + (cb[j] - c) * k)).join(',')})`; }
  }
  return `rgb(${STOPS[STOPS.length - 1][1]})`;
}

const TOP = 22, STRIP = 30, AXW = 70;
const ICON = (inner) => `<svg width="22" height="10" viewBox="0 0 22 10" aria-hidden="true">${inner}</svg>`;

/** opt：{colw}（PC で広げる） */
export function sectionHTML(ctx, sel, opt = {}) {
  const s = A.section(ctx, sel); if (!s || !s.times.length) return '';
  const { r, cfg, now } = ctx;
  const wide = (opt.colw || 52) >= 60;
  const cw = wide ? 18 : 9, RH = wide ? 10 : 7; // PC は1列 18px・100m 10px、スマホは 9px・7px
  const nZ = s.zs.length, plotH = nZ * RH, zTop = s.zs[nZ - 1] + 50, zBot = s.zs[0] - 50;
  const y = (z) => TOP + (zTop - Math.max(zBot, Math.min(zTop, z))) / 100 * RH;
  const W = s.times.length * cw, Hh = TOP + plotH + 6 + STRIP + 4;
  const x0 = (k) => k * cw; // 列 k の左端（その時刻までの3時間）
  const cells = [];
  s.T.forEach((row, k) => row.forEach((v, q) => { if (v != null) cells.push(`<rect x="${x0(k)}" y="${TOP + (nZ - 1 - q) * RH}" width="${cw + 0.5}" height="${RH + 0.5}" fill="${tColor(v)}"/>`); }));
  // 線：null で途切らせる
  const path = (arr) => { let d = '', pen = false; arr.forEach((z, k) => { if (z == null) { pen = false; return; } d += `${pen ? 'L' : 'M'}${(x0(k) + cw / 2).toFixed(1)},${y(z).toFixed(1)}`; pen = true; }); return d; };
  // 日の区切りと日付
  const days = [];
  s.times.forEach((t, k) => { const st = t - s.step * A.H; if (new Date(st).getUTCHours() === 0) { const x = new Date(st); days.push(`<line x1="${x0(k)}" y1="0" x2="${x0(k)}" y2="${TOP + plotH}" class="sday"/><text x="${x0(k) + 3}" y="14" class="sdt">${x.getUTCDate()}<tspan class="sdw">${DOW[x.getUTCDay()]}</tspan></text>`); } });
  // 今
  const kNow = s.times.findIndex((t) => t > now);
  const nowL = kNow >= 0 ? `<line x1="${x0(kNow) + cw * ((now - (s.times[kNow] - s.step * A.H)) / (s.step * A.H))}" y1="${TOP}" x2="${x0(kNow) + cw * ((now - (s.times[kNow] - s.step * A.H)) / (s.step * A.H))}" y2="${TOP + plotH + 6 + STRIP}" class="snow-now"/>` : '';
  // エリアの高さ
  const tiers = r.tiers.map((_, i) => { const p = point(cfg, r, i); return { el: +p.el, name: p.name, on: i === sel }; });
  const tierL = tiers.map((t) => `<line x1="0" y1="${y(t.el)}" x2="${W}" y2="${y(t.el)}" class="stier${t.on ? ' on' : ''}"/>`).join('');
  // 下の帯：3時間の雪 cm（赤・上）と雨 mm（青・下）を積み上げ。天井 6
  const sy0 = TOP + plotH + 6 + STRIP, cap = 6;
  const strip = s.times.map((_, k) => {
    const sn = Math.min(s.sn[k], cap), rn = Math.min(s.rn[k], cap - sn);
    const hs = sn / cap * STRIP, hr = rn / cap * STRIP;
    return (hr > 0.3 ? `<rect x="${x0(k) + 1}" y="${sy0 - hr}" width="${cw - 2}" height="${hr}" fill="var(--rain)"/>` : '')
      + (hs > 0.3 ? `<rect x="${x0(k) + 1}" y="${sy0 - hr - hs}" width="${cw - 2}" height="${hs}" fill="var(--snow)"/>` : '');
  }).join('');
  const chart = `<svg class="secsvg" width="${W}" height="${Hh}" viewBox="0 0 ${W} ${Hh}" role="img" aria-label="時間と高さごとの気温">
    ${cells.join('')}${days.join('')}${tierL}
    <path d="${path(s.fl)}" class="sfl"/><path d="${path(s.sl)}" class="ssl"/>
    <line x1="0" y1="${sy0}" x2="${W}" y2="${sy0}" class="sbase"/>${strip}${nowL}</svg>`;
  // 左の目盛り（スクロールしない）：高さとエリア名
  const ticks = [500, 1000, 1500, 2000, 2500, 3000].map((z) => `<text x="${AXW - 4}" y="${y(z) + 3}" class="sax">${z}</text><line x1="${AXW - 2}" y1="${y(z)}" x2="${AXW}" y2="${y(z)}" class="stick"/>`).join('');
  const tierN = tiers.map((t) => `<text x="2" y="${y(t.el) + 3}" class="stn${t.on ? ' on' : ''}">${esc(t.name.split(/[〜・]/)[0].slice(0, 5))}</text>`).join('');
  const axis = `<svg class="secax" width="${AXW}" height="${Hh}" viewBox="0 0 ${AXW} ${Hh}" aria-hidden="true">${ticks}${tierN}<text x="${AXW - 4}" y="${sy0 - 4}" class="sax">雪/雨</text></svg>`;
  const legend = `<div class="slg"><span class="cbw"><span class="cbar" style="background:linear-gradient(90deg,${[-15, -8, -3, 0, 2, 6, 12].map((v) => tColor(v)).join(',')})"></span><span class="cbl"><span>−15</span><span>−8</span><span>−3</span><span>0</span><span>+2</span><span>+6</span><span>+12℃</span></span></span>
    <span class="lgi">${ICON('<rect width="22" height="10" fill="#d9e6f5"/><line x1="0" y1="5" x2="22" y2="5" class="sfl"/>')}0℃高度</span><span class="lgi">${ICON('<rect width="22" height="10" fill="#d9e6f5"/><line x1="0" y1="5" x2="22" y2="5" class="ssl"/>')}雪線（+1℃）</span><span class="lgi">${ICON('<rect width="22" height="10" fill="#d9e6f5"/><line x1="0" y1="5" x2="22" y2="5" class="stier on"/>')}エリアの高さ</span><span class="lgi">${ICON('<line x1="11" y1="0" x2="11" y2="10" class="snow-now"/>')}今</span></div>`;
  return `<section class="card sec" aria-label="高さと気温"><div class="th"><h2>高さと気温</h2><span class="el">${esc(r.name)}の上空・3時間ごと・モデルの重み付き平均。雪線より下は雨・みぞれの目安。下の帯は ${esc(point(cfg, r, sel).name)} の雪（赤）と雨（青）</span></div>
  <div class="secw">${axis}<div class="scroll" id="secscroll" data-cw="${cw}" data-now="${kNow}">${chart}</div></div>${legend}</section>`;
}
