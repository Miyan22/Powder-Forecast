// ブラウザへの保存：設定（旧版と同じキー）と、表示した予報のスナップショット
import { STORAGE_KEY, mergeConfig } from '../config.js';

const SNAP_KEY = 'pf-snapshots-v1';
const SNAP_MAX = 60;
const SNAP_MIN_GAP = 3 * 36e5;

const ls = (() => { try { const k = '__t'; localStorage.setItem(k, '1'); localStorage.removeItem(k); return localStorage; } catch { return null; } })();

export function loadConfig() {
  try { return mergeConfig(JSON.parse(ls?.getItem(STORAGE_KEY) || 'null')); } catch { return mergeConfig(null); }
}
export function saveConfig(cfg) { try { ls?.setItem(STORAGE_KEY, JSON.stringify(cfg)); } catch {} }
export function loadTab(def) { try { return ls?.getItem(STORAGE_KEY + '-tab') || def; } catch { return def; } }
export function saveTab(t) { try { ls?.setItem(STORAGE_KEY + '-tab', t); } catch {} }

/** 保存済みのスナップショット：[{savedAt, resort, snaps:[...]}] */
export function loadSnaps() { try { return JSON.parse(ls?.getItem(SNAP_KEY) || '[]'); } catch { return []; } }
/** 同じスキー場は3時間に1回まで。古いものから消す。容量が足りなければ半分まで減らして再試行 */
export function saveSnap(resort, snaps, savedAt = Date.now()) {
  let all = loadSnaps();
  const last = all.filter((x) => x.resort === resort).sort((a, b) => b.savedAt - a.savedAt)[0];
  if (last && savedAt - last.savedAt < SNAP_MIN_GAP) return false;
  all.push({ savedAt, resort, snaps });
  all = all.sort((a, b) => a.savedAt - b.savedAt).slice(-SNAP_MAX);
  for (let k = 0; k < 4; k++) {
    try { ls?.setItem(SNAP_KEY, JSON.stringify(all)); return true; } catch { all = all.slice(Math.floor(all.length / 2)); }
  }
  return false;
}
export function clearSnaps() { try { ls?.removeItem(SNAP_KEY); } catch {} }
