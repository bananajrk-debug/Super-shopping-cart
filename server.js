// ===============================================
//  スーパー買い物カート  - server.js
//  Node.js + Express + Socket.io
// ===============================================
const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');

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
const MAPS = [
  {
    name: 'ショッピングモール店内', theme: 'store', desc: '商品棚の間をかけぬける定番コース',
    ctrl: [[0, 0], [150, 0], [230, 30], [260, 110], [220, 180], [150, 190], [110, 240], [130, 320], [60, 360],
      [-40, 340], [-90, 270], [-60, 200], [-120, 140], [-130, 60], [-80, 10]]
  },
  {
    name: '屋上駐車場', theme: 'parking', desc: '夕焼けの屋上。長い直線とヘアピン',
    ctrl: [[0, 0], [200, 0], [280, 40], [290, 120], [230, 160], [120, 150], [60, 190], [70, 270], [160, 300],
      [260, 290], [320, 340], [290, 420], [150, 430], [0, 420], [-80, 360], [-90, 200], [-70, 80], [-50, 20]]
  },
  {
    name: '巨大倉庫', theme: 'warehouse', desc: '段ボールだらけの薄暗い倉庫。急カーブ多め',
    ctrl: [[0, 0], [120, -20], [200, 20], [210, 100], [150, 140], [80, 120], [30, 160], [40, 240], [120, 260],
      [200, 240], [260, 280], [250, 360], [160, 400], [40, 390], [-60, 340], [-100, 250], [-80, 160], [-110, 80], [-70, 20]]
  },
  // ---- ここから小人サイズのマップ（カートはそのまま、まわりの物が巨大） ----
  {
    name: '冷凍食品コーナー', theme: 'freezer', desc: '小人サイズ！ 交互に開く冷凍ケースの扉とアイスバーン',
    ctrl: [[0, 0], [160, 0], [240, 40], [260, 120], [260, 330], [220, 400], [140, 420], [90, 370], [100, 290], [40, 240],
      [-40, 260], [-110, 300], [-170, 260], [-180, 160], [-150, 60], [-80, 10]],
    boxCtrl: [1, 5, 13], // アイテムボックスはギミックのない区間に置く
    zones: [
      { kind: 'doors', from: 3, to: 4, n: 4, sign: '❄ 冷凍ケース 開閉注意' },
      { kind: 'ice', from: 7, to: 11, n: 5, sign: '⛸ アイスバーン すべります' }
    ]
  },
  {
    name: '青果売り場', theme: 'veggie', desc: '小人サイズ！ 転がる巨大オレンジとブロッコリーの森',
    ctrl: [[0, 0], [200, 0], [270, 50], [280, 140], [220, 190], [130, 180], [50, 210], [20, 290], [40, 360], [260, 360],
      [330, 400], [330, 470], [250, 510], [100, 505], [-40, 480], [-110, 400], [-110, 140], [-80, 40]].map(([x, z]) => [x * 0.8, z * 0.8]),
    boxCtrl: [3, 7, 12],
    zones: [
      { kind: 'oranges', from: 8, to: 9, n: 5, sign: '🍊 オレンジが転がってきます' },
      { kind: 'forest', from: 15, to: 16, n: 5, sign: '🥦 ブロッコリーの森' }
    ]
  }
];

const COLORS = ['#e53935', '#1e88e5', '#43a047', '#fdd835', '#8e24aa', '#fb8c00',
  '#00acc1', '#d81b60', '#6d4c41', '#3949ab', '#7cb342', '#546e7a'];
const CPU_NAMES = ['特売ハンター', 'カゴ職人', 'レジ打ち名人', '試食マニア', '半額シール', 'エコバッグ',
  'ポイント5倍', '閉店ガラガラ', 'お一人様1点', '冷凍食品', 'カートの鬼', '買い忘れ'];
const GUARD = new Set(['banana', 'tuna', 'egg']); // 後ろにつけてガードできるアイテム
const EFF = { spin: 1300, egg: 800, wax: 1600, crash: 700, stop: 2500, dark: 3000, flour: 3500, boost: 1500, giant: 6000, squash: 3000 };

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
function buildPts(ctrl) {
  const n = ctrl.length, pts = [];
  for (let i = 0; i < n; i++) {
    const p0 = ctrl[(i - 1 + n) % n], p1 = ctrl[i], p2 = ctrl[(i + 1) % n], p3 = ctrl[(i + 2) % n];
    const steps = Math.max(2, Math.ceil(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / 3));
    for (let s = 0; s < steps; s++) {
      const p = crPoint(p0, p1, p2, p3, s / steps);
      pts.push([Math.round(p[0] * 100) / 100, Math.round(p[1] * 100) / 100]);
    }
  }
  return pts;
}
function prepTrack(pts, half) {
  const N = pts.length, tan = [], seg = [], cum = [];
  let L = 0;
  for (let i = 0; i < N; i++) {
    const a = pts[i], b = pts[(i + 1) % N];
    const dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz) || 1e-3;
    tan.push([dx / l, dz / l]); seg.push(l); cum.push(L); L += l;
  }
  return { pts, N, tan, seg, cum, L, half };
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
  return { i: bi, s: T.cum[bi] + T.seg[bi] * bt, lat, tx: tn[0], tz: tn[1] };
}
function pointAtS(T, s) {
  s = ((s % T.L) + T.L) % T.L;
  let i = 0;
  while (i < T.N - 1 && T.cum[i + 1] <= s) i++;
  const t = (s - T.cum[i]) / T.seg[i], a = T.pts[i], tn = T.tan[i];
  return { x: a[0] + tn[0] * T.seg[i] * t, z: a[1] + tn[1] * T.seg[i] * t, i, tx: tn[0], tz: tn[1] };
}
function angDiff(a, b) {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}
function stepKart(k, inp, dt, now) {
  const st = k.st;
  let maxV = 40 * (k.skill || 1), accel = 24, grip = 1;
  let thr = inp.throttle, steer = inp.steer;
  if (now < st.boost) { maxV *= 1.5; thr = 1; accel = 70; }
  else if (now < st.mt) { maxV *= st.mtP || 1.12; thr = 1; accel = 34; } // ミニターボ（コーラより弱い）
  if (now < st.giant) maxV *= 1.15;
  if (now < st.dark) maxV *= 0.7;
  if (now < st.squash) { maxV *= 0.55; accel *= 0.6; } // ぺちゃんこ
  const stun = now < st.spin || now < st.stop;
  if (stun) { thr = 0; steer = 0; k.v *= Math.pow(0.12, dt); }
  if (now < st.crash || now < st.stall) { thr = 0; k.v *= Math.pow(0.02, dt); }
  const waxed = now < st.wax;
  if (waxed) { steer = Math.sin(now / 170) * 0.7; grip = 0.12; }
  else if (k.ice) grip = 0.3; // アイスバーン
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
  } else if (inp.drift && Math.abs(steer) > 0.1 && k.v > 18 && !stun && !waxed) {
    k.drift = { dir: Math.sign(steer), c: 0, lv: 0 };
    k.hop = 1;
  }
  if (k.drift) maxV *= 0.97;
  if (thr > 0) k.v += accel * thr * dt * (k.v < 0 ? 2 : 1);
  else if (thr < 0) { if (k.v > 0) k.v -= 50 * dt * -thr; else k.v -= 16 * dt * -thr; }
  else k.v -= Math.sign(k.v) * Math.min(Math.abs(k.v), 9 * dt);
  if (k.v > maxV) k.v = Math.max(maxV, k.v - 35 * dt);
  if (k.v < -14) k.v = -14;
  if (k.mh == null) k.mh = k.h;
  if (k.da == null) k.da = 0;
  const sf = Math.min(1, Math.abs(k.v) / 10);
  const tr = 2.4 * (1 - 0.3 * Math.min(1, Math.abs(k.v) / 45));
  if (k.drift) {
    // 進む道すじが円をえがく（回転の中心はカートから離れたところ）
    // 内側に切る(右ドリフトならD)ほど小回り、外側に切る(A)ほど大回り
    const d = k.drift, s = Math.max(-1, Math.min(1, steer * d.dir));
    const f = s >= 0 ? 0.85 + 0.45 * s : 0.85 + 0.65 * s * 0.95; // 内側:1.3  なし:0.85  外側:0.23
    k.mh -= d.dir * f * tr * sf * dt;
    // 車体は進む向きより少し内側を向く（後ろが外にすべる）
    const target = -d.dir * (0.3 + 0.12 * s);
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
}
function clampWall(k, T, dt) {
  const nr = nearest(T, k.x, k.z, k.seg, 20);
  k.seg = nr.i;
  const lim = T.half - 1.6 * (k.scale || 1);
  if (Math.abs(nr.lat) > lim) {
    const sg = Math.sign(nr.lat), nx = -nr.tz, nz = nr.tx, over = nr.lat - sg * lim;
    k.x -= nx * over; k.z -= nz * over;
    const into = (Math.sin(k.mh) * nx + Math.cos(k.mh) * nz) * sg * (k.v < 0 ? -1 : 1);
    if (into > 0) k.v *= Math.max(0, 1 - into * 2.5 * dt);
    nr.wall = sg;
  }
  return nr;
}
function updateProgress(r, T, nr) {
  let d = nr.s - r.lastS;
  if (d < -T.L / 2) d += T.L; else if (d > T.L / 2) d -= T.L;
  r.total += d; r.lastS = nr.s;
}

// =====================================================
//  ギミック（server.js と index.html で同じ処理）
//  どのギミックも「どこか1か所は必ず通れる」ようにしてある
// =====================================================
const wrapS = (T, d) => d > T.L / 2 ? d - T.L : d < -T.L / 2 ? d + T.L : d;
const cyc = (t, P, ph) => ((((t / P) + ph) % 1) + 1) % 1;
// 冷凍ケースの扉：[左の閉まり具合, 右の閉まり具合]（0=開いている 1=閉まっている）。左右が同時に閉まることはない
function doorState(g, t) {
  const u = cyc(t, g.period, g.ph);
  const ramp = (a, b, c, d) => u < a ? 0 : u < b ? (u - a) / (b - a) : u < c ? 1 : u < d ? 1 - (u - c) / (d - c) : 0;
  return [ramp(0, 0.1, 0.4, 0.5), ramp(0.5, 0.6, 0.9, 1.0)];
}
// 転がるオレンジ：コースを左右に行ったり来たり（オレンジより道のほうが広いので、すき間が必ずある）
function orangeLat(g, t, half) { return Math.sin(cyc(t, g.period, g.ph) * Math.PI * 2) * (half - g.r - 0.5); }
// ミスト：左だけ → 止まる → 右だけ → 止まる（-1=左 1=右 0=止まっている）
function mistSide(g, t) { const u = cyc(t, g.period, g.ph); return u < 0.4 ? -1 : u < 0.5 ? 0 : u < 0.9 ? 1 : 0; }
function gimmickPhysics(k, T, gims, t, nr) {
  let ev = null;
  k.ice = false;
  if (!gims || !gims.length) return ev;
  const rad = 1.6 * (k.scale || 1);
  for (const g of gims) {
    if (g.type === 'ice') { const a = wrapS(T, nr.s - g.s0); if (a >= 0 && a <= g.len) k.ice = true; continue; }
    const ds = wrapS(T, nr.s - g.s);
    if (Math.abs(ds) > 25) continue;
    if (g.type === 'door') {
      const [cl, cr] = doorState(g, t), th = 1.2 + rad;
      const hit = (cl > 0.55 && nr.lat < rad * 0.6) || (cr > 0.55 && nr.lat > -rad * 0.6);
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
        if (g.type === 'orange') ev = 'spin';
        else if (into > 0.2) { k.v *= 0.55; ev = ev || 'bonk'; }
      }
    } else if (g.type === 'mist') {
      const sd = mistSide(g, t);
      if (sd && Math.abs(ds) < g.len / 2 && nr.lat * sd > 0) ev = ev || 'wax';
    }
  }
  return ev;
}

function buildGimmicks(def, T) {
  const gims = [], zones = [];
  const sOf = i => nearest(T, def.ctrl[i][0], def.ctrl[i][1], null).s;
  const base = (s, extra) => {
    s = ((s % T.L) + T.L) % T.L;
    const p = pointAtS(T, s);
    return Object.assign({ s, bx: +p.x.toFixed(3), bz: +p.z.toFixed(3), btx: +p.tx.toFixed(5), btz: +p.tz.toFixed(5) }, extra);
  };
  for (const z of def.zones || []) {
    const s0 = sOf(z.from) + 10;
    let s1 = sOf(z.to) - 10;
    if (s1 < s0) s1 += T.L;
    const len = s1 - s0, at = f => s0 + len * f;
    zones.push({ s0, s1, kind: z.kind, sign: z.sign });
    if (z.kind === 'doors') for (let k = 0; k < z.n; k++) gims.push(base(at((k + 0.5) / z.n), { type: 'door', period: 4000, ph: (k % 2) * 0.5 + k * 0.08 }));
    if (z.kind === 'ice') {
      gims.push({ type: 'ice', s0: ((s0 % T.L) + T.L) % T.L, len });
      for (let k = 0; k < z.n; k++) gims.push(base(at((k + 0.5) / z.n), { type: 'pillar', deco: 'cup', lat: (k % 2 ? 1 : -1) * 0.4 * T.half, r: 4 }));
    }
    if (z.kind === 'oranges') for (let k = 0; k < z.n; k++) gims.push(base(at((k + 0.5) / z.n), { type: 'orange', r: 4, period: 3400 + (k % 2) * 500, ph: k * 0.37 }));
    if (z.kind === 'forest') {
      // 真ん中に1本（左右に分かれる）→ 両はしに2本（真ん中を通る）をくり返す。どこかは必ず広くあいている
      for (let k = 0; k < z.n; k++) {
        const s = at(0.04 + k * 0.15);
        if (k % 2 === 0) gims.push(base(s, { type: 'pillar', deco: 'broccoli', lat: 0, r: 3.2 }));
        else for (const sg of [-1, 1]) gims.push(base(s, { type: 'pillar', deco: 'broccoli', lat: sg * 0.75 * T.half, r: 2.4 }));
      }
      gims.push(base(at(0.86), { type: 'mist', len: 32, period: 6000, ph: 0 }));
    }
  }
  return { gims, zones };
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
function roomInfo(room) {
  return {
    code: room.solo ? null : room.code, solo: room.solo, host: room.host, map: room.map,
    maps: MAPS.map(m => ({ name: m.name, desc: m.desc, theme: m.theme })),
    players: [...room.humans.entries()].map(([id, h]) => ({ id, name: h.name })),
    racing: !!room.race
  };
}
const emitRoom = room => io.to(room.code).emit('room', roomInfo(room));
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
function newAI() {
  return { lane: (Math.random() * 2 - 1) * 0.5, laneT: 0, itemT: 0, baseSkill: 0.9 + Math.random() * 0.1, seed: Math.random() * 10, stuck: 0, curve: 0 };
}

function startRace(room) {
  const def = MAPS[room.map];
  const T = prepTrack(buildPts(def.ctrl), HALF_W);
  const GM = buildGimmicks(def, T);
  const R = {
    code: room.code, T, gims: GM.gims, zones: GM.zones, gStats: {}, racers: [], objs: [], boxes: [], events: [], oid: 0,
    startAt: Date.now() + 5000, finishCount: 0, firstHumanAt: 0, endAt: 0, saleUntil: 0, teidenUntil: 0
  };
  const humans = [...room.humans.entries()];
  const names = shuffle(CPU_NAMES.slice());
  const list = [];
  for (let i = 0; i < TOTAL_RACERS - humans.length; i++) list.push({ cpu: true, id: 'c' + i, sid: null, name: names[i % names.length] });
  humans.forEach(([sid, h]) => list.push({ cpu: false, id: sid, sid, name: h.name })); // プレイヤーは後ろからスタート
  list.forEach((d, gi) => {
    const row = Math.floor(gi / 2), col = gi % 2;
    const back = 6 + row * 6.5 + (col ? 3 : 0);
    const p = pointAtS(T, T.L - back);
    const lat = (col ? 0.35 : -0.35) * T.half;
    const h = Math.atan2(p.tx, p.tz);
    const hi = humans.findIndex(([sid]) => sid === d.id);
    const ci = hi >= 0 ? hi : humans.length + gi; // プレイヤーには赤・青・緑…の目立つ色
    R.racers.push({
      ...d, color: COLORS[ci % COLORS.length],
      x: p.x - p.tz * lat, z: p.z + p.tx * lat, h, mh: h, v: 0, seg: p.i,
      total: -back, lastS: T.L - back, st: {}, items: [], pending: [], att: null,
      invUntil: 0, immuneUntil: 0, scale: 1, rad: 1.8, skill: 1,
      finished: false, finishOrder: 0, finishTime: 0, rankPos: gi + 1,
      ai: d.cpu ? newAI() : null
    });
    const last = R.racers[R.racers.length - 1];
    if (last.cpu && Math.random() < 0.4) { last.st.mt = R.startAt + 900 + Math.random() * 600; last.st.mtP = 1.2; } // CPUのスタートダッシュ
  });
  // アイテムボックス（3か所×5個）
  const boxS = def.boxCtrl ? def.boxCtrl.map(i => nearest(T, def.ctrl[i][0], def.ctrl[i][1], null).s + 6) : [0.12, 0.45, 0.76].map(f => T.L * f);
  boxS.forEach(bs => {
    const p = pointAtS(T, bs);
    [-0.6, -0.3, 0, 0.3, 0.6].forEach(l => R.boxes.push({ x: p.x - p.tz * l * T.half, z: p.z + p.tx * l * T.half, active: true, respawn: 0 }));
  });
  room.race = R;
  io.to(room.code).emit('race', {
    pts: T.pts, half: T.half, theme: def.theme, mapName: def.name, laps: LAPS, countdown: R.startAt - Date.now(),
    gims: R.gims, zones: R.zones,
    boxes: R.boxes.map(b => [b.x, b.z]),
    racers: R.racers.map(r => ({ id: r.id, name: r.name, color: r.color, cpu: r.cpu, x: r.x, z: r.z, h: r.h, seg: r.seg }))
  });
  emitRoom(room);
}

function ranking(R) {
  return R.racers.slice().sort((a, b) => {
    if (a.finished && b.finished) return a.finishOrder - b.finishOrder;
    if (a.finished) return -1;
    if (b.finished) return 1;
    return b.total - a.total;
  });
}

function endRace(room) {
  const R = room.race;
  if (!R) return;
  const list = ranking(R).map((r, i) => ({ rank: i + 1, id: r.id, name: r.name, cpu: r.cpu, color: r.color, time: r.finished ? r.finishTime : null }));
  io.to(room.code).emit('results', { list, solo: room.solo });
  room.race = null;
  if (room.humans.size === 0) rooms.delete(room.code);
  else emitRoom(room);
}

// =====================================================
//  アイテム
// =====================================================
const cap = r => r.items.length + r.pending.length + (r.att ? 1 : 0);
const msgTo = (r, t) => { if (!r.cpu && r.sid) io.to(r.sid).emit('msg', { t, s: 1 }); };
const announce = (R, t) => io.to(R.code).emit('msg', { t });

// 順位ごとのアイテム確率（強いアイテムは下の順位ほど出る。1〜3位には強いアイテムは出ない）
const STRONG = new Set(['gyomu', 'teiden', 'timesale']);
const ITEM_TABLE = [
  [1, { banana: 34, egg: 22, tuna: 14, wax: 15, danball: 15 }],
  [3, { banana: 20, egg: 20, tuna: 18, wax: 12, danball: 10, komugi: 10, cola: 10 }],
  [6, { banana: 8, egg: 14, tuna: 14, wax: 8, danball: 6, komugi: 14, cola: 20, bousou: 14, gyomu: 2 }],
  [9, { egg: 6, tuna: 8, wax: 4, komugi: 10, cola: 28, bousou: 18, gyomu: 16, teiden: 4, timesale: 6 }],
  [12, { tuna: 4, cola: 28, bousou: 12, gyomu: 28, teiden: 12, timesale: 16 }]
];
function rollItem(R, r) {
  const now = Date.now(), n = R.racers.length;
  const pos = Math.round((r.rankPos - 1) / Math.max(1, n - 1) * 11) + 1; // 12人換算の順位
  let b = ITEM_TABLE.findIndex(([maxPos]) => pos <= maxPos);
  // 1位からかなり離されていたら1段階強いテーブルにする
  const leader = R.racers.find(o => o.rankPos === 1);
  if (r.rankPos > 3 && leader && leader.total - r.total > R.T.L * 0.3) b = Math.min(ITEM_TABLE.length - 1, b + 1);
  const w = Object.assign({}, ITEM_TABLE[b][1]);
  if (r.rankPos <= 3) for (const k of STRONG) delete w[k];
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

function giveEffect(R, r, kind, dur) {
  const now = Date.now();
  dur = dur || EFF[kind];
  if (kind === 'egg') r.st.spin = now + dur; else r.st[kind] = now + dur;
  if (kind === 'giant') r.invUntil = now + dur;
  if (!r.cpu && r.sid) io.to(r.sid).emit('effect', { k: kind, d: dur });
}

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
  if (kind !== 'crash') v.att = null;
  giveEffect(R, v, kind);
  v.immuneUntil = now + (EFF[kind] || 800) + 500;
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
  v.att = null;
  giveEffect(R, v, 'squash');
  v.immuneUntil = now + EFF.squash + 500;
  msgTo(v, `🫓 ${by.name} にぺちゃんこにされた！`);
  msgTo(by, `🫓 ${v.name} をぺちゃんこにした！`);
}
function spawnProj(R, r, type, back) {
  const dir = back ? r.h + Math.PI : r.h, sp = type === 'tuna' ? 72 : 66, off = 3.6 * r.scale;
  R.objs.push({
    id: ++R.oid, kind: 'proj', type, x: r.x + Math.sin(dir) * off, z: r.z + Math.cos(dir) * off, h: dir,
    vx: Math.sin(dir) * sp, vz: Math.cos(dir) * sp, owner: r.id, born: Date.now(),
    life: type === 'tuna' ? 5000 : 2500, seg: r.seg, rad: 1.5
  });
}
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
  const ty = r.items.shift();
  switch (ty) {
    case 'tuna': spawnProj(R, r, 'tuna', back); break;
    case 'egg': spawnProj(R, r, 'egg', back); r.att = { type: 'egg', count: 2 }; break;
    case 'banana': case 'wax': case 'danball': dropHazard(R, r, ty); break;
    case 'bousou': spawnHoming(R, r); break;
    case 'cola': giveEffect(R, r, 'boost'); break;
    case 'gyomu': giveEffect(R, r, 'giant'); announce(R, `⭐ ${r.name} が業務用カートに乗りかえた！`); break;
    case 'teiden': {
      announce(R, `🔌 停電！ ${r.name} 以外が真っ暗に！`);
      R.teidenUntil = now + 12000;
      const n = R.racers.length;
      for (const o of R.racers) {
        if (o === r || now < o.invUntil) continue;
        o.att = null; // 暗くなって後ろのアイテムを落とす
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
          tgt.att = null;
          giveEffect(R, tgt, 'stop');
          tgt.immuneUntil = Date.now() + EFF.stop + 500;
        }
      });
      break;
    }
  }
}
function attachItem(R, r) {
  if (Date.now() < R.startAt || r.att || !r.items.length) return;
  const ty = r.items[0];
  if (!GUARD.has(ty)) { useItem(R, r, false); return; } // ガードできないアイテムは長押しでもそのまま使う
  r.items.shift();
  r.att = { type: ty, count: ty === 'egg' ? 3 : 1 };
}

// =====================================================
//  CPU
// =====================================================
function aiStep(r, R, now, dt) {
  const T = R.T, ai = r.ai;
  if (now > ai.laneT) { ai.lane = (Math.random() * 2 - 1) * 0.5; ai.laneT = now + 1500 + Math.random() * 3000; }
  const lane = aiGimmickLane(r, R, now - R.startAt);
  const useLane = lane == null ? ai.lane : lane;
  const look = lane == null ? 6 + Math.floor(Math.abs(r.v) / 7) : 3 + Math.floor(Math.abs(r.v) / 10); // ギミックの近くでは近くを見る
  const j = (r.seg + look) % T.N, p = T.pts[j], tn = T.tan[j];
  const tx = p[0] - tn[1] * useLane * T.half, tz = p[1] + tn[0] * useLane * T.half;
  const want = Math.atan2(tx - r.x, tz - r.z);
  let steer = Math.max(-1, Math.min(1, -angDiff(want, r.h) * 2.5));
  if (now < r.st.flour) steer += Math.sin(now / 140 + ai.seed) * 0.7;
  const tA = T.tan[r.seg], tB = T.tan[(r.seg + 14) % T.N];
  const curv = Math.acos(Math.max(-1, Math.min(1, tA[0] * tB[0] + tA[1] * tB[1])));
  let thr = 1;
  if (curv > 1.0 && r.v > 26) thr = -0.6; else if (curv > 0.7 && r.v > 31) thr = 0;
  // ゴムひも補正（人間と離れすぎないように）
  let rb = 1;
  if (R.humBest != null) {
    if (r.total > R.humBest + 120) rb = 0.9;
    else if (r.total < R.humWorst - 200) rb = 1.08;
    else if (r.total < R.humBest - 60) rb = 1.02;
  }
  r.skill = ai.baseSkill * rb;
  // カーブを抜けたらときどきミニターボ（プレイヤーのドリフトに対抗）
  if (curv > 0.6) ai.curve += dt;
  else { if (ai.curve > 0.8 && Math.random() < 0.45) { r.st.mt = now + 450 + Math.min(700, ai.curve * 250); r.st.mtP = 1.1; } ai.curve = 0; }
  stepKart(r, { throttle: thr, steer }, dt, now);
  const nr = clampWall(r, T, dt);
  r.lastLat = nr.lat;
  const ev = gimmickPhysics(r, T, R.gims, now - R.startAt, nr);
  if (ev && ev !== r.lastEv) R.gStats[ev] = (R.gStats[ev] || 0) + 1;
  r.lastEv = ev;
  if (ev === 'spin') hitRacer(R, r, 'spin', null);
  else if (ev === 'wax' && now > (r.mistCd || 0)) { r.mistCd = now + 2000; if (now >= r.invUntil) giveEffect(R, r, 'wax', 900); }
  updateProgress(r, T, nr);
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
  ai.itemT = now + 300 + Math.random() * 500;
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
    if (now - o.born > o.life) { o.dead = true; continue; }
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
      const lim = T.half - 1;
      if (Math.abs(nr.lat) > lim) {
        const nx = -nr.tz, nz = nr.tx, sg = Math.sign(nr.lat), over = nr.lat - sg * lim;
        o.x -= nx * over; o.z -= nz * over;
        if (o.type === 'egg') { o.dead = true; continue; }
        if (o.type === 'tuna') { // 壁で跳ね返る
          const vn = o.vx * nx + o.vz * nz;
          if (vn * sg > 0) { o.vx -= 2 * vn * nx; o.vz -= 2 * vn * nz; }
        }
      }
      if (o.type !== 'bousou') o.h = Math.atan2(o.vx, o.vz);
      for (const r of R.racers) {
        if (r.id === o.owner && now - o.born < 600) continue;
        if (Math.hypot(r.x - o.x, r.z - o.z) < r.rad + o.rad) {
          hitRacer(R, r, o.type === 'egg' ? 'egg' : 'spin', o);
          o.dead = true; break;
        }
      }
      if (o.dead) continue;
      for (const h of R.objs) { // 投げた物で設置物をこわせる
        if (h.dead || h.kind !== 'hz' || h.type === 'wax') continue;
        if (Math.hypot(h.x - o.x, h.z - o.z) < h.rad + o.rad) { h.dead = true; o.dead = true; break; }
      }
    } else {
      for (const r of R.racers) {
        if (Math.hypot(r.x - o.x, r.z - o.z) >= r.rad + o.rad) continue;
        if (o.type === 'wax') {
          if ((o.cd[r.id] || 0) > now) continue;
          o.cd[r.id] = now + 2500;
          if (now >= r.invUntil) giveEffect(R, r, 'wax');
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
    (now < s.wax ? 16 : 0) | (now < s.crash ? 32 : 0) | (now < s.dark ? 64 : 0) | (now < s.squash ? 4096 : 0) | (r.cpu ? 0 : (r.cf || 0));
}

function tickRace(room) {
  const R = room.race;
  if (!R) return;
  const T = R.T, now = Date.now(), dt = TICK_MS / 1000, racers = R.racers;
  const started = now >= R.startAt;
  for (const r of racers) {
    r.scale = now < (r.st.giant || 0) ? 2 : 1;
    r.rad = 1.8 * r.scale;
    while (r.pending.length && r.pending[0].at <= now) r.items.push(r.pending.shift().type);
    // 卵パックは手に入れたらすぐカートのまわりに出てくる
    if (!r.att) {
      const ei = r.items.indexOf('egg');
      if (ei >= 0) { r.items.splice(ei, 1); r.att = { type: 'egg', count: 3 }; }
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
      if (d > 0.001 && d < md) {
        const o = (md - d) / d;
        const aw = a.cpu ? (b.cpu ? 0.5 : 1) : 0, bw = b.cpu ? (a.cpu ? 0.5 : 1) : 0;
        a.x -= dx * o * aw; a.z -= dz * o * aw; b.x += dx * o * bw; b.z += dz * o * bw;
        if (a.scale > 1 && b.scale === 1) crush(R, a, b);
        if (b.scale > 1 && a.scale === 1) crush(R, b, a);
      }
    }
    updateObjs(R, now, dt);
    for (const b of R.boxes) {
      if (!b.active) { if (now >= b.respawn) b.active = true; else continue; }
      for (const r of racers) {
        if (Math.hypot(r.x - b.x, r.z - b.z) < r.rad + 1.6) {
          b.active = false; b.respawn = now + 2500;
          if (cap(r) < 2) r.pending.push({ type: rollItem(R, r), at: now + 1000 });
          break;
        }
      }
    }
    for (let i = R.events.length - 1; i >= 0; i--) {
      if (R.events[i].at <= now) { const e = R.events.splice(i, 1)[0]; e.fn(); }
    }
  }
  // ゴール判定・順位
  for (const r of racers) {
    if (!r.finished && r.total >= LAPS * T.L) {
      r.finished = true; r.finishOrder = ++R.finishCount; r.finishTime = now - R.startAt;
      if (!r.cpu) { io.to(r.sid).emit('goal', { rank: r.finishOrder }); if (!R.firstHumanAt) R.firstHumanAt = now; }
    }
  }
  ranking(R).forEach((r, i) => { r.rankPos = i + 1; });

  if (!R.endAt) {
    if (hum.length === 0) { endRace(room); return; }
    if (hum.every(r => r.finished)) R.endAt = now + 3000;
    else if (R.firstHumanAt && now - R.firstHumanAt > FINISH_WAIT) R.endAt = now;
    else if (now - R.startAt > 8 * 60000) R.endAt = now;
  }
  if (R.endAt && now >= R.endAt) { endRace(room); return; }

  io.to(room.code).emit('tick', {
    rc: racers.map(r => ({
      i: r.id, x: +r.x.toFixed(2), z: +r.z.toFixed(2), h: +r.h.toFixed(3), m: +(r.mh == null ? r.h : r.mh).toFixed(3), v: +r.v.toFixed(1),
      f: flags(r, now), l: Math.max(1, Math.min(LAPS, Math.floor(r.total / T.L) + 1)), p: r.rankPos,
      a: r.att ? r.att.type : 0, c: r.att ? r.att.count : 0, it: r.items, pn: r.pending.length, fin: r.finished ? 1 : 0
    })),
    ob: R.objs.map(o => ({ i: o.id, t: o.type, x: +o.x.toFixed(2), z: +o.z.toFixed(2), h: +o.h.toFixed(2) })),
    bx: R.boxes.map(b => b.active ? 1 : 0).join(''),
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
      if (r) { r.cpu = true; r.sid = null; r.name += '(CPU)'; r.ai = newAI(); }
    }
    if (room.humans.size === 0) { if (!room.race) rooms.delete(code); return; }
    if (room.host === socket.id) room.host = room.humans.keys().next().value;
    emitRoom(room);
  };
  const enter = (room, name) => {
    room.humans.set(socket.id, { name: cleanName(name) });
    socket.join(room.code);
    socket.data.room = room.code;
  };

  socket.on('solo', d => {
    leave();
    const room = { code: 'S' + socket.id, solo: true, host: socket.id, map: clampMap(d && d.map), humans: new Map(), race: null };
    rooms.set(room.code, room);
    enter(room, d && d.name);
    startRace(room);
  });
  socket.on('create', d => {
    leave();
    const room = { code: genCode(), solo: false, host: socket.id, map: 0, humans: new Map(), race: null };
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
    room.map = clampMap(d && d.idx);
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
    r.mh = Number.isFinite(d.m) ? d.m : d.h; // 進んでいる向き（ドリフト中は車体の向きとちがう）
    r.cf = (d.cf | 0) & (1 | 4 | 16 | 128 | 256 | 512 | 1024 | 2048); // スピン・ドリフト・ブースト・店員の表示用
    const nr = nearest(R.T, r.x, r.z, r.seg, 30);
    r.seg = nr.i;
    updateProgress(r, R.T, nr);
  });
  socket.on('item', d => {
    const room = getRoom(), R = room && room.race;
    if (!R || !d) return;
    const r = R.racers.find(x => x.id === socket.id && !x.cpu);
    if (!r) return;
    if (d.a === 'attach') attachItem(R, r); else useItem(R, r, !!d.back);
  });
  socket.on('leave', leave);
  socket.on('disconnect', leave);
});

if (require.main === module) {
  server.listen(PORT, () => console.log('スーパー買い物カート server on ' + PORT));
}
module.exports = { rollItem, MAPS, buildPts, prepTrack, nearest, pointAtS, rooms, startRace, tickRace, aiStep, newAI, useItem, attachItem, io, server };
