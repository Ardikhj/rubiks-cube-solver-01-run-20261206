// Rubik's Cube solver — two-phase solver written from scratch for the
// make.fun "Build the best Rubik's Cube solver, 6 December 2026" bounty.
// Plain JavaScript (runs as main.ts under Node 22 type stripping).
// No network, no clock reads: all search budgets are fixed node counts, so
// two executions on the same set write byte-identical outputs.
//
// Method: Kociemba two-phase search. Phase 1 drives the cube into the
// subgroup G1 (corners and edges oriented, E-slice edges in the E slice)
// with an IDA* search over the (twist, slice) and (flip, slice) pruning
// tables. Phase 2 finishes inside G1 with an IDA* search over the
// (corner-perm, E-perm) and (UD-edge-perm, E-perm) pruning tables, using
// only the 10 moves that stay inside G1. Several phase-1 solutions are
// tried and the shortest total is kept.
//
// Input:  /input/<id>/cube.txt — 54-letter facelet string, Kociemba order
//         (faces U, R, F, D, L, B, nine facelets each, row by row).
// Output: /output/<id>/solution.txt — moves separated by spaces, each a
//         face letter with optional 2 or ', half-turn metric.
// Env overrides (local testing only): MAKEFUN_INPUT_DIR, MAKEFUN_OUTPUT_DIR.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Cube model (cubie form). Faces: U=0, R=1, F=2, D=3, L=4, B=5.
// Corners URF=0, UFL=1, ULB=2, UBR=3, DFR=4, DLF=5, DBL=6, DRB=7.
// Edges   UR=0, UF=1, UL=2, UB=3, DR=4, DF=5, DL=6, DB=7, FR=8, FL=9, BL=10, BR=11.
// A move number is face*3 + power (0 = quarter clockwise, 1 = half, 2 = counter).
// ---------------------------------------------------------------------------

const FACE_LETTER = 'URFDLB';
const MOVE_NAMES = [];
for (let f = 0; f < 6; f++)
  for (let p = 0; p < 3; p++) MOVE_NAMES.push(FACE_LETTER[f] + ['', '2', "'"][p]);

// The six clockwise face turns as cubie permutations + orientation deltas.
// Applying move m to cube c: newCp[to] = c.cp[m.cp[to]],
// newCo[to] = (c.co[m.cp[to]] + m.co[to]) % 3 (same shape for edges, mod 2).
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

// Facelet positions (0-based) of each corner / edge, in the net:
//   corners: [U-facelet, then the other two in clockwise order]
//   edges:   [first facelet, second facelet]
// Faces sit at offsets U=0, R=9, F=18, D=27, L=36, B=45.
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// A cube: cp/co (8 corners), ep/eo (12 edges). Solved = identity + zeros.
function newCube() {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

function applyMove(c, m) {
  const b = BASIC[(m / 3) | 0];
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) {
    const ocp = c.cp, oco = c.co, oep = c.ep, oeo = c.eo;
    const ncp = new Array(8), nco = new Array(8), nep = new Array(12), neo = new Array(12);
    for (let to = 0; to < 8; to++) {
      const from = b.cp[to];
      ncp[to] = ocp[from];
      nco[to] = (oco[from] + b.co[to]) % 3;
    }
    for (let to = 0; to < 12; to++) {
      const from = b.ep[to];
      nep[to] = oep[from];
      neo[to] = (oeo[from] + b.eo[to]) % 2;
    }
    c.cp = ncp; c.co = nco; c.ep = nep; c.eo = neo;
  }
  return c;
}

function applyMoves(c, moves) {
  for (let i = 0; i < moves.length; i++) applyMove(c, moves[i]);
  return c;
}

function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// Parse a 54-letter facelet string into cubie form (null if invalid).
function cubeFromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACE_LETTER[i]) return null;
  const c = newCube();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const first = s[CORNER_FACELET[i][ori]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === first && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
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
    c.ep[i] = j;
    c.eo[i] = o;
  }
  return c;
}

// ---------------------------------------------------------------------------
// Coordinates. factorials and binomials for the Lehmer / combinadic codes.
// ---------------------------------------------------------------------------

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const Cnk = [];
for (let n = 0; n <= 12; n++) {
  Cnk.push([]);
  for (let k = 0; k <= 12; k++) {
    if (k === 0 || k === n) Cnk[n][k] = 1;
    else if (k > n) Cnk[n][k] = 0;
    else Cnk[n][k] = Cnk[n - 1][k - 1] + Cnk[n - 1][k];
  }
}

// Corner orientation: 0..2186 (base-3 digits of co[0..6]).
function twistOf(c) {
  let idx = 0;
  for (let i = 6; i >= 0; i--) idx = idx * 3 + c.co[i];
  return idx;
}
function twistToCo(idx, co) {
  let sum = 0;
  for (let i = 0; i < 7; i++) { co[i] = idx % 3; sum += co[i]; idx = (idx / 3) | 0; }
  co[7] = (3 - (sum % 3)) % 3;
}

// Edge orientation: 0..2047 (bits of eo[0..10]).
function flipOf(c) {
  let idx = 0;
  for (let i = 10; i >= 0; i--) idx = idx * 2 + c.eo[i];
  return idx;
}
function flipToEo(idx, eo) {
  let sum = 0;
  for (let i = 0; i < 11; i++) { eo[i] = idx % 2; sum += eo[i]; idx = (idx / 2) | 0; }
  eo[11] = sum % 2;
}

// E-slice: positions of the 4 E-slice edges (pieces 8..11) among the 12 slots,
// ranked combinadically: idx = C(p0,1)+C(p1,2)+C(p2,3)+C(p3,4), p sorted asc.
function sliceOf(c) {
  let idx = 0, k = 0;
  for (let i = 0; i < 12; i++) {
    if (c.ep[i] >= 8) { idx += Cnk[i][k + 1]; k++; }
  }
  return idx;
}
function sliceToEp(idx, ep) {
  // Unrank: find the 4 positions, then fill the rest with pieces 0..7 in order.
  const pos = [];
  let rem = idx;
  for (let k = 4; k >= 1; k--) {
    let n = k - 1;
    while (Cnk[n + 1][k] <= rem) n++;
    pos.push(n);
    rem -= Cnk[n][k];
  }
  pos.sort((a, b) => a - b);
  const inSlice = new Array(12).fill(false);
  for (const p of pos) inSlice[p] = true;
  let e = 0, u = 0;
  for (let i = 0; i < 12; i++) {
    if (inSlice[i]) ep[i] = 8 + (e++);
    else ep[i] = u++;
  }
}

// Corner permutation: 0..40319, Lehmer code of cp.
function permIndex(p, n) {
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) smaller++;
    idx += smaller * FACT[n - 1 - i];
  }
  return idx;
}
function permFromIndex(idx, n, p) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (idx / f) | 0;
    idx -= q * f;
    p[i] = avail[q];
    avail.splice(q, 1);
  }
}

function cpOf(c) { return permIndex(c.cp, 8); }
function epUOf(c) { return permIndex(c.ep.slice(0, 8), 8); }
function epEOf(c) {
  const p = [c.ep[8] - 8, c.ep[9] - 8, c.ep[10] - 8, c.ep[11] - 8];
  return permIndex(p, 4);
}

// ---------------------------------------------------------------------------
// Move tables: for each coordinate, the coordinate after each of the 18 moves
// (phase-2 tables use only the 10 moves that stay inside G1).
// Built once at startup from the cubie model above, by decode -> apply -> encode.
// ---------------------------------------------------------------------------

const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16]; // U U2 U' D D2 D' R2 L2 F2 B2

function buildMoveTables() {
  const twistMove = new Int32Array(2187 * 18);
  const flipMove = new Int32Array(2048 * 18);
  const sliceMove = new Int32Array(495 * 18);
  const cpMove = new Int32Array(40320 * 10);
  const epUMove = new Int32Array(40320 * 10);
  const epEMove = new Int32Array(24 * 10);

  const c = newCube();
  // twist / flip / slice: decode one coordinate, keep the others solved.
  for (let t = 0; t < 2187; t++) {
    twistToCo(t, c.co);
    for (let m = 0; m < 18; m++) {
      const c2 = { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
      applyMove(c2, m);
      twistMove[t * 18 + m] = twistOf(c2);
    }
  }
  for (let t = 0; t < 2048; t++) {
    flipToEo(t, c.eo);
    for (let m = 0; m < 18; m++) {
      const c2 = { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
      applyMove(c2, m);
      flipMove[t * 18 + m] = flipOf(c2);
    }
  }
  for (let t = 0; t < 495; t++) {
    sliceToEp(t, c.ep);
    for (let m = 0; m < 18; m++) {
      const c2 = { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
      applyMove(c2, m);
      sliceMove[t * 18 + m] = sliceOf(c2);
    }
  }
  // cp / epU / epE under the 10 phase-2 moves.
  const p8 = new Array(8), q8 = new Array(8), p4 = new Array(4), q4 = new Array(4);
  for (let t = 0; t < 40320; t++) {
    permFromIndex(t, 8, p8);
    for (let mi = 0; mi < 10; mi++) {
      const b = BASIC[(P2_MOVES[mi] / 3) | 0];
      const times = (P2_MOVES[mi] % 3) + 1;
      for (let i = 0; i < 8; i++) q8[i] = p8[i];
      for (let k = 0; k < times; k++) {
        const old = q8.slice();
        for (let to = 0; to < 8; to++) q8[to] = old[b.cp[to]];
      }
      cpMove[t * 10 + mi] = permIndex(q8, 8);
    }
  }
  // epU / epE: apply the move to a FULL 12-edge array. Phase-2 half turns
  // (R2, L2, F2, B2) swap U/D edges with E-slice edges, so the truncated
  // 8- or 4-element array alone cannot express them.
  const e12 = new Array(12), f12 = new Array(12);
  for (let t = 0; t < 40320; t++) {
    permFromIndex(t, 8, p8);
    for (let i = 0; i < 8; i++) e12[i] = p8[i];
    for (let i = 8; i < 12; i++) e12[i] = i;
    for (let mi = 0; mi < 10; mi++) {
      const b = BASIC[(P2_MOVES[mi] / 3) | 0];
      const times = (P2_MOVES[mi] % 3) + 1;
      for (let i = 0; i < 12; i++) f12[i] = e12[i];
      for (let k = 0; k < times; k++) {
        const old = f12.slice();
        for (let to = 0; to < 12; to++) f12[to] = old[b.ep[to]];
      }
      epUMove[t * 10 + mi] = permIndex(f12.slice(0, 8), 8);
    }
  }
  for (let t = 0; t < 24; t++) {
    permFromIndex(t, 4, p4);
    for (let i = 0; i < 8; i++) e12[i] = i;
    for (let i = 0; i < 4; i++) e12[8 + i] = 8 + p4[i];
    for (let mi = 0; mi < 10; mi++) {
      const b = BASIC[(P2_MOVES[mi] / 3) | 0];
      const times = (P2_MOVES[mi] % 3) + 1;
      for (let i = 0; i < 12; i++) f12[i] = e12[i];
      for (let k = 0; k < times; k++) {
        const old = f12.slice();
        for (let to = 0; to < 12; to++) f12[to] = old[b.ep[to]];
      }
      const q4b = [f12[8] - 8, f12[9] - 8, f12[10] - 8, f12[11] - 8];
      epEMove[t * 10 + mi] = permIndex(q4b, 4);
    }
  }
  return { twistMove, flipMove, sliceMove, cpMove, epUMove, epEMove };
}

// ---------------------------------------------------------------------------
// Pruning tables, built by breadth-first search from the solved coordinate.
//   p1a[twist*495+slice], p1b[flip*495+slice]  (18 moves)
//   p2a[cp*24+epE],       p2b[epU*24+epE]      (10 phase-2 moves)
// ---------------------------------------------------------------------------

function buildPrun1(n1, n2, move1, move2, start, numMoves) {
  const n = n1 * n2;
  const dist = new Int8Array(n).fill(-1);
  const queue = new Int32Array(n);
  dist[start] = 0;
  queue[0] = start;
  let head = 0, tail = 1;
  while (head < tail) {
    const s = queue[head++];
    const a = (s / n2) | 0, b = s - a * n2;
    const d = dist[s] + 1;
    for (let m = 0; m < numMoves; m++) {
      const t = move1[a * numMoves + m] * n2 + move2[b * numMoves + m];
      if (dist[t] < 0) { dist[t] = d; queue[tail++] = t; }
    }
  }
  return dist;
}

function buildPruningTables(T) {
  const solvedSlice = sliceOf(newCube()); // 494
  const p1a = buildPrun1(2187, 495, T.twistMove, T.sliceMove, 0 * 495 + solvedSlice, 18);
  const p1b = buildPrun1(2048, 495, T.flipMove, T.sliceMove, 0 * 495 + solvedSlice, 18);
  const p2a = buildPrun1(40320, 24, T.cpMove, T.epEMove, 0, 10);
  const p2b = buildPrun1(40320, 24, T.epUMove, T.epEMove, 0, 10);
  return { p1a, p1b, p2a, p2b };
}

// ---------------------------------------------------------------------------
// IDA* search. Budgets are fixed node counts (never the wall clock), so the
// output is identical on every run. Opposite-face rule: a move on face D
// right after U (L after R, B after F) is skipped — the two commute, so any
// solution using that order has an equal-length one with them swapped.
// ---------------------------------------------------------------------------

// Forbid move `face` directly after `lastFace` (same face, or the second face
// of a commuting opposite pair after the first).
function moveForbidden(face, lastFace) {
  if (lastFace < 0) return false;
  if (face === lastFace) return true;
  return (lastFace === 0 && face === 3) || (lastFace === 1 && face === 4) || (lastFace === 2 && face === 5);
}

function makeSearchState(limit) {
  // nodes: spent so far. limit: hard global cap (aborts everything).
  // cap: cap of the search currently running (<= limit); hitting it sets
  // overCap and unwinds just that search so the caller can move on.
  return { nodes: 0, limit, cap: limit, aborted: false, overCap: false };
}

function countNode(st) {
  st.nodes++;
  if (st.nodes > st.limit) { st.aborted = true; return false; }
  if (st.nodes > st.cap) { st.overCap = true; return false; }
  return true;
}

// Phase 1 DFS: enumerates solutions of exactly `maxDepth` moves that land
// in G1 (twist == 0, flip == 0, slice == solved slice), calling onSol with
// each one (a fresh array). When onSol returns true the enumeration stops.
function dfs1(depth, maxDepth, lastFace, twist, flip, slice, path, onSol, st, T, P) {
  if (st.aborted || st.overCap) return false;
  if (!countNode(st)) return false;
  const h = Math.max(P.p1a[twist * 495 + slice], P.p1b[flip * 495 + slice]);
  if (depth + h > maxDepth) return false;
  if (depth === maxDepth) {
    if (h === 0) return onSol(path.slice(0, depth));
    return false;
  }
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (moveForbidden(face, lastFace)) continue;
    path[depth] = m;
    if (dfs1(depth + 1, maxDepth, face,
      T.twistMove[twist * 18 + m], T.flipMove[flip * 18 + m], T.sliceMove[slice * 18 + m],
      path, onSol, st, T, P)) return true;
    if (st.aborted || st.overCap) return false;
  }
  return false;
}

// Phase 2 DFS: true + path filled when the cube is solved within maxDepth.
function dfs2(depth, maxDepth, lastFace, cp, epU, epE, path, st, T, P) {
  if (st.aborted || st.overCap) return false;
  if (!countNode(st)) return false;
  const h = Math.max(P.p2a[cp * 24 + epE], P.p2b[epU * 24 + epE]);
  if (depth + h > maxDepth) return false;
  if (h === 0) return true; // solved; path holds `depth` moves
  for (let mi = 0; mi < 10; mi++) {
    const m = P2_MOVES[mi];
    const face = (m / 3) | 0;
    if (moveForbidden(face, lastFace)) continue;
    path[depth] = m;
    if (dfs2(depth + 1, maxDepth, face,
      T.cpMove[cp * 10 + mi], T.epUMove[epU * 10 + mi], T.epEMove[epE * 10 + mi],
      path, st, T, P)) return true;
    if (st.aborted || st.overCap) return false;
  }
  return false;
}

const MAX_TOTAL = 24;   // never emit a solution longer than this
const GOOD_ENOUGH = 17; // stop searching a cube once a solution this short is found
const MAX_D1 = 12;      // phase 1 never needs more than 12 moves
const MAX_D2 = 18;      // phase 2 never needs more than 18 moves
const MAX_P1_TRIES = 6000; // phase-1 candidates tried per depth level
const P2_NODE_CAP = 40000; // node cap for one phase-2 attempt on one candidate

function solveCube(cube, T, P, nodeBudget) {
  const st = makeSearchState(nodeBudget);
  const startTw = twistOf(cube), startFl = flipOf(cube), startSl = sliceOf(cube);
  const h1 = Math.max(P.p1a[startTw * 495 + startSl], P.p1b[startFl * 495 + startSl]);
  let best = null, bestLen = 99;
  const path1 = new Array(MAX_D1);
  const path2 = new Array(MAX_D2);
  let d1Used = -1, p1Tried = 0;
  for (let d1 = h1; d1 <= MAX_D1 && !st.aborted; d1++) {
    d1Used = d1;
    p1Tried = 0;
    // Enumerate phase-1 solutions at this depth, one at a time; each one
    // gets a phase-2 attempt with its own node cap.
    dfs1(0, d1, -1, startTw, startFl, startSl, path1, (p1) => {
      p1Tried++;
      if (p1Tried > MAX_P1_TRIES) return true; // enough candidates at this depth
      const g1 = applyMoves(
        { cp: cube.cp.slice(), co: cube.co.slice(), ep: cube.ep.slice(), eo: cube.eo.slice() }, p1);
      const cp = cpOf(g1), eu = epUOf(g1), ee = epEOf(g1);
      const h2 = Math.max(P.p2a[cp * 24 + ee], P.p2b[eu * 24 + ee]);
      // Only a phase 2 shorter than (bestLen - d1) can improve the best
      // total, so never search deeper than that for this candidate.
      const maxD2 = Math.min(MAX_D2, MAX_TOTAL - d1, bestLen - 1 - d1);
      if (maxD2 < h2) { st.cap = st.limit; st.overCap = false; return bestLen <= GOOD_ENOUGH; }
      st.cap = Math.min(st.limit, st.nodes + P2_NODE_CAP);
      st.overCap = false;
      for (let d2 = h2; d2 <= maxD2 && !st.aborted && !st.overCap; d2++) {
        path2.fill(-1);
        if (dfs2(0, d2, -1, cp, eu, ee, path2, st, T, P)) {
          const len2 = solvedDepth(g1, path2, d2, T, P);
          const total = d1 + len2;
          if (total < bestLen) { bestLen = total; best = p1.concat(path2.slice(0, len2)); }
          break;
        }
      }
      st.cap = st.limit;
      st.overCap = false;
      // Good enough: stop the whole search at once.
      return bestLen <= GOOD_ENOUGH;
    }, st, T, P);
    if (st.aborted) break;
    if (best) {
      // A deeper phase 1 can still shorten phase 2, but only while the
      // node budget is still ample; otherwise keep what we have.
      if (bestLen <= 18 || st.nodes > nodeBudget * 0.6) break;
    }
  }
  LAST_STATS = { nodes: st.nodes, aborted: st.aborted, h1, d1Used, p1Tried, bestLen };
  return best;
}

let LAST_STATS = null;

// The length actually used by a phase-2 path: replay the recorded moves on
// the G1 cube until it is solved (the search stops at the first solved depth).
function solvedDepth(g1, path, maxLen, T, P) {
  const c = { cp: g1.cp.slice(), co: g1.co.slice(), ep: g1.ep.slice(), eo: g1.eo.slice() };
  for (let i = 0; i < maxLen; i++) {
    if (path[i] < 0) return i;
    applyMove(c, path[i]);
    if (isSolved(c)) return i + 1;
  }
  return maxLen;
}

// ---------------------------------------------------------------------------
// Driver: read every instance, solve it, verify the solution by replaying it,
// and write the move string. Node budget per cube is a fixed count.
// ---------------------------------------------------------------------------

const NODE_BUDGET = 20000000;

function main() {
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const tables = buildMoveTables();
  const pruning = buildPruningTables(tables);
  for (const id of readdirSync(inputDir).sort()) {
    const text = readFileSync(join(inputDir, id, 'cube.txt'), 'utf8').trim();
    const cube = cubeFromFacelets(text);
    let solution = null;
    if (cube) {
      solution = solveCube(cube, tables, pruning, NODE_BUDGET);
      if (!solution) solution = solveCube(cube, tables, pruning, NODE_BUDGET * 5);
      if (process.env.DEBUG) {
        console.error(`${id}: len=${solution ? solution.length : 'null'} stats=${JSON.stringify(LAST_STATS)}`);
      }
      if (solution) {
        const check = applyMoves(
          { cp: cube.cp.slice(), co: cube.co.slice(), ep: cube.ep.slice(), eo: cube.eo.slice() },
          solution);
        if (!isSolved(check)) {
          console.error(`${id}: internal error, solution does not solve the cube`);
          solution = null;
        }
      }
    }
    mkdirSync(join(outputDir, id), { recursive: true });
    writeFileSync(join(outputDir, id, 'solution.txt'),
      solution ? solution.map((m) => MOVE_NAMES[m]).join(' ') + '\n' : '\n');
  }
}

main();
