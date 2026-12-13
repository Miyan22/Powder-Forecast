// 大きな JSON 同士の比較で、最初に違う場所だけを返す（巨大な差分表示を避ける）
export function firstDiff(a, b, path = '$', tol = 0) {
  if (typeof a === 'number' && typeof b === 'number') {
    if (a === b || Math.abs(a - b) <= tol) return null;
    return `${path}: ${a} != ${b}`;
  }
  if (a === b) return null;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return `${path}: ${JSON.stringify(a)?.slice(0, 200)} != ${JSON.stringify(b)?.slice(0, 200)}`;
  if (Array.isArray(a) !== Array.isArray(b)) return `${path}: 配列とオブジェクトの違い`;
  if (Array.isArray(a)) {
    if (a.length !== b.length) return `${path}: 長さ ${a.length} != ${b.length}`;
    for (let i = 0; i < a.length; i++) { const d = firstDiff(a[i], b[i], `${path}[${i}]`, tol); if (d) return d; }
    return null;
  }
  const ka = Object.keys(a).sort(), kb = Object.keys(b).sort();
  if (ka.join() !== kb.join()) return `${path}: キー [${ka}] != [${kb}]`;
  for (const k of ka) { const d = firstDiff(a[k], b[k], `${path}.${k}`, tol); if (d) return d; }
  return null;
}
