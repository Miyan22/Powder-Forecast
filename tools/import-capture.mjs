// スマホの capture.html で保存したファイル（.json.gz / .json）を tests/fixtures/openmeteo/<JST時刻>/ に取り込む。
//   node tools/import-capture.mjs <ファイル>
// 続けて node tools/make-legacy-golden.mjs <JST時刻> で正解値を作る。
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { writeFixture, jstName, FIXTURE_NOTE } from './fixture-io.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function readBundle(file) {
  let buf = fs.readFileSync(file);
  if (buf[0] === 0x1f && buf[1] === 0x8b) buf = zlib.gunzipSync(buf);
  const b = JSON.parse(buf.toString('utf8'));
  if (b.format !== 'powder-forecast-capture/1') throw new Error('形式が違います: ' + b.format);
  return b;
}

export function importBundle(b, { fixtureRoot = path.join(ROOT, 'tests/fixtures/openmeteo'), name } = {}) {
  const legacySha = crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, 'legacy/index.html'))).digest('hex');
  const shaMatch = b.indexSha256 === legacySha;
  const limited = b.requests.filter((r) => /limit exceeded/i.test(r.body));
  if (limited.length) throw new Error(`利用上限の応答が ${limited.length} 件含まれています`);
  const dir = path.join(fixtureRoot, name || jstName(b.capturedAt));
  const manifest = writeFixture(dir, {
    capturedAt: b.capturedAt, requests: b.requests, source: 'capture.html',
    note: FIXTURE_NOTE + ' スマホのブラウザで capture.html を使って取得。',
    extra: { userAgent: b.userAgent, finishedAt: b.finishedAt, indexSha256: b.indexSha256, indexMatchesLegacy: shaMatch },
    idcheck: b.idcheck,
  });
  return { dir, manifest, shaMatch };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const file = process.argv[2];
  if (!file) { console.error('使い方: node tools/import-capture.mjs <ファイル>'); process.exit(1); }
  const { dir, manifest, shaMatch } = importBundle(readBundle(file));
  console.log('取り込み:', dir, manifest.requests.length, '件', '失敗', manifest.requests.filter((r) => r.status !== 200).length, '件');
  if (!shaMatch) console.warn('注意: 取得時の index.html が legacy/index.html と一致しません。本番が旧版から変わった後の取得か、配信側の違い。再生して URL が揃うかで確かめること');
}
