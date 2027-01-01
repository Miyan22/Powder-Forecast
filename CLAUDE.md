# CLAUDE.md — スキー場降雪アンサンブル（Powder-Forecast）

湯沢周辺5スキー場（かぐら・神立・舞子・石打丸山・川場）の降雪予報ページ。Open-Meteo をブラウザから直接叩く静的ページで、GitHub Pages（`https://miyan22.github.io/Powder-Forecast/`）で公開している。
1枚の `index.html` だった旧版を、テスト付き・自動デプロイのプロジェクトに作り直した（2026-12-13 に main を新しい画面へ切り替え。旧版は `legacy/` で見られる）。

**経緯・計算式・データ形式の正は [`docs/HANDOFF.md`](docs/HANDOFF.md)。作業前に該当する節を読むこと。** このファイルはその要約と作業ルール。

## 作業ルール

- **機能は減らさない。** 作り直しの目的は画面・構成の整理と保守できるコードへの置き換え。旧版にある機能・設定はすべて残す（HANDOFF §1）。
- HANDOFF の「決定事項」は理由ごと尊重する。**変えるときはユーザーに確認してから。** 「実績で決める」とされた値（重み・補正係数・SLR 方式・標高補正・運休基準・信頼度閾値）は仮置きなので、勝手に調整しない。
- 報告は日本語で、短く、結論から。数字の根拠と不確かさを隠さない（率直な評価を好む）。
- 利用者は Mi（個人・趣味）。主にスマホ（Android Chrome）。UI はすべて日本語、数字が主役の暗い計器風。**幅 360px で崩れない・タップ領域 44px 以上。**
- 画面を変えたら、スマホ幅のスクリーンショットをユーザーに見せる。
- 回避しないこと：かぐら公式などのボット対策の突破、非公開 API の利用。

## 計算の決定事項（要点。詳細と理由は HANDOFF §2）

- 時刻：Open-Meteo の毎時値は「その時刻までの1時間」＝ 時刻 T の値は (T−1h, T]。JST 文字列を `Date.UTC` で数値化して TZ 非依存に扱う。
- 降水量：初期値は **3エリアの平均を共通で使う**（格子の偶然で下段が多くなる逆転を防ぐ）。標高補正 %/100m は初期値 0。
- 雨雪判別：湿球温度（Stull 2011）。0℃以下で全部雪、1.5℃以上で全部雨、間は直線。さらに**上空の暖気**（エリア標高より上の 0℃超の層の融解エネルギー、Bourgouin 2000）が 5.6 J/kg 以上で雪を減らし始め、13.2 で全部雨（2026-12-14 Mi 承認で初期値オン。きっかけは 12/13 夜、かぐら上部で地上は氷点下予報なのに雨。境の値は仮）。アンサンブルは上空の気温が無いので対象外。旧版との一致テストはこの判定を切って比べる。
- 推定雪線：気圧面の気温が +1℃ になる高さ（上空に暖かい層があれば一番高い所）。+1℃ は仮（`SNOWLINE_T`）。表示と見通しの文に使うだけで、雪の量の計算には使わない。
- 雪水比：直線（0℃→7、−10℃→15、頭打ち）が初期値、Kuchera は選択。どちらが合うかは実績で決める。
- 風：**地上10m風は使わない**。気圧面の風を各エリア標高へ u,v で線形内挿（範囲外は端の面）。
- 0℃高度：モデルの `freezing_level_height` 優先、無ければ気圧面から内挿（複数回またぐなら一番高い所）。「標高＋気温から逆算」は廃止済み。
- モデル重み：36h まで `w`、72h から `wl`、間は直線。データの無い時刻は残りで配り直す。
- MSM の `w` は 3→4（2026-12-15 Mi の判断。12/14 夜のかぐらで MSM が現地とほぼ同じだった1晩が根拠で、仮）。保存済みの設定は `DEF_CHANGES` で古い初期値のままのものだけ新しい値にする。旧版との一致テストは MSM 3 で比べる。
- 実績の `assumed_cm`（source_type `model`）は観測ではなくモデルの値（Mi が現地とほぼ同じと判断した MSM など）。検証で MSM 自身を評価するときは使わない（循環になる）。
- かぐら運休リスク：各エリアは自分の標高の風、営業 8〜17時のみ、南寄り（135°〜247.5°）で基準切替。数字は根拠なしの仮。
- 信頼度 A/B/C：ばらつき（標準偏差÷(平均+1)：≤0.35 A、≤0.7 B）。予報時間・モデル数による格下げは**入れない**（ユーザー指示）。
- 実績の正解に **ERA5 等の再解析を使わない**（山の降雪を過小に出す）。自動の検証の正解は観測点（三俣・二居・武尊高原、参考に浅貝・アメダス）の積雪の増加。スキー場発表・Mi の手入力は参考。エリアの予報と観測点を直接比べず、予報は観測点の座標・標高で取る。欠測を「降雪なし」と数えない。正解の観測点がすべて欠測・記録が途中の事例は件数に入れない（2027-01-01 Mi）。
- まだやらない（次の冬型が2〜3回たまってから Mi と相談）：雪水比の初期値を Kuchera に、重みの変更、標高補正。

## データの書き手（HANDOFF §5.3, §6）

書き手ごとにディレクトリを分け、他の書き手のファイルは編集しない。`data/muse/` は Muse（Mi が使う別 AI）だけが書く。`data/forecast/`・`data/obs/all.csv`・`data/obs/amedas/`・`data/latest.json`・`data/verify/` は GitHub Actions。`data/obs/daily/` と `data/obs/station/`（観測点の1時間値）は Claude の定期実行（Mi の手入力を含む）。`weights.json` は Actions が候補を出すだけで、本番の重みを自動で書き換えない。

## Open-Meteo の利用制限

無料枠・非商用。共有 IP（このクラウド環境の出口、GitHub Actions のランナー）は **"Daily API request limit exceeded"** になりやすい（予報 API とアンサンブル API は別々に上限がかかる）。表示用の取得はブラウザから。Actions は1日数回の保存・集計だけにし、失敗したら次回に回す。テストでは実 API を叩かず、保存した応答を使う。

**回数は重み付きで数える**（上限は 600回/分・5,000回/時・10,000回/日）。Open-Meteo の説明では、重み ≒ 地点数 ×（日数÷14、資料により÷7）×（変数の数÷10）で、アンサンブルは変数×メンバー数で数えるらしい（式は資料で食い違うので概算）。旧版の取得をこれで見積もると：
- 上空系 37変数×3地点 → 1リクエストで約11〜14回ぶん。雪系は約3〜4回ぶん。決定論11モデルで約200回ぶん
- アンサンブル（ECMWF 51・GFS 31・ICON 40・GEM 21 メンバー×3変数×3地点）で約120〜170回ぶん
- → 見積もりでは1スキー場で約300〜400回ぶんだが、**Mi の実測では4スキー場を続けて取るとちょうど 600回/分に達した（1スキー場 約150回ぶん）**。見積もりの式は約2倍多めに出ている。実測を優先する
作り直しでは取得量を減らす設計にする（使わない気圧面を削る、ブラウザ側のキャッシュ、アンサンブルの遅延取得など。§2.4 の気圧面の決定と両立させること。変える前にユーザーに確認）。

## リポジトリの構成（現状）

```
index.html                 … 新しい画面（src/ui/app.js を読む）。本番
src/config.js fetch.js physics.js aggregate.js snapshot.js … 計算（旧版と同じ入力・設定で正解値と一致）
src/stationobs.js          … 観測点の実測を画面用に読む（かぐら＝三俣、川場＝武尊高原。stations.js の card）。予報の計算には使わない
src/outlook.js             … 日ごとの見通し（◎○△?・雪質・ひとこと）。決まった規則で作る。境目は OUTLOOK にまとめてあり仮
src/ui/*.js style.css      … 画面（日別カード・観測点の実測・見通し・タイムライン・高さと気温の断面図・内訳・1時間・3時間表・設定）。幅 1024px 以上は PC 用の配置
legacy/index.html          … 旧版の凍結コピー。回帰テストの基準。編集しない
docs/HANDOFF.md            … 引き継ぎ書（正）
capture.html               … スマホのブラウザで実 API の応答を取る取得ページ（Pages で配信。legacy/index.html を初期設定で動かして記録し、新しい版だけが使う応答も足す）
tools/snapshot.mjs         … 予報の保存（Actions の snapshot.yml から1日2回。data/forecast/snapshots/ と data/latest.json）
tools/amedas.mjs           … アメダスの毎時値（積雪深など7地点）を data/obs/amedas/<地点>/YYYY-MM.csv へ（obs.yml から毎朝）
tools/obs-daily.mjs        … 記録アーティファクトの obs/lift/liftcheck（db_list の as_file 出力）→ data/obs/daily/YYYY-MM-DD.json。--station で観測点の1時間値 → data/obs/station/<ID>_<名前>/YYYY-MM.csv
src/stations.js            … 観測点（検証の正解。三俣・二居・浅貝・武尊高原・永井・三国とアメダス。長岡・柏崎は風向の変化を見る用）の座標・標高・側（かぐら側／川場側）・用途。スキー場のエリアとは別
tools/obs-all.mjs          … data/obs/daily → data/obs/all.csv（obs.yml）
tools/verify.mjs           … 検証（verify.yml、15:37 JST）。観測点の積雪の増加と、Previous Runs API で観測点の座標・標高について取った予報を比べ、data/verify/ に書く。事例（events/）と、降らなかった日も入れた毎朝8時区切りの24時間（daily/）
tools/verify-obs.mjs       … 検証の観測側（欠測の扱い・事例・24時間・風向の変化）。境目は OBS_RULE にまとめてあり仮
tools/capture-openmeteo.mjs … 旧版を実 API につないで応答を保存（npm run capture）
tools/import-capture.mjs   … capture.html で保存したファイルを取り込む
tools/fixture-io.mjs       … 応答を tests/fixtures の形で書き出す共通部分
tools/synth-openmeteo.mjs  … 分岐を通すための合成応答（実際の天気ではない）
tools/make-legacy-golden.mjs … 旧版の計算結果（正解値）を書き出す
tests/legacy/              … 旧版を動かすハーネス・正解値の抽出・回帰テスト
tests/fixtures/openmeteo/<JST時刻>/ … 実 API の応答（manifest.json に URL・状態・ファイル）
tests/golden/legacy/<元>/<設定>.json … 旧版の計算結果（synthetic と実応答ごと）
```

目標の構成（`data/`、`weights.json`、`.github/workflows/` を含む）は HANDOFF §5.1。ビルド不要の ES Modules。テストは `tests/legacy`（旧版）、`tests/src`（新しい計算と正解値の一致）、`tests/app`（新しい画面のスモーク：360px・エラーなし・タップ 44px）。

## コマンド

- `npm test` … Vitest（旧版の回帰テスト＋描画スモークテスト。Chromium は Playwright 1.63.0）
- `npm run capture` … 実 API の応答を `tests/fixtures/openmeteo/<JST時刻>/` に保存（約170リクエスト）。続けて `node tools/make-legacy-golden.mjs <その名前>` で正解値を作る
- スマホで取る場合（共有 IP の日次上限を避ける）：`https://miyan22.github.io/Powder-Forecast/capture.html` で取得 → 保存した `.json.gz` をチャットに添付してもらう → `node tools/import-capture.mjs <ファイル>` → `node tools/make-legacy-golden.mjs <JST時刻>`
- `npm run capture:synthetic` … 合成応答を `tests/fixtures/openmeteo/synthetic/` に書き出す（確認用。git には入れない）
- `npm run golden:legacy` … 正解値をすべて作り直す（旧版は凍結なので、新しい元を足したときだけ）
- `node tools/snapshot.mjs --out <dir>` … 予報を取ってスナップショットを書く（実 API・約6分）。`--fixture <名前|synthetic>` で保存した応答から
- `node tools/verify.mjs --from 2026-12-25 --to 2026-12-27` … 検証（実 API。このクラウド環境の IP は日次上限にかかりやすいので、ふだんは Actions の verify.yml を手動実行）。まとめて作り直すときは --from 2026-12-14（ここと Actions の既定は過去7日）

## 回帰テストの考え方

- 正解値は旧版をブラウザで動かし、内部関数を `window.__legacy` に公開して取り出す（配信時に1行足すだけで、`legacy/index.html` は書き換えない）。時計は保存時刻に固定。
- 取り出すもの：エリアごとの毎時の加重平均（雪・雨・気温・湿度・風・0℃高度）、モデル別の毎時の雪と風、運休リスク、時間帯ごとの ENS 分位点と確率、タイムラインと3時間表の全セル（文字・class・style）、物理関数の格子値。
- 設定の組 10 通り（初期値、降水の扱い top/own、標高補正、Open-Meteo snowfall、Kuchera、気温判別、重み変更、ENS なし、低い運休基準）。
- 新しいコード（フェーズ3以降）は、同じ入力・同じ設定でこの正解値と一致することを確かめる。表示を作り直した部分は DOM ではなく計算値（hourly / ensP / risk と、表の数値）で比べる。
- 旧版の小さな癖（例：最高気温 `-0` 表示）も正解値に入っている。直すときは意図した変更としてユーザーに伝える。

## 進め方（HANDOFF §9）と現状

1. ✅ 旧版を `legacy/` に保存、回帰テスト（合成データ＋実応答 2026-12-14T0047）
2. ✅ 実 API で model id・ensemble id・変数の有無を確認 → [`docs/api-check-2026-12-14.md`](docs/api-check-2026-12-14.md)
3. ✅ ロジックをモジュールに分割（回帰テストが通ること）。ECMWF の上空は ecmwf_ifs025 から（Mi 承認済み）
4. ✅ 画面構成の作り直し（§4）と改善（§3）。main に反映済み
5. 🔶 GitHub Actions：deploy は Pages のブランチ配信（main への push で反映）のまま。予報の保存（snapshot.yml）は、夕方の分を Claude の定期実行「湯沢降雪実績ログ → リポジトリ」（17:47）が workflow_dispatch で起動する（Muse の 19:40 に間に合わせるため。2026-12-26 Mi 承認・起動を確認）。GitHub の schedule は作られるのが遅い（12/14〜26 の25回で、夕方の分は 5.6〜10.1 時間、朝の分は 2.7〜12.8 時間の遅れ）ので、18:23 の分は予備、05:23 の分は遅れたまま使う。予備は `--slot` で、その枠の分が保存済みなら何もしない。verify.yml は 2026-12-26 から
6. 🔶 実績データ（Mi 承認済みの方針）：記録アーティファクトは手入力の画面として残す（定期実行「湯沢降雪実績ログ」9:21・14:21 が書く）。別の定期実行「湯沢降雪実績ログ → リポジトリ」（14:47 と 17:47、この環境で動く。main に push できることを 2026-12-26 に確認）が過去7日分を `data/obs/daily/` と `data/obs/station/` へコミット（記録側のセッションはリポジトリをつなげないため分けた）。アメダスは Actions（気象庁の表示用 JSON の利用は Mi 承認済み）。12/2〜12/6 の既存記録は移行済み
7. Muse 向けの `data/latest.json`

## 未確認事項（HANDOFF §8）

- model id・ensemble id は 2026-12-14 に確認済み（`docs/api-check-2026-12-14.md`）。`ecmwf_ifs` は上空の値を返さない、`gfs_aigfs025` は無効、AIGFS は湿度なし。
- エリア座標は概算。運休基準・信頼度閾値・SLR は仮。
