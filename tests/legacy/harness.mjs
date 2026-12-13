// 旧版（legacy/index.html）をヘッドレス Chromium で動かすための共通部品。
// - ページは http://legacy.local/ から配信したことにする（page.route で legacy/index.html を返す）
// - Open-Meteo への通信は handleApi に渡す（実通信して保存する／保存済みの応答を返す）
// - inject=true のとき、旧版のスクリプトの内部関数を window.__legacy に公開する
//   （legacy/index.html 自体は一切書き換えない。配信時に文字列を1か所足すだけ）
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const LEGACY_HTML = path.join(ROOT, 'legacy/index.html');
export const LEGACY_URL = 'http://legacy.local/index.html';
export const OM_RE = /^https:\/\/(api|ensemble-api)\.open-meteo\.com\//;

const INJECT_AT = 'settingsUI();render().catch(';
const EXPORTS = `window.__legacy={MODELS,ENS,RESORTS,DEF,KEY,get cfg(){return cfg},set cfg(v){cfg=v},cache,selTier,openDay,
 load,adjPrecip,series,total,ensHourly,windSeries,riskHourly,ensPeriods,wq,timelineHTML,tierHTML,windHTML,
 wetbulb,snowFrac,slrOf,snowOwn,freezeAt,windAt,W,useM,pr,omSnow,snowAt,tnum,nowJ,lvlA,isS,isOpenHour,point,clone};`;

export function legacySource({ inject }) {
  let src = fs.readFileSync(LEGACY_HTML, 'utf8');
  if (inject) {
    if (src.split(INJECT_AT).length !== 2) throw new Error('注入位置が見つからないか一意でない');
    src = src.replace(INJECT_AT, EXPORTS + INJECT_AT);
  }
  return src;
}

const CORS = { 'access-control-allow-origin': '*', 'content-type': 'application/json; charset=utf-8' };

/**
 * @param {object} o
 * @param {(url:string)=>Promise<{status:number, body:string}>} o.handleApi
 * @param {number} [o.now] 固定する現在時刻（ms）
 * @param {boolean} [o.inject]
 * @param {Record<string,string>} [o.storage] 起動前に入れる localStorage
 */
export async function openLegacy({ handleApi, now, inject = false, storage = {} }) {
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 390, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const html = legacySource({ inject });
  await page.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.startsWith('http://legacy.local/')) {
      if (url === LEGACY_URL) return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html });
      return route.fulfill({ status: 404, body: '' });
    }
    if (OM_RE.test(url)) {
      const { status, body } = await handleApi(url);
      return route.fulfill({ status, headers: CORS, body });
    }
    return route.abort(); // フォント等の外部通信はしない
  });
  if (now != null) await page.clock.setFixedTime(new Date(now));
  if (Object.keys(storage).length) {
    await page.addInitScript((s) => { for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v); }, storage);
  }
  await page.goto(LEGACY_URL);
  return { browser, page, errors, close: () => browser.close() };
}

/** 現在のタブの描画が終わるまで待つ */
export async function waitRendered(page, resortName) {
  await page.waitForFunction((name) => {
    const st = document.getElementById('stamp')?.textContent || '';
    const on = document.querySelector('#tabs button[aria-pressed=true]')?.textContent;
    return st.includes('取得・') && on === name;
  }, resortName, { timeout: 120000 });
}

/** 保存済みの応答（manifest.json）から API の代わりをする */
export function fixtureApi(dir) {
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const byUrl = new Map(manifest.requests.map((r) => [r.url, r]));
  const missing = [];
  const handle = async (url) => {
    const r = byUrl.get(url);
    if (!r) { missing.push(url); return { status: 599, body: JSON.stringify({ error: true, reason: 'fixture missing' }) }; }
    return { status: r.status, body: fs.readFileSync(path.join(dir, r.file), 'utf8') };
  };
  return { manifest, handle, missing };
}

export const FIXTURE_ROOT = path.join(ROOT, 'tests/fixtures/openmeteo');
/** いちばん新しい保存分 */
export function latestFixtureDir() {
  const ds = fs.readdirSync(FIXTURE_ROOT).filter((d) => fs.existsSync(path.join(FIXTURE_ROOT, d, 'manifest.json'))).sort();
  if (!ds.length) throw new Error('fixture がありません。npm run capture で取得してください');
  return path.join(FIXTURE_ROOT, ds[ds.length - 1]);
}
