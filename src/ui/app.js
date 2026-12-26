// 画面全体：取得 → 集計 → 描画、操作の受け付け
import { MODELS, ENS, RESORTS, DEF, clone } from '../config.js';
import { loadResort, fetchSynoptic } from '../fetch.js';
import * as A from '../aggregate.js';
import { buildSnapshot, snapshotsToCSV } from '../snapshot.js';
import { esc } from './format.js';
import { timelineHTML, COLW, LABW, WIDE } from './timeline.js';
import { sectionHTML } from './section.js';
import { stationHTML } from './station.js';
import { cardStation, loadStation, summarizeStation } from '../stationobs.js';
import { summaryHTML } from './summary.js';
import { gridHTML } from './grid.js';
import { settingsHTML, applySetting } from './settings.js';
import { HELP } from './help.js';
import { loadConfig, saveConfig, loadTab, saveTab, loadSnaps, saveSnap, clearSnaps } from './store.js';

const $ = (id) => document.getElementById(id);
const fetchFn = (u) => fetch(u);
/** 実時刻 ms → JST の Date（getUTC* で読む。端末のタイムゾーンに依存しない） */
const jst = (ms = Date.now()) => new Date(ms + 9 * 36e5);
const hm = (d) => `${d.getUTCHours()}:${String(d.getUTCMinutes()).padStart(2, '0')}`;

let cfg = loadConfig();
let tab = loadTab('kagura');
const ui = { sel: {}, openDay: {}, openCell: {}, scrolled: new Set(), flash: null };
const cache = {}; // スキー場 id → Promise<data>
let syn = null; // 気圧配置（スキー場によらない）
let lastRendered = null;
let renderSeq = 0;

const load = (r, force) => { if (!cache[r.id] || force) cache[r.id] = loadResort(fetchFn, cfg, r, { models: MODELS, ens: ENS, synoptic: false }); return cache[r.id]; };
const getSyn = (force) => { if (!syn || force) syn = fetchSynoptic(fetchFn, cfg).catch((e) => ({ __err: e.message })); return syn; };
const clearCache = () => { for (const k in cache) delete cache[k]; syn = null; };

function snapInfo() {
  const s = loadSnaps();
  if (!s.length) return '保存した予報はまだありません。';
  const last = jst(s[s.length - 1].savedAt);
  return `保存した予報 ${s.length} 件（最新 ${last.getUTCMonth() + 1}/${last.getUTCDate()} ${hm(last)}）`;
}

// 観測点の実測：予報の表示を待たせないよう後から入れる。読めなければ何も出さない
const stn = {}; // スキー場 id → {rows} または {p: Promise}
function fillStation(r) {
  const st = cardStation(r.id), el = $('stn'); if (!st || !el) return;
  const c = stn[r.id];
  if (c?.rows) { el.innerHTML = stationHTML(st, summarizeStation(c.rows, A.nowJ())); return; }
  if (c) return; // 読み込み中
  stn[r.id] = { p: loadStation(fetchFn, st, A.nowJ()).then((rows) => { stn[r.id] = { rows }; if (tab === r.id) fillStation(r); }, () => { delete stn[r.id]; }) };
}

// PC（幅 1024px 以上）はタイムラインの列を広げる。幅が境をまたいだら描き直す
const wideMQ = window.matchMedia('(min-width:1024px)');
const lay = () => (wideMQ.matches ? WIDE : { colw: COLW, labw: LABW });

async function render(force = false) {
  const seq = ++renderSeq;
  const r = RESORTS.find((x) => x.id === tab) || RESORTS[0];
  $('tabs').innerHTML = RESORTS.map((x) => `<button type="button" data-id="${x.id}" aria-pressed="${x.id === r.id}">${esc(x.name)}</button>`).join('');
  document.querySelectorAll('#viewbar button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === cfg.view)));
  $('stamp').textContent = '取得中…';
  const [data, s] = await Promise.all([load(r, force), getSyn(force)]);
  if (seq !== renderSeq) return; // 途中で別の描画が始まった
  const ctx = A.makeCtx({ cfg, now: A.nowJ(), r, data: { ...data, synoptic: s && !s.__err ? s : null }, models: MODELS, ens: ENS });
  const keep = lastRendered === r.id;
  const sc = $('tlscroll'), left = sc ? sc.scrollLeft : 0, cl = $('cards') ? $('cards').scrollLeft : 0, y = window.scrollY, sl0 = $('secscroll') ? $('secscroll').scrollLeft : 0;

  const ok = MODELS.filter((m) => data.models[m.id]?.ok).length, eok = ENS.filter((e) => data.ens[e.key]?.ok);
  const eM = eok.reduce((n, e) => n + data.ens[e.key].locs[0].mem.length, 0), d = jst();
  $('stamp').textContent = `${hm(d)} 取得・${ok}/${MODELS.length}モデル・${cfg.ens ? `ENS ${eok.length}系統${eM}メンバー・` : ''}${cfg.method === 'own' ? '自前換算' : 'Open-Meteo snowfall'}${s && s.__err ? '・気圧配置なし' : ''}`;

  const sel = Math.min(ui.sel[r.id] ?? 0, r.tiers.length - 1);
  $('out').innerHTML = cfg.view === 'tl'
    ? summaryHTML(ctx, sel) + timelineHTML(ctx, { sel, openDay: ui.openDay[r.id], openCell: ui.openCell[r.id], ...lay() }) + sectionHTML(ctx, sel, lay())
    : gridHTML(ctx);

  if (cfg.view === 'tl') { if (force && stn[r.id]?.rows) delete stn[r.id]; fillStation(r); }

  // 同じスキー場の再描画ではスクロール位置を保つ。初めて開いたスキー場は現在の列へ
  const nsc = $('tlscroll'), cards = $('cards');
  const ssc = $('secscroll');
  if (keep) { if (nsc) nsc.scrollLeft = left; if (cards) cards.scrollLeft = cl; if (ssc) ssc.scrollLeft = sl0; window.scrollTo(0, y); }
  else if (!ui.scrolled.has(r.id + cfg.view)) {
    ui.scrolled.add(r.id + cfg.view);
    if (nsc) { const k = +nsc.dataset.now, cw = lay().colw; if (k >= 0) nsc.scrollLeft = Math.max(0, k * cw - cw); }
    if (cards) { const t = cards.querySelector('.today'); if (t) cards.scrollLeft = Math.max(0, t.offsetLeft - cards.offsetLeft - 8); }
    if (ssc) { const k = +ssc.dataset.now, cw = +ssc.dataset.cw; if (k >= 0) ssc.scrollLeft = Math.max(0, (k - 4) * cw); }
  }
  if (ui.flash != null && nsc) { scrollToDay(ui.flash); ui.flash = null; }
  lastRendered = r.id;
  // 見通しの開閉は覚えておく（スマホでは閉じておきたい人もいるため）
  const ol = document.querySelector('#out details.ol');
  if (ol) { ol.open = localStorage.getItem('pf-outlook-open') !== '0'; ol.addEventListener('toggle', () => localStorage.setItem('pf-outlook-open', ol.open ? '1' : '0')); }

  if (cfg.autoSave && ok) {
    try { if (saveSnap(r.id, buildSnapshot(ctx, { issuedMs: Date.now() }))) { const el = $('snapinfo'); if (el) el.textContent = snapInfo(); } } catch (e) { console.warn('snapshot', e); }
  }
}

function scrollToDay(day) {
  const nsc = $('tlscroll'); if (!nsc) return;
  const th = nsc.querySelector(`th[data-day="${day}"]`); if (!th) return;
  nsc.scrollTo({ left: Math.max(0, th.offsetLeft - lay().labw), behavior: 'smooth' });
  nsc.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  th.classList.add('flash'); setTimeout(() => th.classList.remove('flash'), 1200);
}

function settingsUI() {
  $('setbody').innerHTML = settingsHTML(cfg, snapInfo());
}

const rerender = () => render().catch((e) => { $('stamp').textContent = 'エラー: ' + e.message; console.error(e); });
wideMQ.addEventListener('change', () => rerender());

// ---- 操作 ----
$('tabs').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; tab = b.dataset.id; saveTab(tab); rerender(); });
$('reload').addEventListener('click', () => { delete cache[tab]; render(true).catch((e) => { $('stamp').textContent = 'エラー: ' + e.message; }); });
$('viewbar').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; cfg.view = b.dataset.v; saveConfig(cfg); rerender(); });
$('out').addEventListener('click', (e) => {
  const t = e.target;
  const g = t.closest('[data-goto]');
  if (g) { const d = +g.dataset.goto; if (cfg.view !== 'tl') { cfg.view = 'tl'; saveConfig(cfg); ui.flash = d; rerender(); } else scrollToDay(d); return; }
  const tr = t.closest('[data-tier]');
  if (tr) { ui.sel[tab] = +tr.dataset.tier; ui.openCell[tab] = null; rerender(); return; }
  if (t.closest('[data-cell-close]')) { ui.openCell[tab] = null; rerender(); return; }
  const c = t.closest('[data-cell]');
  if (c) {
    const key = c.dataset.cell, ti = +c.dataset.ti, cur = ui.openCell[tab];
    ui.openCell[tab] = cur && cur.key === key && cur.ti === ti ? null : { key, ti };
    if (ti !== (ui.sel[tab] ?? 0) && ui.openCell[tab]) ui.sel[tab] = ti; // 棒のタップはそのエリアを詳細にする
    ui.openDay[tab] = null;
    render().then(() => { if (ui.openCell[tab]) $('panel')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); });
    return;
  }
  const d = t.closest('[data-day]');
  if (d) {
    const v = +d.dataset.day; ui.openDay[tab] = ui.openDay[tab] === v ? null : v; ui.openCell[tab] = null;
    render().then(() => { if (ui.openDay[tab] != null) $('panel')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); });
  }
});
// role=button の要素は Enter / Space でも操作できるように
$('out').addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target.getAttribute('role') === 'button') { e.preventDefault(); e.target.click(); } });

$('fdays').value = String(cfg.fdays); $('pdays').value = String(cfg.pdays);
for (const id of ['fdays', 'pdays']) $(id).addEventListener('change', (e) => { cfg[id] = +e.target.value; saveConfig(cfg); clearCache(); rerender(); });

$('settings').addEventListener('change', (e) => {
  const res = applySetting(cfg, e.target); if (!res) return;
  saveConfig(cfg);
  if (res === 'refetch') clearCache(); else if (res.startsWith('refetch:')) delete cache[res.slice(8)];
  rerender();
});
$('settings').addEventListener('click', async (e) => {
  const id = e.target.id;
  if (id === 'cfgout') { const o = clone(cfg); delete o.pts; $('cfgjson').value = JSON.stringify(o); }
  else if (id === 'cfgcopy') { try { await navigator.clipboard.writeText($('cfgjson').value); $('cfgmsg').textContent = 'コピーしました。'; } catch { $('cfgmsg').textContent = 'コピーできませんでした。手で選択してコピーしてください。'; } }
  else if (id === 'cfgin') {
    try {
      const o = JSON.parse($('cfgjson').value); if (!o || typeof o !== 'object') throw new Error('形式が違います');
      for (const k of ['weights', 'wlong', 'bias', 'ensW']) if (o[k]) Object.assign(cfg[k], o[k]);
      if (o.thr) for (const a of Object.keys(cfg.thr)) Object.assign(cfg.thr[a], o.thr[a] || {});
      for (const k of Object.keys(o)) if (!['weights', 'wlong', 'bias', 'ensW', 'thr', 'pts'].includes(k) && k in DEF) cfg[k] = o[k];
      saveConfig(cfg); clearCache(); settingsUI(); $('cfgmsg').textContent = '読み込みました。'; rerender();
    } catch (err) { $('cfgmsg').textContent = '読み込めませんでした: ' + err.message; }
  }
  else if (id === 'reset') { cfg = clone(DEF); saveConfig(cfg); $('fdays').value = String(cfg.fdays); $('pdays').value = String(cfg.pdays); clearCache(); settingsUI(); rerender(); }
  else if (id === 'csvout') {
    const all = loadSnaps(); if (!all.length) { $('snapinfo').textContent = '保存した予報がありません。'; return; }
    const blob = new Blob(['﻿' + snapshotsToCSV(all.flatMap((x) => x.snaps))], { type: 'text/csv' });
    const a = document.createElement('a'), d = jst().toISOString();
    a.href = URL.createObjectURL(blob); a.download = `powder-forecast-${d.slice(0, 10).replace(/-/g, '')}.csv`;
    document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 5000);
  }
  else if (id === 'snapclear') { if (confirm('この端末に保存した予報をすべて消しますか？')) { clearSnaps(); $('snapinfo').textContent = snapInfo(); } }
});

$('help').innerHTML = HELP;
settingsUI();
rerender();
