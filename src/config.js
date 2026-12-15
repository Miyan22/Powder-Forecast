// スキー場・モデル・初期設定（HANDOFF §1）
// ここにある値は旧版 legacy/index.html と同じ。変えるときは HANDOFF の決定事項とユーザーの確認に従う。

/**
 * 決定論モデル（Open-Meteo Forecast API）
 * id：設定（重み・補正）のキー。ids：雪系の取得で上から試す model id。
 * upperIds：上空系（気圧面）を別の id から取る場合（無ければ雪系で取れた id を使う）。
 * w：〜36時間先の重み、wl：72時間先以降の重み（間は直線）。
 */
export const MODELS = [
  { id: 'jma_msm', name: 'JMA MSM 5km', w: 4, wl: 2 }, // w：旧版は 3。2026-12-15 Mi の判断で少し上げた（12/14 夜のかぐらで MSM が現地とほぼ同じ。根拠は1晩、仮）
  { id: 'jma_gsm', name: 'JMA GSM', w: 1, wl: 1 },
  // ecmwf_ifs（HRES 9km）は気圧面の値を返さない（2026-12-14 確認）→ 上空だけ ecmwf_ifs025 から取る（ユーザー了承済み）
  { id: 'ecmwf_ifs025', ids: ['ecmwf_ifs', 'ecmwf_ifs025'], upperIds: ['ecmwf_ifs025'], name: 'ECMWF IFS', w: 2, wl: 3 },
  { id: 'icon_seamless', name: 'DWD ICON', w: 1, wl: 1 },
  { id: 'gfs_seamless', name: 'NOAA GFS', w: 1, wl: 1 },
  { id: 'gem_seamless', name: 'CMC GEM', w: 0.5, wl: 0.5 },
  { id: 'meteofrance_seamless', name: 'Météo-France', w: 1, wl: 0.5 },
  { id: 'ukmo_seamless', name: 'UKMO', w: 1, wl: 1 },
  { id: 'ecmwf_aifs025_single', name: 'ECMWF AIFS (AI)', w: 1, wl: 1.5 },
  { id: 'cma_grapes_global', name: 'CMA GRAPES', w: 0.5, wl: 0.5 },
  // gfs_aigfs025 は無効な id（2026-12-14 確認）。旧版と同じ並びのまま残す
  { id: 'ncep_aigfs025', ids: ['ncep_aigfs025', 'gfs_aigfs025'], name: 'NOAA AIGFS (AI)', w: 0.5, wl: 1 },
];

/** 旧版と同じ取得（ECMWF の上空も ecmwf_ifs から）。回帰テスト用 */
export const MODELS_LEGACY = MODELS.map(({ upperIds, ...m }) => m);

/** アンサンブル（Open-Meteo Ensemble API）。ids は上から試す。w は系統の重み（系統内メンバーで等分） */
export const ENS = [
  { key: 'ecmwf', name: 'ECMWF ENS', ids: ['ecmwf_ifs025'], w: 1 },
  { key: 'gfs', name: 'GFS ENS', ids: ['gfs025', 'gfs_seamless'], w: 1 },
  { key: 'icon', name: 'ICON-EPS', ids: ['icon_seamless', 'icon_global'], w: 1 },
  { key: 'gem', name: 'GEM ENS', ids: ['gem_global'], w: 0.5 },
];

/** スキー場とエリア（上→下の3段）。座標は地図から拾った概算 */
export const RESORTS = [
  { id: 'kagura', name: 'かぐら', wind: true, tiers: [
    { name: 'かぐら上部〜5ロマ', short: '上部', risk: 'upper', range: '1,550〜1,845m', el: 1700, lat: 36.858, lon: 138.722 },
    { name: '田代〜かぐら下部', short: '田代', risk: 'tashiro', range: '1,050〜1,450m', el: 1300, lat: 36.866, lon: 138.752 },
    { name: 'みつまた', short: 'みつまた', risk: 'mitsu', range: '625〜1,055m', el: 900, lat: 36.885, lon: 138.795 }] },
  { id: 'kandatsu', name: '神立', tiers: [
    { name: 'トップ', range: '山頂', el: 1000, lat: 36.962, lon: 138.858 },
    { name: 'ミドル', range: '中腹', el: 730, lat: 36.963, lon: 138.850 },
    { name: 'ボトム', range: 'ベース', el: 460, lat: 36.964, lon: 138.842 }] },
  { id: 'maiko', name: '舞子', tiers: [
    { name: 'トップ', range: 'ゴンドラ山頂', el: 920, lat: 37.000, lon: 138.815 },
    { name: 'ミドル', range: '中腹', el: 590, lat: 37.003, lon: 138.825 },
    { name: 'ボトム', range: 'ベース', el: 260, lat: 37.006, lon: 138.835 }] },
  { id: 'ishiuchi', name: '石打丸山', tiers: [
    { name: 'トップ', range: '山頂', el: 920, lat: 36.978, lon: 138.797 },
    { name: 'ミドル', range: '中腹', el: 590, lat: 36.981, lon: 138.806 },
    { name: 'ボトム', range: 'ベース', el: 256, lat: 36.984, lon: 138.815 }] },
  { id: 'kawaba', name: '川場', tiers: [
    { name: 'クリスタル山頂', range: 'クリスタルエクスプレス山頂', el: 1870, lat: 36.763, lon: 139.133 },
    { name: '白鳥山頂', range: '白鳥エクスプレス山頂', el: 1620, lat: 36.753, lon: 139.136 },
    { name: '山麓', range: 'カワバシティ', el: 1250, lat: 36.743, lon: 139.141 }] },
];

/** 取得する気圧面 */
export const LEVELS = [1000, 975, 950, 925, 900, 850, 800, 700, 600];

/** かぐらの運休リスクのエリア：[risk キー, 名前, 短い名前] */
export const AREAS = [['tashiro', '田代', '田代'], ['upper', 'かぐら上部', '上部'], ['mitsu', 'みつまた', 'みつ']];
/** 営業時間（この間の時刻だけ運休リスクを判定） */
export const OPEN = [8, 17];
/** 推定雪線に使う気温（℃）。+1℃ の高さ（仮。実績で決める） */
export const SNOWLINE_T = 1;

/**
 * 気圧配置の指標（HANDOFF §3-4）。GFS の格子点値。
 * 東西気圧差＝西(38N,130E) − 東(38N,146E) の海面更正気圧。500hPa 高度は 38N,138E。シベリア側は 46N,130E。
 */
export const SYNOPTIC = {
  model: 'gfs_seamless',
  points: [
    { key: 'west', lat: 38, lon: 130 },
    { key: 'east', lat: 38, lon: 146 },
    { key: 'center', lat: 38, lon: 138 },
    { key: 'siberia', lat: 46, lon: 130 },
  ],
};

/** 初期設定。保存キー yuzawa-snow-v2 の形は旧版と同じ（旧版の保存設定をそのまま読める）。新しい項目は末尾 */
export const DEF = {
  view: 'tl', prMode: 'mean', orog: 0, fdays: 7, pdays: 1, method: 'own', tmode: 'wb',
  thr: { tashiro: { sW: 8, sS: 11, oW: 13, oS: 17 }, upper: { sW: 10, sS: 13, oW: 12, oS: 16 }, mitsu: { sW: 13, sS: 17, oW: 15, oS: 19 } },
  slr0: 7, slr10: 15, slrMode: 'lin', tsnow: 0, train: 1.5,
  weights: Object.fromEntries(MODELS.map((m) => [m.id, m.w])),
  wlong: Object.fromEntries(MODELS.map((m) => [m.id, m.wl])),
  bias: Object.fromEntries(MODELS.map((m) => [m.id, 1])),
  ens: true, ensW: Object.fromEntries(ENS.map((e) => [e.key, e.w])), pthr: 5, pts: {},
  // ここから新しい項目（HANDOFF §3）
  windSlr: false, windV0: 8, // 風による雪水比の減衰（初期値オフ）
  warm: true, warmLo: 5.6, warmHi: 13.2, // 上空の暖気で雪が溶ける判定（Bourgouin 2000 の境。J/kg。Mi 承認で初期値オン、境は仮）
  autoSave: true, // 表示した予報をブラウザに保存
  rev: 2, // 初期値の版。保存済みの設定に、初期値の変更を反映するのに使う（DEF_CHANGES）
};

/**
 * 初期値の変更。保存済みの設定がその版より古く、値が古い初期値のままなら新しい初期値にする
 * （Mi が自分で変えた値はそのまま）。
 */
export const DEF_CHANGES = [
  { rev: 2, group: 'weights', key: 'jma_msm', from: 3, to: 4 }, // 2026-12-15 MSM の重み 3→4
];

export const STORAGE_KEY = 'yuzawa-snow-v2';

export const clone = (o) => JSON.parse(JSON.stringify(o));

/** 保存された設定を初期値に重ねる（旧版と同じ重ね方） */
export function mergeConfig(saved) {
  const c = clone(DEF);
  if (!saved || typeof saved !== 'object') return c;
  const s = clone(saved);
  for (const k of ['weights', 'wlong', 'bias', 'ensW']) { Object.assign(c[k], s[k] || {}); delete s[k]; }
  if (s.thr) { for (const a of Object.keys(c.thr)) Object.assign(c.thr[a], s.thr[a] || {}); delete s.thr; }
  const rev = +s.rev || 1;
  Object.assign(c, s);
  for (const ch of DEF_CHANGES) if (rev < ch.rev && c[ch.group][ch.key] === ch.from) c[ch.group][ch.key] = ch.to;
  c.rev = DEF.rev;
  return c;
}

/** エリアの代表点（設定で上書きできる） */
export const point = (cfg, r, i) => Object.assign({}, r.tiers[i], (cfg.pts[r.id] || [])[i] || {});
