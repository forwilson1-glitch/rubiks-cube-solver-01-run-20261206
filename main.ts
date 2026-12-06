// CubeTwist — a two-phase (Kociemba) Rubik's Cube solver.
//
// Reads /input/<id>/cube.txt (54-letter Kociemba facelet strings) and writes
// /output/<id>/solution.txt for each of the 10 instances, in one run.
// Node 22, standard library only. Deterministic: the search is cut off by a
// fixed node budget, never by the clock, and reads no clock or environment.
//
// Method: classic two-phase search over my own coordinate tables.
//   Phase 1 coordinates: corner twist (3^7), edge flip (2^11), slice (C(12,4)).
//   Phase 2 coordinates: corner permutation (8!), UD-edge permutation (8!),
//   slice-edge permutation (4!). All move tables and pruning tables are built
//   at run time by BFS; nothing large is shipped in the repository.
//   Search: iterative deepening on the total length. For each phase-1 depth
//   d1 (ascending) every phase-1 path to the G1 subgroup is enumerated, and
//   from each leaf a phase-2 IDA* runs for increasing depth. The best total
//   length found keeps shrinking, so the search keeps improving the answer
//   until the node budget runs out.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cube model
// Faces U R F D L B = 0..5. Corner slots URF UFL ULB UBR DFR DLF DBL DRB
// = 0..7. Edge slots UR UF UL UB DR DF DL DB FR FL BL BR = 0..11.
// A move is face*3 + power, power 0 = clockwise quarter, 1 = half,
// 2 = counter-clockwise quarter. 18 moves total.

const FACES = 'URFDLB';
const MOVE_NAMES: string[] = [];
for (let f = 0; f < 6; f++) {
  for (let p = 0; p < 3; p++) MOVE_NAMES.push(FACES[f] + ['', '2', "'"][p]);
}

// Quarter-turn tables, faces U R F D L B. cp/ep: the piece now at slot i
// came from slot table[i]; co/eo: the orientation twist added at slot i.
const QT_CP: number[][] = [
  [3, 0, 1, 2, 4, 5, 6, 7],
  [4, 1, 2, 0, 7, 5, 6, 3],
  [1, 5, 2, 3, 0, 4, 6, 7],
  [0, 1, 2, 3, 5, 6, 7, 4],
  [0, 2, 6, 3, 4, 1, 5, 7],
  [0, 1, 3, 7, 4, 5, 2, 6],
];
const QT_CO: number[][] = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const QT_EP: number[][] = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11],
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11],
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11],
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
];
const QT_EO: number[][] = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

// A cubie state: four flat arrays.
type Cubie = { cp: Uint8Array; co: Uint8Array; ep: Uint8Array; eo: Uint8Array };

function newCubie(): Cubie {
  return {
    cp: new Uint8Array(8),
    co: new Uint8Array(8),
    ep: new Uint8Array(12),
    eo: new Uint8Array(12),
  };
}

function identityCubie(): Cubie {
  const c = newCubie();
  for (let i = 0; i < 8; i++) c.cp[i] = i;
  for (let i = 0; i < 12; i++) c.ep[i] = i;
  return c;
}

// Compose two moves: apply a first, then b. (a*b).cp[to] = a.cp[b.cp[to]].
function composeMove(a: Cubie, b: Cubie): Cubie {
  const o = newCubie();
  for (let i = 0; i < 8; i++) {
    o.cp[i] = a.cp[b.cp[i]];
    o.co[i] = (a.co[b.cp[i]] + b.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    o.ep[i] = a.ep[b.ep[i]];
    o.eo[i] = a.eo[b.ep[i]] ^ b.eo[i];
  }
  return o;
}

// Apply move m to state src, writing into dst.
function applyMove(dst: Cubie, src: Cubie, m: Cubie): void {
  for (let i = 0; i < 8; i++) {
    dst.cp[i] = src.cp[m.cp[i]];
    dst.co[i] = (src.co[m.cp[i]] + m.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    dst.ep[i] = src.ep[m.ep[i]];
    dst.eo[i] = src.eo[m.ep[i]] ^ m.eo[i];
  }
}

// The 18 moves, built from the six quarter turns.
const MOVES: Cubie[] = [];
for (let f = 0; f < 6; f++) {
  const q: Cubie = {
    cp: Uint8Array.from(QT_CP[f]),
    co: Uint8Array.from(QT_CO[f]),
    ep: Uint8Array.from(QT_EP[f]),
    eo: Uint8Array.from(QT_EO[f]),
  };
  MOVES.push(q);
  MOVES.push(composeMove(q, q));
  MOVES.push(composeMove(MOVES[MOVES.length - 1], q));
}

// Facelet tables for the Kociemba facelet string (faces U R F D L B,
// nine facelets each, row by row as seen from outside).
const fIdx = (face: string, n: number): number => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET: number[][] = [
  [fIdx('U', 9), fIdx('R', 1), fIdx('F', 3)],
  [fIdx('U', 7), fIdx('F', 1), fIdx('L', 3)],
  [fIdx('U', 1), fIdx('L', 1), fIdx('B', 3)],
  [fIdx('U', 3), fIdx('B', 1), fIdx('R', 3)],
  [fIdx('D', 3), fIdx('F', 9), fIdx('R', 7)],
  [fIdx('D', 1), fIdx('L', 9), fIdx('F', 7)],
  [fIdx('D', 7), fIdx('B', 9), fIdx('L', 7)],
  [fIdx('D', 9), fIdx('R', 9), fIdx('B', 7)],
];
const EDGE_FACELET: number[][] = [
  [fIdx('U', 6), fIdx('R', 2)],
  [fIdx('U', 8), fIdx('F', 2)],
  [fIdx('U', 4), fIdx('L', 2)],
  [fIdx('U', 2), fIdx('B', 2)],
  [fIdx('D', 6), fIdx('R', 8)],
  [fIdx('D', 2), fIdx('F', 8)],
  [fIdx('D', 4), fIdx('L', 8)],
  [fIdx('D', 8), fIdx('B', 8)],
  [fIdx('F', 6), fIdx('R', 4)],
  [fIdx('F', 4), fIdx('L', 6)],
  [fIdx('B', 6), fIdx('L', 4)],
  [fIdx('B', 4), fIdx('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// The cubie state a facelet string names, or null when it names no cube.
function fromFacelets(s: string): Cubie | null {
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = identityCubie();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex(
      (cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2,
    );
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set<number>();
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
    c.ep[i] = j;
    c.eo[i] = o;
  }
  return c;
}

// ---------------------------------------------------------------- coordinates
// Binomial coefficients C[n][k] for n <= 12, k <= 4.
const C: number[][] = [];
for (let n = 0; n <= 12; n++) {
  C.push([1, 0, 0, 0, 0]);
  for (let k = 1; k <= 4 && k <= n; k++) C[n][k] = C[n - 1][k - 1] + C[n - 1][k];
}

function twistIdx(co: Uint8Array): number {
  let x = 0;
  for (let i = 0; i < 7; i++) x = x * 3 + co[i];
  return x;
}

function flipIdx(eo: Uint8Array): number {
  let x = 0;
  for (let i = 0; i < 11; i++) x = (x << 1) | eo[i];
  return x;
}

// Combination rank of the four slice-edge slots (edges FR FL BL BR = 8..11).
function sliceIdx(ep: Uint8Array): number {
  let idx = 0;
  let k = 0;
  for (let i = 11; i >= 0; i--) {
    if (ep[i] >= 8) {
      k++;
      idx += C[11 - i][k];
    }
  }
  return idx;
}

// Lehmer code of arr[off .. off+len).
function permIdx(arr: Uint8Array, off: number, len: number): number {
  let idx = 0;
  for (let i = 0; i < len - 1; i++) {
    let cnt = 0;
    const v = arr[off + i];
    for (let j = i + 1; j < len; j++) if (arr[off + j] < v) cnt++;
    idx = idx * (len - i) + cnt;
  }
  return idx;
}

// Decoders: coordinate index -> a cubie showing it (other parts identity).
function decodeTwist(idx: number, c: Cubie): void {
  let sum = 0;
  for (let i = 6; i >= 0; i--) {
    c.co[i] = idx % 3;
    sum += c.co[i];
    idx = (idx / 3) | 0;
  }
  c.co[7] = (3 - (sum % 3)) % 3;
}

function decodeFlip(idx: number, c: Cubie): void {
  let sum = 0;
  for (let i = 10; i >= 0; i--) {
    c.eo[i] = idx & 1;
    sum += c.eo[i];
    idx >>= 1;
  }
  c.eo[11] = sum % 2;
}

function decodeSlice(idx: number, c: Cubie): void {
  // Standard combinatorial decode: idx = sum over the four chosen
  // positions p1 < p2 < p3 < p4 (pos = 11 - slot) of C[p_j][j].
  // Recover p4..p1, largest first: p_j is the largest p with C[p][j] <= idx.
  const chosenPos: number[] = [];
  let rest = idx;
  let maxP = 11;
  for (let j = 4; j >= 1; j--) {
    let best = j - 1; // C[j-1][j] is 0, always affordable
    for (let q = j; q <= maxP; q++) {
      if (C[q][j] <= rest) best = q;
      else break;
    }
    chosenPos.push(best);
    rest -= C[best][j];
    maxP = best - 1;
  }
  const chosenSlots = new Set<number>();
  for (const p of chosenPos) chosenSlots.add(11 - p);
  let s = 0;
  let u = 0;
  for (let i = 0; i < 12; i++) {
    if (chosenSlots.has(i)) c.ep[i] = 8 + s++;
    else c.ep[i] = u++;
  }
}

function decodePerm(idx: number, n: number, out: Uint8Array, off: number): void {
  const avail: number[] = [];
  for (let i = 0; i < n; i++) avail.push(i);
  for (let i = 0; i < n; i++) {
    const f = fact(n - 1 - i);
    const q = (idx / f) | 0;
    idx -= q * f;
    out[off + i] = avail[q];
    avail.splice(q, 1);
  }
}

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function fact(n: number): number {
  return FACT[n];
}

// ---------------------------------------------------------------- move tables
// Phase 1: 18 moves. Phase 2: the 10 moves U U2 U' D D2 D' R2 F2 L2 B2.
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];
const IS_P2 = new Uint8Array(18);
for (const m of P2_MOVES) IS_P2[m] = 1;

const N_TWIST = 2187;
const N_FLIP = 2048;
const N_SLICE = 495;
const N_CP = 40320;
const N_SP = 24;

let twistMove: Uint16Array;
let flipMove: Uint16Array;
let sliceMove: Uint16Array;
let cpMove: Uint16Array;
let udMove: Uint16Array;
let spMove: Uint8Array;

function buildMoveTables(): void {
  const a = identityCubie();
  const b = newCubie();
  twistMove = new Uint16Array(N_TWIST * 18);
  for (let i = 0; i < N_TWIST; i++) {
    decodeTwist(i, a);
    for (let m = 0; m < 18; m++) {
      applyMove(b, a, MOVES[m]);
      twistMove[i * 18 + m] = twistIdx(b.co);
    }
  }
  flipMove = new Uint16Array(N_FLIP * 18);
  for (let i = 0; i < N_FLIP; i++) {
    decodeFlip(i, a);
    for (let m = 0; m < 18; m++) {
      applyMove(b, a, MOVES[m]);
      flipMove[i * 18 + m] = flipIdx(b.eo);
    }
  }
  sliceMove = new Uint16Array(N_SLICE * 18);
  for (let i = 0; i < N_SLICE; i++) {
    decodeSlice(i, a);
    for (let m = 0; m < 18; m++) {
      applyMove(b, a, MOVES[m]);
      sliceMove[i * 18 + m] = sliceIdx(b.ep);
    }
  }
  cpMove = new Uint16Array(N_CP * 10);
  udMove = new Uint16Array(N_CP * 10);
  spMove = new Uint8Array(N_SP * 10);
  for (let i = 0; i < N_CP; i++) {
    decodePerm(i, 8, a.cp, 0);
    for (let p = 0; p < 10; p++) {
      applyMove(b, a, MOVES[P2_MOVES[p]]);
      cpMove[i * 10 + p] = permIdx(b.cp, 0, 8);
    }
  }
  for (let i = 0; i < N_CP; i++) {
    decodePerm(i, 8, a.ep, 0);
    for (let p = 0; p < 10; p++) {
      applyMove(b, a, MOVES[P2_MOVES[p]]);
      udMove[i * 10 + p] = permIdx(b.ep, 0, 8);
    }
  }
  for (let i = 0; i < N_SP; i++) {
    decodePerm(i, 4, a.ep, 8);
    for (let j = 0; j < 4; j++) a.ep[8 + j] += 8;
    for (let p = 0; p < 10; p++) {
      applyMove(b, a, MOVES[P2_MOVES[p]]);
      spMove[i * 10 + p] = permIdx(b.ep, 8, 4);
    }
  }
}

// ---------------------------------------------------------------- pruning tables
function buildPrun(nA: number, nB: number, nM: number, moveA: Uint16Array | Uint8Array, moveB: Uint16Array | Uint8Array, queue: Int32Array): Uint8Array {
  const prun = new Uint8Array(nA * nB).fill(255);
  prun[0] = 0;
  queue[0] = 0;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const s = queue[head++];
    const d = prun[s] + 1;
    const a = (s / nB) | 0;
    const b = s - a * nB;
    const aOff = a * nM;
    const bOff = b * nM;
    for (let m = 0; m < nM; m++) {
      const ns = moveA[aOff + m] * nB + moveB[bOff + m];
      if (prun[ns] === 255) {
        prun[ns] = d;
        queue[tail++] = ns;
      }
    }
  }
  return prun;
}

let prunTwSl: Uint8Array;
let prunFlSl: Uint8Array;
let prunCpSp: Uint8Array;
let prunUdSp: Uint8Array;

function buildPrunTables(): void {
  const queue = new Int32Array(N_TWIST * N_SLICE);
  prunTwSl = buildPrun(N_TWIST, N_SLICE, 18, twistMove, sliceMove, queue);
  prunFlSl = buildPrun(N_FLIP, N_SLICE, 18, flipMove, sliceMove, queue);
  prunCpSp = buildPrun(N_CP, N_SP, 10, cpMove, spMove, queue);
  prunUdSp = buildPrun(N_CP, N_SP, 10, udMove, spMove, queue);
}

// ---------------------------------------------------------------- search
// Node budget per cube (deterministic cut-off, never the clock).
const NODE_BUDGET = 12000000;
let nodeBudget = NODE_BUDGET;

let nodes = 0;
let bestLen = 23;
const path = new Int8Array(32);
const best = new Int8Array(32);
const repA = newCubie();
const repB = newCubie();
let startCube: Cubie;

function h1(tw: number, fl: number, sl: number): number {
  const a = prunTwSl[tw * N_SLICE + sl];
  const b = prunFlSl[fl * N_SLICE + sl];
  return a > b ? a : b;
}

function h2(cp: number, ud: number, sp: number): number {
  const a = prunCpSp[cp * N_SP + sp];
  const b = prunUdSp[ud * N_SP + sp];
  return a > b ? a : b;
}

// Phase-2 IDA*: exact depth rem, from phase-2 coordinates. Returns true on
// finding a solution (best/bestLen updated); path[ply..] holds its moves.
function dfsP2(cp: number, ud: number, sp: number, rem: number, lastF: number, ply: number): boolean {
  if (++nodes >= nodeBudget) return false;
  if (h2(cp, ud, sp) > rem) return false;
  if (rem === 0) {
    if (cp === 0 && ud === 0 && sp === 0) {
      bestLen = ply;
      best.set(path.subarray(0, ply));
      return true;
    }
    return false;
  }
  for (let p = 0; p < 10; p++) {
    const mv = P2_MOVES[p];
    const f = (mv / 3) | 0;
    if (f === lastF || f + 3 === lastF) continue;
    path[ply] = mv;
    if (dfsP2(cpMove[cp * 10 + p], udMove[ud * 10 + p], spMove[sp * 10 + p], rem - 1, f, ply + 1)) return true;
    if (nodes >= nodeBudget) return false;
  }
  return false;
}

// Replay the phase-1 path onto the start cube and read phase-2 coordinates.
function replayToP2(ply: number): number[] {
  let cur = repA;
  let nxt = repB;
  cur.cp.set(startCube.cp);
  cur.co.set(startCube.co);
  cur.ep.set(startCube.ep);
  cur.eo.set(startCube.eo);
  for (let i = 0; i < ply; i++) {
    applyMove(nxt, cur, MOVES[path[i]]);
    const t = cur;
    cur = nxt;
    nxt = t;
  }
  const cp = permIdx(cur.cp, 0, 8);
  const ud = permIdx(cur.ep, 0, 8);
  const sp = permIdx(cur.ep, 8, 4);
  return [cp, ud, sp];
}

// Phase-1 DFS to exact depth rem. At a G1 leaf, runs phase 2 as an IDA*
// from its lower bound up to the depth the current best allows, so each
// leaf contributes its shortest phase-2 tail. Returns true when a
// solution is found.
function dfsP1(tw: number, fl: number, sl: number, rem: number, lastF: number, ply: number): boolean {
  if (++nodes >= nodeBudget) return false;
  if (h1(tw, fl, sl) > rem) return false;
  if (rem === 0) {
    if (tw !== 0 || fl !== 0 || sl !== 0) return false;
    const coords = replayToP2(ply);
    const lo = h2(coords[0], coords[1], coords[2]);
    const maxD2 = bestLen - 1 - ply;
    for (let d2 = lo; d2 <= maxD2 && nodes < nodeBudget; d2++) {
      if (dfsP2(coords[0], coords[1], coords[2], d2, lastF, ply)) break;
    }
    return false;
  }
  if (tw === 0 && fl === 0 && sl === 0) return false; // in G1 already; smaller d1 covers it
  for (let m = 0; m < 18; m++) {
    if (rem === 1 && IS_P2[m]) continue; // a P2 move cannot enter G1 from outside
    const f = (m / 3) | 0;
    if (f === lastF || f + 3 === lastF) continue;
    path[ply] = m;
    if (dfsP1(twistMove[tw * 18 + m], flipMove[fl * 18 + m], sliceMove[sl * 18 + m], rem - 1, f, ply + 1)) return true;
    if (nodes >= nodeBudget) return false;
  }
  return false;
}

// The inverse of a cubie state (undoes it): piece placement inverted,
// corner twists negated, edge flips unchanged (a flip is its own inverse).
function invertCubie(c: Cubie): Cubie {
  const o = newCubie();
  for (let i = 0; i < 8; i++) {
    o.cp[c.cp[i]] = i;
    o.co[c.cp[i]] = (3 - c.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    o.ep[c.ep[i]] = i;
    o.eo[c.ep[i]] = c.eo[i];
  }
  return o;
}

// The inverse of a move sequence: reversed, each move inverted.
function invertMoves(moves: number[]): number[] {
  const out: number[] = [];
  for (let i = moves.length - 1; i >= 0; i--) {
    const m = moves[i];
    out.push((m / 3 | 0) * 3 + (m % 3 === 1 ? 1 : 2 - (m % 3)));
  }
  return out;
}

// Phase-1 depth is capped: optimal splits almost always have d1 <= 12.
const P1_MAX = 12;

function solveCube(cube: Cubie, budget: number): number[] | null {
  startCube = cube;
  nodes = 0;
  nodeBudget = budget;
  bestLen = 23;
  const tw0 = twistIdx(cube.co);
  const fl0 = flipIdx(cube.eo);
  const sl0 = sliceIdx(cube.ep);
  const h1v = h1(tw0, fl0, sl0);
  // Phase-1 depth ascending; every leaf runs phase 2 up to the depth the
  // current best allows, so the answer keeps improving while nodes last.
  for (let d1 = h1v; d1 < bestLen && d1 <= P1_MAX && nodes < nodeBudget; d1++) {
    dfsP1(tw0, fl0, sl0, d1, -1, 0);
  }
  if (bestLen >= 23) return null;
  return toMoves();
}

function toMoves(): number[] {
  const out: number[] = [];
  for (let i = 0; i < bestLen; i++) out.push(best[i]);
  return out;
}

// ---------------------------------------------------------------- main
const I = '/input';
const O = '/output';

buildMoveTables();
buildPrunTables();

for (const id of readdirSync(I).sort()) {
  const text = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const cube = fromFacelets(text);
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  let moves = solveCube(cube, NODE_BUDGET);
  // The inverse cube has the same optimal length but a different
  // (phase-1, phase-2) split, so it often yields a shorter answer.
  const inv = solveCube(invertCubie(cube), NODE_BUDGET);
  if (inv !== null && (moves === null || inv.length < moves.length)) {
    moves = invertMoves(inv);
  }
  if (moves === null) {
    // Fallback: a second, deeper pass (still a fixed node budget).
    moves = solveCube(cube, NODE_BUDGET * 8);
  }
  if (moves === null) throw new Error(`no solution found for ${id}`);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map((m) => MOVE_NAMES[m]).join(' ') + '\n');
}
