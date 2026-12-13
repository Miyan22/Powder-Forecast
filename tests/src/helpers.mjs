// src/ のテスト用：保存した応答（または合成応答）を fetch の代わりに返す
import fs from 'node:fs';
import path from 'node:path';
import { FIXTURE_ROOT } from '../legacy/harness.mjs';
import { synthResponse } from '../../tools/synth-openmeteo.mjs';
import { SYNTH_NOW } from '../legacy/extract.mjs';

const resp = ({ status, body }) => ({ ok: status >= 200 && status < 300, status, json: async () => JSON.parse(body) });

/** source：'synthetic' または tests/fixtures/openmeteo/<名前>。戻り値 {fetch, missing, now} */
export function sourceFetch(source) {
  const missing = [];
  if (source === 'synthetic') return { now: SYNTH_NOW, missing, fetch: async (url) => resp(synthResponse(url, SYNTH_NOW)) };
  const dir = path.isAbsolute(source) ? source : path.join(FIXTURE_ROOT, source);
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const by = new Map(m.requests.map((r) => [r.url, r]));
  return {
    now: m.capturedAt, missing,
    fetch: async (url) => {
      const r = by.get(url);
      if (!r) { missing.push(url); return resp({ status: 599, body: JSON.stringify({ error: true, reason: 'fixture missing' }) }); }
      return resp({ status: r.status, body: fs.readFileSync(path.join(dir, r.file), 'utf8') });
    },
  };
}
