// 旧版（legacy/index.html）を実際の Open-Meteo につないで5スキー場を順に表示し、
// ページが送ったリクエストとその応答をそのまま tests/fixtures/openmeteo/<JST時刻>/ に保存する。
// 続けて、旧版が試さなかった代替の model id も1地点・短期間で確かめて idcheck.json に残す。
//   使い方: npm run capture   （NODE_USE_ENV_PROXY=1 で Node の fetch がプロキシを使う）
//           npm run capture:synthetic   （実 API の代わりに tools/synth-openmeteo.mjs の合成応答で同じものを作る）
import fs from 'node:fs';
import path from 'node:path';
import { openLegacy, waitRendered, FIXTURE_ROOT } from '../tests/legacy/harness.mjs';
import { synthResponse } from './synth-openmeteo.mjs';

const SYNTH = process.argv.includes('--synthetic');

const LAT2RESORT = { '36.858': 'kagura', '36.962': 'kandatsu', '37': 'maiko', '36.978': 'ishiuchi', '36.763': 'kawaba' };

// 合成データの「現在」は 2026-12-13 15:20 JST に固定
const t0 = SYNTH ? Date.UTC(2026, 11, 13, 6, 20) : Date.now();
const jst = new Date(t0 + 9 * 36e5).toISOString().slice(0, 16).replace(':', '');
const dir = path.join(FIXTURE_ROOT, SYNTH ? 'synthetic' : jst);
if (SYNTH) fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(dir, { recursive: true });

async function realFetch(url) {
  let last;
  for (let i = 0; i < 4; i++) {
    try {
      const res = await fetch(url);
      const body = await res.text();
      if (res.status === 429 || /limit exceeded/i.test(body)) throw Object.assign(new Error('rate limit: ' + body.slice(0, 200)), { fatal: true });
      return { status: res.status, body };
    } catch (e) {
      if (e.fatal) throw e;
      last = e;
      await new Promise((r) => setTimeout(r, 1000 * 2 ** i));
    }
  }
  throw last;
}

function fileFor(url) {
  const u = new URL(url);
  const q = u.searchParams;
  const resort = LAT2RESORT[q.get('latitude').split(',')[0]] || 'unknown';
  const model = q.get('models');
  if (u.hostname.startsWith('ensemble')) return `ensemble/${resort}/${model}.json`;
  const hourly = q.get('hourly');
  const kind = hourly.startsWith('snowfall') ? 'snow' : hourly.includes('1000hPa') ? 'upper' : 'upper850';
  return `forecast/${resort}/${model}.${kind}.json`;
}

const requests = new Map();
async function handleApi(url) {
  const r = SYNTH ? synthResponse(url, t0) : await realFetch(url);
  const file = fileFor(url);
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), r.body);
  let reason = null;
  if (r.status !== 200) { try { reason = JSON.parse(r.body).reason ?? null; } catch { reason = r.body.slice(0, 200); } }
  requests.set(url, { url, status: r.status, file, bytes: r.body.length, reason });
  return r;
}

const { page, errors, close } = await openLegacy({ handleApi, now: t0, inject: true });
const lists = await page.evaluate(() => ({
  resorts: window.__legacy.RESORTS.map((r) => ({ id: r.id, name: r.name })),
  models: window.__legacy.MODELS.map((m) => ({ key: m.id, ids: m.ids || [m.id] })),
  ens: window.__legacy.ENS.map((e) => ({ key: e.key, ids: e.ids })),
}));
for (const r of lists.resorts) {
  await page.click(`#tabs button[data-id="${r.id}"]`);
  await waitRendered(page, r.name);
  const stamp = await page.textContent('#stamp');
  console.log(r.id, stamp);
}
await close();

const manifest = {
  capturedAt: t0,
  capturedAtJST: new Date(t0 + 9 * 36e5).toISOString().replace('Z', '+09:00'),
  synthetic: SYNTH,
  note: (SYNTH ? '【合成データ】tools/synth-openmeteo.mjs が作った人工の応答。実際の天気ではない。' : '')
    + '旧版 legacy/index.html を初期設定（過去1日・先7日・アンサンブルあり）で5スキー場とも表示したときのリクエストと応答。テストはこの capturedAt に時計を固定して再生する。',
  pageErrors: errors,
  requests: [...requests.values()].sort((a, b) => a.file.localeCompare(b.file)),
};
fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 1));
console.log('saved', requests.size, 'responses to', dir);
if (errors.length) console.log('page errors:', errors);
if (SYNTH) process.exit(0);

// ---- 代替 id の確認（旧版は最初に取れた id で止まるので、残りの候補はここで直接確かめる） ----
const P = { latitude: '36.858', longitude: '138.722', elevation: '1700', timezone: 'Asia/Tokyo', forecast_days: '3' };
const SNOW = 'snowfall,precipitation,temperature_2m,relative_humidity_2m';
const UPPER = 'wind_speed_850hPa,wind_direction_850hPa,geopotential_height_850hPa,temperature_850hPa,temperature_700hPa,freezing_level_height';
const nonNull = (j) => {
  const h = j.hourly || {};
  return Object.fromEntries(Object.entries(h).filter(([k]) => k !== 'time').map(([k, v]) => [k, +(v.filter((x) => x != null).length / v.length).toFixed(3)]));
};
const idcheck = { checkedAt: new Date().toISOString(), point: P, forecast: [], ensemble: [] };
const ask = async (base, params) => {
  const url = base + new URLSearchParams(params);
  const { status, body } = await realFetch(url);
  let j = {};
  try { j = JSON.parse(body); } catch {}
  return { status, reason: j.reason ?? null, nonNull: status === 200 ? nonNull(j) : null, hours: j.hourly?.time?.length ?? null };
};
for (const m of lists.models) for (const id of m.ids) {
  idcheck.forecast.push({ key: m.key, id,
    snow: await ask('https://api.open-meteo.com/v1/forecast?', { ...P, models: id, hourly: SNOW }),
    upper: await ask('https://api.open-meteo.com/v1/forecast?', { ...P, models: id, wind_speed_unit: 'ms', hourly: UPPER }) });
}
for (const e of lists.ens) for (const id of e.ids) {
  const r = await ask('https://ensemble-api.open-meteo.com/v1/ensemble?', { ...P, models: id, hourly: 'precipitation,temperature_2m,relative_humidity_2m' });
  const keys = r.nonNull ? Object.keys(r.nonNull) : [];
  idcheck.ensemble.push({ key: e.key, id, status: r.status, reason: r.reason, hours: r.hours,
    members: keys.filter((k) => k.startsWith('precipitation')).length, sampleKeys: keys.slice(0, 4),
    nonNullMin: r.nonNull ? Math.min(...Object.values(r.nonNull)) : null });
}
fs.writeFileSync(path.join(dir, 'idcheck.json'), JSON.stringify(idcheck, null, 1));
console.log('idcheck saved');
