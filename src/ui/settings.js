// 設定（HANDOFF §4：グループごとに折りたたむ）
import { MODELS, ENS, RESORTS, AREAS, point } from '../config.js';
import { esc } from './format.js';

const sel = (id, opts, v) => `<select id="${id}">${opts.map(([k, n]) => `<option value="${k}"${String(v) === String(k) ? ' selected' : ''}>${n}</option>`).join('')}</select>`;
const num = (id, v, step = 1, attrs = '') => `<input id="${id}" type="number" step="${step}" value="${esc(v)}" ${attrs}>`;
const chk = (id, v) => `<input id="${id}" type="checkbox" class="cb"${v ? ' checked' : ''}>`;
const grp = (title, body, open = false) => `<details class="sg"${open ? ' open' : ''}><summary>${title}</summary><div class="sgb">${body}</div></details>`;

export function settingsHTML(cfg, snapInfo) {
  return [
    grp('表示', `
      <label>確率を出す量（時間帯あたり cm） ${sel('pthr', [1, 3, 5, 10, 15, 20, 30].map((x) => [x, x]), cfg.pthr)}</label>
      <p class="note">過去・先の日数は画面上部で変えられます。</p>`),
    grp('雪の計算', `
      <label>降水量のエリア間の扱い ${sel('prMode', [['mean', '3エリア共通（平均）'], ['top', '3エリア共通（最上段の地点）'], ['own', 'エリアごと（各地点のマス）']], cfg.prMode)}</label>
      <label>標高補正 %/100m ${num('orog', cfg.orog)}</label>
      <label>雪量の方式 ${sel('method', [['own', '自前換算（雨雪判別＋雪水比）'], ['om', 'Open-Meteo の snowfall（固定 7:1）']], cfg.method)}</label>
      <label>雪水比の出し方 ${sel('slrMode', [['lin', '地上気温で直線'], ['kuchera', 'Kuchera法（上空の一番暖かい層から）']], cfg.slrMode)}</label>
      <label>雪水比 0℃ ${num('slr0', cfg.slr0, 0.5)}</label>
      <label>雪水比 −10℃ ${num('slr10', cfg.slr10, 0.5)}</label>
      <label>雨雪判別に使う温度 ${sel('tmode', [['wb', '湿球温度（気温＋湿度）'], ['t', '気温のみ']], cfg.tmode)}</label>
      <label>完全に雪になる温度 ℃ ${num('tsnow', cfg.tsnow, 0.5)}</label>
      <label>完全に雨になる温度 ℃ ${num('train', cfg.train, 0.5)}</label>
      <label>上空の暖気で雨にする ${chk('warm', cfg.warm)}</label>
      <label>溶け始める暖気の強さ J/kg ${num('warmLo', cfg.warmLo, 0.1)}</label>
      <label>全部雨になる暖気の強さ J/kg ${num('warmHi', cfg.warmHi, 0.1)}</label>
      <label>風で雪水比を減らす ${chk('windSlr', cfg.windSlr)}</label>
      <label>減らし始める風速 m/s ${num('windV0', cfg.windV0, 1)}</label>
      <p class="note">自前換算：降水量(mm) × 雪の割合 × 雪水比 ÷ 10 = cm。降水量の初期値は3エリアの平均を共通で使います（モデルは地形をならしているので、マスごとの差は標高差を表さない）。標高補正は「100m 高いごとに降水量を何%増やすか」。風の減衰は、エリアの高さの風が設定値を超えたら 雪水比 × max(0.6, 1 − 0.03×(風−設定値))。上空の暖気：エリアの高さより上に 0℃を超える層があると、地上が氷点下でも雪は落ちる途中で溶けます。各モデルの気圧面の気温から、エリアの高さより上の 0℃を超える部分の「融解エネルギー」（Bourgouin 2000）を出し、溶け始める値以下なら影響なし、全部雨になる値以上なら全部雨、間は直線で雪を減らします（既定 5.6・13.2 は同論文の雪／混じり／雨の境）。アンサンブルは上空の気温を取っていないので対象外。どれも実績で決める値です。</p>`),
    grp('モデルと重み', `
      <div class="scroll"><table class="models"><thead><tr><th>モデル</th><th>〜36h</th><th>72h〜</th><th>降水×</th></tr></thead><tbody>${MODELS.map((m) => `<tr><td>${esc(m.name)}</td><td><input type="number" step="0.5" min="0" data-w="${m.id}" value="${esc(cfg.weights[m.id])}" class="sm" aria-label="${esc(m.name)} 36時間まで"></td><td><input type="number" step="0.5" min="0" data-wl="${m.id}" value="${esc(cfg.wlong[m.id])}" class="sm" aria-label="${esc(m.name)} 72時間から"></td><td><input type="number" step="0.05" min="0" data-b="${m.id}" value="${esc(cfg.bias[m.id])}" class="sm" aria-label="${esc(m.name)} 降水補正"></td></tr>`).join('')}</tbody></table></div>
      <p class="note">0で除外。重みは36時間先までが左、72時間先からが右、その間は直線。データのない時刻は残りのモデルで配り直します。「降水×」はそのモデルの降水量に掛ける補正係数。ECMWF IFS は雪を 9km 版（ecmwf_ifs）、上空の風・気温を 25km 版（ecmwf_ifs025）から取ります。</p>`),
    grp('アンサンブル', `
      <label>使う ${chk('ens', cfg.ens)}</label>
      ${ENS.map((e) => `<label>${esc(e.name)} の重み <input type="number" step="0.5" min="0" data-ew="${e.key}" value="${esc(cfg.ensW[e.key])}"></label>`).join('')}
      <p class="note">系統ごとの重みを系統内のメンバーで等分します。気温は各メンバーのエリア標高の値、雪水比は直線方式で換算。</p>`),
    grp('かぐらの運休基準（仮）', `
      <div class="scroll"><table class="models"><thead><tr><th>エリア</th><th>南寄り 中</th><th>南寄り 高</th><th>その他 中</th><th>その他 高</th></tr></thead><tbody>${AREAS.map(([k, n]) => `<tr><td>${n}</td>${['sW', 'sS', 'oW', 'oS'].map((f) => `<td><input type="number" step="1" data-thr="${k}.${f}" value="${esc(cfg.thr[k][f])}" class="sm" aria-label="${n} ${f}"></td>`).join('')}</tr>`).join('')}</tbody></table></div>
      <p class="note">各エリアの高さの風速 m/s。「南寄り」は上空の風が南東〜南西（135°〜247.5°）から吹くとき。南風に弱く田代→上部→みつまたの順で止まりやすいという経験則を仮の数字にしたもので、根拠はまだありません。運休記録が溜まったら作り直します。</p>`),
    grp('エリアの代表点', `${RESORTS.map((r) => `<p class="note sub">${esc(r.name)}</p>` + r.tiers.map((_, i) => { const p = point(cfg, r, i);
      return `<label class="pt3">${esc(p.name)} <span><input aria-label="${esc(p.name)} 標高" data-r="${r.id}" data-i="${i}" data-k="el" type="number" value="${esc(p.el)}" class="sm"><input aria-label="${esc(p.name)} 緯度" data-r="${r.id}" data-i="${i}" data-k="lat" type="number" step="0.001" value="${esc(p.lat)}" class="md"><input aria-label="${esc(p.name)} 経度" data-r="${r.id}" data-i="${i}" data-k="lon" type="number" step="0.001" value="${esc(p.lon)}" class="md"></span></label>`; }).join('')).join('')}
      <p class="note">標高・緯度・経度。座標は地図から拾った概算です。標高は気温の補正（Open-Meteo の elevation）と風の高さに使い、降水量そのものは補正しません。</p>`),
    grp('予報の保存', `
      <label>表示した予報を自動で保存 ${chk('autoSave', cfg.autoSave)}</label>
      <p class="note" id="snapinfo">${esc(snapInfo)}</p>
      <div class="btns"><button type="button" id="csvout">CSV で書き出す</button><button type="button" id="snapclear" class="sub">保存した予報を消す</button></div>
      <p class="note">今後72時間の時間帯ごとに、モデル別・平均・アンサンブルの分位点・風・850hPa 気温・0℃高度を、この端末に保存します（スキー場ごとに3時間に1回まで、最新60件）。本命の記録は GitHub Actions がリポジトリに保存します。</p>`),
    grp('設定の書き出し・読み込み', `
      <textarea id="cfgjson" rows="4" aria-label="設定の JSON"></textarea>
      <div class="btns"><button type="button" id="cfgout">書き出す</button><button type="button" id="cfgcopy" class="sub">コピー</button><button type="button" id="cfgin">読み込む</button></div>
      <p class="note" id="cfgmsg">実績から決めた重みや係数を、ここに貼って「読み込む」で反映できます。</p>
      <button type="button" id="reset" class="sub">初期値に戻す</button>`),
  ].join('');
}

/** 設定画面の変更を cfg に反映。戻り値：'refetch'（取り直しが要る）/ 'render' / null */
export function applySetting(cfg, t) {
  const id = t.id, d = t.dataset;
  if (['method', 'tmode', 'prMode', 'slrMode'].includes(id)) cfg[id] = t.value;
  else if (['orog', 'slr0', 'slr10', 'tsnow', 'train', 'pthr', 'windV0', 'warmLo', 'warmHi'].includes(id)) cfg[id] = +t.value;
  else if (id === 'windSlr' || id === 'autoSave' || id === 'warm') cfg[id] = t.checked;
  else if (id === 'ens') { cfg.ens = t.checked; return 'refetch'; }
  else if (d.thr) { const [k, f] = d.thr.split('.'); cfg.thr[k][f] = +t.value; }
  else if (d.w) cfg.weights[d.w] = +t.value;
  else if (d.wl) cfg.wlong[d.wl] = +t.value;
  else if (d.b) cfg.bias[d.b] = +t.value;
  else if (d.ew) cfg.ensW[d.ew] = +t.value;
  else if (d.r) { const a = cfg.pts[d.r] = cfg.pts[d.r] || []; a[d.i] = Object.assign(a[d.i] || {}, { [d.k]: +t.value }); return 'refetch:' + d.r; }
  else return null;
  return 'render';
}
