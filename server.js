// ===============================================
//  スーパー買い物カート  - server.js
//  Node.js + Express + Socket.io
// ===============================================
const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');
const fs = require('fs');
const crypto = require('crypto');

const app = express();
const server = http.createServer(app);
const io = new Server(server);
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));

const PORT = process.env.PORT || 3000;
const TOTAL_RACERS = 12;   // 1試合は必ず12人（足りない分はCPU）
const LAPS = 3;
const TICK_MS = 50;        // 20回/秒
const HALF_W = 14;         // コースの半分の幅
const FINISH_WAIT = 30000; // 最初の人がゴールしてから最大30秒

// ---------- マップ（制御点をなめらかにつないでコースにする） ----------
// 制御点は [x, z, 道幅の半分, 高さ]。高さがあると坂・高架になる
// omega：ブーストで通れる近道のためのふくらみ（M=近道の真ん中, f=進む向き, sd=ふくらむ向き）。近道の長さはコーラでちょうど渡れる長さ
function omega(M, f, sd, y = 0, sc = 1) {
  const P = [[-54, -3, 11], [-28, 12, 10], [-36, 66, 10], [0, 94, 10], [36, 66, 10], [28, 12, 10], [54, -3, 11]];
  return P.map(([a, s, w]) => [M[0] + (f[0] * a + sd[0] * s) * sc, M[1] + (f[1] * a + sd[1] * s) * sc, w, y]);
}
const sc2 = k => ([x, z, w, y]) => [x * k, z * k, w, y];
const MAPS = [
  {
    name: 'ショッピングモール店内', theme: 'store', desc: '商品棚の間をかけぬける定番コース。2階へのスロープ',
    ctrl: [[0, 0, 16], [150, 0, 17], [230, 30, 14], [260, 110, 11], [220, 180, 10], [150, 190, 10], [110, 240, 11], [130, 320, 13, 4], [60, 360, 15, 9],
      [-40, 340, 16, 9], [-90, 270, 13, 3], [-60, 200, 10], [-120, 140, 11], [-130, 60, 14], [-80, 10, 16]],
    pads: [{ t: 'dash', s: 70, lat: 0.4 }, { t: 'dash', s: 575, lat: 0 }, { t: 'jump', s: 1030 }, { t: 'dash', s: 1280, lat: -0.4 }]
  },
  {
    name: '屋上駐車場', theme: 'parking', desc: '夕焼けの屋上。上の階へのスロープとヘアピン',
    ctrl: [[0, 0, 18], [200, 0, 18], [280, 40, 15], [290, 120, 13], [230, 160, 11], [120, 150, 11], [60, 190, 11, 6], [70, 270, 13, 14], [160, 300, 15, 14],
      [260, 290, 16, 7], [320, 340, 14], [290, 420, 13], [150, 430, 16], [0, 420, 15], [-80, 360, 14], [-90, 200, 14], [-70, 80, 15], [-50, 20, 17]],
    pads: [{ t: 'dash', s: 70, lat: -0.4 }, { t: 'jump', s: 505 }, { t: 'dash', s: 1180, lat: 0.4 }, { t: 'dash', s: 1300, lat: -0.4 },
      { t: 'glide', s: 1535, gap: 118 }] // ビルとビルのすき間をグライダーで飛ぶ
  },
  {
    name: '巨大倉庫', theme: 'warehouse', desc: '段ボールだらけの薄暗い倉庫。高い通路と急カーブ',
    ctrl: [[0, 0, 15], [120, -20, 15], [200, 20, 13], [210, 100, 11], [150, 140, 9], [80, 120, 10], [30, 160, 11], [40, 240, 12], [120, 260, 13],
      [200, 240, 14], [260, 280, 12, 4], [250, 360, 11, 10], [160, 400, 12, 10], [40, 390, 14, 4], [-60, 340, 15], [-100, 250, 13], [-80, 160, 10], [-110, 80, 11], [-70, 20, 13]],
    pads: [{ t: 'dash', s: 40, lat: 0.4 }, { t: 'dash', s: 715, lat: 0 }, { t: 'jump', s: 1090 }, { t: 'dash', s: 1170, lat: -0.4 }, { t: 'jump', s: 1478 }, { t: 'dash', s: 1655, lat: 0 }]
  },
  // ---- ここから小人サイズのマップ（カートはそのまま、まわりの物が巨大） ----
  {
    name: '冷凍食品コーナー', theme: 'freezer', desc: '小人サイズ！ 交互に開く冷凍ケースの扉とアイスバーン',
    ctrl: [[0, 0], [160, 0], [240, 40], [260, 120], [260, 330], [220, 400], [140, 420], [90, 370], [100, 290], [40, 240],
      [-40, 260], [-110, 300], [-170, 260], [-180, 160, 14, 6], [-150, 60, 14, 6], [-80, 10]],
    boxCtrl: [1, 5, 13], // アイテムボックスはギミックのない区間に置く
    pads: [{ t: 'dash', s: 60, lat: -0.4 }, { t: 'dash', s: 1250, lat: 0.4 }, { t: 'jump', s: 1330 }, { t: 'dash', s: 1540, lat: 0 }],
    zones: [
      { kind: 'doors', from: 3, to: 4, n: 4, sign: '❄ 冷凍ケース 開閉注意' },
      { kind: 'ice', from: 7, to: 11, n: 5, sign: '⛸ アイスバーン すべります' }
    ]
  },
  {
    name: '青果売り場', theme: 'veggie', desc: '小人サイズ！ 転がる巨大オレンジとブロッコリーの森',
    ctrl: [[0, 0], [200, 0], [270, 50], [280, 140, 14, 6], [220, 190, 14, 6], [130, 180], [50, 210], [20, 290], [40, 360], [260, 360],
      [330, 400], [330, 470], [250, 510], [100, 505], [-40, 480], [-110, 400], [-110, 140], [-80, 40]].map(sc2(0.8)),
    boxCtrl: [3, 7, 12],
    pads: [{ t: 'dash', s: 60, lat: 0.4 }, { t: 'jump', s: 125 }, { t: 'dash', s: 400, lat: 0 },
      { t: 'glide', s: 1058, gap: 108 }, { t: 'dash', s: 1205, lat: -0.35 }], // 売り場の台から台へグライダーで飛ぶ
    zones: [
      { kind: 'oranges', from: 8, to: 9, n: 5, sign: '🍊 オレンジが転がってきます' },
      { kind: 'forest', from: 15, to: 16, n: 5, sign: '🥦 ブロッコリーの森' }
    ]
  },
  // ---- ここから「道の幅がいろいろ＋ブーストで行ける近道」のマップ ----
  {
    name: 'お菓子売り場', theme: 'candy', desc: 'せまい通路とチョコの丘。ブーストでポップコーンの近道へ',
    ctrl: [[0, 0, 17], [160, 0, 17], [240, 30, 13], [270, 110, 10], [268, 230, 9], [230, 300, 11], [140, 325, 13], [100, 327, 11], [74, 342, 10], [82, 396, 10],
      [46, 424, 10], [10, 396, 10], [18, 342, 10], [-8, 327, 11], [-70, 320, 13, 3], [-150, 300, 15, 8], [-190, 220, 18, 11], [-180, 120, 16, 11], [-110, 40, 15, 4], [-50, 5, 16]],
    cuts: [{ a: 8, b: 12, w: 9, f: 0.1 }], // ブーストがあれば通れる近道（ふつうだと遅い床）
    boxCtrl: [1, 6, 16],
    pads: [{ t: 'dash', c: 0, off: 60, lat: 0.35 }, { t: 'dash', c: 4, off: 0, lat: 0 }, { t: 'jump', c: 16, off: 25 }, { t: 'dash', c: 14, off: 10, lat: -0.3 }]
  },
  {
    name: 'フードコート', theme: 'food', desc: '2階のテラスとせまい屋台通り。ブーストで客席の間をつっきれ',
    ctrl: [[0, 0, 15], [170, 0, 15], [250, 40, 12], [265, 120, 9], [240, 180, 9], [180, 200, 10], [130, 240, 14], [130, 320, 18], [190, 370, 16, 6], [290, 370, 12, 11],
      [360, 400, 11, 11], [370, 470, 13, 11], [300, 520, 16, 6], [170, 520, 16], [60, 510, 14], [-20, 470, 12],
      [-40, 392, 9], [-105, 390, 10], [-132, 355, 10], [-105, 320, 10], [-40, 325, 9],
      [-40, 170, 12], [-30, 60, 14]].map(sc2(0.9)),
    cuts: [{ a: 16, b: 20, w: 9, f: 0.12 }],
    boxCtrl: [1, 7, 13],
    pads: [{ t: 'dash', c: 1, off: -50, lat: 0.3 }, { t: 'jump', c: 7, off: 15 }, { t: 'dash', c: 13, off: 0, lat: -0.35 }, { t: 'dash', c: 21, off: 0, lat: 0 }]
  },
  {
    name: 'ホームセンター', theme: 'home', desc: '材木と工具の間を走る。搬入スロープと園芸コーナーの近道',
    ctrl: [[0, 0, 16], [200, 0, 16], [280, 50, 14], [290, 150, 11], [230, 200, 9], [150, 190, 9], [100, 230, 11], [110, 320, 14], [200, 360, 16, 6], [300, 360, 13, 12],
      [360, 420, 11, 12], [340, 500, 12, 6], [240, 520, 14], [110, 515, 16], [35, 500, 12], [6, 506, 10], [-4, 566, 10], [-52, 590, 10], [-94, 552, 10], [-58, 490, 10], [-84, 452, 11],
      [-80, 320, 10], [-110, 220, 10], [-100, 120, 13], [-60, 40, 15]].map(sc2(0.85)),
    cuts: [{ a: 15, b: 19, w: 9, f: 0.1 }],
    boxCtrl: [1, 8, 13],
    pads: [{ t: 'dash', c: 1, off: 0, lat: -0.3 }, { t: 'jump', c: 8, off: 0 }, { t: 'dash', c: 12, off: 0, lat: 0.3 }, { t: 'jump', c: 22, off: 10 }]
  },
  // ---- ここからスーパーの外のマップ ----
  {
    name: '夜の遊園地', theme: 'park', desc: 'ジェットコースターの坂をのぼって、てっぺんからグライダー！',
    ctrl: [[0, 0, 16], [170, 0, 14], [260, 40, 14], [300, 150, 14], [300, 250, 13, 12], [280, 330, 12, 22], [225, 380, 13, 24], [140, 388, 13, 24],
      [-20, 385, 14, 8], [-110, 360, 14, 2], ...omega([-150, 250], [0, -1], [-1, 0]), [-140, 110, 13], [-90, 40, 14], [-40, 5, 15]],
    cuts: [{ a: 11, b: 15, w: 9, f: 0.1 }],
    boxCtrl: [1, 6, 9, 18],
    pads: [{ t: 'dash', c: 1, off: -40, lat: 0.3 }, { t: 'glide', c: 7, off: 0, gap: 110 }, { t: 'dash', c: 17, off: 0, lat: -0.3 }, { t: 'jump', c: 18, off: 20 }],
    zones: [{ kind: 'oranges', skin: 'ball', from: 2, to: 3, n: 4, sign: '🎈 巨大ボールが転がってきます' }]
  },
  {
    name: '雪山', theme: 'snow', desc: '山のてっぺんまでのぼって、ジャンプ台からグライダー。雪玉とアイスバーン',
    ctrl: [[0, 0, 16], [160, 0, 16, 2], [260, 40, 13, 8], [300, 130, 11, 16], [250, 200, 10, 22], [170, 200, 10, 26], [120, 250, 12, 30], [150, 330, 14, 32],
      [250, 360, 14, 32], [330, 420, 13, 30], [330, 520, 14, 24], [230, 570, 14, 14], [60, 560, 14, 4], [-60, 540, 14], [-130, 470, 14], [-140, 380, 13],
      ...omega([-140, 270], [0, -1], [-1, 0], 0, 1 / 0.88), [-150, 140, 12, 4], [-120, 60, 14, 3], [-60, 15, 15]].map(sc2(0.88)),
    cuts: [{ a: 17, b: 21, w: 9, f: 0.1 }],
    boxCtrl: [1, 6, 12, 15],
    pads: [{ t: 'dash', c: 1, off: -50, lat: 0.3 }, { t: 'glide', c: 9, off: 10, gap: 100 }, { t: 'jump', c: 11, off: 30 }, { t: 'dash', c: 24, off: 0, lat: -0.3 }],
    zones: [
      { kind: 'oranges', skin: 'snowball', from: 7, to: 8, n: 3, sign: '⛄ 雪玉が転がってきます' },
      { kind: 'ice', deco: 'snowman', from: 13, to: 15, n: 3, sign: '⛸ こおった湖 すべります' }
    ]
  },
  {
    name: '南の島ビーチ', theme: 'beach', desc: 'がけの上の灯台から海の上をグライダー。ヤシの木と波しぶき',
    ctrl: [[0, 0, 17], [180, 0, 16], [280, 40, 14], [330, 130, 13, 4], [330, 240, 12, 12], [280, 320, 11, 18], [190, 345, 12, 20], [110, 330, 12, 20],
      [-30, 330, 14, 4], [-120, 330, 14], [-180, 280, 14], [-190, 200, 13], ...omega([-160, 100], [0.35, -0.94], [-0.94, -0.35]), [-80, 10, 16]],
    cuts: [{ a: 13, b: 17, w: 9, f: 0.1 }],
    boxCtrl: [1, 6, 11, 19],
    pads: [{ t: 'dash', c: 1, off: -40, lat: 0.3 }, { t: 'jump', c: 2, off: 40 }, { t: 'glide', c: 7, off: 0, gap: 105 }, { t: 'dash', c: 19, off: 0, lat: -0.3 }],
    zones: [{ kind: 'forest', deco: 'palm', skin: 'wave', from: 8, to: 11, n: 5, sign: '🌴 ヤシの林と波しぶき' }]
  },
  {
    name: 'さくらの城下町', theme: 'castle', desc: '鳥居のトンネルとお城の石垣。交互にしまる城門に注意',
    ctrl: [[0, 0, 15], [190, 0, 15], [270, 40, 13], [290, 120, 11, 4], [250, 190, 10, 10], [170, 200, 10, 12], [110, 240, 11, 12], [120, 320, 12, 12], [200, 350, 13, 8],
      [290, 360, 14], [330, 430, 14], [300, 520, 14], [190, 535, 13], [85, 478, 12], ...omega([-40, 470], [-1, 0], [0, 1]), [-110, 400, 12], [-120, 290, 13], [-120, 170, 14], [-80, 60, 15]],
    cuts: [{ a: 15, b: 19, w: 9, f: 0.1 }],
    boxCtrl: [1, 6, 12, 22],
    pads: [{ t: 'dash', c: 1, off: -60, lat: -0.3 }, { t: 'jump', c: 8, off: 20 }, { t: 'dash', c: 22, off: 0, lat: 0.3 }, { t: 'jump', c: 23, off: 30 }],
    zones: [{ kind: 'doors', skin: 'gate', from: 9, to: 11, n: 4, sign: '🏯 城門 開閉注意' }]
  },
  {
    name: '宇宙ステーション', theme: 'space', desc: '重力が弱い！ 宇宙にうかぶコースで大ジャンプとグライダー',
    grav: 0.55,
    ctrl: [[0, 0, 15, 20], [170, 0, 15, 20], [260, 50, 13, 24], [280, 150, 12, 30], [230, 230, 12, 30], [140, 240, 12, 30], [20, 250, 14, 16], [-80, 270, 14, 16],
      [-130, 340, 14, 16], [-110, 430, 13, 20], ...omega([60, 470], [1, 0], [0, -1], 24, 1 / 0.82), [170, 500, 12, 24], [140, 580, 13, 20], [0, 600, 14, 16],
      [-150, 570, 14, 18], [-220, 460, 13, 20], [-230, 300, 13, 20], [-200, 150, 14, 20], [-110, 40, 15, 20]].map(sc2(0.82)),
    cuts: [{ a: 11, b: 15, w: 9, f: 0.1 }],
    boxCtrl: [1, 9, 17, 22],
    pads: [{ t: 'jump', c: 1, off: -30 }, { t: 'glide', c: 5, off: 0, gap: 90 }, { t: 'dash', c: 9, off: 0, lat: 0.3 }, { t: 'dash', c: 17, off: 0, lat: -0.3 },
      { t: 'glide', c: 21, off: 10, gap: 80 }, { t: 'jump', c: 23, off: 0 }],
    zones: [{ kind: 'rocks', deco: 'rock', from: 6, to: 8, n: 5, sign: '☄ 小惑星帯' }]
  },
  // ---- 練習コース（CPUなし。ルームでは選べない） ----
  {
    name: 'ドリフト練習場', theme: 'practice', practice: true, desc: 'ゆるいカーブ・直角・S字・ヘアピン。ドリフトの練習に',
    ctrl: [[0, 0, 18], [180, 0, 18], [290, 30, 17], [350, 120, 17], [345, 230, 17], [300, 300, 16], [210, 300, 16], [170, 360, 15], [100, 380, 15], [60, 330, 15],
      [0, 320, 16], [-80, 330, 16], [-150, 380, 17], [-200, 330, 17], [-170, 270, 16], [-120, 230, 16], [-150, 150, 17], [-150, 60, 18], [-90, 5, 18]],
    boxCtrl: [1, 10],
    pads: [{ t: 'dash', c: 0, off: 60, lat: 0 }, { t: 'jump', c: 10, off: 30 }, { t: 'dash', c: 16, off: 30, lat: 0 }],
    signs: [
      { c: 1, off: 20, t: '① ゆるいカーブ　Kでドリフト→青い火花ではなす' },
      { c: 4, off: 40, t: '② 直角カーブ　オレンジの火花まで ためよう' },
      { c: 6, off: 10, t: '③ S字　右→左 と1回ずつドリフト' },
      { c: 10, off: -10, t: '④ ジャンプ台　空中ではドリフトできない' },
      { c: 11, off: 10, t: '⑤ ヘアピン　長くドリフトして紫の火花！' },
      { c: 16, off: -15, t: '⑥ ダッシュ板　ふむと加速' }
    ]
  }
];
// マップえらびの画面に出すコースの形（点を少なくしたもの）
const MAP_PREVIEW = MAPS.map(def => {
  const B = buildPts(def.ctrl), step = Math.max(1, Math.round(B.pts.length / 140));
  const pts = [];
  for (let i = 0; i < B.pts.length; i += step) pts.push([Math.round(B.pts[i][0]), Math.round(B.pts[i][1]), Math.round(B.ys[i])]);
  const cuts = (def.cuts || []).map(c => [def.ctrl[c.a][0], def.ctrl[c.a][1], def.ctrl[c.b][0], def.ctrl[c.b][1]].map(Math.round));
  return { name: def.name, desc: def.desc, practice: !!def.practice, pts, cuts };
});

const COLORS = ['#e53935', '#1e88e5', '#43a047', '#fdd835', '#8e24aa', '#fb8c00',
  '#00acc1', '#d81b60', '#6d4c41', '#3949ab', '#7cb342', '#546e7a'];
const CPU_NAMES = ['特売ハンター', 'カゴ職人', 'レジ打ち名人', '試食マニア', '半額シール', 'エコバッグ',
  'ポイント5倍', '閉店ガラガラ', 'お一人様1点', '冷凍食品', 'カートの鬼', '買い忘れ'];
const GUARD = new Set(['banana', 'tuna', 'egg']); // 後ろにつけてガードできるアイテム
const LIMIT2 = ['gyomu', 'wrap'];                   // レースの中で同時に2つまでのアイテム
function countLive(R, k) { // 持っている・ルーレット中・使っている最中の数
  const now = Date.now(); let n = 0;
  for (const r of R.racers) {
    n += r.items.filter(t => t === k).length + r.pending.filter(p => p.type === k).length;
    if (k === 'gyomu' && now < (r.st.giant || 0)) n++;
    if (k === 'wrap' && now < (r.st.ghost || 0)) n++;
  }
  return n;
}
const MULTI = { drink: 3, hot: 5 };                // 何回も使えるアイテム（栄養ドリンク3本・激辛ソース5発）
const EFF = { spin: 1300, egg: 800, wax: 1600, crash: 700, stop: 2500, dark: 3000, flour: 3500, boost: 900, giant: 6000, squash: 3000 };

// =====================================================
//  コース計算・カートの動き（index.html と同じ処理）
// =====================================================
function crPoint(p0, p1, p2, p3, t) { // centripetal Catmull-Rom
  const d = (p, q) => Math.pow(Math.hypot(q[0] - p[0], q[1] - p[1]), 0.5) || 1e-4;
  const t0 = 0, t1 = t0 + d(p0, p1), t2 = t1 + d(p1, p2), t3 = t2 + d(p2, p3);
  const tt = t1 + (t2 - t1) * t;
  const L = (a, b, ta, tb) => {
    const u = (tb - tt) / (tb - ta), v = (tt - ta) / (tb - ta);
    return [u * a[0] + v * b[0], u * a[1] + v * b[1]];
  };
  const A1 = L(p0, p1, t0, t1), A2 = L(p1, p2, t1, t2), A3 = L(p2, p3, t2, t3);
  const B1 = L(A1, A2, t0, t2), B2 = L(A2, A3, t1, t3);
  return L(B1, B2, t1, t2);
}
function buildPts(ctrl) { // 点列と、それぞれの点の道幅（半分）と高さ。制御点は [x, z, 道幅の半分, 高さ]
  const n = ctrl.length, pts = [], hw = [], ys = [];
  for (let i = 0; i < n; i++) {
    const p0 = ctrl[(i - 1 + n) % n], p1 = ctrl[i], p2 = ctrl[(i + 1) % n], p3 = ctrl[(i + 2) % n];
    const steps = Math.max(2, Math.ceil(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / 3));
    const w1 = p1[2] || HALF_W, w2 = p2[2] || HALF_W, y1 = p1[3] || 0, y2 = p2[3] || 0;
    for (let s = 0; s < steps; s++) {
      const t = s / steps, p = crPoint(p0, p1, p2, p3, t), sm = t * t * (3 - 2 * t);
      pts.push([Math.round(p[0] * 100) / 100, Math.round(p[1] * 100) / 100]);
      hw.push(Math.round((w1 + (w2 - w1) * sm) * 100) / 100);
      ys.push(Math.round((y1 + (y2 - y1) * sm) * 100) / 100);
    }
  }
  return { pts, hw, ys };
}
function prepTrack(pts, half, hw, ys) {
  const N = pts.length, tan = [], seg = [], cum = [];
  let L = 0;
  for (let i = 0; i < N; i++) {
    const a = pts[i], b = pts[(i + 1) % N];
    const dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz) || 1e-3;
    tan.push([dx / l, dz / l]); seg.push(l); cum.push(L); L += l;
  }
  return { pts, N, tan, seg, cum, L, half, hw: hw || pts.map(() => half), ys: ys || pts.map(() => 0), cuts: [] };
}
function nearest(T, x, z, hint, win) {
  const N = T.N;
  let best = Infinity, bi = 0, bt = 0;
  const from = hint == null ? 0 : hint - win, to = hint == null ? N - 1 : hint + win;
  for (let k = from; k <= to; k++) {
    const i = ((k % N) + N) % N, a = T.pts[i], b = T.pts[(i + 1) % N];
    const dx = b[0] - a[0], dz = b[1] - a[1], l2 = dx * dx + dz * dz || 1e-6;
    let t = ((x - a[0]) * dx + (z - a[1]) * dz) / l2;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const px = a[0] + dx * t, pz = a[1] + dz * t, d = (x - px) * (x - px) + (z - pz) * (z - pz);
    if (d < best) { best = d; bi = i; bt = t; }
  }
  const a = T.pts[bi], tn = T.tan[bi];
  const px = a[0] + tn[0] * T.seg[bi] * bt, pz = a[1] + tn[1] * T.seg[bi] * bt;
  const lat = (x - px) * (-tn[1]) + (z - pz) * tn[0];
  const hw = T.hw[bi] + (T.hw[(bi + 1) % N] - T.hw[bi]) * bt; // ここの道幅（半分）
  const y0 = T.ys[bi], y1 = T.ys[(bi + 1) % N];
  return { i: bi, s: T.cum[bi] + T.seg[bi] * bt, lat, tx: tn[0], tz: tn[1], hw, gy: y0 + (y1 - y0) * bt, sl: (y1 - y0) / T.seg[bi] }; // gy=地面の高さ sl=坂のかたむき
}
function pointAtS(T, s) {
  s = ((s % T.L) + T.L) % T.L;
  let i = 0;
  while (i < T.N - 1 && T.cum[i + 1] <= s) i++;
  const t = (s - T.cum[i]) / T.seg[i], a = T.pts[i], tn = T.tan[i];
  return { x: a[0] + tn[0] * T.seg[i] * t, z: a[1] + tn[1] * T.seg[i] * t, i, tx: tn[0], tz: tn[1], hw: T.hw[i] + (T.hw[(i + 1) % T.N] - T.hw[i]) * t, gy: T.ys[i] + (T.ys[(i + 1) % T.N] - T.ys[i]) * t };
}
function angDiff(a, b) {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}
function stepKart(k, inp, dt, now) {
  const st = k.st, base = 40 * (k.skill || 1), gy = k.gy || 0, grav = k.grav || 1; // gy=今いる地面の高さ grav=重力（宇宙は弱い）
  let maxV = base, accel = 24, grip = 1;
  let thr = inp.throttle, steer = inp.steer;
  if (now < st.boost) { maxV *= 1.3; thr = 1; accel = 45; } // コーラ（前より弱く短く）
  else if (now < st.mt) { maxV *= st.mtP || 1.12; thr = 1; accel = 34; } // ミニターボ・ダッシュ板
  if (now < st.giant) { maxV = Math.max(maxV, base * 1.5); accel = Math.max(accel, 40); } // 業務用カートは1.5倍
  if (now < st.dark) maxV *= 0.7;
  if (now < st.squash) { maxV *= 0.55; accel *= 0.6; } // ぺちゃんこ
  const boosting = now < st.boost || now < st.giant || (now < st.mt && (st.mtP || 1) >= 1.2); // コーラ・業務用・ダッシュ板・スタートダッシュ
  if (k.offroad && !boosting) maxV *= k.offroad === true ? 0.12 : k.offroad; // 近道の床はふつうだと遅い（ブースト中は平気。通路ごとに速さを調整）
  const stun = now < st.spin || now < st.stop;
  const gliding = k.glide && ((k.y || 0) > gy || (k.vy || 0) > 0); // グライダー中はスピードが落ちない（谷に落ちないように）
  if (stun) { thr = 0; steer = 0; if (!gliding) k.v *= Math.pow(0.12, dt); }
  if (now < st.crash || now < st.stall) { thr = 0; if (!gliding) k.v *= Math.pow(0.02, dt); }
  const waxed = now < st.wax;
  if (waxed) { steer = Math.sin(now / 170) * 0.7; grip = 0.12; }
  else if (k.ice) grip = 0.3; // アイスバーン
  const air = (k.y || 0) > gy + 0.02 || (k.vy || 0) !== 0; // ジャンプ・グライダー中
  if (air) steer *= k.glide ? 0.8 : 0.45;
  else if (k.sl) { // 坂：のぼりは少しおそく、くだりは少し速く
    const sl = Math.max(-0.3, Math.min(0.3, k.sl));
    maxV *= 1 - sl * 0.45;
    k.v -= sl * 9 * dt;
  }
  // ドリフト（Kを押しながら曲がる → 離すとミニターボ）
  if (k.drift) {
    if (!inp.drift || stun || waxed || k.v < 12 || now < st.crash) {
      const lv = k.drift.lv;
      if (lv > 0 && !stun && !waxed) {
        st.mt = now + [0, 550, 900, 1250][lv];
        st.mtP = [1, 1.08, 1.12, 1.16][lv];
        k.mtFire = lv;
      }
      k.drift = null;
    }
  } else if (inp.drift && !air && Math.abs(steer) > 0.1 && k.v > 18 && !stun && !waxed) {
    k.drift = { dir: Math.sign(steer), c: 0, lv: 0 };
    k.hop = 1;
  }
  if (k.drift) maxV *= 0.97;
  if (air) { if (k.glide && k.v < 30) k.v += 10 * dt; } // 空中ではアクセルもブレーキも効かない
  else if (thr > 0) k.v += accel * thr * dt * (k.v < 0 ? 2 : 1);
  else if (thr < 0) { if (k.v > 0) k.v -= 50 * dt * -thr; else k.v -= 16 * dt * -thr; }
  else k.v -= Math.sign(k.v) * Math.min(Math.abs(k.v), 9 * dt);
  if (gliding) maxV = Math.max(maxV, 32);
  if (k.v > maxV) k.v = Math.max(maxV, k.v - (k.offroad && !boosting ? 90 : 35) * dt);
  if (k.v < -14) k.v = -14;
  if (k.mh == null) k.mh = k.h;
  if (k.da == null) k.da = 0;
  const sf = Math.min(1, Math.abs(k.v) / 10);
  const tr = 2.4 * (1 - 0.3 * Math.min(1, Math.abs(k.v) / 45));
  if (k.drift) {
    // 進む道すじが円をえがく（回転の中心はカートから離れたところ）
    // 内側に切るほど小回り、外側に切るほど大回り
    const d = k.drift, s = Math.max(-1, Math.min(1, steer * d.dir));
    const f = s >= 0 ? 0.85 + 0.45 * s : 0.85 + 0.65 * s * 0.95; // 内側:1.3  なし:0.85  外側:0.23
    k.mh -= d.dir * f * tr * sf * dt;
    const target = -d.dir * (0.3 + 0.12 * s); // 車体は進む向きより少し内側を向く（後ろが外にすべる）
    k.da += (target - k.da) * Math.min(1, dt * 6);
    k.h = k.mh + k.da;
    d.c += dt * (1 + 0.6 * Math.max(0, s)) * (k.ice ? 1.4 : 1); // 氷の上はためやすい
    d.lv = d.c > 2.7 ? 3 : d.c > 1.7 ? 2 : d.c > 0.8 ? 1 : 0;
  } else {
    k.h -= steer * tr * sf * dt * (k.v < 0 ? -1 : 1);
    if (k.da) { // ドリフトが終わったら車体のずれを少しずつ戻す
      const back = k.da * Math.min(1, dt * 6);
      k.da -= back; k.h -= back * 0.6;
    }
    k.mh += angDiff(k.h, k.mh) * Math.min(1, dt * grip * 10);
  }
  k.x += Math.sin(k.mh) * k.v * dt;
  k.z += Math.cos(k.mh) * k.v * dt;
  if (air) { // 落ちてくる（グライダーはゆっくり）
    k.vy = (k.vy || 0) - (k.glide ? 5.5 : 28) * grav * dt;
    k.y = (k.y || 0) + k.vy * dt;
    k.airT = (k.airT || 0) + dt;
    if (k.y <= gy) {
      k.y = gy; k.vy = 0;
      if (k.airT > 0.35 && !stun) { // 着地でちょっとだけ加速
        if (now >= (st.mt || 0)) st.mtP = 1.12;
        st.mt = Math.max(st.mt || 0, now + 500);
        k.landed = 1;
      }
      k.airT = 0; k.glide = false;
    }
  }
}
function cutDist(x, z, c) { // 近道の通路（線）までの距離
  const dx = c.bx - c.ax, dz = c.bz - c.az, l2 = dx * dx + dz * dz || 1;
  let t = ((x - c.ax) * dx + (z - c.az) * dz) / l2;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const px = c.ax + dx * t, pz = c.az + dz * t;
  return { d: Math.hypot(x - px, z - pz), px, pz };
}
function cutY(c, x, z) { // 近道の通路の高さ（両はしの高さをつなぐ）
  const dx = c.bx - c.ax, dz = c.bz - c.az, l2 = dx * dx + dz * dz || 1;
  let t = ((x - c.ax) * dx + (z - c.az) * dz) / l2;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return (c.ya || 0) + ((c.yb || 0) - (c.ya || 0)) * t;
}
// 近道の通路の中の「進みぐあい」：通路の入口（コースのはし）→出口を、コースの sa→sb にならして数える
// （通路のまん中で、入口あつかい→出口あつかいに急に変わって順位が飛ばないように）
function cutProgS(T, x, z, nr) {
  if (Math.abs(nr.lat) <= nr.hw) return nr.s; // 本コースの上
  for (const c of T.cuts || []) {
    if (cutDist(x, z, c).d > c.w + 1) continue;
    const dx = c.bx - c.ax, dz = c.bz - c.az, l2 = dx * dx + dz * dz || 1;
    const ea = c.ea || 0, eb = c.eb == null ? 1 : c.eb;
    let t = (((x - c.ax) * dx + (z - c.az) * dz) / l2 - ea) / Math.max(0.05, eb - ea);
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const span = wrapS(T, c.sb - c.sa);
    return ((c.sa + span * t) % T.L + T.L) % T.L;
  }
  return nr.s;
}
function setGround(k, nr, gy, onCut) { // 地面の高さ・坂を決めて、地面にいるならくっつける
  k.gy = gy;
  k.sl = onCut ? 0 : nr.sl * (Math.sin(k.mh == null ? k.h : k.mh) * nr.tx + Math.cos(k.mh == null ? k.h : k.mh) * nr.tz);
  if (!k.vy && !k.fall) k.y = gy;
}
function clampWall(k, T, dt) {
  let nr = nearest(T, k.x, k.z, k.seg, 20);
  const r = 1.6 * (k.scale || 1);
  let cut = null;
  for (const c of T.cuts || []) { const cd = cutDist(k.x, k.z, c); if (cd.d < c.w + 3) { cut = { c, cd }; break; } }
  if (cut || Math.abs(nr.lat) > nr.hw + 4) { // 近道の中では、コース全体から一番近い所をさがす
    const g = nearest(T, k.x, k.z, null);
    if (Math.abs(g.lat) < Math.abs(nr.lat)) nr = g;
  }
  k.seg = nr.i;
  k.offroad = false;
  const lim = nr.hw - r;
  if (Math.abs(nr.lat) > lim) {
    const overMain = Math.abs(nr.lat) - lim, overCut = cut ? cut.cd.d - (cut.c.w - r) : 1e9;
    if (overCut <= 0) { // 近道の通路の中（ふつうは遅い床）
      k.offroad = Math.abs(nr.lat) > nr.hw - 0.5 ? cut.c.f || 0.12 : false;
      setGround(k, nr, k.offroad ? cutY(cut.c, k.x, k.z) : nr.gy, !!k.offroad);
      return nr;
    }
    if (overCut < overMain) { // 近道の通路のかべ
      const cd = cut.cd, f = overCut / (cd.d || 1);
      k.x -= (k.x - cd.px) * f; k.z -= (k.z - cd.pz) * f;
      k.v *= Math.max(0, 1 - 1.5 * dt);
      k.offroad = cut.c.f || 0.12;
      setGround(k, nr, cutY(cut.c, k.x, k.z), true);
      return nr;
    }
    const sg = Math.sign(nr.lat), nx = -nr.tz, nz = nr.tx, over = nr.lat - sg * lim;
    k.x -= nx * over; k.z -= nz * over;
    const into = (Math.sin(k.mh) * nx + Math.cos(k.mh) * nz) * sg * (k.v < 0 ? -1 : 1);
    if (into > 0 && !(k.glide && k.vy)) k.v *= Math.max(0, 1 - into * 2.5 * dt); // グライダー中は壁にふれても落ちない
    nr.wall = sg;
  }
  setGround(k, nr, nr.gy, false);
  return nr;
}
function updateProgress(r, T, nr, s) {
  if (s == null) s = nr.s;
  let d = s - r.lastS;
  if (d < -T.L / 2) d += T.L; else if (d > T.L / 2) d -= T.L;
  r.total += d; r.lastS = s;
}

// =====================================================
//  ギミック（server.js と index.html で同じ処理）
//  どのギミックも「どこか1か所は必ず通れる」ようにしてある
// =====================================================
const wrapS = (T, d) => d > T.L / 2 ? d - T.L : d < -T.L / 2 ? d + T.L : d;
const cyc = (t, P, ph) => ((((t / P) + ph) % 1) + 1) % 1;
// 冷凍ケースの扉：[左の閉まり具合, 右の閉まり具合]（0=開いている 1=閉まっている）。左右が同時に閉まることはない
function doorState(g, t) { // 左が閉まる → 両方あく → 右が閉まる → 両方あく
  const u = cyc(t, g.period, g.ph);
  const ramp = (a, b, c, d) => u < a ? 0 : u < b ? (u - a) / (b - a) : u < c ? 1 : u < d ? 1 - (u - c) / (d - c) : 0;
  return [ramp(0, 0.1, 0.35, 0.45), ramp(0.5, 0.6, 0.85, 0.95)];
}
// 障害物の高さ（これより高く飛んでいたら、上を通りぬけられる）
function gimTop(g) {
  if (g.type === 'door') return g.skin === 'gate' ? 13 : 27;
  if (g.type === 'orange') return g.r * 2;
  return ({ cup: 9, broccoli: 16, snowman: g.r * 3.5, palm: g.r * 5, rock: g.r * 2.5 })[g.deco] || 10;
}
// 転がるオレンジ：コースを左右に行ったり来たり（オレンジより道のほうが広いので、すき間が必ずある）
function orangeLat(g, t, half) { return Math.sin(cyc(t, g.period, g.ph) * Math.PI * 2) * (half - g.r - 0.5); }
// ミスト：左だけ → 止まる → 右だけ → 止まる（-1=左 1=右 0=止まっている）
function mistSide(g, t) { const u = cyc(t, g.period, g.ph); return u < 0.4 ? -1 : u < 0.5 ? 0 : u < 0.9 ? 1 : 0; }
function gimmickPhysics(k, T, gims, t, nr) {
  let ev = null;
  k.ice = false;
  if (!gims || !gims.length) return ev;
  const rad = 1.6 * (k.scale || 1), hh = (k.y || 0) - (k.gy || 0); // hh=地面からの高さ
  for (const g of gims) {
    if (g.type === 'ice') { const a = wrapS(T, nr.s - g.s0); if (a >= 0 && a <= g.len) { if (hh < 0.5) k.ice = true; } continue; }
    const ds = wrapS(T, nr.s - g.s);
    if (Math.abs(ds) > 25) continue;
    if (g.type !== 'mist' && hh > gimTop(g)) continue; // グライダー・ジャンプで上を飛んでいるときは当たらない
    if (g.type === 'door') {
      const [cl, cr] = doorState(g, t), th = 1.2 + rad;
      const hit = (cl > 0.55 && nr.lat < rad * 0.25) || (cr > 0.55 && nr.lat > -rad * 0.25);
      if (hit && Math.abs(ds) < th) {
        const side = ds < 0 ? -1 : 1, p = pointAtS(T, g.s + side * th);
        k.x = p.x - p.tz * nr.lat; k.z = p.z + p.tx * nr.lat;
        const along = (Math.sin(k.mh) * p.tx + Math.cos(k.mh) * p.tz) * k.v;
        if (along * -side > 0) { k.v *= 0.2; ev = ev || 'bonk'; }
      }
    } else if (g.type === 'pillar' || g.type === 'orange') {
      const lat = g.type === 'orange' ? orangeLat(g, t, T.half) : g.lat;
      const cx = g.bx - g.btz * lat, cz = g.bz + g.btx * lat;
      const dx = k.x - cx, dz = k.z - cz, d = Math.hypot(dx, dz), md = g.r + rad;
      if (d < md && d > 0.001) {
        k.x = cx + dx / d * md; k.z = cz + dz / d * md;
        const into = -(Math.sin(k.mh) * dx + Math.cos(k.mh) * dz) / d * Math.sign(k.v || 1);
        if (g.type === 'orange') { ev = 'spin'; k.hitGim = g; } // どのボールに当たったか（通知用）
        else if (into > 0.2) { k.v *= 0.55; ev = ev || 'bonk'; }
      }
    } else if (g.type === 'mist') {
      const sd = mistSide(g, t);
      if (sd && hh < 6 && Math.abs(ds) < g.len / 2 && nr.lat * sd > 0) ev = ev || 'wax';
    }
  }
  return ev;
}

// ダッシュ板・ジャンプ台・グライダー台・谷（グライダーで飛びこえる所）
function padPhysics(k, T, pads, nr, now) {
  let ev = null;
  if (!pads || !pads.length) return ev;
  const air = (k.y || 0) > (k.gy || 0) + 0.02 || (k.vy || 0) !== 0;
  for (const p of pads) {
    const ds = wrapS(T, nr.s - p.s);
    if (p.type === 'gap') { if (ds > 0 && ds < p.len && !air) ev = 'fall'; continue; }
    if (air || Math.abs(ds) > p.l / 2 || Math.abs(nr.lat - p.lat) > p.w / 2) continue;
    if (p.type === 'dash') {
      if (now >= (k.dashCd || 0)) {
        if (now >= (k.st.mt || 0)) k.st.mtP = 1.3; else k.st.mtP = Math.max(k.st.mtP || 1, 1.3);
        k.st.mt = Math.max(k.st.mt || 0, now + 1000);
        k.dashCd = now + 400; ev = 'dash';
      }
    } else if (p.type === 'jump' && k.v > 5) { k.vy = 13; k.y = (k.gy || 0) + 0.01; k.glide = false; ev = 'jump'; }
    else if (p.type === 'glide' && k.v > 5) { k.vy = 12; k.y = (k.gy || 0) + 0.01; k.glide = true; k.v = Math.max(k.v, 32); ev = 'glide'; }
  }
  return ev;
}

function basePt(T, s, extra) {
  s = ((s % T.L) + T.L) % T.L;
  const p = pointAtS(T, s);
  return Object.assign({ s, bx: +p.x.toFixed(3), bz: +p.z.toFixed(3), btx: +p.tx.toFixed(5), btz: +p.tz.toFixed(5), gy: +p.gy.toFixed(2) }, extra);
}
function buildPads(def, T) {
  const out = [];
  for (const p0 of def.pads || []) {
    const p = Object.assign({}, p0);
    if (p.c != null) p.s = nearest(T, def.ctrl[p.c][0], def.ctrl[p.c][1], null).s + (p.off || 0); // 制御点からの距離で指定
    const hw = pointAtS(T, p.s).hw;
    if (p.t === 'dash') out.push(basePt(T, p.s, { type: 'dash', lat: (p.lat || 0) * hw, w: Math.min(7, hw), l: 7 }));
    if (p.t === 'jump') out.push(basePt(T, p.s, { type: 'jump', lat: 0, w: hw * 2 + 2, l: 5 }));
    if (p.t === 'glide') {
      out.push(basePt(T, p.s, { type: 'glide', lat: 0, w: hw * 2 + 2, l: 6 }));
      out.push(basePt(T, p.s + 9, { type: 'gap', lat: 0, len: p.gap }));
    }
  }
  return out;
}
// 果物（コインのかわり）：ギミック・ダッシュ板・アイテムボックスのない所に、4個ずつ並べる
function buildFruits(T, zones, pads, boxS) {
  const ex = [];
  for (const z of zones) ex.push([z.s0 - 20, z.s1 + 15]);
  for (const p of pads) ex.push(p.type === 'gap' ? [p.s - 30, p.s + p.len + 15] : [p.s - 14, p.s + 14]);
  for (const b of boxS) ex.push([b - 15, b + 15]);
  const bad = s => ex.some(([a, b]) => { const d = wrapS(T, s - a); return d >= 0 && d <= b - a; });
  const out = [];
  let k = 0;
  for (let s = 35; s < T.L - 30; s += 62) {
    if (bad(s) || bad(s + 15)) continue;
    const row = k % 2 === 0, hw = pointAtS(T, s).hw, lat0 = [-0.45, 0, 0.45][k % 3] * hw;
    k++;
    for (let i = 0; i < 4; i++) {
      const ss = row ? s : s + i * 4.5, lat = row ? (-0.45 + i * 0.3) * hw : lat0, p = pointAtS(T, ss);
      out.push({ x: +(p.x - p.tz * lat).toFixed(2), z: +(p.z + p.tx * lat).toFixed(2), y: +p.gy.toFixed(2), active: true, respawn: 0 });
    }
  }
  return out;
}
function buildGimmicks(def, T) {
  const gims = [], zones = [];
  const sOf = i => nearest(T, def.ctrl[i][0], def.ctrl[i][1], null).s;
  const base = (s, extra) => basePt(T, s, extra);
  for (const z of def.zones || []) {
    const s0 = sOf(z.from) + 10;
    let s1 = sOf(z.to) - 10;
    if (s1 < s0) s1 += T.L;
    const len = s1 - s0, at = f => s0 + len * f;
    zones.push({ s0, s1, kind: z.kind, sign: z.sign, skin: z.skin, gy: pointAtS(T, s0 - 14).gy });
    if (z.kind === 'doors') for (let k = 0; k < z.n; k++) gims.push(base(at((k + 0.5) / z.n), { type: 'door', skin: z.skin, period: 7000, ph: (k % 2) * 0.5 + k * 0.08 })); // ゆっくり開け閉め
    if (z.kind === 'ice') {
      gims.push({ type: 'ice', s0: ((s0 % T.L) + T.L) % T.L, len, gy: pointAtS(T, s0).gy });
      for (let k = 0; k < z.n; k++) gims.push(base(at((k + 0.5) / z.n), { type: 'pillar', deco: z.deco || 'cup', lat: (k % 2 ? 1 : -1) * 0.4 * T.half, r: 4 }));
    }
    if (z.kind === 'oranges') for (let k = 0; k < z.n; k++) gims.push(base(at((k + 0.5) / z.n), { type: 'orange', skin: z.skin, r: 4, period: 4500 + (k % 2) * 650, ph: k * 0.37 })); // ゆっくり転がる
    if (z.kind === 'rocks') { // 宇宙の岩：真ん中に1つ → 両はしに2つ（どこかは必ず通れる）
      for (let k = 0; k < z.n; k++) {
        const s = at(0.08 + k * (0.84 / Math.max(1, z.n - 1)));
        if (k % 2 === 0) gims.push(base(s, { type: 'pillar', deco: z.deco || 'rock', lat: 0, r: 3.4 }));
        else for (const sg of [-1, 1]) gims.push(base(s, { type: 'pillar', deco: z.deco || 'rock', lat: sg * 0.72 * T.half, r: 2.6 }));
      }
    }
    if (z.kind === 'forest') {
      // 真ん中に1本（左右に分かれる）→ 両はしに2本（真ん中を通る）をくり返す。どこかは必ず広くあいている
      for (let k = 0; k < z.n; k++) {
        const s = at(0.04 + k * 0.15);
        if (k % 2 === 0) gims.push(base(s, { type: 'pillar', deco: z.deco || 'broccoli', lat: 0, r: 3.2 }));
        else for (const sg of [-1, 1]) gims.push(base(s, { type: 'pillar', deco: z.deco || 'broccoli', lat: sg * 0.75 * T.half, r: 2.4 }));
      }
      gims.push(base(at(0.86), { type: 'mist', skin: z.skin, len: 32, period: 6000, ph: 0 }));
    }
  }
  return { gims, zones };
}

// =====================================================
//  データ保存（アップデートしても消えないように）
//  ・環境変数 MONGODB_URI があれば MongoDB Atlas に保存（Render で使う）
//  ・なければ data.json に保存（自分のパソコンでのテスト用）
// =====================================================
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data.json');
const DB = { users: new Map(), byName: new Map(), byToken: new Map(), chats: new Map(), mongo: null, dirtyU: new Set(), dirtyC: new Set(), mode: 'file' };
const START_MONEY = 200;
const FRUIT_MONEY = 5;                                                    // 果物1個のお金
const PRIZE = [200, 160, 130, 110, 95, 85, 75, 65, 55, 45, 40, 35];       // 順位ごとのお金
const CATALOG = [
  { id: 'b_normal', cat: 'body', name: 'ふつうのカート', price: 0 },
  { id: 'b_plastic', cat: 'body', name: 'プラスチックカゴ', price: 300 },
  { id: 'b_wood', cat: 'body', name: '木のカゴ', price: 500 },
  { id: 'b_black', cat: 'body', name: 'ブラックメタル', price: 600 },
  { id: 'b_neon', cat: 'body', name: 'ネオンカート', price: 1200 },
  { id: 'b_gold', cat: 'body', name: 'ゴールドカート', price: 2000 },
  { id: 'p_red', cat: 'paint', name: 'レッド', price: 0, color: '#e53935' },
  { id: 'p_blue', cat: 'paint', name: 'ブルー', price: 0, color: '#1e88e5' },
  { id: 'p_green', cat: 'paint', name: 'グリーン', price: 100, color: '#43a047' },
  { id: 'p_yellow', cat: 'paint', name: 'イエロー', price: 100, color: '#fdd835' },
  { id: 'p_orange', cat: 'paint', name: 'オレンジ', price: 100, color: '#fb8c00' },
  { id: 'p_purple', cat: 'paint', name: 'パープル', price: 150, color: '#8e24aa' },
  { id: 'p_pink', cat: 'paint', name: 'ピンク', price: 150, color: '#ec407a' },
  { id: 'p_cyan', cat: 'paint', name: 'シアン', price: 150, color: '#00acc1' },
  { id: 'p_white', cat: 'paint', name: 'ホワイト', price: 200, color: '#f5f5f5' },
  { id: 'p_black', cat: 'paint', name: 'ブラック', price: 200, color: '#37474f' },
  { id: 'a_none', cat: 'acc', name: 'なし', price: 0 },
  { id: 'a_flag', cat: 'acc', name: '旗', price: 200 },
  { id: 'a_balloon', cat: 'acc', name: '風船', price: 250 },
  { id: 'a_shades', cat: 'acc', name: 'サングラス', price: 300 },
  { id: 'a_leek', cat: 'acc', name: 'ネギ大盛り', price: 350 },
  { id: 'a_propeller', cat: 'acc', name: 'プロペラぼうし', price: 400 },
  { id: 'a_crown', cat: 'acc', name: '王冠', price: 900 },
  { id: 'w_normal', cat: 'wheel', name: 'ふつうのタイヤ', price: 0 },
  { id: 'w_big', cat: 'wheel', name: 'でかタイヤ', price: 400 },
  { id: 'w_neon', cat: 'wheel', name: '光るタイヤ', price: 600 },
  { id: 'w_gold', cat: 'wheel', name: '金のタイヤ', price: 1000 }
];
const CAT = Object.fromEntries(CATALOG.map(c => [c.id, c]));
const DEFAULT_OWNED = ['b_normal', 'p_red', 'p_blue', 'a_none', 'w_normal'];
const DEFAULT_EQUIP = { body: 'b_normal', paint: 'p_red', acc: 'a_none', wheel: 'w_normal' };
const nameKey = n => String(n).normalize('NFKC').trim().toLowerCase();
function fixUser(u) { // 古いデータでも新しい項目がそろうように
  u.money = u.money || 0;
  u.owned = Array.isArray(u.owned) ? u.owned : [];
  for (const id of DEFAULT_OWNED) if (!u.owned.includes(id)) u.owned.push(id);
  u.equip = Object.assign({}, DEFAULT_EQUIP, u.equip || {});
  u.friends = u.friends || []; u.reqIn = u.reqIn || []; u.reqOut = u.reqOut || [];
  u.unread = u.unread || {}; u.tokens = u.tokens || [];
  u.stats = Object.assign({ races: 0, wins: 0, podium: 0 }, u.stats || {});
  return u;
}
function indexUser(u) { DB.users.set(u._id, u); DB.byName.set(u.nameKey, u); for (const t of u.tokens) DB.byToken.set(t, u); }
async function dbInit() {
  const uri = process.env.MONGODB_URI;
  if (uri) {
    // つながらないときは何回かやり直す（すぐにファイル保存にすると、あとでデータが消えてしまうため）
    for (let tryN = 1; tryN <= 4 && !DB.mongo; tryN++) try {
      const { MongoClient } = require('mongodb');
      const cli = new MongoClient(uri, { serverSelectionTimeoutMS: 8000 });
      await cli.connect();
      const db = cli.db(process.env.MONGODB_DB || 'supercart');
      DB.mongo = { users: db.collection('users'), chats: db.collection('chats') };
      for (const u of await DB.mongo.users.find({}).toArray()) indexUser(fixUser(u));
      for (const c of await DB.mongo.chats.find({}).toArray()) DB.chats.set(c._id, c.msgs || []);
      DB.mode = 'mongo';
      console.log('MongoDB に接続しました（ユーザー ' + DB.users.size + '人）');
      return;
    } catch (e) {
      console.error(`MongoDB に接続できませんでした（${tryN}/4回目）:`, e.message);
      DB.mongo = null;
      if (tryN < 4) await new Promise(r => setTimeout(r, tryN * 2000));
    }
    console.error('⚠ MongoDB に4回つながらなかったので、いまは data.json に保存します。MONGODB_URI・パスワード・Network Access（0.0.0.0/0）を確認してね');
  }
  try {
    const j = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    for (const u of j.users || []) indexUser(fixUser(u));
    for (const [k, v] of Object.entries(j.chats || {})) DB.chats.set(k, v);
  } catch (e) { }
  console.log('data.json に保存します（ユーザー ' + DB.users.size + '人）※Render ではデプロイのたびに消えるので MONGODB_URI を設定してね');
}
const saveUser = u => DB.dirtyU.add(u._id);
const saveChat = k => DB.dirtyC.add(k);
let saving = false;
async function flush() {
  if (saving || (!DB.dirtyU.size && !DB.dirtyC.size)) return;
  saving = true;
  const us = [...DB.dirtyU], cs = [...DB.dirtyC];
  DB.dirtyU.clear(); DB.dirtyC.clear();
  try {
    if (DB.mongo) {
      const uw = us.map(id => DB.users.get(id)).filter(Boolean).map(u => ({ replaceOne: { filter: { _id: u._id }, replacement: u, upsert: true } }));
      if (uw.length) await DB.mongo.users.bulkWrite(uw);
      if (cs.length) await DB.mongo.chats.bulkWrite(cs.map(k => ({ replaceOne: { filter: { _id: k }, replacement: { _id: k, msgs: DB.chats.get(k) || [] }, upsert: true } })));
    } else {
      const j = { users: [...DB.users.values()], chats: Object.fromEntries(DB.chats) };
      await fs.promises.writeFile(DATA_FILE + '.tmp', JSON.stringify(j));
      await fs.promises.rename(DATA_FILE + '.tmp', DATA_FILE);
    }
  } catch (e) {
    console.error('保存エラー:', e.message);
    us.forEach(id => DB.dirtyU.add(id)); cs.forEach(k => DB.dirtyC.add(k));
  }
  saving = false;
}
setInterval(flush, 2000);
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, async () => { await flush(); process.exit(0); }); // 再起動の前に保存

const hashPass = (pass, salt) => crypto.scryptSync(String(pass), salt, 32).toString('hex');
function checkPass(u, pass) {
  const a = Buffer.from(hashPass(pass, u.salt), 'hex'), b = Buffer.from(u.hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const newToken = () => crypto.randomBytes(24).toString('hex');
function addToken(u) {
  const t = newToken();
  u.tokens.push(t);
  while (u.tokens.length > 5) DB.byToken.delete(u.tokens.shift()); // 端末は5台まで
  DB.byToken.set(t, u);
  saveUser(u);
  return t;
}
const myProfile = u => ({ id: u._id, name: u.name, money: u.money, owned: u.owned, equip: u.equip, stats: u.stats });
const online = new Map(); // ユーザーID → ソケットIDの集まり
function emitToUser(uid, ev, data) { const set = online.get(uid); if (set) for (const sid of set) io.to(sid).emit(ev, data); }
function friendsInfo(u) {
  const f = id => { const o = DB.users.get(id); return o && { id, name: o.name, online: online.has(id) }; };
  return { friends: u.friends.map(f).filter(Boolean), reqIn: u.reqIn.map(f).filter(Boolean), reqOut: u.reqOut.map(f).filter(Boolean), unread: u.unread };
}
function pushFriends(uid) { const u = DB.users.get(uid); if (u) emitToUser(uid, 'friends', friendsInfo(u)); }
function makeFriends(a, b) {
  const rm = (arr, id) => { const i = arr.indexOf(id); if (i >= 0) arr.splice(i, 1); };
  rm(a.reqIn, b._id); rm(a.reqOut, b._id); rm(b.reqIn, a._id); rm(b.reqOut, a._id);
  if (!a.friends.includes(b._id)) a.friends.push(b._id);
  if (!b.friends.includes(a._id)) b.friends.push(a._id);
  saveUser(a); saveUser(b); pushFriends(a._id); pushFriends(b._id);
  emitToUser(a._id, 'notice', { t: `👥 ${b.name} とフレンドになりました` });
  emitToUser(b._id, 'notice', { t: `👥 ${a.name} とフレンドになりました` });
}
const chatKey = (a, b) => a < b ? a + ':' + b : b + ':' + a;
// 着せかえ → レースで使う形
function skinOf(u) { const e = u ? u.equip : DEFAULT_EQUIP; return { b: e.body, p: e.paint, a: e.acc, w: e.wheel }; }
function cpuSkin() {
  const pick = a => a[Math.floor(Math.random() * a.length)];
  return { b: pick(['b_normal', 'b_normal', 'b_plastic', 'b_wood', 'b_black']), p: null, a: pick(['a_none', 'a_none', 'a_flag', 'a_balloon', 'a_shades', 'a_propeller', 'a_leek']), w: pick(['w_normal', 'w_normal', 'w_big']) };
}

// =====================================================
//  ルーム
// =====================================================
const rooms = new Map();
function genCode() {
  let c;
  do { c = String(Math.floor(10000 + Math.random() * 90000)); } while (rooms.has(c));
  return c;
}
const cleanName = n => String(n || '').trim().slice(0, 10) || 'おきゃくさま';
const clampMap = i => Math.max(0, Math.min(MAPS.length - 1, parseInt(i) || 0));
const isPracticeMap = i => !!(MAPS[i] && MAPS[i].practice);
function roomInfo(room) {
  return {
    code: room.solo ? null : room.code, solo: room.solo, host: room.host, map: room.map, cpu: room.cpu == null ? 1 : room.cpu,
    maps: MAPS.map(m => ({ name: m.name, desc: m.desc, theme: m.theme })),
    players: [...room.humans.entries()].map(([id, h]) => ({ id, name: h.name })),
    racing: !!room.race
  };
}
const emitRoom = room => io.to(room.code).emit('room', roomInfo(room));
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
// CPUの強さ（0:よわい 1:ふつう 2:つよい 3:鬼）
const CPU_LV = [
  { name: 'よわい', skill: [0.8, 0.07], mt: 0.2, start: 0.15, dash: 0.3, item: [800, 900], ahead: 0.86, behind: 1.04, near: 1.0 },
  { name: 'ふつう', skill: [0.9, 0.1], mt: 0.45, start: 0.4, dash: 0.6, item: [300, 500], ahead: 0.9, behind: 1.08, near: 1.02 },
  { name: 'つよい', skill: [0.99, 0.05], mt: 0.75, start: 0.7, dash: 0.9, item: [200, 350], ahead: 0.96, behind: 1.12, near: 1.05 },
  { name: '鬼', skill: [1.03, 0.04], mt: 0.9, start: 0.9, dash: 1, item: [150, 250], ahead: 0.99, behind: 1.12, near: 1.06 }
];
const clampLv = v => Math.max(0, Math.min(CPU_LV.length - 1, v | 0));
function newAI(lv = 1) {
  const P = CPU_LV[clampLv(lv)];
  return { P, lane: (Math.random() * 2 - 1) * 0.5, laneT: 0, itemT: 0, baseSkill: P.skill[0] + Math.random() * P.skill[1], seed: Math.random() * 10, stuck: 0, curve: 0, dashy: Math.random() < P.dash };
}

function startRace(room) {
  const def = MAPS[room.map], lv = clampLv(room.cpu == null ? 1 : room.cpu);
  const B = buildPts(def.ctrl), T = prepTrack(B.pts, HALF_W, B.hw, B.ys);
  T.cuts = (def.cuts || []).map(c => { // 近道の通路（コースの2か所を結ぶ）
    const a = nearest(T, def.ctrl[c.a][0], def.ctrl[c.a][1], null), b = nearest(T, def.ctrl[c.b][0], def.ctrl[c.b][1], null);
    const pa = pointAtS(T, a.s), pb = pointAtS(T, b.s);
    const len = Math.hypot(pb.x - pa.x, pb.z - pa.z) || 1;
    return { ax: +pa.x.toFixed(2), az: +pa.z.toFixed(2), bx: +pb.x.toFixed(2), bz: +pb.z.toFixed(2), w: c.w, sa: a.s, sb: b.s, ya: +pa.gy.toFixed(2), yb: +pb.gy.toFixed(2), f: c.f || 0.12,
      ea: +(pa.hw / len).toFixed(3), eb: +(1 - pb.hw / len).toFixed(3) }; // ea・eb = 通路がコースのはしから出る所（進みぐあい用）
  });
  const GM = buildGimmicks(def, T), pads = buildPads(def, T);
  const practice = !!room.practice;
  const signs = (def.signs || []).map(sg => {
    const s0 = nearest(T, def.ctrl[sg.c][0], def.ctrl[sg.c][1], null).s + (sg.off || 0), p = pointAtS(T, ((s0 % T.L) + T.L) % T.L);
    return { x: +p.x.toFixed(1), z: +p.z.toFixed(1), y: +p.gy.toFixed(1), tx: +p.tx.toFixed(4), tz: +p.tz.toFixed(4), hw: +p.hw.toFixed(1), t: sg.t };
  });
  const R = {
    code: room.code, T, gims: GM.gims, zones: GM.zones, pads, fruits: [], gStats: {}, racers: [], objs: [], boxes: [], events: [], oid: 0, cpuLv: lv, grav: def.grav || 1, practice,
    startAt: Date.now() + 5000, finishCount: 0, firstHumanAt: 0, endAt: 0, saleUntil: 0, teidenUntil: 0
  };
  const humans = [...room.humans.entries()];
  const names = shuffle(CPU_NAMES.slice());
  const list = [];
  if (!practice) for (let i = 0; i < TOTAL_RACERS - humans.length; i++) list.push({ cpu: true, id: 'c' + i, sid: null, name: names[i % names.length], skin: cpuSkin() }); // 練習はCPUなし
  humans.forEach(([sid, h]) => { // プレイヤーは後ろからスタート。着せかえを反映
    const u = h.uid && DB.users.get(h.uid);
    list.push({ cpu: false, id: sid, sid, uid: u ? u._id : null, name: u ? u.name : h.name, skin: skinOf(u) });
  });
  list.forEach((d, gi) => {
    const row = Math.floor(gi / 2), col = gi % 2;
    const back = 6 + row * 6.5 + (col ? 3 : 0);
    const p = pointAtS(T, T.L - back);
    const lat = (col ? 0.35 : -0.35) * p.hw;
    const h = Math.atan2(p.tx, p.tz);
    const hi = humans.findIndex(([sid]) => sid === d.id);
    const ci = hi >= 0 ? hi : humans.length + gi; // プレイヤーには赤・青・緑…の目立つ色
    const paint = d.uid && CAT[d.skin.p] ? CAT[d.skin.p].color : null; // ログインしている人はロッカーで選んだ色
    R.racers.push({
      ...d, color: paint || COLORS[ci % COLORS.length], fruit: 0, y: p.gy, gy: p.gy, vy: 0, grav: def.grav || 1,
      x: p.x - p.tz * lat, z: p.z + p.tx * lat, h, mh: h, v: 0, seg: p.i,
      total: -back, lastS: T.L - back, st: {}, items: [], ic: [], pending: [], att: null,
      invUntil: 0, immuneUntil: 0, scale: 1, rad: 1.8, skill: 1,
      finished: false, finishOrder: 0, finishTime: 0, rankPos: gi + 1,
      ai: d.cpu ? newAI(lv) : null
    });
    const last = R.racers[R.racers.length - 1];
    if (last.cpu && Math.random() < last.ai.P.start) { last.st.mt = R.startAt + 900 + Math.random() * 600; last.st.mtP = 1.2; } // CPUのスタートダッシュ
  });
  // アイテムボックス（3か所×5個）
  const boxS = def.boxCtrl ? def.boxCtrl.map(i => nearest(T, def.ctrl[i][0], def.ctrl[i][1], null).s + 6) : [0.12, 0.45, 0.76].map(f => T.L * f);
  R.fruits = buildFruits(T, R.zones, pads, boxS);
  boxS.forEach(bs => {
    const p = pointAtS(T, bs);
    [-0.6, -0.3, 0, 0.3, 0.6].forEach(l => R.boxes.push({ x: p.x - p.tz * l * p.hw, z: p.z + p.tx * l * p.hw, y: p.gy, active: true, respawn: 0 }));
  });
  room.race = R;
  io.to(room.code).emit('race', {
    pts: T.pts, half: T.half, hw: T.hw, ys: T.ys, cuts: T.cuts, theme: def.theme, mapName: def.name, laps: practice ? 0 : LAPS, practice, signs, countdown: R.startAt - Date.now(),
    gims: R.gims, zones: R.zones, pads: R.pads, fruits: R.fruits.map(f => [f.x, f.z, f.y]), grav: R.grav, cpu: lv,
    boxes: R.boxes.map(b => [b.x, b.z, b.y]),
    racers: R.racers.map(r => ({ id: r.id, name: r.name, color: r.color, cpu: r.cpu, x: r.x, z: r.z, h: r.h, seg: r.seg, skin: r.skin }))
  });
  emitRoom(room);
}

function ranking(R) {
  return R.racers.slice().sort((a, b) => {
    if (a.finished && b.finished) return a.finishOrder - b.finishOrder;
    if (a.finished) return -1;
    if (b.finished) return 1;
    return (b.rt == null ? b.total : b.rt) - (a.rt == null ? a.total : a.rt);
  });
}
// プレイヤーの「今」の進みぐあい：スマホなどで通信がおくれても、とどいた位置＋おくれた時間ぶん進んだ所で順位をくらべる
function nowTotal(r, now) {
  if (r.cpu || r.finished || !r.stateAt) return r.total;
  const lag = Math.min(1.2, ((r.lagMs || 0) + (now - r.stateAt)) / 1000);
  return r.total + Math.max(0, r.vAlong || 0) * lag;
}

function endRace(room) {
  const R = room.race;
  if (!R) return;
  const list = ranking(R).map((r, i) => {
    const e = { rank: i + 1, id: r.id, name: r.name, cpu: r.cpu, color: r.color, time: r.finished ? r.finishTime : null };
    const u = !R.practice && !r.cpu && r.uid && DB.users.get(r.uid); // 練習ではお金はもらえない
    if (u) { // 順位と、ゴールしたときの果物の数でお金がもらえる
      const base = PRIZE[i] || 20, fb = (r.fruit || 0) * FRUIT_MONEY;
      u.money += base + fb;
      u.stats.races++; if (i === 0) u.stats.wins++; if (i < 3) u.stats.podium++;
      saveUser(u);
      e.reward = { base, fruit: r.fruit || 0, fb, total: base + fb, money: u.money };
      emitToUser(u._id, 'me', myProfile(u));
    }
    return e;
  });
  io.to(room.code).emit('results', { list, solo: room.solo });
  room.race = null;
  if (room.humans.size === 0) rooms.delete(room.code);
  else emitRoom(room);
}

// =====================================================
//  アイテム
// =====================================================
const cap = r => r.items.length + r.pending.length + (r.att ? 1 : 0);
const giveItem = (r, ty, n) => { r.items.push(ty); r.ic.push(n || MULTI[ty] || 1); };
const hgt = r => (r.y || 0) - (r.gy || 0); // 地面からの高さ
const msgTo = (r, t) => { if (!r.cpu && r.sid) io.to(r.sid).emit('msg', { t, s: 1 }); };
const announce = (R, t) => io.to(R.code).emit('msg', { t });

// 順位ごとのアイテム確率（強いアイテムは下の順位ほど出る。1〜3位には強いアイテムは出ない）
const STRONG = new Set(['gyomu', 'teiden', 'timesale']);
const ITEM_TABLE = [
  [1, { banana: 30, egg: 20, tuna: 12, wax: 13, danball: 13, soda: 6, hot: 6 }],
  [3, { banana: 18, egg: 17, tuna: 15, wax: 10, danball: 9, komugi: 8, cola: 8, soda: 8, hot: 7 }],
  [6, { banana: 6, egg: 11, tuna: 12, wax: 6, danball: 5, komugi: 11, cola: 15, bousou: 11, gyomu: 1, soda: 8, hot: 8, drink: 8, wrap: 1 }],
  [9, { egg: 5, tuna: 6, wax: 3, komugi: 8, cola: 22, bousou: 14, gyomu: 6, teiden: 4, timesale: 5, soda: 6, hot: 7, drink: 15, wrap: 3 }],
  [12, { tuna: 3, cola: 24, bousou: 12, gyomu: 11, teiden: 10, timesale: 13, drink: 16, wrap: 4 }]
];
function rollItem(R, r) {
  const now = Date.now(), n = R.racers.length;
  const pos = Math.round((r.rankPos - 1) / Math.max(1, n - 1) * 11) + 1; // 12人換算の順位
  let b = ITEM_TABLE.findIndex(([maxPos]) => pos <= maxPos);
  // 1位からかなり離されていたら1段階強いテーブルにする
  const leader = R.racers.find(o => o.rankPos === 1);
  if (r.rankPos > 3 && leader && leader.total - r.total > R.T.L * 0.3) b = Math.min(ITEM_TABLE.length - 1, b + 1);
  let w = Object.assign({}, ITEM_TABLE[b][1]);
  if (R.practice) { w = {}; for (const [, t] of ITEM_TABLE) for (const k in t) w[k] = 1; } // 練習は全部のアイテムが同じくらい出る
  else if (r.rankPos <= 3) for (const k of STRONG) delete w[k];
  for (const k of LIMIT2) if (countLive(R, k) >= 2) delete w[k]; // 業務用カート・透明ラップは同時に2つまで
  if (now < R.saleUntil) delete w.timesale;    // タイムセールと停電は同時に1つまで
  if (now < R.teidenUntil) delete w.teiden;
  if (R.objs.filter(o => o.type === 'bousou').length >= 2) delete w.bousou;
  let sum = 0;
  for (const k in w) sum += w[k];
  let x = Math.random() * sum;
  for (const k in w) {
    x -= w[k];
    if (x <= 0) {
      if (k === 'timesale') R.saleUntil = now + 15000;
      if (k === 'teiden') R.teidenUntil = now + 15000;
      return k;
    }
  }
  return 'banana';
}

const HIT_KINDS = new Set(['spin', 'egg', 'crash', 'squash', 'stop']);
function giveEffect(R, r, kind, dur) {
  const now = Date.now();
  dur = dur || EFF[kind];
  if (HIT_KINDS.has(kind)) { // 果物を持っているほど復帰が少し早い（10個で2割）。当たると3個散らばる
    dur = Math.round(dur * (1 - 0.02 * Math.min(10, r.fruit || 0)));
    r.fruit = Math.max(0, (r.fruit || 0) - 3);
  }
  if (kind === 'egg') r.st.spin = now + dur; else r.st[kind] = now + dur;
  if (kind === 'giant') r.invUntil = now + dur;
  if (!r.cpu && r.sid) io.to(r.sid).emit('effect', { k: kind, d: dur });
}

// うしろにつけているアイテムを落とす（落としたことを本人に知らせる）
function dropAtt(v, why) {
  if (!v.att) return;
  const a = v.att, nm = (ITEM_NAMES[a.type] || a.type) + (a.type === 'egg' && a.count > 1 ? `（${a.count}個）` : '');
  v.att = null;
  msgTo(v, `${why}うしろの「${nm}」を落とした…`);
}
// 当たって復帰したあと 2.5 秒は無敵（チカチカ光る）
const RECOVER_INV = 2500;
function setRecover(v, now, dur) { v.recoverAt = now + dur; v.immuneUntil = now + dur + RECOVER_INV; }
function hitRacer(R, v, kind, src) {
  const now = Date.now();
  if (now < v.invUntil || now < v.immuneUntil) return false;
  // 後ろにつけたアイテムでガード
  if (src && (src.kind === 'proj' || src.type === 'banana') && v.att) {
    let ok = v.att.type === 'egg'; // 卵はまわりを回っているので全方向OK
    if (!ok) {
      const dx = src.x - v.x, dz = src.z - v.z, d = Math.hypot(dx, dz) || 1;
      ok = (dx * Math.sin(v.h) + dz * Math.cos(v.h)) / d < 0.25; // バナナ・マグロは後ろから来たものだけ
    }
    if (ok) {
      if (!(v.att.type === 'egg' && --v.att.count > 0)) v.att = null;
      v.immuneUntil = now + 400;
      msgTo(v, '🛡️ ガード！');
      return false;
    }
  }
  if (kind !== 'crash') dropAtt(v, '💥 ');
  giveEffect(R, v, kind);
  setRecover(v, now, EFF[kind] || 800);
  if (src && src.owner && src.owner !== v.id) {
    const o = R.racers.find(r => r.id === src.owner);
    if (o) msgTo(o, `💥 ${v.name} にヒット！`);
  }
  return true;
}

// 業務用カートでぺちゃんこにする（ガードできない）
function crush(R, by, v) {
  const now = Date.now();
  if (now < v.invUntil || now < v.immuneUntil) return;
  dropAtt(v, '🫓 ');
  giveEffect(R, v, 'squash');
  setRecover(v, now, EFF.squash);
  msgTo(v, `🫓 ${by.name} にぺちゃんこにされた！`);
  msgTo(by, `🫓 ${v.name} をぺちゃんこにした！`);
}
function spawnProj(R, r, type, back) {
  const dir = back ? r.h + Math.PI : r.h, sp = type === 'tuna' ? 72 : type === 'fire' ? 64 : 66, off = 3.6 * r.scale;
  R.objs.push({
    id: ++R.oid, kind: 'proj', type, x: r.x + Math.sin(dir) * off, z: r.z + Math.cos(dir) * off, h: dir,
    vx: Math.sin(dir) * sp, vz: Math.cos(dir) * sp, owner: r.id, born: Date.now(),
    life: type === 'tuna' ? 5000 : type === 'fire' ? 2200 : 2500, seg: r.seg, rad: type === 'fire' ? 1.3 : 1.5
  });
}
// 振った炭酸缶：前に投げると放物線で飛んで、着地して少ししたら爆発。後ろには置く
function throwSoda(R, r, back) {
  const now = Date.now(), off = 3.6 * r.scale;
  const o = { id: ++R.oid, kind: 'hz', type: 'soda', owner: r.id, born: now, life: 9000, rad: 1.4, seg: r.seg, h: r.h, ya: 0, air: false, fuse: 0, cd: {} };
  if (back) { o.x = r.x - Math.sin(r.h) * off; o.z = r.z - Math.cos(r.h) * off; o.fuse = now + 1300; }
  else {
    const sp = Math.max(45, r.v + 32);
    o.x = r.x + Math.sin(r.h) * off; o.z = r.z + Math.cos(r.h) * off;
    o.vx = Math.sin(r.h) * sp; o.vz = Math.cos(r.h) * sp; o.vy = 10; o.ya = 1.5; o.air = true;
  }
  R.objs.push(o);
}
function sodaBoom(R, o, now) { // プシャー！ まわりの人がスピン（ガードできない）
  if (o.boomed) return;
  o.boomed = true; o.dead = true;
  for (const r of R.racers) {
    if (r.id === o.owner && now - o.born < 3000) continue; // 投げた本人は少しの間だいじょうぶ
    if (Math.hypot(r.x - o.x, r.z - o.z) < 6.5 + r.rad && hgt(r) < 4) hitRacer(R, r, 'spin', { kind: 'blast', x: o.x, z: o.z, owner: o.owner });
  }
  for (const h of R.objs) { // 近くの設置物もふきとばす
    if (h === o || h.dead || h.kind !== 'hz') continue;
    if (Math.hypot(h.x - o.x, h.z - o.z) < 7) { if (h.type === 'soda') R.events.push({ at: now + 150, fn: () => sodaBoom(R, h, Date.now()) }); else h.dead = true; }
  }
}
// 透明ラップ：3秒すけて当たらない。前の人のアイテムを1個とる
function useWrap(R, r) {
  const now = Date.now();
  r.st.ghost = now + 3000;
  r.invUntil = Math.max(r.invUntil, now + 3000);
  const v = R.racers.filter(o => o !== r && o.rankPos < r.rankPos && (o.items.length || o.att)).sort((a, b) => b.rankPos - a.rankPos)[0];
  if (!v || cap(r) >= 2) { msgTo(r, '🫥 透明ラップ！（とれるアイテムはなかった）'); return; }
  let ty, n = 1;
  if (v.items.length) { ty = v.items.shift(); n = v.ic.shift(); }
  else { ty = v.att.type; n = ty === 'egg' ? 1 : 1; v.att = null; }
  giveItem(r, ty, ty === 'egg' ? 1 : n);
  const nm = ITEM_NAMES[ty] || ty;
  msgTo(r, `🫥 ${v.name} から「${nm}」をとった！`);
  msgTo(v, `🫥 ${r.name} に「${nm}」をとられた！`);
}
const ITEM_NAMES = { tuna: '冷凍マグロ', egg: '卵パック', bousou: '暴走カート', timesale: 'タイムセール放送', banana: 'バナナの皮', wax: '床ワックス', danball: '段ボールの山', cola: 'コーラ＋メントス', gyomu: '業務用カート', teiden: '停電', komugi: '小麦粉袋', soda: '振った炭酸缶', hot: '激辛ソース', drink: '栄養ドリンク3本', wrap: '透明ラップ' };
function spawnHoming(R, r) {
  const target = R.racers.find(o => o.rankPos === r.rankPos - 1);
  const off = 3.6 * r.scale;
  R.objs.push({
    id: ++R.oid, kind: 'proj', type: 'bousou', x: r.x + Math.sin(r.h) * off, z: r.z + Math.cos(r.h) * off, h: r.h,
    sp: 62, vx: 0, vz: 0, owner: r.id, target: target ? target.id : null, born: Date.now(), life: 12000, seg: r.seg, rad: 1.7
  });
  if (target) msgTo(target, '⚠️ 暴走カートが追いかけてくる！');
}
function dropHazard(R, r, type) {
  const off = (type === 'wax' ? 6.5 : 3.6) * r.scale;
  const o = {
    id: ++R.oid, kind: 'hz', type, x: r.x - Math.sin(r.h) * off, z: r.z - Math.cos(r.h) * off, h: r.h,
    owner: r.id, born: Date.now(), life: type === 'wax' ? 12000 : 60000,
    rad: type === 'banana' ? 1.4 : type === 'wax' ? 4.5 : 2.6, cd: {}
  };
  if (type === 'wax') o.cd[r.id] = Date.now() + 1500;
  R.objs.push(o);
}

function useItem(R, r, back) {
  const now = Date.now();
  if (now < R.startAt) return;
  if (r.att) { // 後ろにつけているアイテムを使う
    const a = r.att;
    if (a.type === 'banana') { dropHazard(R, r, 'banana'); r.att = null; }
    else if (a.type === 'tuna') { spawnProj(R, r, 'tuna', back); r.att = null; }
    else if (a.type === 'egg') { spawnProj(R, r, 'egg', back); if (--a.count <= 0) r.att = null; }
    return;
  }
  if (!r.items.length) return;
  const ty = r.items[0];
  r.ic[0] = (r.ic[0] || 1) - 1; // 何回も使えるアイテムは回数をへらす
  if (r.ic[0] <= 0) { r.items.shift(); r.ic.shift(); }
  switch (ty) {
    case 'tuna': spawnProj(R, r, 'tuna', back); break;
    case 'egg': spawnProj(R, r, 'egg', back); r.att = { type: 'egg', count: 2 }; break;
    case 'banana': case 'wax': case 'danball': dropHazard(R, r, ty); break;
    case 'bousou': spawnHoming(R, r); break;
    case 'cola': giveEffect(R, r, 'boost'); break;
    case 'drink': giveEffect(R, r, 'boost', 750); break;  // 小さいダッシュ（3回）
    case 'hot': spawnProj(R, r, 'fire', back); break;      // 火の玉（5発）
    case 'soda': throwSoda(R, r, back); break;
    case 'wrap': useWrap(R, r); break;
    case 'gyomu': giveEffect(R, r, 'giant'); announce(R, `⭐ ${r.name} が業務用カートに乗りかえた！`); break;
    case 'teiden': {
      announce(R, `🔌 停電！ ${r.name} 以外が真っ暗に！`);
      R.teidenUntil = now + 12000;
      const n = R.racers.length;
      for (const o of R.racers) {
        if (o === r || now < o.invUntil) continue;
        dropAtt(o, '🔌 停電で'); // 暗くなって後ろのアイテムを落とす
        giveEffect(R, o, 'dark', 1500 + 2000 * (1 - (o.rankPos - 1) / Math.max(1, n - 1))); // 上の順位ほど長い
      }
      break;
    }
    case 'komugi': {
      announce(R, `🌾 ${r.name} が小麦粉をばらまいた！`);
      for (const o of R.racers) if (o.rankPos < r.rankPos && now >= o.invUntil) giveEffect(R, o, 'flour');
      break;
    }
    case 'timesale': {
      const ord = ranking(R);
      const tgt = ord[0] === r ? ord[1] : ord[0];
      if (!tgt) break;
      R.saleUntil = now + 8000;
      announce(R, `📢 タイムセール！ ${tgt.name} の所にお客さんが殺到！`);
      R.events.push({
        at: now + 1500, fn: () => {
          if (Date.now() < tgt.invUntil) { announce(R, `${tgt.name} は業務用カートで押しのけた！`); return; }
          dropAtt(tgt, '📢 ');
          giveEffect(R, tgt, 'stop');
          setRecover(tgt, Date.now(), EFF.stop);
        }
      });
      break;
    }
  }
}
function attachItem(R, r) {
  if (Date.now() < R.startAt || r.att || !r.items.length) return;
  const ty = r.items[0];
  if (ty === 'hot' || ty === 'soda') { useItem(R, r, true); return; } // 火の玉・炭酸缶は長押しで後ろに投げる
  if (!GUARD.has(ty)) { useItem(R, r, false); return; } // ガードできないアイテムは長押しでもそのまま使う
  r.items.shift(); r.ic.shift();
  r.att = { type: ty, count: ty === 'egg' ? 3 : 1 };
}

// =====================================================
//  CPU
// =====================================================
function aiStep(r, R, now, dt) {
  const T = R.T, ai = r.ai;
  if (now > ai.laneT) { ai.lane = (Math.random() * 2 - 1) * 0.5; ai.laneT = now + 1500 + Math.random() * 3000; }
  let lane = aiGimmickLane(r, R, now - R.startAt);
  if (lane == null && ai.dashy) { // ダッシュ板をねらうCPUもいる
    const dp = R.pads.find(p => p.type === 'dash' && wrapS(T, p.s - r.lastS) > 3 && wrapS(T, p.s - r.lastS) < 45);
    if (dp) lane = dp.lat / pointAtS(T, dp.s).hw;
  }
  const useLane = lane == null ? ai.lane : lane;
  const look = lane == null ? 6 + Math.floor(Math.abs(r.v) / 7) : 3 + Math.floor(Math.abs(r.v) / 10); // ギミックの近くでは近くを見る
  const j = (r.seg + look) % T.N, p = T.pts[j], tn = T.tan[j];
  const hwj = T.hw[j] - 1; // その場所の道幅に合わせてねらう
  const tx = p[0] - tn[1] * useLane * hwj, tz = p[1] + tn[0] * useLane * hwj;
  const want = Math.atan2(tx - r.x, tz - r.z);
  let steer = Math.max(-1, Math.min(1, -angDiff(want, r.h) * 2.5));
  if (now < r.st.flour) steer += Math.sin(now / 140 + ai.seed) * 0.7;
  const tA = T.tan[r.seg], tB = T.tan[(r.seg + 14) % T.N];
  const curv = Math.acos(Math.max(-1, Math.min(1, tA[0] * tB[0] + tA[1] * tB[1])));
  let thr = 1;
  if (curv > 1.0 && r.v > 26) thr = -0.6; else if (curv > 0.7 && r.v > 31) thr = 0;
  // ゴムひも補正（人間と離れすぎないように）
  let rb = 1;
  const P = ai.P || CPU_LV[1];
  if (R.humBest != null) {
    if (r.total > R.humBest + 120) rb = P.ahead;
    else if (r.total < R.humWorst - 200) rb = P.behind;
    else if (r.total < R.humBest - 60) rb = P.near;
  }
  r.skill = ai.baseSkill * rb;
  // カーブを抜けたらときどきミニターボ（プレイヤーのドリフトに対抗）
  if (curv > 0.6) ai.curve += dt;
  else { if (ai.curve > 0.8 && Math.random() < P.mt) { r.st.mt = now + 450 + Math.min(700, ai.curve * 250); r.st.mtP = 1.1; } ai.curve = 0; }
  stepKart(r, { throttle: thr, steer }, dt, now);
  const nr = clampWall(r, T, dt);
  r.lastLat = nr.lat;
  const ev = gimmickPhysics(r, T, R.gims, now - R.startAt, nr);
  if (ev && ev !== r.lastEv) R.gStats[ev] = (R.gStats[ev] || 0) + 1;
  r.lastEv = ev;
  if (ev === 'spin') hitRacer(R, r, 'spin', null);
  else if (ev === 'wax' && now > (r.mistCd || 0)) { r.mistCd = now + 2000; if (now >= r.invUntil && now >= r.immuneUntil) { giveEffect(R, r, 'wax', 900); setRecover(r, now, 900); } }
  let nr2 = nr;
  if (padPhysics(r, T, R.pads, nr, now) === 'fall') { // 谷に落ちた → 店員さんが向こう側へ
    const gap = R.pads.find(p => p.type === 'gap' && wrapS(T, nr.s - p.s) > 0 && wrapS(T, nr.s - p.s) < p.len);
    const p = pointAtS(T, gap.s + gap.len + 8);
    r.x = p.x; r.z = p.z; r.h = r.mh = Math.atan2(p.tx, p.tz); r.da = 0; r.v = 10; r.y = r.gy = p.gy; r.vy = 0; r.seg = p.i; r.drift = null; r.glide = false;
    r.st.stall = now + 700;
    R.gStats.fall = (R.gStats.fall || 0) + 1;
    nr2 = nearest(T, r.x, r.z, r.seg, 4);
  }
  updateProgress(r, T, nr2, cutProgS(T, r.x, r.z, nr2));
  // 引っかかり対策
  const stunned = now < (r.st.spin || 0) || now < (r.st.stop || 0) || now < (r.st.crash || 0);
  if (!stunned && Math.abs(r.v) < 4) {
    ai.stuck += dt;
    if (ai.stuck > 2) {
      const t = T.tan[r.seg], c = T.pts[r.seg];
      r.h = r.mh = Math.atan2(t[0], t[1]);
      r.x += (c[0] - r.x) * 0.5; r.z += (c[1] - r.z) * 0.5;
      ai.stuck = 0;
    }
  } else ai.stuck = 0;
  aiItems(r, R, now);
}
// CPUがギミックをよける：すぐ先のギミックを見て、着くころに通れる側をねらう
function aiGimmickLane(r, R, t) {
  const T = R.T;
  let best = null, bd = 70;
  for (const g of R.gims) {
    if (g.type === 'ice') continue;
    const ds = wrapS(T, g.s - r.lastS);
    // 横を通りすぎるまでは同じものをよける（ただし自分のレーンにない柱は、横に並んだらもう次を見る）
    const back = g.r ? (Math.abs((r.lastLat || 0) - g.lat) < g.r + 4 ? g.r + 2.5 : 0) : 2;
    if (ds > -back && ds < bd) { bd = ds; best = g; }
  }
  if (!best) return null;
  const ta = t + Math.max(0, bd) / Math.max(12, r.v) * 1000;
  if (best.type === 'door') {
    const [cl, cr] = doorState(best, ta);
    if (cl > 0.15) return 0.5;
    if (cr > 0.15) return -0.5;
    const [cl2, cr2] = doorState(best, ta + 400); // もうすぐ閉まる側もさける
    return cl2 > 0 ? 0.5 : cr2 > 0 ? -0.5 : null;
  }
  if (best.type === 'orange') { // 前後の時間もふくめて、オレンジから一番はなれるレーン
    let bl = 0, bm = -1;
    for (const ln of [-0.62, -0.31, 0, 0.31, 0.62]) {
      let m = 1e9;
      for (const dt of [-350, 0, 350]) m = Math.min(m, Math.abs(ln * T.half - orangeLat(best, ta + dt, T.half)));
      if (m > bm) { bm = m; bl = ln; }
    }
    return bl;
  }
  if (best.type === 'pillar') {
    if (Math.abs(best.lat) > 0.6 * T.half) return 0;                    // 両はしに柱 → 真ん中
    if (Math.abs(best.lat) < 0.2 * T.half) return (r.ai.lane >= 0 ? 1 : -1) * 0.55; // 真ん中に柱 → 今いる側
    return best.lat > 0 ? -0.55 : 0.55;
  }
  if (best.type === 'mist') { // 通りぬける間、ぬれる時間が短い側をえらぶ
    const v = Math.max(12, r.v), cur = Math.sign(r.lastLat || 0);
    if (bd < best.len / 2 && cur && mistSide(best, t) !== cur && mistSide(best, t + 300) !== cur) return cur * 0.55; // 中にいてぬれていないなら今の側
    const t0 = t + Math.max(0, bd - best.len / 2) / v * 1000, t1 = t + (bd + best.len / 2) / v * 1000;
    let wl = 0, wr = 0;
    for (let i = 0; i <= 6; i++) { const sd = mistSide(best, t0 + (t1 - t0) * i / 6); if (sd < 0) wl++; else if (sd > 0) wr++; }
    return wl === wr ? null : wl < wr ? -0.55 : 0.55;
  }
  return null;
}
function aiItems(r, R, now) {
  const ai = r.ai;
  if (now < ai.itemT || now < R.startAt) return;
  const P = ai.P || CPU_LV[1];
  ai.itemT = now + P.item[0] + Math.random() * P.item[1];
  const fx = Math.sin(r.h), fz = Math.cos(r.h);
  const cone = (backward, maxD) => R.racers.find(o => {
    if (o === r) return false;
    const dx = o.x - r.x, dz = o.z - r.z, d = Math.hypot(dx, dz);
    if (d > maxD || d < 0.1) return false;
    const dot = (dx * fx + dz * fz) / d;
    return backward ? dot < -0.8 : dot > 0.93;
  });
  if (r.att) {
    if (r.att.type === 'banana') { if (cone(true, 15) || Math.random() < 0.03) useItem(R, r, false); }
    else if (cone(false, 55)) useItem(R, r, false);
    else if (cone(true, 30) && Math.random() < 0.3) useItem(R, r, true);
    return;
  }
  if (r.items.length) {
    const ty = r.items[0];
    if (GUARD.has(ty)) { if (Math.random() < 0.6) attachItem(R, r); else if (Math.random() < 0.3) useItem(R, r, false); }
    else if (ty === 'hot') { if (cone(false, 50) || Math.random() < 0.1) useItem(R, r, false); else if (cone(true, 30) && Math.random() < 0.5) useItem(R, r, true); }
    else if (ty === 'soda') { if (cone(false, 60)) useItem(R, r, false); else if (cone(true, 18)) useItem(R, r, true); else if (Math.random() < 0.05) useItem(R, r, false); }
    else if (ty === 'drink') { const tA = R.T.tan[r.seg], tB = R.T.tan[(r.seg + 12) % R.T.N]; if (tA[0] * tB[0] + tA[1] * tB[1] > 0.9 && Math.random() < 0.6) useItem(R, r, false); }
    else if (ty === 'wrap') { if (Math.random() < 0.35) useItem(R, r, false); }
    else if (Math.random() < 0.25) useItem(R, r, false);
  }
}

// =====================================================
//  毎フレームの処理
// =====================================================
function updateObjs(R, now, dt) {
  const T = R.T;
  for (const o of R.objs) {
    if (o.dead) continue;
    if (now - o.born > o.life) { if (o.type === 'soda') sodaBoom(R, o, now); o.dead = true; continue; }
    if (o.type === 'soda') { // 振った炭酸缶
      if (o.air) {
        o.x += o.vx * dt; o.z += o.vz * dt; o.vy -= 28 * dt; o.ya += o.vy * dt;
        const nr = nearest(T, o.x, o.z, o.seg, 20); o.seg = nr.i;
        const lim = nr.hw - 1.2;
        if (Math.abs(nr.lat) > lim) { // 壁ではね返る
          const nx = -nr.tz, nz = nr.tx, sg = Math.sign(nr.lat), over = nr.lat - sg * lim, vn = o.vx * nx + o.vz * nz;
          o.x -= nx * over; o.z -= nz * over;
          if (vn * sg > 0) { o.vx -= 1.5 * vn * nx; o.vz -= 1.5 * vn * nz; }
        }
        if (o.ya <= 0) { o.ya = 0; o.air = false; o.fuse = now + 350; }
        continue;
      }
      if (now >= o.fuse) { sodaBoom(R, o, now); continue; }
      for (const r of R.racers) { // さわったらその場で爆発
        if (r.id === o.owner && now - o.born < 3000) continue;
        if (Math.hypot(r.x - o.x, r.z - o.z) < r.rad + o.rad && hgt(r) < 2) { sodaBoom(R, o, now); break; }
      }
      continue;
    }
    if (o.kind === 'proj') {
      if (o.type === 'bousou') {
        const tg = o.target && R.racers.find(r => r.id === o.target);
        let want;
        if (tg && Math.hypot(tg.x - o.x, tg.z - o.z) < 35) want = Math.atan2(tg.x - o.x, tg.z - o.z);
        else { const p = T.pts[(o.seg + 8) % T.N]; want = Math.atan2(p[0] - o.x, p[1] - o.z); }
        o.h += Math.max(-4.5 * dt, Math.min(4.5 * dt, angDiff(want, o.h)));
        o.vx = Math.sin(o.h) * o.sp; o.vz = Math.cos(o.h) * o.sp;
      }
      o.x += o.vx * dt; o.z += o.vz * dt;
      const nr = nearest(T, o.x, o.z, o.seg, 20);
      o.seg = nr.i;
      const lim = nr.hw - 1;
      if (Math.abs(nr.lat) > lim) {
        const nx = -nr.tz, nz = nr.tx, sg = Math.sign(nr.lat), over = nr.lat - sg * lim;
        o.x -= nx * over; o.z -= nz * over;
        if (o.type === 'egg') { o.dead = true; continue; }
        if (o.type === 'tuna' || o.type === 'fire') { // 壁で跳ね返る
          const vn = o.vx * nx + o.vz * nz;
          if (vn * sg > 0) { o.vx -= 2 * vn * nx; o.vz -= 2 * vn * nz; }
        }
      }
      if (o.type !== 'bousou') o.h = Math.atan2(o.vx, o.vz);
      for (const r of R.racers) {
        if (r.id === o.owner && now - o.born < 600) continue;
        if (hgt(r) > 2.5) continue; // 高く飛んでいる人には当たらない
        if (Math.hypot(r.x - o.x, r.z - o.z) < r.rad + o.rad) {
          hitRacer(R, r, o.type === 'egg' ? 'egg' : 'spin', o);
          o.dead = true; break;
        }
      }
      if (o.dead) continue;
      for (const h of R.objs) { // 投げた物で設置物をこわせる
        if (h.dead || h.kind !== 'hz' || h.type === 'wax') continue;
        if (Math.hypot(h.x - o.x, h.z - o.z) < h.rad + o.rad) { if (h.type === 'soda') sodaBoom(R, h, now); h.dead = true; o.dead = true; break; }
      }
    } else {
      for (const r of R.racers) {
        if (Math.hypot(r.x - o.x, r.z - o.z) >= r.rad + o.rad) continue;
        if (hgt(r) > 1.2) continue; // ジャンプ中は設置物をとびこえる
        if (o.type === 'wax') {
          if ((o.cd[r.id] || 0) > now) continue;
          o.cd[r.id] = now + 2500;
          if (now >= r.invUntil && now >= r.immuneUntil) { giveEffect(R, r, 'wax'); setRecover(r, now, EFF.wax); }
          continue;
        }
        if (r.id === o.owner && now - o.born < 800) continue;
        hitRacer(R, r, o.type === 'banana' ? 'spin' : 'crash', o);
        o.dead = true; break;
      }
    }
  }
  R.objs = R.objs.filter(o => !o.dead);
}

function flags(r, now) {
  const s = r.st;
  return (now < s.spin ? 1 : 0) | (now < s.giant ? 2 : 0) | (now < s.boost || now < s.mt ? 4 : 0) | (now < s.stop ? 8 : 0) |
    (now < s.wax ? 16 : 0) | (now < s.crash ? 32 : 0) | (now < s.dark ? 64 : 0) | (now < s.squash ? 4096 : 0) | (now < s.ghost ? 16384 : 0) | (now >= (r.recoverAt || 0) && now < r.immuneUntil && r.recoverAt ? 32768 : 0) | (r.cpu ? (r.glide && hgt(r) > 0 ? 8192 : 0) : (r.cf || 0));
}

function tickRace(room) {
  const R = room.race;
  if (!R) return;
  const T = R.T, now = Date.now(), dt = TICK_MS / 1000, racers = R.racers;
  const started = now >= R.startAt;
  for (const r of racers) {
    r.scale = now < (r.st.giant || 0) ? 2 : 1;
    r.rad = 1.8 * r.scale;
    while (r.pending.length && r.pending[0].at <= now) giveItem(r, r.pending.shift().type);
    // 卵パックは手に入れたらすぐカートのまわりに出てくる
    if (!r.att) {
      const ei = r.items.indexOf('egg');
      if (ei >= 0) { r.items.splice(ei, 1); r.ic.splice(ei, 1); r.att = { type: 'egg', count: 3 }; }
    }
  }
  const hum = racers.filter(r => !r.cpu);
  R.humBest = hum.length ? Math.max(...hum.map(h => h.total)) : null;
  R.humWorst = hum.length ? Math.min(...hum.map(h => h.total)) : null;

  if (started) {
    for (const r of racers) if (r.cpu) aiStep(r, R, now, dt);
    // ぶつかり合い（CPUだけ押し出す。プレイヤーは自分の画面で押し出す）
    for (let i = 0; i < racers.length; i++) for (let j = i + 1; j < racers.length; j++) {
      const a = racers[i], b = racers[j];
      const dx = b.x - a.x, dz = b.z - a.z, d = Math.hypot(dx, dz), md = a.rad + b.rad;
      if (now < (a.st.ghost || 0) || now < (b.st.ghost || 0)) continue; // 透明ラップ中はすりぬける
      if (Math.abs((a.y || 0) - (b.y || 0)) > 2.5) continue;           // 高さがちがう（ジャンプ中など）
      // 業務用カートは触れただけでぺちゃんこ（押し出す前に、少し広めに判定）
      if (d < md + 1.5) {
        if (a.scale > 1 && b.scale === 1) crush(R, a, b);
        if (b.scale > 1 && a.scale === 1) crush(R, b, a);
      }
      if (d > 0.001 && d < md) {
        const o = (md - d) / d;
        const aw = a.cpu ? (b.cpu ? 0.5 : 1) : 0, bw = b.cpu ? (a.cpu ? 0.5 : 1) : 0;
        a.x -= dx * o * aw; a.z -= dz * o * aw; b.x += dx * o * bw; b.z += dz * o * bw;
      }
    }
    updateObjs(R, now, dt);
    for (const b of R.boxes) {
      if (!b.active) { if (now >= b.respawn) b.active = true; else continue; }
      for (const r of racers) {
        if (!r.cpu) continue; // プレイヤーは自分の画面でさわったとき（'box'）にもらう
        if (Math.hypot(r.x - b.x, r.z - b.z) < r.rad + 2.2 && hgt(r) < 4) { // 当たりやすく（画面の箱と合わせる）
          b.active = false; b.respawn = now + 2500; b.takenAt = now; b.got = [r.id];
          if (cap(r) < 2) r.pending.push({ type: rollItem(R, r), at: now + 1000 });
          break;
        }
      }
    }
    for (const f of R.fruits) { // 果物をひろう（10個まで）
      if (!f.active) { if (now >= f.respawn) f.active = true; else continue; }
      for (const r of racers) {
        if (Math.hypot(r.x - f.x, r.z - f.z) < r.rad + 1.2 && hgt(r) < 3) {
          f.active = false; f.respawn = now + 10000;
          if (r.fruit < 10) r.fruit++;
          break;
        }
      }
    }
    for (let i = R.events.length - 1; i >= 0; i--) {
      if (R.events[i].at <= now) { const e = R.events.splice(i, 1)[0]; e.fn(); }
    }
  }
  // ゴール判定・順位（プレイヤーは通信のおくれの分も入れた「今」の位置でくらべる）
  for (const r of racers) r.rt = started ? nowTotal(r, now) : r.total;
  for (const r of racers) {
    if (!r.finished && !R.practice && r.rt >= LAPS * T.L) {
      r.finished = true; r.finishOrder = ++R.finishCount; r.finishTime = now - R.startAt;
      if (!r.cpu) { io.to(r.sid).emit('goal', { rank: r.finishOrder }); if (!R.firstHumanAt) R.firstHumanAt = now; }
    }
  }
  ranking(R).forEach((r, i) => { r.rankPos = i + 1; });

  if (!R.endAt) {
    if (hum.length === 0) { endRace(room); return; }
    if (hum.every(r => r.finished)) R.endAt = now + 700; // プレイヤー全員がゴールしたらすぐ終わる
    else if (R.firstHumanAt && now - R.firstHumanAt > FINISH_WAIT) R.endAt = now;
    else if (now - R.startAt > (R.practice ? 30 : 8) * 60000) R.endAt = now; // 練習は30分まで
  }
  if (R.endAt && now >= R.endAt) { endRace(room); return; }

  io.to(room.code).emit('tick', {
    rc: racers.map(r => { // 通信量をへらす（小数を少なく。持っているアイテムはプレイヤーの分だけ送る）
      const e = {
        i: r.id, x: +r.x.toFixed(1), z: +r.z.toFixed(1), y: +(r.y || 0).toFixed(1), h: +r.h.toFixed(2), m: +(r.mh == null ? r.h : r.mh).toFixed(2), v: +r.v.toFixed(1), fr: r.fruit,
        f: flags(r, now), l: Math.max(1, R.practice ? Math.floor(r.total / T.L) + 1 : Math.min(LAPS, Math.floor(r.total / T.L) + 1)), p: r.rankPos,
        a: r.att ? r.att.type : 0, c: r.att ? r.att.count : 0, fin: r.finished ? 1 : 0,
        t: +(r.rt == null ? r.total : r.rt).toFixed(1) // 進みぐあい（画面で見たままの順位を出すため）
      };
      if (!r.cpu) { e.it = r.items; e.ic = r.ic; e.pn = r.pending.length; }
      return e;
    }),
    ob: R.objs.map(o => { const e = { i: o.id, t: o.type, x: +o.x.toFixed(2), z: +o.z.toFixed(2), h: +o.h.toFixed(2) }; if (o.type === 'soda') { e.y = +o.ya.toFixed(2); e.f = o.air ? 0 : 1; } return e; }),
    bx: R.boxes.map(b => b.active ? 1 : 0).join(''),
    fv: R.fruits.map(f => f.active ? 1 : 0).join(''),
    rem: R.firstHumanAt && !R.endAt ? Math.max(0, FINISH_WAIT - (now - R.firstHumanAt)) : 0
  });
}

setInterval(() => { for (const room of rooms.values()) if (room.race) tickRace(room); }, TICK_MS);

// =====================================================
//  通信
// =====================================================
io.on('connection', socket => {
  socket.data.room = null;
  const getRoom = () => socket.data.room && rooms.get(socket.data.room);
  const leave = () => {
    const code = socket.data.room;
    if (!code) return;
    socket.data.room = null;
    socket.leave(code);
    const room = rooms.get(code);
    if (!room) return;
    room.humans.delete(socket.id);
    if (room.race) { // レース中にぬけた人はCPUになる
      const r = room.race.racers.find(x => x.id === socket.id);
      if (r) { r.cpu = true; r.sid = null; r.name += '(CPU)'; r.ai = newAI(room.race.cpuLv); }
    }
    if (room.humans.size === 0) { if (!room.race) rooms.delete(code); return; }
    if (room.host === socket.id) room.host = room.humans.keys().next().value;
    emitRoom(room);
  };
  const enter = (room, name) => {
    const u = socket.data.uid && DB.users.get(socket.data.uid);
    room.humans.set(socket.id, { name: u ? u.name : cleanName(name), uid: u ? u._id : null });
    socket.join(room.code);
    socket.data.room = room.code;
  };

  // ---------- アカウント ----------
  const me = () => socket.data.uid && DB.users.get(socket.data.uid);
  const ack = cb => typeof cb === 'function' ? cb : () => { };
  socket.emit('catalog', { items: CATALOG, prize: PRIZE, fruitMoney: FRUIT_MONEY, db: DB.mode });
  socket.emit('maps', MAP_PREVIEW); // マップえらびで見せるコースの形
  const unbind = () => {
    const uid = socket.data.uid;
    if (!uid) return;
    socket.data.uid = null;
    const set = online.get(uid);
    if (set) { set.delete(socket.id); if (!set.size) { online.delete(uid); const u = DB.users.get(uid); if (u) u.friends.forEach(pushFriends); } }
  };
  const bind = u => {
    unbind();
    socket.data.uid = u._id;
    const first = !online.has(u._id);
    if (first) online.set(u._id, new Set());
    online.get(u._id).add(socket.id);
    pushFriends(u._id);
    if (first) u.friends.forEach(pushFriends); // フレンドに「オンライン」を知らせる
  };
  socket.on('register', (d, cb) => {
    cb = ack(cb);
    const name = String(d && d.name || '').trim(), pass = String(d && d.pass || '');
    if ([...name].length < 2 || [...name].length > 12) return cb({ err: 'ユーザー名は2〜12文字にしてね' });
    if (/[\s<>&"'\\]/.test(name)) return cb({ err: 'ユーザー名に空白や記号（< > & " \' \\）は使えません' });
    if (pass.length < 4 || pass.length > 64) return cb({ err: 'パスワードは4文字以上にしてね' });
    if (DB.byName.has(nameKey(name))) return cb({ err: 'そのユーザー名はもう使われています' });
    const salt = crypto.randomBytes(16).toString('hex');
    const u = fixUser({ _id: crypto.randomBytes(8).toString('hex'), name, nameKey: nameKey(name), salt, hash: hashPass(pass, salt), money: START_MONEY, created: Date.now() });
    indexUser(u);
    const token = addToken(u);
    bind(u);
    cb({ ok: 1, token, me: myProfile(u) });
  });
  socket.on('login', (d, cb) => {
    cb = ack(cb);
    socket.data.tries = (socket.data.tries || 0) + 1;
    if (socket.data.tries > 10) return cb({ err: 'ログインを何度も失敗しました。少し待ってからやり直してね' });
    const u = DB.byName.get(nameKey(d && d.name || ''));
    if (!u || !checkPass(u, d && d.pass || '')) return cb({ err: 'ユーザー名かパスワードがちがいます' });
    socket.data.tries = 0;
    const token = addToken(u);
    bind(u);
    cb({ ok: 1, token, me: myProfile(u) });
  });
  socket.on('auth', (d, cb) => { // 保存してあるトークンで自動ログイン
    cb = ack(cb);
    const u = DB.byToken.get(String(d && d.token || ''));
    if (!u) return cb({ err: 'expired' });
    bind(u);
    cb({ ok: 1, me: myProfile(u) });
  });
  socket.on('logout', (d, cb) => {
    cb = ack(cb);
    const u = me(), t = String(d && d.token || '');
    if (u && u.tokens.includes(t)) { u.tokens = u.tokens.filter(x => x !== t); DB.byToken.delete(t); saveUser(u); }
    unbind();
    cb({ ok: 1 });
  });
  // ---------- フレンド ----------
  socket.on('friendReq', (d, cb) => {
    cb = ack(cb);
    const u = me();
    if (!u) return cb({ err: 'ログインしてね' });
    const t = DB.byName.get(nameKey(d && d.name || ''));
    if (!t) return cb({ err: 'そのユーザーは見つかりません' });
    if (t === u) return cb({ err: '自分は追加できません' });
    if (u.friends.includes(t._id)) return cb({ err: 'もうフレンドです' });
    if (u.friends.length >= 100) return cb({ err: 'フレンドは100人までです' });
    if (u.reqIn.includes(t._id)) { makeFriends(u, t); return cb({ ok: 1, msg: 'フレンドになりました' }); }
    if (!u.reqOut.includes(t._id)) { u.reqOut.push(t._id); t.reqIn.push(u._id); saveUser(u); saveUser(t); }
    pushFriends(u._id); pushFriends(t._id);
    emitToUser(t._id, 'notice', { t: `👥 ${u.name} からフレンド申請が来ました` });
    cb({ ok: 1, msg: `${t.name} に申請しました` });
  });
  socket.on('friendAns', (d, cb) => {
    cb = ack(cb);
    const u = me(), t = u && DB.users.get(String(d && d.id || ''));
    if (!u || !t || !u.reqIn.includes(t._id)) return cb({ err: '申請が見つかりません' });
    if (d.ok) makeFriends(u, t);
    else {
      u.reqIn = u.reqIn.filter(x => x !== t._id); t.reqOut = t.reqOut.filter(x => x !== u._id);
      saveUser(u); saveUser(t); pushFriends(u._id); pushFriends(t._id);
    }
    cb({ ok: 1 });
  });
  socket.on('friendDel', (d, cb) => {
    cb = ack(cb);
    const u = me(), t = u && DB.users.get(String(d && d.id || ''));
    if (!u || !t) return cb({ err: '見つかりません' });
    for (const [a, b] of [[u, t], [t, u]]) { a.friends = a.friends.filter(x => x !== b._id); a.reqOut = a.reqOut.filter(x => x !== b._id); a.reqIn = a.reqIn.filter(x => x !== b._id); delete a.unread[b._id]; saveUser(a); }
    pushFriends(u._id); pushFriends(t._id);
    cb({ ok: 1 });
  });
  // ---------- チャット ----------
  socket.on('chatOpen', (d, cb) => {
    cb = ack(cb);
    const u = me(), id = String(d && d.id || '');
    if (!u || !u.friends.includes(id)) return cb({ err: 'フレンドだけとチャットできます' });
    if (u.unread[id]) { delete u.unread[id]; saveUser(u); pushFriends(u._id); }
    cb({ ok: 1, msgs: (DB.chats.get(chatKey(u._id, id)) || []).slice(-60) });
  });
  socket.on('chatSend', (d, cb) => {
    cb = ack(cb);
    const u = me(), id = String(d && d.id || ''), t = DB.users.get(id);
    if (!u || !t || !u.friends.includes(id)) return cb({ err: 'フレンドだけとチャットできます' });
    const now = Date.now();
    socket.data.chatT = (socket.data.chatT || []).filter(x => now - x < 5000);
    if (socket.data.chatT.length >= 6) return cb({ err: '送るのが速すぎます。少し待ってね' });
    socket.data.chatT.push(now);
    const text = String(d.text || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200);
    let inv = null;
    if (d.inv) { const room = getRoom(); if (room && !room.solo) inv = room.code; else return cb({ err: 'ルームに入っているときだけ招待できます' }); }
    if (!text && !inv) return cb({ err: 'メッセージを入れてね' });
    const msg = { f: u._id, t: text, at: now };
    if (inv) msg.inv = inv;
    const k = chatKey(u._id, id), arr = DB.chats.get(k) || [];
    arr.push(msg);
    while (arr.length > 100) arr.shift();
    DB.chats.set(k, arr); saveChat(k);
    t.unread[u._id] = (t.unread[u._id] || 0) + 1; saveUser(t);
    emitToUser(t._id, 'chatMsg', { with: u._id, name: u.name, msg });
    emitToUser(u._id, 'chatMsg', { with: id, name: t.name, msg, mine: 1 });
    pushFriends(t._id);
    cb({ ok: 1 });
  });
  // ---------- ショップ・ロッカー ----------
  socket.on('buy', (d, cb) => {
    cb = ack(cb);
    const u = me(), it = CAT[d && d.id];
    if (!u) return cb({ err: 'ログインしてね' });
    if (!it) return cb({ err: 'その商品はありません' });
    if (u.owned.includes(it.id)) return cb({ err: 'もう持っています' });
    if (u.money < it.price) return cb({ err: 'お金が足りません' });
    u.money -= it.price; u.owned.push(it.id); saveUser(u);
    cb({ ok: 1, me: myProfile(u) });
  });
  socket.on('equip', (d, cb) => {
    cb = ack(cb);
    const u = me(), it = CAT[d && d.id];
    if (!u || !it || !u.owned.includes(it.id)) return cb({ err: '持っていません' });
    u.equip[it.cat] = it.id; saveUser(u);
    cb({ ok: 1, me: myProfile(u) });
  });
  socket.on('solo', d => {
    leave();
    const map = clampMap(d && d.map), practice = !!(d && d.practice) || isPracticeMap(map); // 練習はCPUなし
    const room = { code: 'S' + socket.id, solo: true, practice, host: socket.id, map, cpu: clampLv(d && d.cpu != null ? d.cpu : 1), humans: new Map(), race: null };
    rooms.set(room.code, room);
    enter(room, d && d.name);
    startRace(room);
  });
  socket.on('create', d => {
    leave();
    const room = { code: genCode(), solo: false, host: socket.id, map: 0, cpu: clampLv(d && d.cpu != null ? d.cpu : 1), humans: new Map(), race: null };
    rooms.set(room.code, room);
    enter(room, d && d.name);
    emitRoom(room);
  });
  socket.on('join', d => {
    const room = rooms.get(String(d && d.code || '').trim());
    if (!room || room.solo) return socket.emit('err', { t: 'ルームが見つかりません' });
    if (room.race) return socket.emit('err', { t: 'いまレース中です。終わってから入ってね' });
    if (room.humans.size >= TOTAL_RACERS) return socket.emit('err', { t: 'ルームが満員です（12人）' });
    leave();
    enter(room, d.name);
    emitRoom(room);
  });
  socket.on('map', d => {
    const room = getRoom();
    if (!room || room.host !== socket.id || room.race) return;
    const mi = clampMap(d && d.idx);
    if (isPracticeMap(mi)) return; // 練習コースはルームでは使えない
    room.map = mi;
    emitRoom(room);
  });
  socket.on('cpu', d => { // CPUの強さ（ルームではホストが決める）
    const room = getRoom();
    if (!room || room.host !== socket.id || room.race) return;
    room.cpu = clampLv(d && d.lv);
    emitRoom(room);
  });
  socket.on('start', () => {
    const room = getRoom();
    if (!room || room.host !== socket.id || room.race) return;
    startRace(room);
  });
  socket.on('state', d => {
    const room = getRoom(), R = room && room.race;
    if (!R || !d) return;
    const r = R.racers.find(x => x.id === socket.id && !x.cpu);
    if (!r || ![d.x, d.z, d.h, d.v].every(Number.isFinite)) return;
    r.x = d.x; r.z = d.z; r.h = d.h; r.v = d.v;
    r.y = Number.isFinite(d.y) ? Math.max(-80, Math.min(300, d.y)) : 0;
    r.mh = Number.isFinite(d.m) ? d.m : d.h; // 進んでいる向き（ドリフト中は車体の向きとちがう）
    r.cf = (d.cf | 0) & (1 | 4 | 16 | 128 | 256 | 512 | 1024 | 2048 | 8192); // スピン・ドリフト・ブースト・店員・グライダーの表示用
    let nr = nearest(R.T, r.x, r.z, r.seg, 30);
    if (Math.abs(nr.lat) > nr.hw + 3 || R.T.cuts.some(c => cutDist(r.x, r.z, c).d < c.w + 3)) { // 近道の中
      const g = nearest(R.T, r.x, r.z, null);
      if (Math.abs(g.lat) < Math.abs(nr.lat)) nr = g;
    }
    r.seg = nr.i;
    r.stateAt = Date.now(); r.lagMs = Number.isFinite(d.lg) ? Math.max(0, Math.min(1000, d.lg)) : 0; // 片道の通信のおくれ（スマホが測る）
    r.vAlong = r.v * (Math.sin(r.mh) * nr.tx + Math.cos(r.mh) * nr.tz); // コースにそった速さ
    const inCut = Math.abs(nr.lat) > nr.hw && R.T.cuts.find(c => cutDist(r.x, r.z, c).d < c.w + 1);
    r.gy = inCut ? cutY(inCut, r.x, r.z) : nr.gy;
    updateProgress(r, R.T, nr, cutProgS(R.T, r.x, r.z, nr)); // 近道の中もなめらかに進む
  });
  socket.on('item', d => {
    const room = getRoom(), R = room && room.race;
    if (!R || !d) return;
    const r = R.racers.find(x => x.id === socket.id && !x.cpu);
    if (!r) return;
    // プレイヤーの画面に出ているアイテムとちがうときは使わない（ルーレット中に押して、見る前に使ってしまうのをふせぐ）
    if (d.t !== undefined && d.t !== (r.att ? r.att.type : r.items[0] || null)) return;
    if (d.a === 'attach') attachItem(R, r); else useItem(R, r, !!d.back);
  });
  socket.on('ouch', d => { // 自分の画面で起きたギミックのスピン（ボール）→ 果物を落とす
    const room = getRoom(), R = room && room.race, now = Date.now();
    const r = R && R.racers.find(x => x.id === socket.id && !x.cpu);
    if (!r) return;
    if (d && d.m) { if (now >= r.immuneUntil) setRecover(r, now, 900); return; } // ミストですべった
    if (now < (r.ouchCd || 0)) return;
    r.ouchCd = now + 1500;
    r.fruit = Math.max(0, (r.fruit || 0) - 3);
    setRecover(r, now, EFF.spin); // ボールに当たったあとも無敵時間
  });
  socket.on('png', cb => { if (typeof cb === 'function') cb(); }); // 通信のおくれを測る
  socket.on('box', d => { // 自分の画面でさわったアイテムボックス（通信のすれちがいで取りのがさない）
    const room = getRoom(), R = room && room.race, now = Date.now();
    const r = R && R.racers.find(x => x.id === socket.id && !x.cpu);
    const b = R && R.boxes[(d && d.i) | 0], id = d && d.id;
    const res = (ok, why) => socket.emit('boxRes', { id, ok: ok ? 1 : 0, why }); // 結果をかならず返す（ルーレットが出たまま消えないように）
    if (!r || !b || r.finished || now < R.startAt || Math.hypot(r.x - b.x, r.z - b.z) > 16) return res(0, 'x');
    if (!b.active && now - (b.takenAt || 0) > 600) return res(0, 'taken'); // ずっと前に取られていた箱
    if (b.active) { b.active = false; b.respawn = now + 2500; b.takenAt = now; b.got = []; } // ほぼ同時なら両方もらえる
    if (b.got.includes(r.id)) return res(0, 'x'); // 同じ箱から2回はもらえない
    b.got.push(r.id);
    if (cap(r) >= 2) return res(0, 'full'); // 箱を2つ・3つ同時にさわったら、あいている数だけもらえる
    r.pending.push({ type: rollItem(R, r), at: now + 1000 });
    res(1);
  });
  socket.on('leave', leave);
  socket.on('disconnect', () => { leave(); unbind(); });
});

if (require.main === module) {
  dbInit().then(() => server.listen(PORT, () => console.log('スーパー買い物カート server on ' + PORT)));
}
module.exports = { cutDist, cutProgS, updateProgress, CPU_LV, MULTI, hgt, gimTop, gimmickPhysics, doorState, stepKart, clampWall, DB, dbInit, flush, CATALOG, rollItem, MAPS, buildPts, prepTrack, nearest, pointAtS, rooms, startRace, tickRace, aiStep, newAI, useItem, attachItem, io, server };
