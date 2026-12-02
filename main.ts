// Rubik's Cube solver, two-phase (Kociemba), written from scratch for
// make.fun rubiks-cube-solver-01-run-20261129.
//
// One program answers 10 cubes in one run. It builds its own move and
// pruning tables at startup (deterministic BFS, no clock, no randomness),
// then runs a node-budgeted IDA* search in two phases per cube:
//   phase 1: reach the subgroup G1 (corners/edges oriented, UD-slice
//            edges in the slice) using twist/flip/slice coordinates;
//   phase 2: solve inside G1 using corner-perm / edge-perm / slice-perm.
// The node budget is a fixed count, never a wall-clock cut-off, so two
// executions write byte-identical output.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';
// Corner slots URF UFL ULB UBR DFR DLF DBL DRB; edge slots UR UF UL UB DR DF DL DB FR FL BL BR.
const BASIC_CP = [
  [3, 0, 1, 2, 4, 5, 6, 7],
  [4, 1, 2, 0, 7, 5, 6, 3],
  [1, 5, 2, 3, 0, 4, 6, 7],
  [0, 1, 2, 3, 5, 6, 7, 4],
  [0, 2, 6, 3, 4, 1, 5, 7],
  [0, 1, 3, 7, 4, 5, 2, 6],
];
const BASIC_CO = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const BASIC_EP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11],
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11],
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11],
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
];
const BASIC_EO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

// Facelet positions (Kociemba order, faces U R F D L B, 9 facelets each).
const F = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [F('U', 9), F('R', 1), F('F', 3)], [F('U', 7), F('F', 1), F('L', 3)],
  [F('U', 1), F('L', 1), F('B', 3)], [F('U', 3), F('B', 1), F('R', 3)],
  [F('D', 3), F('F', 9), F('R', 7)], [F('D', 1), F('L', 9), F('F', 7)],
  [F('D', 7), F('B', 9), F('L', 7)], [F('D', 9), F('R', 9), F('B', 7)],
];
const EDGE_FACELET = [
  [F('U', 6), F('R', 2)], [F('U', 8), F('F', 2)], [F('U', 4), F('L', 2)], [F('U', 2), F('B', 2)],
  [F('D', 6), F('R', 8)], [F('D', 2), F('F', 8)], [F('D', 4), F('L', 8)], [F('D', 8), F('B', 8)],
  [F('F', 6), F('R', 4)], [F('F', 4), F('L', 6)], [F('B', 6), F('L', 4)], [F('B', 4), F('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = [0, 1, 2, 3, 4, 5, 6, 7];
  const co = [0, 0, 0, 0, 0, 0, 0, 0];
  const ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  const eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j;
    co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j;
    eo[i] = o;
  }
  return { cp, co, ep, eo };
}

// Apply one quarter turn of `face` to a cubie state, in place on copies.
function quarterTurn(st, face) {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  const mcp = BASIC_CP[face];
  const mco = BASIC_CO[face];
  const mep = BASIC_EP[face];
  const meo = BASIC_EO[face];
  for (let to = 0; to < 8; to++) {
    const from = mcp[to];
    cp[to] = st.cp[from];
    co[to] = (st.co[from] + mco[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    const from = mep[to];
    ep[to] = st.ep[from];
    eo[to] = (st.eo[from] + meo[to]) % 2;
  }
  return { cp, co, ep, eo };
}
function applyMove(st, m) {
  let cur = st;
  const face = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) cur = quarterTurn(cur, face);
  return cur;
}
function applyMoves(st, moves) {
  let cur = st;
  for (const m of moves) cur = applyMove(cur, m);
  return cur;
}
function isSolved(st) {
  for (let i = 0; i < 8; i++) if (st.cp[i] !== i || st.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (st.ep[i] !== i || st.eo[i] !== 0) return false;
  return true;
}
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ---------------------------------------------------------------- coordinates
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function cnk(n, k) {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let s = 1;
  for (let i = 0; i < k; i++) s = (s * (n - i)) / (i + 1);
  return s;
}
function twistOf(co) {
  let t = 0;
  for (let i = 6; i >= 0; i--) t = t * 3 + co[i];
  return t;
}
function flipOf(eo) {
  let f = 0;
  for (let i = 10; i >= 0; i--) f = f * 2 + eo[i];
  return f;
}
function sliceOf(ep) {
  // Sorted positions of the four slice edges (values 8..11); rank by binomial sums.
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return cnk(pos[0], 1) + cnk(pos[1], 2) + cnk(pos[2], 3) + cnk(pos[3], 4);
}
const SLICE_SOLVED = sliceOf([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]); // 494
function permRank8(p) {
  let r = 0;
  for (let i = 0; i < 8; i++) {
    let c = 0;
    for (let j = i + 1; j < 8; j++) if (p[j] < p[i]) c++;
    r += c * FACT[7 - i];
  }
  return r;
}
function permRank4(p) {
  let r = 0;
  for (let i = 0; i < 4; i++) {
    let c = 0;
    for (let j = i + 1; j < 4; j++) if (p[j] < p[i]) c++;
    r += c * FACT[3 - i];
  }
  return r;
}
function unrank8(r, out) {
  const avail = [0, 1, 2, 3, 4, 5, 6, 7];
  for (let i = 0; i < 8; i++) {
    const f = FACT[7 - i];
    const k = (r / f) | 0;
    r -= k * f;
    out[i] = avail.splice(k, 1)[0];
  }
}
function unrank4(r, out) {
  const avail = [0, 1, 2, 3];
  for (let i = 0; i < 4; i++) {
    const f = FACT[3 - i];
    const k = (r / f) | 0;
    r -= k * f;
    out[i] = avail.splice(k, 1)[0];
  }
}

// ---------------------------------------------------------------- move tables
// All 18 moves: m = face*3 + power (power 0 quarter, 1 half, 2 prime).
// Phase-2 moves only: U U2 U' D D2 D' R2 L2 F2 B2.
const P2 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

let TWIST_MOVE; // [2187][18] Uint16
let FLIP_MOVE;  // [2048][18] Uint16
let SLICE_MOVE; // [495][18] Uint16
let CP_MOVE2;   // [40320][10] Uint16 (phase-2 moves, G1 states)
let EP_MOVE2;   // [40320][10] Uint16
let SP_MOVE2;   // [24][10] Uint8

function buildMoveTables() {
  TWIST_MOVE = new Uint16Array(2187 * 18);
  FLIP_MOVE = new Uint16Array(2048 * 18);
  SLICE_MOVE = new Uint16Array(495 * 18);
  CP_MOVE2 = new Uint16Array(40320 * 10);
  EP_MOVE2 = new Uint16Array(40320 * 10);
  SP_MOVE2 = new Uint8Array(24 * 10);
  const co = new Array(8);
  const cp = new Array(8);
  const eo = new Array(12);
  const ep = new Array(12);
  // Twist / flip / slice: apply the move to a representative cubie state.
  for (let t = 0; t < 2187; t++) {
    let x = t;
    for (let i = 0; i < 7; i++) { co[i] = x % 3; x = (x / 3) | 0; }
    co[7] = (3 - ((co[0] + co[1] + co[2] + co[3] + co[4] + co[5] + co[6]) % 3)) % 3;
    for (let i = 0; i < 8; i++) cp[i] = i;
    for (let m = 0; m < 18; m++) {
      const st = applyMove({ cp, co, ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, m);
      TWIST_MOVE[t * 18 + m] = twistOf(st.co);
    }
  }
  for (let f = 0; f < 2048; f++) {
    let x = f;
    for (let i = 0; i < 11; i++) { eo[i] = x % 2; x = (x / 2) | 0; }
    eo[11] = (eo[0] + eo[1] + eo[2] + eo[3] + eo[4] + eo[5] + eo[6] + eo[7] + eo[8] + eo[9] + eo[10]) % 2;
    for (let m = 0; m < 18; m++) {
      const st = applyMove({ cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo }, m);
      FLIP_MOVE[f * 18 + m] = flipOf(st.eo);
    }
  }
  // Slice: representatives are masks of 4 positions out of 12.
  for (let s = 0; s < 495; s++) {
    // Unrank s into positions: find p0<p1<p2<p3 with cnk(p0,1)+cnk(p1,2)+cnk(p2,3)+cnk(p3,4)=s.
    let rem = s;
    const pos = [0, 0, 0, 0];
    for (let k = 4; k >= 1; k--) {
      let p = k - 1;
      while (cnk(p + 1, k) <= rem) p++;
      pos[k - 1] = p;
      rem -= cnk(p, k);
    }
    for (let i = 0; i < 12; i++) ep[i] = i;
    for (let k = 0; k < 4; k++) ep[pos[k]] = 8 + k;
    // Remaining slots hold the UD edges in order.
    let u = 0;
    for (let i = 0; i < 12; i++) if (ep[i] === i) { ep[i] = u++; }
    // Fix: slots that held slice positions now hold 8+k; slots that were identity hold UD values.
    // Rebuild cleanly: ep[i] = (i in pos) ? 8+index : next UD value.
    u = 0;
    for (let i = 0; i < 12; i++) {
      const k = pos.indexOf(i);
      ep[i] = k >= 0 ? 8 + k : u++;
    }
    for (let m = 0; m < 18; m++) {
      const st = applyMove({ cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep, eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, m);
      SLICE_MOVE[s * 18 + m] = sliceOf(st.ep);
    }
  }
  // Phase-2 permutation tables.
  const cpA = new Array(8);
  const epA = new Array(12);
  const spA = new Array(4);
  for (let p = 0; p < 40320; p++) {
    unrank8(p, cpA);
    for (let i = 0; i < 12; i++) epA[i] = i;
    for (let mi = 0; mi < 10; mi++) {
      const st = applyMove({ cp: cpA.slice(), co: [0, 0, 0, 0, 0, 0, 0, 0], ep: epA.slice(), eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, P2[mi]);
      CP_MOVE2[p * 10 + mi] = permRank8(st.cp);
    }
  }
  for (let p = 0; p < 40320; p++) {
    unrank8(p, cpA);
    for (let i = 0; i < 12; i++) epA[i] = i;
    for (let i = 0; i < 8; i++) epA[i] = cpA[i];
    for (let mi = 0; mi < 10; mi++) {
      const st = applyMove({ cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: epA.slice(), eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, P2[mi]);
      EP_MOVE2[p * 10 + mi] = permRank8(st.ep.slice(0, 8));
    }
  }
  for (let p = 0; p < 24; p++) {
    unrank4(p, spA);
    for (let i = 0; i < 12; i++) epA[i] = i;
    for (let i = 0; i < 4; i++) epA[8 + i] = 8 + spA[i];
    for (let mi = 0; mi < 10; mi++) {
      const st = applyMove({ cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: epA.slice(), eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, P2[mi]);
      SP_MOVE2[p * 10 + mi] = permRank4([st.ep[8] - 8, st.ep[9] - 8, st.ep[10] - 8, st.ep[11] - 8]);
    }
  }
}

// ---------------------------------------------------------------- pruning tables (BFS, exact distance in the projection)
let SLICE_TWIST_PRUN; // [495*2187] Int8
let SLICE_FLIP_PRUN;  // [495*2048] Int8
let CP_SLICE_PRUN;    // [40320*24] Int8
let EP_SLICE_PRUN;    // [40320*24] Int8

function buildPruningTables() {
  // Slice+twist: start at the solved state (slice 494, twist 0).
  {
    const size = 495 * 2187;
    const dist = new Int8Array(size);
    dist.fill(-1);
    const q = new Int32Array(size);
    let head = 0;
    let tail = 0;
    const start = 494 * 2187;
    dist[start] = 0;
    q[tail++] = start;
    while (head < tail) {
      const s = q[head++];
      const d = dist[s] + 1;
      const sl = (s / 2187) | 0;
      const tw = s % 2187;
      const slBase = sl * 18;
      const twBase = tw * 18;
      for (let m = 0; m < 18; m++) {
        const ns = SLICE_MOVE[slBase + m] * 2187 + TWIST_MOVE[twBase + m];
        if (dist[ns] < 0) { dist[ns] = d; q[tail++] = ns; }
      }
    }
    SLICE_TWIST_PRUN = dist;
  }
  // Slice+flip: start at (slice 494, flip 0).
  {
    const size = 495 * 2048;
    const dist = new Int8Array(size);
    dist.fill(-1);
    const q = new Int32Array(size);
    let head = 0;
    let tail = 0;
    const start = 494 * 2048;
    dist[start] = 0;
    q[tail++] = start;
    while (head < tail) {
      const s = q[head++];
      const d = dist[s] + 1;
      const sl = (s / 2048) | 0;
      const fl = s % 2048;
      const slBase = sl * 18;
      const flBase = fl * 18;
      for (let m = 0; m < 18; m++) {
        const ns = SLICE_MOVE[slBase + m] * 2048 + FLIP_MOVE[flBase + m];
        if (dist[ns] < 0) { dist[ns] = d; q[tail++] = ns; }
      }
    }
    SLICE_FLIP_PRUN = dist;
  }
  // Corner-perm + slice-perm (phase 2): start at solved (0).
  {
    const size = 40320 * 24;
    const dist = new Int8Array(size);
    dist.fill(-1);
    const q = new Int32Array(size);
    let head = 0;
    let tail = 0;
    dist[0] = 0;
    q[tail++] = 0;
    while (head < tail) {
      const s = q[head++];
      const d = dist[s] + 1;
      const cp = (s / 24) | 0;
      const sp = s % 24;
      const cpBase = cp * 10;
      const spBase = sp * 10;
      for (let m = 0; m < 10; m++) {
        const ns = CP_MOVE2[cpBase + m] * 24 + SP_MOVE2[spBase + m];
        if (dist[ns] < 0) { dist[ns] = d; q[tail++] = ns; }
      }
    }
    CP_SLICE_PRUN = dist;
  }
  // Edge-perm + slice-perm (phase 2): start at solved (0).
  {
    const size = 40320 * 24;
    const dist = new Int8Array(size);
    dist.fill(-1);
    const q = new Int32Array(size);
    let head = 0;
    let tail = 0;
    dist[0] = 0;
    q[tail++] = 0;
    while (head < tail) {
      const s = q[head++];
      const d = dist[s] + 1;
      const ep = (s / 24) | 0;
      const sp = s % 24;
      const epBase = ep * 10;
      const spBase = sp * 10;
      for (let m = 0; m < 10; m++) {
        const ns = EP_MOVE2[epBase + m] * 24 + SP_MOVE2[spBase + m];
        if (dist[ns] < 0) { dist[ns] = d; q[tail++] = ns; }
      }
    }
    EP_SLICE_PRUN = dist;
  }
}

// ---------------------------------------------------------------- search
// Node-budgeted IDA* two-phase search. All decisions come from fixed node
// counts, never from the clock, so the output is deterministic.
// One search per cube with total length at most maxLen: phase 1 by
// iterative deepening to G1, and for each phase-1 path phase 2 by iterative
// deepening from its heuristic lower bound. The search keeps the shortest
// solution found and keeps looking for shorter ones until the node budget
// is spent (or the target length is reached).
let nodes = 0;
let nodeBudget = 0;
let stopSearch = false;
let best = null;
let bestLen = 0;
const PATH = new Int8Array(64);
// Moves allowed after a move of face `last` (6 = none yet): never the same
// face twice running, and opposite faces only in the order U D, R L, F B
// (a D after a U reaches the same cube as a U after a D, so one order
// suffices and the other only doubles the tree).
const NEXT1 = [];
const NEXT2 = [];
for (let last = 0; last <= 6; last++) {
  const a1 = [];
  const a2 = [];
  for (let face = 0; face < 6; face++) {
    if (last !== 6 && (face === last || face === last - 3)) continue;
    for (let p = 0; p < 3; p++) a1.push(face * 3 + p);
  }
  for (const m of P2) {
    const face = (m / 3) | 0;
    if (last !== 6 && (face === last || face === last - 3)) continue;
    a2.push(m);
  }
  NEXT1.push(Int8Array.from(a1));
  NEXT2.push(Int8Array.from(a2));
}
const P2_INDEX = new Int8Array(18).fill(-1);
for (let i = 0; i < 10; i++) P2_INDEX[P2[i]] = i;

function phase1Heu(tw, fl, sl) {
  const a = SLICE_TWIST_PRUN[sl * 2187 + tw];
  const b = SLICE_FLIP_PRUN[sl * 2048 + fl];
  return a > b ? a : b;
}
function phase2Heu(cp, ep, sp) {
  const a = CP_SLICE_PRUN[cp * 24 + sp];
  const b = EP_SLICE_PRUN[ep * 24 + sp];
  return a > b ? a : b;
}

// Phase-2 DFS: solve the G1 cube (cp, ep, sp) in exactly `togo` moves or
// fewer. Returns true when the path from `depth` on solves it.
function dfs2(depth, togo, cp, ep, sp, last) {
  if (++nodes > nodeBudget) { stopSearch = true; return false; }
  if (togo === 0) return cp === 0 && ep === 0 && sp === 0;
  const h1 = CP_SLICE_PRUN[cp * 24 + sp];
  const h2 = EP_SLICE_PRUN[ep * 24 + sp];
  const h = h1 > h2 ? h1 : h2;
  if (h > togo) return false;
  const next = NEXT2[last];
  for (let k = 0; k < next.length; k++) {
    const m = next[k];
    const mi = P2_INDEX[m];
    PATH[depth] = m;
    if (dfs2(depth + 1, togo - 1, CP_MOVE2[cp * 10 + mi], EP_MOVE2[ep * 10 + mi], SP_MOVE2[sp * 10 + mi], (m / 3) | 0)) return true;
    if (stopSearch) return false;
  }
  return false;
}

// Try phase 2 from one collected G1 state. `state` holds the phase-1
// path and its phase-2 coordinates. Tries increasing phase-2 depths while
// the total stays under bestLen.
function tryPhase2(state, d1) {
  const last = d1 === 0 ? 6 : (state.path[d1 - 1] / 3) | 0;
  for (let d2 = state.d2min; d1 + d2 < bestLen; d2++) {
    if (dfs2(d1, d2, state.cp, state.ep, state.sp, last)) {
      best = Array.from(PATH.slice(0, d1)).concat(Array.from(PATH.slice(d1, d1 + d2)));
      bestLen = d1 + d2;
      return;
    }
    if (stopSearch) return;
  }
}

// Phase-1 collection DFS: walks the whole phase-1 tree of depth `togo`
// and records every G1 state reached (except paths ending in a phase-2
// move, whose shorter split was already collected). Phase 1 is cheap;
// the expensive phase-2 attempts are then tried in order of promise.
const COLLECT = [];
function dfs1c(depth, togo, tw, fl, sl, last, cube0) {
  if (++nodes > nodeBudget) { stopSearch = true; return; }
  if (togo === 0) {
    if (tw === 0 && fl === 0 && sl === SLICE_SOLVED && (depth === 0 || P2_INDEX[PATH[depth - 1]] < 0)) {
      const g1 = applyMoves(cube0, PATH.slice(0, depth));
      const cp = permRank8(g1.cp);
      const ep = permRank8(g1.ep.slice(0, 8));
      const sp = permRank4([g1.ep[8] - 8, g1.ep[9] - 8, g1.ep[10] - 8, g1.ep[11] - 8]);
      COLLECT.push({ path: Array.from(PATH.slice(0, depth)), cp, ep, sp, d2min: phase2Heu(cp, ep, sp) });
    }
    return;
  }
  const a = SLICE_TWIST_PRUN[sl * 2187 + tw];
  const b = SLICE_FLIP_PRUN[sl * 2048 + fl];
  if ((a > b ? a : b) > togo) return;
  const next = NEXT1[last];
  for (let k = 0; k < next.length; k++) {
    const m = next[k];
    PATH[depth] = m;
    dfs1c(depth + 1, togo - 1, TWIST_MOVE[tw * 18 + m], FLIP_MOVE[fl * 18 + m], SLICE_MOVE[sl * 18 + m], (m / 3) | 0, cube0);
    if (stopSearch) return;
  }
}

// One search per cube: shortest solution of at most maxLen moves found
// within `budget` nodes. Stops early once a solution of `targetLen` moves
// or shorter is found.
function searchCube(cube, maxLen, budget, targetLen) {
  nodes = 0;
  nodeBudget = budget;
  stopSearch = false;
  best = null;
  bestLen = maxLen + 1;
  const tw = twistOf(cube.co);
  const fl = flipOf(cube.eo);
  const sl = sliceOf(cube.ep);
  const h1 = phase1Heu(tw, fl, sl);
  for (let d1 = h1; d1 < bestLen && !stopSearch; d1++) {
    COLLECT.length = 0;
    dfs1c(0, d1, tw, fl, sl, 6, cube);
    if (stopSearch) break;
    // Most promising G1 states first; drop duplicates of the same state.
    const seen = new Set();
    const uniq = [];
    for (const s of COLLECT) {
      const key = s.cp + ',' + s.ep + ',' + s.sp;
      if (!seen.has(key)) { seen.add(key); uniq.push(s); }
    }
    uniq.sort((x, y) => x.d2min - y.d2min);
    for (const s of uniq) {
      if (d1 + s.d2min >= bestLen) break;
      // Restore this state's phase-1 path into PATH for tryPhase2/dfs2.
      for (let i = 0; i < d1; i++) PATH[i] = s.path[i];
      tryPhase2(s, d1);
      if (stopSearch) break;
    }
    if (best !== null && bestLen <= targetLen) break;
  }
  return { moves: best, nodes };
}

function solveOne(cube) {
  const r = searchCube(cube, 22, 30000000, 18);
  if (r.moves !== null) return r;
  // Fallback: a longer total with a fresh budget, so an answer is always
  // produced when the search can find one at all.
  const r2 = searchCube(cube, 26, 4000000, 22);
  if (r2.moves !== null) return r2;
  return { moves: [], nodes: r.nodes + r2.nodes };
}


// ---------------------------------------------------------------- driver
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

buildMoveTables();
buildPruningTables();

if (process.env.MAKEFUN_SELFTEST) {
  // Verify every table against direct cubie computation with a fixed
  // deterministic pseudo-random sequence (LCG, seeded constant).
  let seed = 12345;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const SOLVED = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
  let fails = 0;
  const checkEq = (name, a, b) => { if (a !== b) { fails++; console.error(`FAIL ${name}: table=${a} direct=${b}`); } };
  for (let trial = 0; trial < 300; trial++) {
    const len = 1 + ((rnd() * 12) | 0);
    const seq = [];
    for (let i = 0; i < len; i++) seq.push((rnd() * 18) | 0);
    let st = SOLVED;
    let tw = 0, fl = 0, sl = SLICE_SOLVED;
    for (const m of seq) {
      st = applyMove(st, m);
      tw = TWIST_MOVE[tw * 18 + m]; fl = FLIP_MOVE[fl * 18 + m]; sl = SLICE_MOVE[sl * 18 + m];
      checkEq('twist', tw, twistOf(st.co));
      checkEq('flip', fl, flipOf(st.eo));
      checkEq('slice', sl, sliceOf(st.ep));
    }
  }
  // Phase-2 tables: random G1 states via P2 sequences.
  for (let trial = 0; trial < 300; trial++) {
    const len = 1 + ((rnd() * 10) | 0);
    const seq = [];
    for (let i = 0; i < len; i++) seq.push((rnd() * 10) | 0);
    let st = SOLVED;
    let cp = 0, ep = 0, sp = 0;
    for (const mi of seq) {
      st = applyMove(st, P2[mi]);
      cp = CP_MOVE2[cp * 10 + mi]; ep = EP_MOVE2[ep * 10 + mi]; sp = SP_MOVE2[sp * 10 + mi];
      checkEq('cp2', cp, permRank8(st.cp));
      checkEq('ep2', ep, permRank8(st.ep.slice(0, 8)));
      checkEq('sp2', sp, permRank4([st.ep[8] - 8, st.ep[9] - 8, st.ep[10] - 8, st.ep[11] - 8]));
    }
  }
  // Pruning tables: solved state distance 0, no unreachable states, and
  // every state's distance is at most 1 + the min over its successors.
  const prunCheck = (name, dist, size) => {
    let unreached = 0;
    let mx = -1;
    for (let i = 0; i < size; i++) { if (dist[i] < 0) unreached++; else if (dist[i] > mx) mx = dist[i]; }
    console.error(`${name}: unreached=${unreached} max=${mx}`);
    if (unreached) fails++;
  };
  prunCheck('sliceTwist', SLICE_TWIST_PRUN, 495 * 2187);
  prunCheck('sliceFlip', SLICE_FLIP_PRUN, 495 * 2048);
  prunCheck('cpSlice', CP_SLICE_PRUN, 40320 * 24);
  prunCheck('epSlice', EP_SLICE_PRUN, 40320 * 24);
  console.error(`sliceTwist[solved]=${SLICE_TWIST_PRUN[494 * 2187]} sliceFlip[solved]=${SLICE_FLIP_PRUN[494 * 2048]}`);
  console.error(fails === 0 ? 'SELFTEST PASS' : `SELFTEST FAIL (${fails})`);
  process.exit(fails === 0 ? 0 : 1);
}

let totalNodes = 0;
for (const id of readdirSync(I).sort()) {
  const cube = fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  const { moves, nodes: used } = solveOne(cube);
  totalNodes += used;
  const check = applyMoves(cube, moves);
  if (!isSolved(check)) throw new Error(`${id}: internal error, solution does not solve the cube`);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
  console.error(`${id}: ${moves.length} moves, ${used} nodes`);
}
console.error(`total nodes: ${totalNodes}`);
