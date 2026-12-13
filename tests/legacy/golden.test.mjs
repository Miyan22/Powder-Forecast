// 旧版（legacy/index.html）を保存済みの API 応答で動かし、tests/golden/legacy/ の正解値と一致することを確かめる。
// この正解値が、作り直した新しいコードの「機能を減らさない」基準になる（フェーズ3以降で同じ正解値と比べる）。
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { extractAll, extractFunctions, listSources, goldenPath, GOLDEN_ROOT, VARIANTS } from './extract.mjs';
import { firstDiff } from './diff.mjs';

const norm = (o) => JSON.parse(JSON.stringify(o)); // -0 と 0 などを JSON と同じ扱いに
const sources = listSources().filter((s) => fs.existsSync(goldenPath(s, 'default')));

describe.each(sources)('旧版の計算結果: %s', (source) => {
  let run;
  beforeAll(async () => { run = await extractAll(source); });

  it('ページのエラーがなく、保存していない URL を要求しない', () => {
    expect(run.jsErrors).toEqual([]);
    expect(run.missing).toEqual([]);
  });

  it.each(Object.keys(VARIANTS))('設定 %s が正解値と一致', (v) => {
    const golden = JSON.parse(fs.readFileSync(goldenPath(source, v), 'utf8'));
    expect(firstDiff(norm(run.result[v]), golden)).toBeNull();
  });
});

it('物理・補助関数が正解値と一致', async () => {
  const golden = JSON.parse(fs.readFileSync(path.join(GOLDEN_ROOT, 'functions.json'), 'utf8'));
  expect(firstDiff(norm(await extractFunctions()), golden)).toBeNull();
});
