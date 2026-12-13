// 旧版の計算結果を tests/golden/legacy/ に書き出す（回帰テストの正解値）。
//   node tools/make-legacy-golden.mjs            … すべての元（synthetic と保存した実応答）
//   node tools/make-legacy-golden.mjs synthetic  … 指定した元だけ
// 正解値は旧版 legacy/index.html から作る。旧版は今後変更しないので、作り直すのは新しい元を足したときだけ。
import fs from 'node:fs';
import path from 'node:path';
import { extractAll, extractFunctions, listSources, goldenPath, GOLDEN_ROOT } from '../tests/legacy/extract.mjs';

const want = process.argv.slice(2);
const sources = want.length ? want : listSources();
for (const src of sources) {
  const t = Date.now();
  const { result, jsErrors, missing } = await extractAll(src);
  if (jsErrors.length) throw new Error(`${src}: ページのエラー ${jsErrors.join(' / ')}`);
  if (missing.length) throw new Error(`${src}: 保存していない URL への要求 ${missing.length} 件: ${missing[0]}`);
  for (const [v, obj] of Object.entries(result)) {
    const p = goldenPath(src, v);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(obj));
  }
  console.log(src, Object.keys(result).length, 'variants', ((Date.now() - t) / 1000).toFixed(1) + 's');
}
if (!want.length || want.includes('functions')) {
  fs.writeFileSync(path.join(GOLDEN_ROOT, 'functions.json'), JSON.stringify(await extractFunctions(), null, 1));
  console.log('functions.json');
}
