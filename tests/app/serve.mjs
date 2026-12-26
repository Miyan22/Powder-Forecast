// 新しい画面（index.html + src/）をヘッドレス Chromium で開く。API は合成応答か保存した応答
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { ROOT, OM_RE } from '../legacy/harness.mjs';
import { synthResponse } from '../../tools/synth-openmeteo.mjs';
import { sourceFetch } from '../src/helpers.mjs';

export const APP = 'https://app.local/Powder-Forecast/';
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json' };

/** source：'synthetic' または fixture 名。apiHook(url) が応答を返せばそれを使う（上限の再現など） */
export async function openApp({ source = 'synthetic', viewport = { width: 360, height: 800 }, deviceScaleFactor = 1, storage = {}, apiHook, fileHook } = {}) {
  const sf = sourceFetch(source);
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport, deviceScaleFactor });
  const page = await context.newPage();
  const errors = [];
  const apiLog = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  await page.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.startsWith(APP)) {
      let rel = decodeURIComponent(new URL(url).pathname.slice('/Powder-Forecast/'.length)) || 'index.html';
      if (rel.endsWith('/')) rel += 'index.html';
      const fh = fileHook && fileHook(rel); // リポジトリのファイルの代わりに返す内容（観測点の CSV など）
      if (fh != null) return route.fulfill({ status: 200, contentType: 'text/csv; charset=utf-8', body: fh });
      const f = path.join(ROOT, rel);
      if (!f.startsWith(ROOT) || !fs.existsSync(f)) return route.fulfill({ status: 404, body: 'not found' });
      return route.fulfill({ status: 200, contentType: TYPES[path.extname(f)] || 'application/octet-stream', body: fs.readFileSync(f) });
    }
    if (OM_RE.test(url)) {
      apiLog.push(url);
      const hooked = apiHook && apiHook(url);
      const r = hooked || (source === 'synthetic' ? synthResponse(url, sf.now) : await (async () => { const x = await sf.fetch(url); return { status: x.status, body: JSON.stringify(await x.json()) }; })());
      return route.fulfill({ status: r.status, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' }, body: r.body });
    }
    return route.abort();
  });
  await page.clock.setFixedTime(new Date(sf.now));
  if (Object.keys(storage).length) await page.addInitScript((s) => { for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v); }, storage);
  await page.goto(APP);
  return { browser, page, errors, apiLog, missing: sf.missing, close: () => browser.close() };
}

export async function waitApp(page, name) {
  await page.waitForFunction((n) => (document.getElementById('stamp')?.textContent || '').includes('取得・') && document.querySelector('#tabs button[aria-pressed=true]')?.textContent === n, name, { timeout: 60000 });
}
