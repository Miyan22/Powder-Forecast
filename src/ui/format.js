// 表示の書式・色・アイコン（旧版と同じ見た目の部品）
import { isSouth, dir8 } from '../physics.js';

export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const DOW = '日月火水木金土';
export const md = (t) => { const d = new Date(t); return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`; };
export const mdw = (t) => { const d = new Date(t); return `${md(t)}(${DOW[d.getUTCDay()]})`; };
export const f1 = (v) => (v == null ? '—' : v.toFixed(1));
/** 雪・雨の量：10以上は整数、未満は小数1桁 */
export const amt = (v) => (v >= 10 ? v.toFixed(0) : v.toFixed(1));
export const fmtFL = (z) => (z <= 0 ? '0' : String(Math.round(z / 50) * 50));
export const RK = ['低', '中', '高'];

export const SNOWC = '#ff6f8a', RAINC = '#4fa6e0';
export const ICON = {
  snow: `<svg viewBox="0 0 24 24" fill="none" stroke="${SNOWC}" stroke-width="2" stroke-linecap="round" aria-label="雪"><path d="M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9M9.5 4.5 12 7l2.5-2.5M9.5 19.5 12 17l2.5 2.5"/></svg>`,
  rain: `<svg viewBox="0 0 24 24" aria-label="雨"><path d="M12 3c3.5 5 6 8.2 6 11.2A6 6 0 0 1 6 14.2C6 11.2 8.5 8 12 3z" fill="${RAINC}"/></svg>`,
  mix: `<svg viewBox="0 0 24 24" aria-label="雨雪"><path d="M8 4c2.2 3.2 3.8 5.2 3.8 7.2a3.8 3.8 0 0 1-7.6 0C4.2 9.2 5.8 7.2 8 4z" fill="${RAINC}"/><path d="M17 10v11M12.5 12.7l9 5.6M12.5 18.3l9-5.6" stroke="${SNOWC}" stroke-width="1.8" stroke-linecap="round"/></svg>`,
  dry: '<svg viewBox="0 0 24 24" aria-label="降らない"><path d="M7 17h10a4 4 0 0 0 .4-8 5.5 5.5 0 0 0-10.6 1.4A3.3 3.3 0 0 0 7 17z" fill="#56657d"/></svg>',
};
export const icon = (sn, rn) => (sn >= 0.5 && rn >= 0.5 ? ICON.mix : sn >= 0.5 ? ICON.snow : rn >= 0.5 ? ICON.rain : ICON.dry);

/** 気温の背景色 */
export const tcol = (t) => {
  if (t == null) return '';
  const x = Math.max(-12, Math.min(12, t));
  const h = x <= 0 ? 210 - (x + 12) * 2.5 : 120 - x * 10;
  return `background:hsl(${h} 55% ${x <= 0 ? 34 : 32}%)`;
};
/** 時間帯の雪の色分け（0.5/5/10/20cm） */
export const scls = (v) => (v >= 20 ? 'c4' : v >= 10 ? 'c3' : v >= 5 ? 'c2' : v >= 0.5 ? 'c1' : '');
/** 3時間の雪の色分け（0.05/3/6/10cm） */
export const cls3 = (v) => (v >= 10 ? 'c4' : v >= 6 ? 'c3' : v >= 3 ? 'c2' : v >= 0.05 ? 'c1' : '');

/** 風の丸（数字＝風速、矢印＝吹いていく向き、枠の色＝運休リスク）と方角（南寄りは橙） */
export const windCell = (w, d, l = 0) => (w == null ? '—'
  : `<span class="wc l${l}">${w.toFixed(0)}${d == null ? '' : `<svg viewBox="0 0 52 52" style="transform:rotate(${(d + 180) % 360}deg)"><path d="M26 1l5 8h-10z" fill="${l === 2 ? '#ff6a4a' : l === 1 ? '#e6c35a' : '#8fa1bb'}"/></svg>`}</span><small class="${isSouth(d) ? 'south' : ''}">${dir8(d)}</small>`);

export const gradeChip = (g) => (g ? `<b class="gr g${g}">${g}</b>` : '');
