// Rubik's Cube solver for make.fun: "Build the best Rubik's Cube solver, 6 December 2026".
//
// Herbert Kociemba's two-phase algorithm, implemented from scratch in this one
// file: no dependencies, no copied solver code, nothing read from outside the
// repository. A scrambled cube is answered with a move string in the
// half-turn metric, as short as the search can make it.
//
// How it works:
//   Phase 1 drives the cube into the subgroup <U, D, R2, F2, L2, B2> (corner
//   orientation, edge orientation and the four middle-layer edges all solved),
//   guided by the pruning tables sliceTwist and sliceFlip.
//   Phase 2 solves inside that subgroup (corner permutation, edge permutation
//   and middle-layer permutation), guided by sliceURFtoDLFParity and
//   sliceURtoDFParity. Coordinates are Kociemba's: twist (3^7), flip (2^11),
//   FRtoBR (C(12,4)*4!), URFtoDLF and URtoDF (C(8,6)*6! and C(12,6)*6!),
//   URtoUL and UBtoDF (C(12,3)*3!), merged into URtoDF for phase 2.
//   Move tables and pruning tables are built once at startup by breadth-first
//   search from the solved state.
//
// Unlike the house baseline, which stops at the first solution of at most 22
// moves, this solver keeps searching for shorter solutions until its node
// budget is spent: a first pass secures a solution for every cube, then the
// nodes the first pass did not use go to the longest solutions, with the move
// order rotated so different phase-1 solutions come up first.
//
// Determinism: the search is bounded by counted nodes only. It never reads the
// wall clock, the environment, the network, or anything outside /input and
// /bot, so two runs on the same set write byte-identical outputs.
//
// Usage (as the grader runs it): node /bot/main.ts
//   reads  /input/<id>/cube.txt   (or $MAKEFUN_INPUT_DIR)
//   writes /output/<id>/solution.txt (or $MAKEFUN_OUTPUT_DIR)

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// ------------------------------------------------------------------ the cube

const FACES = 'URFDLB';
const FACE_OF = { U: 0, R: 1, F: 2, D: 3, L: 4, B: 5 };

// Corner slots: URF UFL ULB UBR DFR DLF DBL DRB. Edge slots: UR UF UL UB DR DF DL DB FR FL BL BR.
const CORNER_OF = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_OF = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// The six quarter turns, as cubie permutations plus orientation deltas.
// cp[i] = which corner moves into slot i; co[i] = twist added there (and the
// same for edges). Standard Kociemba definitions.
const QUARTER = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

// Facelet positions (0-based) of each corner and edge slot, in Kociemba's
// facelet order U R F D L B, nine facelets a face, read row by row.
const fl = (face, n) => 9 * FACE_OF[face] + n - 1;
const CORNER_FACELET = [
  [fl('U', 9), fl('R', 1), fl('F', 3)], [fl('U', 7), fl('F', 1), fl('L', 3)],
  [fl('U', 1), fl('L', 1), fl('B', 3)], [fl('U', 3), fl('B', 1), fl('R', 3)],
  [fl('D', 3), fl('F', 9), fl('R', 7)], [fl('D', 1), fl('L', 9), fl('F', 7)],
  [fl('D', 7), fl('B', 9), fl('L', 7)], [fl('D', 9), fl('R', 9), fl('B', 7)],
];
const EDGE_FACELET = [
  [fl('U', 6), fl('R', 2)], [fl('U', 8), fl('F', 2)], [fl('U', 4), fl('L', 2)], [fl('U', 2), fl('B', 2)],
  [fl('D', 6), fl('R', 8)], [fl('D', 2), fl('F', 8)], [fl('D', 4), fl('L', 8)], [fl('D', 8), fl('B', 8)],
  [fl('F', 6), fl('R', 4)], [fl('F', 4), fl('L', 6)], [fl('B', 6), fl('L', 4)], [fl('B', 4), fl('R', 6)],
];

/** A cube state: four plain arrays. */
function solvedState() {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

/** Apply one quarter turn of face f (0..5) to state s, in place. */
function turnQuarter(s, f) {
  const q = QUARTER[f];
  const cp = new Array(8);
  const co = new Array(8);
  for (let i = 0; i < 8; i++) {
    cp[i] = s.cp[q.cp[i]];
    co[i] = (s.co[q.cp[i]] + q.co[i]) % 3;
  }
  const ep = new Array(12);
  const eo = new Array(12);
  for (let i = 0; i < 12; i++) {
    ep[i] = s.ep[q.ep[i]];
    eo[i] = (s.eo[q.ep[i]] + q.eo[i]) % 2;
  }
  s.cp = cp;
  s.co = co;
  s.ep = ep;
  s.eo = eo;
  return s;
}

/** Apply move m (face * 3 + power: 0 quarter, 1 half, 2 counter-quarter). */
function applyMove(s, m) {
  const f = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) turnQuarter(s, f);
  return s;
}

function isSolved(s) {
  for (let i = 0; i < 8; i++) if (s.cp[i] !== i || s.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (s.ep[i] !== i || s.eo[i] !== 0) return false;
  return true;
}

/** The 54-letter facelet string of state s. */
function toFacelets(s) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + s.co[i]) % 3]] = CORNER_OF[s.cp[i]][n];
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + s.eo[i]) % 2]] = EDGE_OF[s.ep[i]][n];
  }
  return out.join('');
}

/** The cube a 54-letter facelet string names, or null when it names none. */
function fromFacelets(text) {
  if (typeof text !== 'string' || !/^[URFDLB]{54}$/.test(text)) return null;
  for (let i = 0; i < 6; i++) if (text[9 * i + 4] !== FACES[i]) return null;
  const s = solvedState();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && text[CORNER_FACELET[i][ori]] !== 'U' && text[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const a = text[CORNER_FACELET[i][ori]];
    const b = text[CORNER_FACELET[i][(ori + 1) % 3]];
    const c = text[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_OF.findIndex((cc) => cc[0] === a && cc[1] === b && cc[2] === c);
    if (j < 0) return null;
    s.cp[i] = j;
    s.co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = text[EDGE_FACELET[i][0]];
    const b = text[EDGE_FACELET[i][1]];
    let j = EDGE_OF.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_OF.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0) return null;
    s.ep[i] = j;
    s.eo[i] = o;
  }
  if (toFacelets(s) !== text) return null;
  return s;
}

const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ------------------------------------------------------------------ coordinates

const fact = (n) => {
  let r = 1;
  for (let i = 2; i <= n; i++) r *= i;
  return r;
};
const choose = (n, k) => {
  if (n < k || k < 0) return 0;
  if (k > n / 2) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i > n - k; i--, j++) s = (s * i) / j;
  return s;
};
const rotLeft = (a, l, r) => {
  const t = a[l];
  for (let i = l; i < r; i++) a[i] = a[i + 1];
  a[r] = t;
};
const rotRight = (a, l, r) => {
  const t = a[r];
  for (let i = r; i > l; i--) a[i] = a[i - 1];
  a[l] = t;
};

/**
 * A permutation coordinate: the positions of the cubies `lo..hi` inside a
 * permutation of length `size` (8 corners or 12 edges), encoded as
 * combination * k! + Lehmer code. `fromEnd` counts the combination from the
 * far end (used for the FR..BR edges). get/set work on the raw perm array.
 */
function permCoord(size, lo, hi, fromEnd = false) {
  const n = hi - lo + 1;
  const maxB = fact(n);
  return {
    size: n === size ? maxB : choose(size, n) * maxB,
    get(perm) {
      const our = new Array(n).fill(-1);
      let a = 0;
      let x = 0;
      if (fromEnd) {
        for (let j = size - 1; j >= 0; j--) {
          if (lo <= perm[j] && perm[j] <= hi) {
            a += choose(size - 1 - j, x + 1);
            our[n - 1 - x] = perm[j];
            x++;
          }
        }
      } else {
        for (let j = 0; j < size; j++) {
          if (lo <= perm[j] && perm[j] <= hi) {
            a += choose(j, x + 1);
            our[x] = perm[j];
            x++;
          }
        }
      }
      let b = 0;
      for (let j = n - 1; j >= 0; j--) {
        let k = 0;
        while (our[j] !== lo + j) {
          rotLeft(our, 0, j);
          k++;
        }
        b = (j + 1) * b + k;
      }
      return a * maxB + b;
    },
    set(perm, index) {
      const our = new Array(n);
      for (let i = 0; i < n; i++) our[i] = lo + i;
      let b = index % maxB;
      let a = (index / maxB) | 0;
      for (let j = 1; j < n; j++) {
        const k = b % (j + 1);
        b = (b / (j + 1)) | 0;
        for (let t = 0; t < k; t++) rotRight(our, 0, j);
      }
      for (let i = 0; i < size; i++) perm[i] = -1;
      let x = n - 1;
      if (fromEnd) {
        for (let j = 0; j < size; j++) {
          const c = choose(size - 1 - j, x + 1);
          if (a >= c) {
            perm[j] = our[n - 1 - x];
            a -= c;
            x--;
          }
        }
      } else {
        for (let j = size - 1; j >= 0; j--) {
          const c = choose(j, x + 1);
          if (a >= c) {
            perm[j] = our[x];
            a -= c;
            x--;
          }
        }
      }
      return perm;
    },
  };
}

const twistOf = (co) => {
  let v = 0;
  for (let i = 0; i < 7; i++) v = 3 * v + co[i];
  return v;
};
const twistSet = (co, v) => {
  let parity = 0;
  for (let i = 6; i >= 0; i--) {
    co[i] = v % 3;
    v = (v / 3) | 0;
    parity += co[i];
  }
  co[7] = (3 - (parity % 3)) % 3;
  return co;
};
const flipOf = (eo) => {
  let v = 0;
  for (let i = 0; i < 11; i++) v = 2 * v + eo[i];
  return v;
};
const flipSet = (eo, v) => {
  let parity = 0;
  for (let i = 10; i >= 0; i--) {
    eo[i] = v % 2;
    v = (v / 2) | 0;
    parity += eo[i];
  }
  eo[11] = (2 - (parity % 2)) % 2;
  return eo;
};

const COORDS = {
  twist: { size: 2187, get: (s) => twistOf(s.co), set: (s, v) => twistSet(s.co, v), corner: true },
  flip: { size: 2048, get: (s) => flipOf(s.eo), set: (s, v) => flipSet(s.eo, v), corner: false },
  FRtoBR: { size: 11880, coord: permCoord(12, 8, 11, true), corner: false },
  URFtoDLF: { size: 20160, coord: permCoord(8, 0, 5), corner: true },
  URtoDF: { size: 20160, coord: permCoord(12, 0, 5), corner: false },
  URtoUL: { size: 1320, coord: permCoord(12, 0, 2), corner: false },
  UBtoDF: { size: 1320, coord: permCoord(12, 3, 5), corner: false },
};
for (const c of Object.values(COORDS)) {
  if (c.coord) {
    c.get = (s) => c.coord.get(c.corner ? s.cp : s.ep);
    c.set = (s, v) => {
      c.coord.set(c.corner ? s.cp : s.ep, v);
      return s;
    };
  }
}

const cornerParity = (cp) => {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (cp[j] > cp[i]) s++;
  return s % 2;
};

// ------------------------------------------------------------------ tables

const N_TWIST = 2187;
const N_FLIP = 2048;
const N_SLICE = 495;
const N_SLICE_PERM = 24;
const N_FRTOBR = 11880;
const N_URFTODLF = 20160;
const N_URTODF = 20160;

const PARITY_MOVE = [
  [1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1],
  [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
];

/** Phase 2's moves: U U2 U' R2 F2 D D2 D' L2 B2. */
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

// Allowed next moves after a move of face `last` (6 = none yet), for both
// phases. A face never follows itself, and of an opposite pair only the
// order U-then-D, R-then-L, F-then-B is kept, since the pair commutes.
// `rot` rotates the enumeration order of the faces (pass 2 variety).
function nextMoves(moves, last, rot) {
  const out = [];
  for (let k = 0; k < 6; k++) {
    const face = (k + rot) % 6;
    if (last !== 6 && (face === last || (last >= 3 && face === last - 3))) continue;
    for (const m of moves) if ((m / 3 | 0) === face) out.push(m);
  }
  return out;
}
const ALL_MOVES = Array.from({ length: 18 }, (_, m) => m);
const NEXT1 = [];
const NEXT2 = [];
for (let rot = 0; rot < 6; rot++) {
  NEXT1.push(Array.from({ length: 7 }, (_, last) => nextMoves(ALL_MOVES, last, rot)));
  NEXT2.push(Array.from({ length: 7 }, (_, last) => nextMoves(MOVES2, last, rot)));
}

const T = {};

function buildMoveTable(name) {
  const c = COORDS[name];
  const table = new Int32Array(c.size * 18);
  const s = solvedState();
  for (let i = 0; i < c.size; i++) {
    c.set(s, i);
    for (let f = 0; f < 6; f++) {
      for (let p = 0; p < 3; p++) {
        turnQuarter(s, f);
        table[i * 18 + f * 3 + p] = c.get(s);
      }
      turnQuarter(s, f);
    }
  }
  return table;
}

/** Breadth-first distances from 0, over `moves`, via `next(i, m)`. */
function buildPrune(size, moves, next) {
  const table = new Int8Array(size).fill(-1);
  const queue = new Int32Array(size);
  table[0] = 0;
  queue[0] = 0;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const i = queue[head++];
    const d = table[i] + 1;
    for (const m of moves) {
      const j = next(i, m);
      if (table[j] === -1) {
        table[j] = d;
        queue[tail++] = j;
      }
    }
  }
  return table;
}

function initTables() {
  if (T.ready) return;
  T.twist = buildMoveTable('twist');
  T.flip = buildMoveTable('flip');
  T.FRtoBR = buildMoveTable('FRtoBR');
  T.URFtoDLF = buildMoveTable('URFtoDLF');
  T.URtoDF = buildMoveTable('URtoDF');
  T.URtoUL = buildMoveTable('URtoUL');
  T.UBtoDF = buildMoveTable('UBtoDF');
  // Merge the two half edge coordinates into URtoDF (or -1 when they clash).
  T.merge = new Int32Array(336 * 336);
  const a = solvedState();
  const b = solvedState();
  for (let x = 0; x < 336; x++) {
    for (let y = 0; y < 336; y++) {
      COORDS.URtoUL.set(a, x);
      COORDS.UBtoDF.set(b, y);
      let bad = false;
      for (let i = 0; i < 8; i++) {
        if (a.ep[i] !== -1) {
          if (b.ep[i] !== -1) {
            bad = true;
            break;
          }
          b.ep[i] = a.ep[i];
        }
      }
      T.merge[x * 336 + y] = bad ? -1 : COORDS.URtoDF.get(b);
    }
  }
  const sliceOf = (frtobr) => (frtobr / N_SLICE_PERM) | 0;
  T.sliceTwist = buildPrune(N_SLICE * N_TWIST, ALL_MOVES, (i, m) => {
    const slice = i % N_SLICE;
    const twist = (i / N_SLICE) | 0;
    return T.twist[twist * 18 + m] * N_SLICE + sliceOf(T.FRtoBR[(slice * N_SLICE_PERM) * 18 + m]);
  });
  T.sliceFlip = buildPrune(N_SLICE * N_FLIP, ALL_MOVES, (i, m) => {
    const slice = i % N_SLICE;
    const flip = (i / N_SLICE) | 0;
    return T.flip[flip * 18 + m] * N_SLICE + sliceOf(T.FRtoBR[(slice * N_SLICE_PERM) * 18 + m]);
  });
  T.sliceURFtoDLFParity = buildPrune(N_SLICE_PERM * N_URFTODLF * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE_PERM;
    const c = (i / 2 / N_SLICE_PERM) | 0;
    return (T.URFtoDLF[c * 18 + m] * N_SLICE_PERM + T.FRtoBR[slice * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  T.sliceURtoDFParity = buildPrune(N_SLICE_PERM * N_URTODF * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE_PERM;
    const c = (i / 2 / N_SLICE_PERM) | 0;
    return (T.URtoDF[c * 18 + m] * N_SLICE_PERM + T.FRtoBR[slice * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  T.ready = true;
}

// ------------------------------------------------------------------ search

const MAX_LEN = 22;

function solveCube(cube, { nodes = 2000000, rot = 0, incumbent = null, first = false, floor = 0 } = {}) {
  initTables();
  const flip0 = COORDS.flip.get(cube);
  const twist0 = COORDS.twist.get(cube);
  const frtobr0 = COORDS.FRtoBR.get(cube);
  const slice0 = (frtobr0 / N_SLICE_PERM) | 0;
  const parity0 = cornerParity(cube.cp);
  const urftodlf0 = COORDS.URFtoDLF.get(cube);
  const urtoul0 = COORDS.URtoUL.get(cube);
  const ubtodf0 = COORDS.UBtoDF.get(cube);

  const path = new Int8Array(64);
  let best = incumbent;
  let bestLen = incumbent ? incumbent.length : MAX_LEN + 1;
  let spent = 0;
  let stop = false;
  const next1 = NEXT1[rot];
  const next2 = NEXT2[rot];

  const dist1 = (flip, twist, slice) =>
    Math.max(T.sliceFlip[N_SLICE * flip + slice], T.sliceTwist[N_SLICE * twist + slice]);
  const dist2 = (urtodf, urftodlf, frtobr, parity) =>
    Math.max(
      T.sliceURtoDFParity[(N_SLICE_PERM * urtodf + frtobr) * 2 + parity],
      T.sliceURFtoDLFParity[(N_SLICE_PERM * urftodlf + frtobr) * 2 + parity],
    );

  function phase2(depth, togo, urtodf, urftodlf, frtobr, parity, last) {
    if (++spent > nodes) {
      stop = true;
      return false;
    }
    if (togo === 0) return dist2(urtodf, urftodlf, frtobr, parity) === 0;
    if (dist2(urtodf, urftodlf, frtobr, parity) > togo) return false;
    for (const m of next2[last]) {
      path[depth] = m;
      if (phase2(depth + 1, togo - 1, T.URtoDF[urtodf * 18 + m], T.URFtoDLF[urftodlf * 18 + m], T.FRtoBR[frtobr * 18 + m], PARITY_MOVE[parity][m], (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1) {
    let urftodlf = urftodlf0;
    let frtobr = frtobr0;
    let parity = parity0;
    let urtoul = urtoul0;
    let ubtodf = ubtodf0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      urftodlf = T.URFtoDLF[urftodlf * 18 + m];
      frtobr = T.FRtoBR[frtobr * 18 + m];
      parity = PARITY_MOVE[parity][m];
      urtoul = T.URtoUL[urtoul * 18 + m];
      ubtodf = T.UBtoDF[ubtodf * 18 + m];
    }
    const urtodf = T.merge[urtoul * 336 + ubtodf];
    if (urtodf < 0) return;
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(urtodf, urftodlf, frtobr, parity);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, urtodf, urftodlf, frtobr, parity, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        if (first || bestLen <= floor) stop = true;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(depth, togo, flip, twist, slice, last) {
    if (++spent > nodes) {
      stop = true;
      return;
    }
    if (togo === 0) {
      if (dist1(flip, twist, slice) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    if (dist1(flip, twist, slice) > togo) return;
    for (const m of next1[last]) {
      path[depth] = m;
      phase1(depth + 1, togo - 1, T.flip[flip * 18 + m], T.twist[twist * 18 + m], (T.FRtoBR[slice * N_SLICE_PERM * 18 + m] / N_SLICE_PERM) | 0, (m / 3) | 0);
      if (stop) return;
    }
  }

  for (let d1 = 0; d1 < bestLen && !stop; d1++) phase1(0, d1, flip0, twist0, slice0, 6);
  return { moves: best, nodes: Math.min(spent, nodes) };
}

// ------------------------------------------------------------------ driver

const PASS1_NODES = 10000000;
const PASS2_NODES = 15000000;
const FLOOR2 = 16;

function solveSet(inputDir, outputDir) {
  const ids = readdirSync(inputDir).sort();
  const cubes = ids.map((id) => {
    const cube = fromFacelets(readFileSync(join(inputDir, id, 'cube.txt'), 'utf8').trim());
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    return { id, cube };
  });
  const results = new Map();
  let spent = 0;
  // Pass 1: secure a solution for every cube (first solution, like the
  // baseline, so no cube is left unanswered).
  for (const { id, cube } of cubes) {
    const r = solveCube(cube, { nodes: PASS1_NODES, rot: 0, first: true });
    spent += r.nodes;
    results.set(id, r.moves);
  }
  // Pass 2: spend a fixed share of nodes on each longest solution, with the
  // move order rotated so different phase-1 solutions come up first. A fixed
  // share per cube (not the whole remainder) so one cube cannot starve the
  // rest; the whole run stays node-budgeted and deterministic.
  const order = [...cubes].sort((a, b) => {
    const la = results.get(a.id) ? results.get(a.id).length : 99;
    const lb = results.get(b.id) ? results.get(b.id).length : 99;
    return lb - la || (a.id < b.id ? -1 : 1);
  });
  let rot = 1;
  for (const { id, cube } of order) {
    const cur = results.get(id);
    if (cur && cur.length <= FLOOR2) continue;
    const r = solveCube(cube, { nodes: PASS2_NODES, rot: rot % 6, incumbent: cur, floor: FLOOR2 });
    spent += r.nodes;
    if (r.moves) results.set(id, r.moves);
    rot++;
  }
  for (const { id } of cubes) {
    const moves = results.get(id) ?? [];
    mkdirSync(join(outputDir, id), { recursive: true });
    writeFileSync(join(outputDir, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
  }
  return { spent };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  solveSet(I, O);
}

export { fromFacelets, toFacelets, applyMove, isSolved, solveCube, solveSet, initTables, moveName };
