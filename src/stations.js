// 観測点（検証の正解に使う実測）。スキー場のエリア（config.js の RESORTS）とは別に、ここにまとめる。
//   side：山を挟んで降り方が違うので、検証は側ごとに分けて集計する（niigata＝かぐら側・湯沢町、gunma＝川場側）
//   resorts：どのスキー場の検証に使うか。role：verify＝正解に使う、ref＝参考（傾向を見るだけ）
//   card：画面に実測を出すスキー場（1つのスキー場に1地点）
//   windShift：検証で、風が北西〜北に変わった時刻を並べる地点
//   elems：その観測点で使える要素。prcpUsable：降水量を検証に使ってよいか（降雪中も 0 になりがちな地点は false）
//   source：powdersearch＝powdersearch.jp の観測点ページ（記録アーティファクトの station コレクション経由）、amedas＝気象庁アメダス
//
// 座標：アメダスは気象庁の観測所一覧（amedastable.json）の度分を小数にしたもの。
// powdersearch の観測点は、powdersearch.jp の地図ページ（例 https://powdersearch.jp/200071_map.html）の度分表記を小数に換算したもの。
// 世界測地系かどうかは未確認。武尊高原は 0.1分単位なので 100〜200m ほどの誤差がありうる。

export const SIDES = { niigata: 'かぐら側（新潟・湯沢町）', gunma: '川場側（群馬）' };

export const STATIONS = [
  { id: '300229', name: '三俣', source: 'powdersearch', lat: 36.89163, lon: 138.77550, el: 633, side: 'niigata', resorts: ['kagura'], role: 'verify', card: 'kagura', elems: ['temp', 'depth'], prcpUsable: false },
  { id: '300230', name: '二居', source: 'powdersearch', lat: 36.84163, lon: 138.77852, el: 819, side: 'niigata', resorts: ['kagura'], role: 'verify', elems: ['temp', 'depth', 'wind'], prcpUsable: false },
  { id: '300232', name: '浅貝', source: 'powdersearch', lat: 36.77980, lon: 138.80749, el: 998, side: 'niigata', resorts: ['kagura'], role: 'ref', elems: ['temp', 'depth', 'prcp'], prcpUsable: false, note: '降水量は降雪中も 0 になりがちなので検証に使わない' },
  { id: '200071', name: '武尊高原', source: 'powdersearch', lat: 36.76333, lon: 139.10167, el: 1371, side: 'gunma', resorts: ['kawaba'], role: 'verify', card: 'kawaba', elems: ['temp', 'depth', 'prcp'], prcpUsable: false, note: '降水量は降雪中も 0 になりがち。座標は 0.1分単位で 100〜200m の誤差がありうる' },
  { id: '200072', name: '永井', source: 'powdersearch', lat: 36.74333, lon: 138.835, el: 947, side: 'gunma', resorts: ['kawaba'], role: 'ref', elems: ['temp', 'depth'], prcpUsable: false, note: '三国峠の群馬側。2027-01-01 から記録' },
  { id: '300219', name: '三国', source: 'powdersearch', lat: 36.76127, lon: 138.82745, el: 1081, side: 'gunma', resorts: ['kawaba'], role: 'ref', elems: ['depth'], prcpUsable: false, note: '三国峠の群馬側。積雪だけ。2027-01-01 から記録' },
  // アメダス（data/obs/amedas/ に毎朝取り込む。座標と標高は amedastable.json）
  { id: '54841', name: '湯沢', source: 'amedas', lat: 36.94167, lon: 138.81, el: 332, side: 'niigata', resorts: ['kandatsu', 'maiko', 'ishiuchi'], role: 'ref', windShift: true, elems: ['temp', 'depth', 'prcp', 'wind'], prcpUsable: true, note: '神立・舞子・石打丸山の麓の参考。強風時は雨量計が取りこぼすことがある' },
  { id: '42046', name: '藤原', source: 'amedas', lat: 36.86333, lon: 139.05833, el: 700, side: 'gunma', resorts: ['kawaba'], role: 'ref', elems: ['temp', 'depth', 'prcp', 'wind'], prcpUsable: true, note: '川場の参考' },
  { id: '42091', name: 'みなかみ', source: 'amedas', lat: 36.77333, lon: 138.965, el: 524, side: 'gunma', resorts: ['kawaba'], role: 'ref', elems: ['temp', 'depth', 'prcp', 'wind'], prcpUsable: true, note: '川場の参考' },
  // 取り込むだけで今は検証に使わない（周辺の傾向用）
  // 長岡・柏崎は、海側から順に風が北西〜北へ変わった時刻を見る用（windShift）。積雪の検証には使わない
  { id: '54501', name: '長岡', source: 'amedas', lat: 37.45, lon: 138.82333, el: 22, side: null, resorts: [], role: 'ref', windShift: true, elems: ['temp', 'depth', 'prcp', 'wind'], prcpUsable: true },
  { id: '54541', name: '柏崎', source: 'amedas', lat: 37.35167, lon: 138.55333, el: 2, side: null, resorts: [], role: 'ref', windShift: true, elems: ['temp', 'depth', 'prcp', 'wind'], prcpUsable: true },
  { id: '54836', name: '津南', source: 'amedas', lat: 36.99667, lon: 138.68333, el: 453, side: null, resorts: [], role: 'ref', elems: ['temp', 'depth', 'prcp', 'wind'], prcpUsable: true },
  { id: '54676', name: '十日町', source: 'amedas', lat: 37.14333, lon: 138.72667, el: 185, side: null, resorts: [], role: 'ref', elems: ['temp', 'depth', 'prcp', 'wind'], prcpUsable: true },
  { id: '54616', name: '小出', source: 'amedas', lat: 37.22667, lon: 138.96333, el: 98, side: null, resorts: [], role: 'ref', elems: ['temp', 'depth', 'prcp', 'wind'], prcpUsable: true },
  { id: '42121', name: '草津', source: 'amedas', lat: 36.61667, lon: 138.59167, el: 1224, side: null, resorts: [], role: 'ref', elems: ['temp', 'depth', 'prcp', 'wind'], prcpUsable: true },
];

export const stationById = (id) => STATIONS.find((s) => s.id === String(id));
/** data/obs/ の下の保存先ディレクトリ（アメダスは amedas/、それ以外は station/） */
export const stationDir = (s) => `${s.source === 'amedas' ? 'amedas' : 'station'}/${s.id}_${s.name}`;
