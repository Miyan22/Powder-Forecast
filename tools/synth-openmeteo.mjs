// 合成の Open-Meteo 応答。実 API の代わりではなく、旧版の分岐（id の代替、上空系の失敗→850hPa のみ、
// モデルの取得失敗、接尾辞つきのキー、途中で切れるモデル、欠測、気温の逆転、南風・冬型）を必ず通すための人工データ。
// URL のパラメータから決定的に作る（同じ URL なら同じ応答）。

const H = 36e5;
const LEVELS = [1000, 975, 950, 925, 900, 850, 800, 700, 600];
const ZSTD = { 1000: 110, 975: 320, 950: 540, 925: 770, 900: 990, 850: 1460, 800: 1950, 700: 3010, 600: 4210 };

// 失敗させる id（旧版の代替リストを通すため）
const FAIL = {
  ecmwf_ifs: 'Invalid model',          // → ecmwf_ifs025 に代替
  ncep_aigfs025: 'Invalid model',      // → gfs_aigfs025 に代替
  cma_grapes_global: 'Invalid model',  // 代替なし → 取得失敗の表示
  gfs025: 'Invalid model',             // ensemble: → gfs_seamless
};
// 上空系の全層リクエストだけ失敗させる（→ 850hPa のみの再リクエスト）
const UPPER_FAIL = new Set(['gfs_aigfs025']);
// 予報の長さ（時間）。これより先は null
const SPAN = { jma_msm: 4 * 24 + 3, meteofrance_seamless: 4 * 24, ukmo_seamless: 7 * 24, gfs_aigfs025: 10 * 24 };
// 応答のキーにモデル名の接尾辞を付けるモデル
const SUFFIX = new Set(['icon_seamless', 'gem_global']);
// 湿度を返さないモデル
const NO_RH = new Set(['gfs_aigfs025']);
// 0℃高度を返さないモデル（気圧面から内挿させる）
const NO_FL = new Set(['ukmo_seamless', 'ecmwf_aifs025_single', 'gfs_aigfs025']);
const ENS_MEMBERS = { ecmwf_ifs025: 21, gfs_seamless: 11, icon_seamless: 13, gem_global: 9 };

function hash(s) { let h = 2166136261; for (const c of s) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const r1 = (v) => Math.round(v * 10) / 10;

// 天気の筋書き：時刻（JST を UTC として数えた ms）→ 大気の状態
// 基準日 day0 からの時間 h で、南岸低気圧 → 寒冷前線 → 冬型 → 晴れ → 暖気の雨 → 弱い冬型 の順に並べる
function scene(h) {
  const bump = (c, w) => Math.exp(-(((h - c) / w) ** 2));
  const precip = 1.8 * bump(30, 8) + 2.6 * bump(52, 10) + 1.2 * bump(66, 14) + 0.15 * bump(100, 6) + 2.2 * bump(150, 8) + 1.0 * bump(180, 12);
  const t850 = -2 + 3 * bump(30, 12) - 9 * bump(62, 18) - 4 * bump(80, 30) + 7 * bump(150, 14) - 6 * bump(185, 20) + 1.5 * Math.sin(h / 24 * 2 * Math.PI);
  // 風向（来る向き）：南寄り → 西 → 北西 → 南西 → 南 → 北西
  const dir = h < 40 ? 170 : h < 60 ? 250 : h < 110 ? 300 : h < 140 ? 220 : h < 165 ? 190 : 310;
  const spd850 = 8 + 10 * bump(52, 12) + 8 * bump(150, 10) + 4 * bump(75, 20);
  const inversion = h > 95 && h < 125; // 晴れて冷え込む時間帯は下層に逆転
  return { precip, t850, dir, spd850, inversion };
}

function seriesFor({ model, member = null, lat, el, times, day0, spanH }) {
  const seed = hash(`${model}|${member}|${lat}`);
  const rnd = rng(seed);
  const mf = 0.7 + (hash(model + (member ?? '')) % 60) / 100; // モデル・メンバーごとの降水の多さ
  const tf = ((hash('t' + model + (member ?? '')) % 30) - 15) / 10; // 気温の癖 ±1.5℃
  const shift = ((hash('s' + model + (member ?? '')) % 7) - 3); // 時間のずれ ±3h
  const out = { precipitation: [], temperature_2m: [], relative_humidity_2m: [], snowfall: [], lv: [], fl: [] };
  times.forEach((ts, i) => {
    const t = Date.UTC(+ts.slice(0, 4), +ts.slice(5, 7) - 1, +ts.slice(8, 10), +ts.slice(11, 13));
    const h = (t - day0) / H;
    if (spanH != null && h > spanH) {
      for (const k of ['precipitation', 'temperature_2m', 'relative_humidity_2m', 'snowfall', 'fl']) out[k].push(null);
      out.lv.push(null);
      return;
    }
    const s = scene(h + shift);
    let p = s.precip * mf * (0.6 + 0.8 * rnd());
    if (p < 0.12) p = 0;
    // 欠測を少し混ぜる（Météo-France の降水だけ）
    const pv = model === 'meteofrance_seamless' && i % 37 === 5 ? null : r1(p);
    // 地上気温：850hPa の気温から高さで換算（逆転時は下層が冷たい）
    const t850 = s.t850 + tf;
    let T = t850 + 6.5 * (1460 - el) / 1000;
    if (s.inversion && el < 1200) T -= 4 * (1200 - el) / 1000;
    T += (rnd() - 0.5) * 0.8;
    const rh = Math.min(100, Math.round(p > 0 ? 92 + rnd() * 7 : 55 + rnd() * 25));
    out.precipitation.push(pv);
    out.temperature_2m.push(r1(T));
    out.relative_humidity_2m.push(rh);
    out.snowfall.push(pv == null ? null : r1(T < 1 ? pv * 0.7 : 0) );
    // 気圧面
    const lv = {};
    for (const L of LEVELS) {
      const z = ZSTD[L] + 8 * t850 + (rnd() - 0.5) * 10;
      let tl = t850 - 6.5 * (z - 1460) / 1000;
      if (s.inversion && L >= 925) tl -= 8 * (L - 900) / 100; // 下層を冷やして0℃を2回またがせる
      const sp = Math.max(0.5, s.spd850 * (0.4 + 0.6 * z / 1460) + (rnd() - 0.5));
      const dr = (s.dir + (L < 850 ? 15 : L > 900 ? -20 : 0) + 360) % 360;
      lv[L] = { s: r1(sp), d: Math.round(dr), z: Math.round(z), t: r1(tl) };
    }
    out.lv.push(lv);
    out.fl.push(Math.max(0, Math.round(1460 + t850 / 6.5 * 1000)));
  });
  return out;
}

function timeAxis(now, pastDays, fcDays) {
  const d = new Date(now + 9 * H);
  const day0 = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const start = day0 - pastDays * 24 * H;
  const n = (pastDays + fcDays) * 24;
  const iso = (t) => new Date(t).toISOString().slice(0, 16);
  return { day0, times: [...Array(n)].map((_, i) => iso(start + i * H)) };
}

const err = (reason) => ({ status: 400, body: JSON.stringify({ error: true, reason }) });

export function synthResponse(url, now) {
  const u = new URL(url);
  const q = u.searchParams;
  const model = q.get('models');
  const isEns = u.hostname.startsWith('ensemble');
  if (FAIL[model]) return err(`${FAIL[model]} '${model}' (synthetic)`);
  const hourly = q.get('hourly').split(',');
  if (!isEns && UPPER_FAIL.has(model) && hourly.includes('wind_speed_1000hPa')) return err(`Unsupported variable (synthetic) for ${model}`);
  if (hourly.includes('pressure_msl')) return synoptic(q, now);
  const lats = q.get('latitude').split(','), lons = q.get('longitude').split(','), els = q.get('elevation').split(',');
  const { day0, times } = timeAxis(now, +q.get('past_days') || 0, +q.get('forecast_days') || 7);
  const suf = SUFFIX.has(model) ? '_' + model : '';
  const span = SPAN[model];
  const locs = lats.map((lat, k) => {
    const el = +els[k];
    const h = { time: times };
    if (isEns) {
      const M = ENS_MEMBERS[model] || 5;
      for (let m = 0; m < M; m++) {
        const s = seriesFor({ model, member: m, lat, el, times, day0, spanH: null });
        const tag = (m === 0 ? '' : `_member${String(m).padStart(2, '0')}`) + suf;
        h['precipitation' + tag] = s.precipitation;
        h['temperature_2m' + tag] = s.temperature_2m;
        h['relative_humidity_2m' + tag] = s.relative_humidity_2m;
      }
    } else {
      const s = seriesFor({ model, lat, el, times, day0, spanH: span });
      for (const v of hourly) {
        let a;
        if (v in s && v !== 'lv') a = s[v];
        else if (v === 'relative_humidity_2m') a = s.relative_humidity_2m;
        else if (v === 'freezing_level_height') a = s.fl;
        else {
          const m = v.match(/^(wind_speed|wind_direction|geopotential_height|temperature)_(\d+)hPa$/);
          if (!m) throw new Error('unknown var ' + v);
          const key = { wind_speed: 's', wind_direction: 'd', geopotential_height: 'z', temperature: 't' }[m[1]];
          a = s.lv.map((o) => (o ? o[+m[2]][key] : null));
        }
        if (v === 'relative_humidity_2m' && NO_RH.has(model)) a = a.map(() => null);
        if (v === 'freezing_level_height' && NO_FL.has(model)) a = a.map(() => null);
        h[v + suf] = a;
      }
    }
    return { latitude: +lat, longitude: +lons[k], elevation: el, utc_offset_seconds: 32400, timezone: 'Asia/Tokyo', hourly: h };
  });
  return { status: 200, body: JSON.stringify(locs.length > 1 ? locs : locs[0]) };
}

// 気圧配置（海面気圧・500hPa 高度）。冬型の強さ（筋書きの 850hPa の冷え方）に合わせて東西の気圧差と 500hPa 高度を動かす
function synoptic(q, now) {
  const lats = q.get('latitude').split(','), lons = q.get('longitude').split(',');
  const { day0, times } = timeAxis(now, +q.get('past_days') || 0, +q.get('forecast_days') || 7);
  const locs = lats.map((lat, k) => {
    const lon = +lons[k], msl = [], z500 = [];
    for (const ts of times) {
      const h = (Date.UTC(+ts.slice(0, 4), +ts.slice(5, 7) - 1, +ts.slice(8, 10), +ts.slice(11, 13)) - day0) / H;
      const cold = Math.max(0, -scene(h).t850 - 2); // 0〜10 程度
      msl.push(r1(lon < 135 ? (+lat > 42 ? 1040 + 2 * cold : 1018 + 2.2 * cold) : 1012 - 1.2 * cold));
      z500.push(Math.round(5640 - 22 * cold));
    }
    return { latitude: +lat, longitude: lon, utc_offset_seconds: 32400, timezone: 'Asia/Tokyo', hourly: { time: times, pressure_msl: msl, geopotential_height_500hPa: z500 } };
  });
  return { status: 200, body: JSON.stringify(locs) };
}
