// 物理量の計算（HANDOFF §2）。すべて純粋関数で、設定は引数で受け取る。

/** 湿球温度（Stull 2011 の近似。RH 5〜99% にクリップ、−20〜50℃で誤差±1℃程度） */
export function wetbulb(t, rh) {
  rh = Math.min(99, Math.max(5, rh));
  return t * Math.atan(0.151977 * Math.sqrt(rh + 8.313659)) + Math.atan(t + rh) - Math.atan(rh - 1.676331)
    + 0.00391838 * Math.pow(rh, 1.5) * Math.atan(0.023101 * rh) - 4.686035;
}

/** 雪の割合（0〜1）。判別温度が tsnow 以下で全部雪、train 以上で全部雨、間は直線。RH が無ければ気温で判別 */
export function snowFrac(cfg, t, rh) {
  const tj = cfg.tmode === 'wb' && rh != null ? wetbulb(t, rh) : t;
  return tj <= cfg.tsnow ? 1 : tj >= cfg.train ? 0 : (cfg.train - tj) / (cfg.train - cfg.tsnow);
}

/**
 * 雪水比。lin＝地上気温で直線（0℃→slr0、−10℃→slr10、それより低温は頭打ち）、
 * kuchera＝エリア標高〜600hPa と地上のうち最も暖かい気温 tcol から（Kuchera 法、4〜25）。
 * wind（m/s）を渡し cfg.windSlr が有効なら、v0 を超えた分だけ減らす：× max(0.6, 1 − 0.03×(風−v0))（HANDOFF §3-9）
 */
export function slrOf(cfg, t, tcol, wind = null) {
  let s;
  if (cfg.slrMode === 'kuchera' && tcol != null) {
    const tk = tcol + 273.15;
    s = Math.max(4, Math.min(25, tk > 271.16 ? 12 + 2 * (271.16 - tk) : 12 + (271.16 - tk)));
  } else {
    const k = Math.min(1, Math.max(0, -t / 10));
    s = cfg.slr0 + (cfg.slr10 - cfg.slr0) * k;
  }
  return s * windSlrFactor(cfg, wind);
}

export function windSlrFactor(cfg, wind) {
  if (!cfg.windSlr || wind == null) return 1;
  const v0 = +cfg.windV0 || 8;
  return wind > v0 ? Math.max(0.6, 1 - 0.03 * (wind - v0)) : 1;
}

/** 自前換算の雪（cm）＝ 降水mm × 雪の割合 ×（1 − 上空の暖気で溶ける割合）× 雪水比 ÷ 10 */
export function snowOwn(cfg, p, t, rh, tcol, wind = null, melt = 0) {
  if (p == null || t == null) return null;
  return p * snowFrac(cfg, t, rh) * (1 - (melt || 0)) * slrOf(cfg, t, tcol, wind) / 10;
}

/**
 * エリア標高より上の暖気層の「融解エネルギー」（正の面積、J/kg。Bourgouin 2000）。
 * lv：気圧面の [{z, t}]（海抜 m・℃）。標高 el の気温は気圧面から内挿（地上気温は使わない）。
 * 0℃を超える部分だけを g × ∫ T/(T+273.15) dz で積分する。気圧面が2つ未満なら null。
 */
export function meltEnergy(el, lv) {
  const pts = lv.filter((o) => o.z != null && o.t != null).sort((a, b) => a.z - b.z);
  if (pts.length < 2 || pts[pts.length - 1].z <= el) return null;
  // el の気温（範囲より下なら一番下の面の気温を使う）
  let prof;
  if (el <= pts[0].z) prof = [{ z: el, t: pts[0].t }, ...pts];
  else {
    const k = pts.findIndex((o) => o.z > el);
    const a = pts[k - 1], b = pts[k];
    prof = [{ z: el, t: a.t + (b.t - a.t) * (el - a.z) / (b.z - a.z) }, ...pts.slice(k)];
  }
  let pa = 0;
  for (let i = 1; i < prof.length; i++) {
    const a = prof[i - 1], b = prof[i];
    if (a.t <= 0 && b.t <= 0) continue;
    let dz = b.z - a.z, tm;
    if (a.t > 0 && b.t > 0) tm = (a.t + b.t) / 2;
    else { const hot = Math.max(a.t, b.t); dz *= hot / (hot - Math.min(a.t, b.t)); tm = hot / 2; } // 0℃をまたぐ区間は暖かい側だけ
    pa += 9.80665 * tm / (tm + 273.15) * dz;
  }
  return pa;
}

/**
 * 上空の暖気で雪が溶ける割合（0〜1）。cfg.warm が有効なとき、融解エネルギーが warmLo 以下で 0、warmHi 以上で 1、間は直線。
 * 既定の 5.6・13.2 J/kg は Bourgouin（2000）の「雪／混じり／雨」の境。地上付近の冷たい層で再凍結（凍雨・凍雨氷）しても雪とは数えない。
 */
export function meltFrac(cfg, pa) {
  if (!cfg.warm || pa == null) return 0;
  const lo = +cfg.warmLo, hi = +cfg.warmHi;
  return pa <= lo ? 0 : pa >= hi ? 1 : (pa - lo) / (hi - lo);
}

/**
 * 気圧面の気温と高度から 0℃ になる高さ（海抜 m）。lv：[{z, t}]。
 * 何度もまたぐ（逆転）ときは一番高い所。またがないときは、全層氷点下なら下の2面で下へ、全層プラスなら上の2面で上へ外挿（0未満は0）。
 */
export function freezeAt(lv) {
  const pts = lv.filter((o) => o.z != null && o.t != null).sort((a, b) => a.z - b.z);
  if (pts.length < 2) return null;
  for (let i = pts.length - 1; i > 0; i--) {
    const a = pts[i - 1], b = pts[i];
    if ((a.t >= 0) !== (b.t >= 0) || a.t === 0) return a.z + (0 - a.t) * (b.z - a.z) / (b.t - a.t);
  }
  const [a, b] = pts[0].t < 0 ? [pts[0], pts[1]] : [pts[pts.length - 2], pts[pts.length - 1]];
  const g = (b.t - a.t) / (b.z - a.z);
  if (g >= -1e-4) return pts[0].t < 0 ? 0 : null;
  return Math.max(0, a.z + (0 - a.t) / g);
}

/**
 * 推定雪線（海抜 m）：気圧面の気温が thr℃（既定 +1℃）になる高さ。これより下は雨・みぞれ、上は雪の目安。
 * 上空に暖かい層がある（逆転）ときは一番高い所（その下は落ちる途中で溶けるため）。求め方は freezeAt と同じ。
 */
export function snowLine(lv, thr = 1) {
  return freezeAt(lv.map((o) => ({ z: o.z, t: o.t == null ? null : o.t - thr })));
}

/** 気圧面の風を高さ el に内挿（u,v で線形、範囲外は端の面）。lv：[{z, s, d}]。戻り値 [風速, 風向（来る向き°）] */
export function windAt(el, lv) {
  const pts = lv.filter((o) => o.z != null && o.s != null && o.d != null).sort((a, b) => a.z - b.z);
  if (!pts.length) return [null, null];
  const uv = (o) => { const r = o.d * Math.PI / 180; return [o.s * Math.sin(r), o.s * Math.cos(r)]; };
  let u, v;
  if (el <= pts[0].z) [u, v] = uv(pts[0]);
  else if (el >= pts[pts.length - 1].z) [u, v] = uv(pts[pts.length - 1]);
  else {
    let i = 0;
    while (pts[i + 1].z < el) i++;
    const a = pts[i], b = pts[i + 1], k = (el - a.z) / (b.z - a.z), [ua, va] = uv(a), [ub, vb] = uv(b);
    u = ua + (ub - ua) * k; v = va + (vb - va) * k;
  }
  return [Math.hypot(u, v), (Math.atan2(u, v) * 180 / Math.PI + 360) % 360];
}

/** 南寄りの風（来る向き 135°〜247.5°）。かぐらの運休基準の切り替えに使う */
export const isSouth = (d) => d != null && d >= 135 && d < 247.5;

/** かぐらの運休リスクの段階（0 低・1 中・2 高）。k：エリア（tashiro/upper/mitsu）、v：そのエリアの高さの風速、d：風向 */
export function riskLevel(cfg, k, v, d) {
  if (v == null) return 0;
  const t = cfg.thr[k], s = isSouth(d);
  const w = s ? t.sW : t.oW, st = s ? t.sS : t.oS;
  return v >= st ? 2 : v >= w ? 1 : 0;
}

const DIR8 = ['北', '北東', '東', '南東', '南', '南西', '西', '北西'];
export const dir8 = (d) => (d == null ? '' : DIR8[Math.round((((d % 360) + 360) % 360) / 45) % 8]);

/**
 * 雪の型（HANDOFF §3-3）。d850：850hPa の風向（来る向き）、t850：850hPa 気温。
 * 西〜北寄り（225°〜15°）：T850 ≤ −6 冬型、−6〜−3 弱い冬型。南寄り（120°〜225°）かつ T850 > −3 暖気。東寄り（15°〜120°）東寄り。
 */
export function snowPattern(d850, t850) {
  if (d850 == null || t850 == null) return null;
  const d = ((d850 % 360) + 360) % 360;
  if (d >= 225 || d < 15) return t850 <= -6 ? 'winter' : t850 <= -3 ? 'weakWinter' : 'other';
  if (d >= 120) return t850 > -3 ? 'warm' : 'other';
  return 'east';
}
/** 基準に当てはまらない組み合わせ（西寄りで暖かい、南寄りで冷たい）は「その他」 */
export const PATTERN_LABEL = { winter: '冬型', weakWinter: '弱冬型', warm: '暖気', east: '東寄り', other: 'その他' };
