// 取得した API 応答を tests/fixtures/openmeteo/<名前>/ に書き出す（capture スクリプトとスマホ取得の取り込みで共通）
import fs from 'node:fs';
import path from 'node:path';

const LAT2RESORT = { '36.858': 'kagura', '36.962': 'kandatsu', '37': 'maiko', '36.978': 'ishiuchi', '36.763': 'kawaba' };

/** URL → 保存するファイル名 */
export function fileFor(url) {
  const u = new URL(url);
  const q = u.searchParams;
  const resort = LAT2RESORT[(q.get('latitude') || '').split(',')[0]] || 'unknown';
  const model = q.get('models');
  if (u.hostname.startsWith('ensemble')) return `ensemble/${resort}/${model}.json`;
  const hourly = q.get('hourly') || '';
  if (hourly.includes('pressure_msl')) return `forecast/synoptic/${model}.json`;
  const kind = hourly.startsWith('snowfall') ? 'snow' : hourly.includes('1000hPa') ? 'upper' : 'upper850';
  return `forecast/${resort}/${model}.${kind}.json`;
}

export const jstName = (t) => new Date(t + 9 * 36e5).toISOString().slice(0, 16).replace(':', '');

/**
 * @param {string} dir 書き出し先（中身は消してから書く）
 * @param {{capturedAt:number, requests:{url:string,status:number,body:string}[], note:string, synthetic?:boolean,
 *          source?:string, pageErrors?:string[], idcheck?:object, extra?:object}} o
 */
export function writeFixture(dir, o) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const byUrl = new Map();
  for (const r of o.requests) byUrl.set(r.url, r); // 同じ URL は最後の応答
  const files = new Set();
  const list = [];
  for (const r of byUrl.values()) {
    const file = fileFor(r.url);
    if (files.has(file)) throw new Error('ファイル名が重複: ' + file);
    files.add(file);
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), r.body);
    let reason = null;
    if (r.status !== 200) { try { reason = JSON.parse(r.body).reason ?? null; } catch { reason = String(r.body).slice(0, 200); } }
    list.push({ url: r.url, status: r.status, file, bytes: r.body.length, reason });
  }
  const manifest = {
    capturedAt: o.capturedAt,
    capturedAtJST: new Date(o.capturedAt + 9 * 36e5).toISOString().replace('Z', '+09:00'),
    synthetic: !!o.synthetic,
    source: o.source || null,
    note: o.note,
    ...(o.extra || {}),
    pageErrors: o.pageErrors || [],
    requests: list.sort((a, b) => a.file.localeCompare(b.file)),
  };
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 1));
  if (o.idcheck) fs.writeFileSync(path.join(dir, 'idcheck.json'), JSON.stringify(o.idcheck, null, 1));
  return manifest;
}

export const FIXTURE_NOTE = '旧版 legacy/index.html を初期設定（過去1日・先7日・アンサンブルあり）で5スキー場とも表示したときのリクエストと応答。テストはこの capturedAt に時計を固定して再生する。';
