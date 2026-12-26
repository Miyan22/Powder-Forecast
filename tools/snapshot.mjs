// 予報のスナップショットを保存する（GitHub Actions の snapshot.yml から1日2回。HANDOFF §5.2, §5.3）
//   data/forecast/snapshots/YYYY-MM-DD_HH.json … 発行時刻（JST）ごとの予報（全スキー場・全エリア・時間帯×モデル）
//   data/latest.json                         … Muse などの読み手向けの要約（毎回作り直す）
// 計算はページと同じ src/ を使い、設定は初期値（weights.json はまだ無い）。
// Open-Meteo の1分あたりの上限（1スキー場 約150回ぶん、4スキー場で 600回/分）を避けるため、スキー場ごとに間をあける。
// 1分の上限にかかったらそのスキー場を取り直し、1時間・1日の上限なら残りをやめる（次回に回す）。
//
//   node tools/snapshot.mjs [--out data] [--gap 62000] [--slot 18:23] [--fixture <名前|synthetic>]
//   --slot は定期実行の予定時刻（JST）。その枠の分が保存済みなら何もしない（手動・Claude からの起動では付けない）
//   --fixture は保存した応答で動かす（テスト用。時計もその取得時刻に固定）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEF, MODELS, ENS, RESORTS, clone } from '../src/config.js';
import { loadResort, fetchSynoptic } from '../src/fetch.js';
import * as A from '../src/aggregate.js';
import { buildSnapshot, buildLatest } from '../src/snapshot.js';

const H = 36e5;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 取得エラーの文言のうち、上限によるもの */
const limitKind = (msg) => (/minutely/i.test(msg) ? 'minute' : /hourly|daily|limit exceeded/i.test(msg) ? 'long' : null);
const errorsOf = (d) => [...Object.values(d.models), ...Object.values(d.ens)].filter((x) => !x.ok).map((x) => x.err);

/**
 * @param {{fetchFn:Function, nowMs:number, gap?:number, log?:Function, sleepFn?:Function}} o
 *   nowMs は実時刻（UTC の ms）。戻り値 {issuedMs, ctxs, failed, results}
 */
export async function collect({ fetchFn, nowMs, gap = 62000, log = console.log, sleepFn = sleep }) {
  const cfg = clone(DEF);
  const now = A.nowJ(nowMs); // JST を UTC として数えた「今の時刻（時）」。ページと同じ
  let synoptic = null, synopticErr = null;
  try { synoptic = await fetchSynoptic(fetchFn, cfg); } catch (e) { synopticErr = e.message; log(`気圧配置：取得失敗（${e.message}）`); }
  const ctxs = [], failed = [], results = {};
  let stop = null;
  for (let i = 0; i < RESORTS.length; i++) {
    const r = RESORTS[i];
    if (stop) { failed.push({ resort: r.id, reason: stop }); continue; }
    let data;
    for (let attempt = 0; ; attempt++) {
      if (i > 0 || attempt > 0) await sleepFn(gap);
      data = await loadResort(fetchFn, cfg, r, { models: MODELS, ens: ENS, synoptic: false });
      const kinds = errorsOf(data).map(limitKind).filter(Boolean);
      if (kinds.includes('long')) { stop = errorsOf(data).find((e) => limitKind(e) === 'long'); break; }
      if (kinds.includes('minute') && attempt < 2) { log(`${r.name}：1分あたりの上限 → 取り直し`); continue; }
      break;
    }
    const okModels = MODELS.filter((m) => data.models[m.id]?.ok).map((m) => m.id);
    const okEns = ENS.filter((e) => data.ens[e.key]?.ok).map((e) => e.key);
    results[r.id] = { models: okModels, ens: okEns, errors: Object.fromEntries([...Object.entries(data.models), ...Object.entries(data.ens)].filter(([, x]) => !x.ok).map(([k, x]) => [k, x.err])) };
    if (stop || !okModels.length) { failed.push({ resort: r.id, reason: stop || errorsOf(data)[0] || '取得失敗' }); log(`${r.name}：失敗（${failed.at(-1).reason}）`); continue; }
    data.synoptic = synoptic;
    data.synopticErr = synopticErr;
    ctxs.push(A.makeCtx({ cfg, now, r, data, models: MODELS, ens: ENS }));
    log(`${r.name}：${okModels.length}/${MODELS.length} モデル・ENS ${okEns.length}/${ENS.length}`);
  }
  return { issuedMs: nowMs, ctxs, failed, results, synopticErr };
}

/**
 * Node の fetch は同じホストへの同時接続を絞らない（ブラウザは自動で絞る）。Open-Meteo は同時に多いと
 * "Too many concurrent requests" を返し、接続が切れて "fetch failed" にもなるので、同時数を絞って再試行する。
 */
export function politeFetch(baseFetch, { concurrency = 4, retries = 3, wait = (i) => 2000 * (i + 1), sleepFn = sleep } = {}) {
  let active = 0;
  const queue = [];
  const acquire = () => new Promise((res) => { if (active < concurrency) { active++; res(); } else queue.push(res); });
  const release = () => { const next = queue.shift(); if (next) next(); else active--; };
  return async (url) => {
    await acquire();
    try {
      for (let i = 0; ; i++) {
        let res, body;
        try { res = await baseFetch(url); body = await res.text(); } catch (e) {
          if (i < retries) { await sleepFn(wait(i)); continue; }
          throw e;
        }
        if (/too many concurrent/i.test(body) && i < retries) { await sleepFn(wait(i)); continue; }
        return new Response(body, { status: res.status, headers: { 'content-type': 'application/json' } });
      }
    } finally { release(); }
  };
}

const jstStamp = (ms) => new Date(ms + 9 * H).toISOString();

/** 取得結果をファイルに書く。全スキー場が失敗なら何も書かずに false */
export function writeOutputs(outDir, { issuedMs, ctxs, failed, results, synopticErr }) {
  if (!ctxs.length) return false;
  const j = jstStamp(issuedMs);
  const name = `${j.slice(0, 10)}_${j.slice(11, 13)}.json`;
  const snapDir = path.join(outDir, 'forecast', 'snapshots');
  fs.mkdirSync(snapDir, { recursive: true });
  const snapshots = ctxs.flatMap((ctx) => buildSnapshot(ctx, { issuedMs, hours: 72 }));
  const snap = { format: 'powder-forecast-snapshot/1', issued: j.slice(0, 16) + '+09:00', settings: 'default', failed, sources: results, synoptic_error: synopticErr, snapshots };
  fs.writeFileSync(path.join(snapDir, name), JSON.stringify(snap));

  // latest.json：失敗したスキー場は前回の値を残し、いつの値かを書く
  const latestPath = path.join(outDir, 'latest.json');
  const latest = buildLatest(ctxs, { issuedMs });
  let prev = null;
  try { prev = JSON.parse(fs.readFileSync(latestPath, 'utf8')); } catch {}
  for (const f of failed) {
    const old = prev?.resorts?.[f.resort];
    if (old) latest.resorts[f.resort] = { ...old, stale: true, issued: old.issued || prev.issued };
  }
  latest.failed = failed;
  latest.snapshot = `data/forecast/snapshots/${name}`;
  fs.writeFileSync(latestPath, JSON.stringify(latest, null, 1) + '\n');
  return name;
}

/**
 * 定期実行の予備用：予定の枠（slot、JST の "HH:MM"）の分がもう保存済みなら、そのファイル名を返す（＝何もしなくてよい）。
 * GitHub の定期実行は何時間も遅れて始まるので、「直近○時間」ではなく、いちばん近い過去の枠の90分前以降に
 * 保存されたものがあるかで判断する。失敗したスキー場が残っている保存は、保存済みとみなさない。
 */
export function savedForSlot(outDir, nowMs, slot) {
  const m = /^(\d{2}):(\d{2})$/.exec(slot || '');
  if (!m) return null;
  const dir = path.join(outDir, 'forecast', 'snapshots');
  if (!fs.existsSync(dir)) return null;
  const last = fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}_\d{2}\.json$/.test(f)).sort().at(-1);
  if (!last) return null;
  const j = JSON.parse(fs.readFileSync(path.join(dir, last), 'utf8'));
  const day = Math.floor((nowMs + 9 * H) / (24 * H)) * 24 * H - 9 * H; // JST の今日の 0時（実時刻）
  let at = day + (+m[1] * 60 + +m[2]) * 6e4;
  if (at > nowMs) at -= 24 * H;
  return Date.parse(j.issued) >= at - 1.5 * H && !(j.failed || []).length ? last : null;
}

async function main() {
  const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, all) => (x.startsWith('--') ? [...a, [x.slice(2), all[i + 1]]] : a), []));
  const outDir = path.resolve(args.out || 'data');
  let fetchFn = politeFetch((url) => fetch(url)), nowMs = Date.now(), gap = +(args.gap ?? 62000);
  if (args.fixture) {
    const { sourceFetch } = await import('../tests/src/helpers.mjs');
    const sf = sourceFetch(args.fixture);
    fetchFn = sf.fetch; nowMs = sf.now; gap = 0;
  }
  const saved = savedForSlot(outDir, nowMs, args.slot);
  if (saved) { console.log(`${args.slot} の分は保存済み（${saved}）。何もしません`); return; }
  const res = await collect({ fetchFn, nowMs, gap });
  const name = writeOutputs(outDir, res);
  if (!name) { console.log('全スキー場で取得失敗。何も書きません（次回に回す）'); return; }
  console.log(`保存：${path.relative(process.cwd(), outDir)}/forecast/snapshots/${name}・latest.json（失敗 ${res.failed.length}）`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((e) => { console.error(e); process.exitCode = 1; });
}
