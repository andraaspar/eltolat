// Core rules of the rail puzzle. No DOM here, so it also runs in Node
// (tools/check-levels.ts).
//
// A tile can hold up to 6 track pieces. Each piece joins two of the tile's
// edges, like track bits in OpenTTD: two straights and four short diagonals
// that cut a corner. The ground has heights on its corners and follows
// OpenTTD's rules for slopes, foundations and terraforming (see terrain.ts).
//
// Trains come in from beyond the map at an entry gate on its edge and must
// leave by the exit gate of the same colour. A gate is a block of land just
// outside the map whose height never changes: track meets it only where it
// crosses the edge of the map at that height.
//
// Tunnels follow OpenTTD's rules (tunnelbridge_cmd.cpp): an entrance sits on
// an inclined slope, and the tunnel runs straight and level into the hill, at
// the height of the entrance's foot, to the first tile at that height, which
// must slope the opposite way. Tunnels at the same height may not cross.
// Unlike OpenTTD, a tunnel may not run under water.

import {
  F_INVALID,
  F_NONE,
  fixHeights,
  maskToBits,
  MAX_HEIGHT,
  railFoundation,
  SLOPE_NE,
  SLOPE_NW,
  SLOPE_SE,
  SLOPE_SW,
  terraformCorner,
  tileSlope,
  trackSurvives,
  type Heights,
} from './terrain.ts';

export type Dir = 0 | 1 | 2 | 3;
export const N: Dir = 0, E: Dir = 1, S: Dir = 2, W: Dir = 3;
export const DX = [0, 1, 0, -1] as const;
export const DY = [-1, 0, 1, 0] as const;
/** Midpoint of each edge, relative to the tile centre, in half-tiles. */
export const MID: readonly (readonly [number, number])[] = [[0, -1], [1, 0], [0, 1], [-1, 0]];
/** Piece index -> the two edges it joins. */
export const PIECES: readonly (readonly [Dir, Dir])[] = [[N, S], [E, W], [N, E], [E, S], [S, W], [W, N]];

export const PIECE_COST = 100;
/** Clearing a wooded tile, once per tile. */
export const TREE_COST = 50;
/** A tile whose track needs a foundation, once per tile. */
export const FOUNDATION_COST = 50;
/** Moving one corner of land one step up or down. */
export const TERRAFORM_COST = 50;
/** Each tile of a tunnel, both entrances included. */
export const TUNNEL_COST = 150;

/** Line colours: the middle of OpenTTD's red, blue, yellow, purple and green company colours. */
export const COLORS: Record<string, string> = {
  A: '#e00000',
  B: '#3890e8',
  C: '#e8b810',
  D: '#7858e0',
  E: '#5c9c34',
};

export type Vec = readonly [number, number];
export type Point = [number, number];
/** A point in tiles, with its height in height steps. */
export type Point3 = [number, number, number];
export type Terrain = '.' | 'T' | '~' | 'H';

/** Where a line crosses the edge of the map: the boundary edge `dir` of tile (x, y). */
export interface Gate {
  color: string;
  x: number;
  y: number;
  dir: Dir;
  /** Trains leave the map here; otherwise they come in. */
  out: boolean;
  /** Height of the gate, in height steps. Fixed: terraforming never moves it. */
  z: number;
}

export interface LevelDef {
  name: string;
  hint?: string;
  /**
   * The map with a one-character border. Inside: the tiles. On the border:
   * gates, a lowercase letter where trains of that colour come in and the
   * same letter in uppercase where they leave.
   */
  map: string[];
  /** Corner heights, one digit each: one more row and column than the map has tiles. All 1 if left out. */
  heights?: string[];
  /**
   * Gate heights by the gate's letter as on the map (`a`, `A`, ...). A gate
   * left out sits at the height where the land meets it as the level starts.
   */
  gateHeights?: Record<string, number>;
  budget?: number;
}

export interface Level {
  name: string;
  hint: string;
  w: number;
  h: number;
  terrain: Terrain[];
  /** The ground as the level starts. */
  heights: Heights;
  gates: Gate[];
  /** Boundary edge key (see edgeKey) -> gate index. */
  gateAt: Map<number, number>;
  colors: string[];
  /** Colour -> indices of its entry and exit gates. */
  pairs: Record<string, { entry: number; exit: number }>;
  budget?: number;
}

/** One bitmask per tile: bit p set means piece p is laid there; TUNNEL marks a tunnel entrance. */
export type Tracks = Uint8Array;

/** Mask bit of a tunnel entrance. Its mask also holds the straight piece the tunnel runs along. */
export const TUNNEL = 64;
export const isTunnel = (mask: number) => (mask & TUNNEL) !== 0;
/** The straight piece along direction d. */
export const straightPiece = (d: Dir) => (d === N || d === S ? 0 : 1);
export const tunnelMask = (d: Dir) => TUNNEL | (1 << straightPiece(d));

/** What the player changes: the track and the ground. */
export interface State {
  tracks: Tracks;
  heights: Heights;
}

export const opp = (d: Dir): Dir => ((d + 2) & 3) as Dir;
export const otherEnd = (p: number, e: Dir): Dir => (PIECES[p][0] === e ? PIECES[p][1] : PIECES[p][0]);
export const hasPiece = (mask: number, p: number) => (mask & (1 << p)) !== 0;
export const edgeKey = (lvl: { w: number }, x: number, y: number, d: Dir) => (y * lvl.w + x) * 4 + d;

export function pieceIndex(a: Dir, b: Dir): number {
  return PIECES.findIndex(([p, q]) => (p === a && q === b) || (p === b && q === a));
}

/** Direction of travel along a piece entered from `entry` and left by `exit`. */
export function pieceVec(entry: Dir, exit: Dir): Vec {
  return [MID[exit][0] - MID[entry][0], MID[exit][1] - MID[entry][1]];
}

/** Trains may turn at most 45 degrees between consecutive pieces. */
export const turnOk = (v1: Vec, v2: Vec) => v1[0] * v2[0] + v1[1] * v2[1] > 0;

/** Heading of a train crossing edge d outwards, as a piece vector. */
const outward = (d: Dir): Vec => [DX[d] * 2, DY[d] * 2];

export const inBounds = (lvl: Level, x: number, y: number) => x >= 0 && y >= 0 && x < lvl.w && y < lvl.h;
export const buildable = (lvl: Level, i: number) => lvl.terrain[i] === '.' || lvl.terrain[i] === 'T';

// ---------------------------------------------------------------------------
// Levels

/**
 * Level map legend, inside the border:
 *   .  grass        T  trees (costs extra to clear)
 *   ~  water        H  house (cannot build)
 * On the border, a-e mark where trains of a colour come in, A-E where they leave.
 */
export function parseLevel(def: LevelDef): Level {
  const rows = def.map;
  const h = rows.length - 2;
  const w = rows[0].length - 2;
  if (w < 1 || h < 1) throw new Error(`Level ${def.name}: too small`);
  const terrain: Terrain[] = [];
  const gates: Gate[] = [];
  const gateAt = new Map<number, number>();
  for (let r = 0; r < h + 2; r++) {
    if (rows[r].length !== w + 2) throw new Error(`Level ${def.name}: row ${r} has the wrong width`);
    for (let c = 0; c < w + 2; c++) {
      const ch = rows[r][c];
      const border = r === 0 || c === 0 || r === h + 1 || c === w + 1;
      if (!border) {
        if (!'.T~H'.includes(ch)) throw new Error(`Level ${def.name}: unknown tile '${ch}'`);
        terrain.push(ch as Terrain);
        continue;
      }
      if (!/[a-e]/i.test(ch)) continue;
      const corner = (r === 0 || r === h + 1) && (c === 0 || c === w + 1);
      if (corner) throw new Error(`Level ${def.name}: gate in a corner of the border`);
      const dir: Dir = r === 0 ? N : r === h + 1 ? S : c === 0 ? W : E;
      const x = Math.min(w - 1, Math.max(0, c - 1)), y = Math.min(h - 1, Math.max(0, r - 1));
      gateAt.set(edgeKey({ w }, x, y, dir), gates.length);
      gates.push({ color: ch.toUpperCase(), x, y, dir, out: ch === ch.toUpperCase(), z: 0 });
    }
  }
  const heights = new Uint8Array((w + 1) * (h + 1)).fill(1);
  if (def.heights) {
    if (def.heights.length !== h + 1 || def.heights.some((r) => r.length !== w + 1)) {
      throw new Error(`Level ${def.name}: heights must be ${w + 1} x ${h + 1}`);
    }
    for (let y = 0; y <= h; y++) for (let x = 0; x <= w; x++) heights[y * (w + 1) + x] = Number(def.heights[y][x]);
  }
  for (const g of gates) {
    const letter = g.out ? g.color : g.color.toLowerCase();
    g.z = def.gateHeights?.[letter] ?? edgeZ({ w }, heights, g.x, g.y, g.dir);
  }
  for (const k in def.gateHeights ?? {}) {
    if (!gates.some((g) => (g.out ? g.color : g.color.toLowerCase()) === k)) throw new Error(`Level ${def.name}: no gate ${k} for its height`);
  }
  const colors = [...new Set(gates.map((g) => g.color))].sort();
  const pairs: Level['pairs'] = {};
  for (const c of colors) {
    const entry = gates.findIndex((g) => g.color === c && !g.out);
    const exit = gates.findIndex((g) => g.color === c && g.out);
    if (entry < 0 || exit < 0 || gates.filter((g) => g.color === c).length !== 2) {
      throw new Error(`Level ${def.name}: colour ${c} needs one entry and one exit`);
    }
    pairs[c] = { entry, exit };
  }
  return { name: def.name, hint: def.hint ?? '', w, h, terrain, heights, gates, gateAt, colors, pairs, budget: def.budget };
}

/** Things that make a level unfair or broken before any track is laid. */
export function levelProblems(lvl: Level): string[] {
  const out: string[] = [];
  const W1 = lvl.w + 1;
  for (let y = 0; y <= lvl.h; y++) {
    for (let x = 0; x <= lvl.w; x++) {
      const v = lvl.heights[y * W1 + x];
      if (v > MAX_HEIGHT) out.push(`corner ${x},${y} is too high`);
      if (x < lvl.w && Math.abs(v - lvl.heights[y * W1 + x + 1]) > 1) out.push(`corners ${x},${y} and ${x + 1},${y} differ by more than 1`);
      if (y < lvl.h && Math.abs(v - lvl.heights[(y + 1) * W1 + x]) > 1) out.push(`corners ${x},${y} and ${x},${y + 1} differ by more than 1`);
    }
  }
  for (let y = 0; y < lvl.h; y++) {
    for (let x = 0; x < lvl.w; x++) {
      const t = lvl.terrain[y * lvl.w + x];
      if ((t === '~' || t === 'H') && tileSlope(lvl.heights, lvl.w, x, y).s) out.push(`${t === '~' ? 'water' : 'house'} at ${x},${y} is not flat`);
    }
  }
  for (const g of lvl.gates) {
    if (!buildable(lvl, g.y * lvl.w + g.x)) out.push(`gate ${g.color} at ${g.x},${g.y} opens onto a tile that can't be built on`);
    if (!Number.isInteger(g.z) || g.z < 0 || g.z > MAX_HEIGHT) out.push(`gate ${g.color} at ${g.x},${g.y} has a bad height ${g.z}`);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Building and terraforming

/** Height of the track where it crosses edge d of tile (x, y): the higher corner of that edge, as in OpenTTD. */
export function edgeZ(lvl: { w: number }, H: Heights, x: number, y: number, d: Dir): number {
  const W1 = lvl.w + 1;
  const n = H[y * W1 + x], e = H[y * W1 + x + 1], s = H[(y + 1) * W1 + x + 1], w = H[(y + 1) * W1 + x];
  return d === N ? Math.max(n, e) : d === E ? Math.max(e, s) : d === S ? Math.max(s, w) : Math.max(w, n);
}

// ---------------------------------------------------------------------------
// Tunnels

/** OpenTTD's GetInclinedSlopeDirection: the way an inclined slope goes up, or -1. */
export function inclinedDir(s: number): Dir | -1 {
  return s === SLOPE_NE ? N : s === SLOPE_SE ? E : s === SLOPE_SW ? S : s === SLOPE_NW ? W : -1;
}

export interface Tunnel {
  /** The entrances: a, and b in direction dir from it. */
  a: number;
  b: number;
  dir: Dir;
  /** Height of the track in the tunnel: the foot of both entrances. */
  z: number;
  /** Every tile it runs under or through, a and b included. */
  tiles: number[];
}

/**
 * OpenTTD's CmdBuildTunnel, as far as the land goes: the tunnel that an
 * entrance on tile i would make, or why there can't be one.
 */
export function tunnelFrom(lvl: Level, H: Heights, i: number): Tunnel | string {
  let x = i % lvl.w, y = Math.floor(i / lvl.w);
  const start = tileSlope(H, lvl.w, x, y);
  const dir = inclinedDir(start.s);
  if (dir === -1) return 'A tunnel needs a slope that runs straight up into the hill.';
  const tiles = [i];
  for (;;) {
    x += DX[dir];
    y += DY[dir];
    if (!inBounds(lvl, x, y)) return 'The tunnel would come out beyond the edge of the map.';
    const j = y * lvl.w + x;
    tiles.push(j);
    const t = tileSlope(H, lvl.w, x, y);
    if (t.z !== start.z) continue;
    if (inclinedDir(t.s) !== opp(dir)) return 'Unable to dig out the land for the other end of the tunnel.';
    return { a: i, b: j, dir, z: start.z, tiles };
  }
}

/** The tunnels laid, each once. */
export function tunnelsOf(lvl: Level, s: State): Tunnel[] {
  const out: Tunnel[] = [];
  for (let i = 0; i < s.tracks.length; i++) {
    if (!isTunnel(s.tracks[i])) continue;
    const t = tunnelFrom(lvl, s.heights, i);
    if (typeof t !== 'string' && t.a < t.b) out.push(t);
    else if (typeof t !== 'string' && !isTunnel(s.tracks[t.b])) out.push(t);
  }
  return out;
}

/** The other entrance of the tunnel whose entrance is on tile i, by entrance. */
export function tunnelPartners(lvl: Level, s: State): Map<number, Tunnel> {
  const m = new Map<number, Tunnel>();
  for (const t of tunnelsOf(lvl, s)) m.set(t.a, t).set(t.b, t);
  return m;
}

/** Whether the tunnel would run right under water (not allowed here, unlike OpenTTD). */
const underWater = (lvl: Level, t: Tunnel) => t.tiles.some((i) => lvl.terrain[i] === '~');

/** Tunnels at the same height may not cross or overlap, as in OpenTTD. */
const tunnelsClash = (t: Tunnel, u: Tunnel) => t.z === u.z && t.tiles.some((i) => u.tiles.includes(i));

/** Why a tunnel can't be dug from tile i, or null if it can. */
export function tunnelProblem(lvl: Level, s: State, i: number): string | null {
  const t = tunnelFrom(lvl, s.heights, i);
  if (typeof t === 'string') return t;
  for (const end of [t.a, t.b]) {
    if (lvl.terrain[end] === 'H') return 'A house is in the way.';
    if (lvl.terrain[end] === '~') return 'Can’t build on water.';
    if (s.tracks[end]) return end === i ? 'Clear the tile first.' : 'Clear the tile at the other end first.';
  }
  if (underWater(lvl, t)) return 'A tunnel can’t run under water.';
  if (tunnelsOf(lvl, s).some((u) => tunnelsClash(t, u))) return 'Another tunnel is in the way.';
  return null;
}

/** Tunnels whose masks, ends and heights are all right. */
function tunnelsOk(lvl: Level, s: State, tunnels: Tunnel[]): boolean {
  let ends = 0;
  for (let i = 0; i < s.tracks.length; i++) if (isTunnel(s.tracks[i])) ends++;
  if (ends !== tunnels.length * 2) return false;
  return tunnels.every(
    (t, k) =>
      s.tracks[t.a] === tunnelMask(t.dir) &&
      s.tracks[t.b] === tunnelMask(t.dir) &&
      buildable(lvl, t.a) &&
      buildable(lvl, t.b) &&
      !underWater(lvl, t) &&
      tunnels.every((u, n) => n === k || !tunnelsClash(t, u)),
  );
}

/** The foundation tile i needs for its track, or F_INVALID when the track can't sit on this slope. */
export function tileFoundation(lvl: Level, H: Heights, i: number, mask: number): number {
  return railFoundation(tileSlope(H, lvl.w, i % lvl.w, Math.floor(i / lvl.w)).s, maskToBits(mask));
}

/** Why piece p can't be added to tile i, or null if it can. */
export function buildProblem(lvl: Level, s: State, i: number, p: number): string | null {
  if (isTunnel(s.tracks[i])) return 'A tunnel entrance is in the way.';
  const t = lvl.terrain[i];
  if (t === '~') return 'Can’t build on water.';
  if (t === 'H') return 'A house is in the way.';
  if (tileFoundation(lvl, s.heights, i, s.tracks[i] | (1 << p)) === F_INVALID) return 'Can’t build this piece on that slope.';
  return null;
}

/** Raise (dir 1) or lower (dir -1) the corner (cx, cy): the new state, or why it can't be done. */
export function terraform(lvl: Level, s: State, cx: number, cy: number, dir: 1 | -1): State | string {
  const r = terraformCorner(s.heights, lvl.w, lvl.h, cx, cy, dir);
  if (typeof r === 'string') return r;
  const tunnels = tunnelsOf(lvl, s);
  for (const i of r.tiles) {
    const t = lvl.terrain[i];
    if (t === 'H') return 'A house is in the way.';
    if (t === '~') return 'Water is in the way.';
    if (isTunnel(s.tracks[i])) return 'Take up the tunnel first.';
    // As OpenTTD: the land over a tunnel can't come down to the tunnel's height.
    const z = tileSlope(r.heights, lvl.w, i % lvl.w, Math.floor(i / lvl.w)).z;
    if (dir < 0 && tunnels.some((u) => u.z >= z && u.tiles.includes(i))) return 'Excavation would damage the tunnel.';
    const bits = maskToBits(s.tracks[i]);
    if (!bits) continue;
    const x = i % lvl.w, y = Math.floor(i / lvl.w);
    const a = tileSlope(s.heights, lvl.w, x, y), b = tileSlope(r.heights, lvl.w, x, y);
    if (!trackSurvives(bits, a.z, a.s, b.z, b.s)) return 'Take up the track there first.';
  }
  return { tracks: s.tracks, heights: r.heights };
}

export interface CostBreakdown {
  track: number;
  trees: number;
  foundations: number;
  terraform: number;
  tunnels: number;
  total: number;
}

export function costOf(lvl: Level, s: State): CostBreakdown {
  let track = 0, trees = 0, foundations = 0, terraform = 0;
  const all = tunnelsOf(lvl, s);
  let tunnels = all.reduce((sum, t) => sum + t.tiles.length * TUNNEL_COST, 0);
  if (!tunnelsOk(lvl, s, all)) tunnels = Infinity;
  for (let i = 0; i < s.tracks.length; i++) {
    const m = s.tracks[i];
    if (!m) continue;
    if (isTunnel(m)) {
      if (lvl.terrain[i] === 'T') trees += TREE_COST;
      continue;
    }
    for (let p = 0; p < 6; p++) if (hasPiece(m, p)) track += PIECE_COST;
    if (lvl.terrain[i] === 'T') trees += TREE_COST;
    const f = tileFoundation(lvl, s.heights, i, m);
    if (f === F_INVALID) foundations = Infinity;
    else if (f !== F_NONE) foundations += FOUNDATION_COST;
  }
  for (let i = 0; i < s.heights.length; i++) terraform += Math.abs(s.heights[i] - lvl.heights[i]) * TERRAFORM_COST;
  return { track, trees, foundations, terraform, tunnels, total: track + trees + foundations + terraform + tunnels };
}

// ---------------------------------------------------------------------------
// Trains

/** One piece a train ran along, linked back to where it came from. */
interface Step {
  x: number;
  y: number;
  entry: Dir;
  exit: Dir;
  /** Through a tunnel: the far entrance, which the train leaves by `exit`. */
  tunnel?: Tunnel;
  prev: Step | null;
}

/** A train about to enter tile (x, y) through edge `entry`, moving along `v`. */
interface Head {
  x: number;
  y: number;
  entry: Dir;
  v: Vec;
  step: Step | null;
}

/** A train coming onto the map through gate g. */
const arrival = (g: Gate): Head => ({ x: g.x, y: g.y, entry: g.dir, v: [-DX[g.dir] * 2, -DY[g.dir] * 2], step: null });

/** The other end of a tunnel from entrance i: its tile, and the way trains come out of it. */
export function tunnelExit(t: Tunnel, i: number): { j: number; out: Dir } {
  return i === t.a ? { j: t.b, out: t.dir } : { j: t.a, out: opp(t.dir) };
}
/** The way into a tunnel at its entrance i. */
const tunnelIn = (t: Tunnel, i: number): Dir => (i === t.a ? t.dir : opp(t.dir));
/** Key of a tunnel in Analysis.pieceColors, as if it were a piece on its first entrance. */
export const tunnelKey = (t: Tunnel) => t.a * 6 + straightPiece(t.dir);

/** Where a train entering tile i by edge `entry` can go: [exit edge, tile it leaves from, key, tunnel?]. */
function moves(tracks: Tracks, tunnels: Map<number, Tunnel>, i: number, entry: Dir): [Dir, number, number, Tunnel?][] {
  const mask = tracks[i];
  if (isTunnel(mask)) {
    const t = tunnels.get(i);
    if (!t || entry !== opp(tunnelIn(t, i))) return [];
    const { j, out } = tunnelExit(t, i);
    return [[out, j, tunnelKey(t), t]];
  }
  const out: [Dir, number, number][] = [];
  for (let p = 0; p < 6; p++) if (hasPiece(mask, p) && PIECES[p].includes(entry)) out.push([otherEnd(p, entry), i, i * 6 + p]);
  return out;
}

/**
 * Follow every way a train coming in through gate `gi` could run. Returns the
 * other gates it can leave by (with the last step that got there) and every
 * piece it can run over, as tile * 6 + piece (see tunnelKey for tunnels).
 */
export function explore(lvl: Level, s: State, tunnels: Map<number, Tunnel>, gi: number) {
  const { tracks, heights } = s;
  const seen = new Set<number>();
  const reached = new Map<number, Step>();
  const used = new Set<number>();
  const queue = gateMeets(lvl, heights, lvl.gates[gi]) ? [arrival(lvl.gates[gi])] : [];
  while (queue.length) {
    const { x, y, entry, v, step } = queue.shift()!;
    const i = y * lvl.w + x;
    for (const [exit, j, key, tunnel] of moves(tracks, tunnels, i, entry)) {
      const nv = tunnel ? outward(exit) : pieceVec(entry, exit);
      if (!turnOk(v, nv)) continue;
      if (seen.has(key * 4 + exit)) continue;
      seen.add(key * 4 + exit);
      used.add(key);
      const next: Step = { x, y, entry, exit, tunnel, prev: step };
      const jx = j % lvl.w, jy = Math.floor(j / lvl.w);
      const nx = jx + DX[exit], ny = jy + DY[exit];
      if (inBounds(lvl, nx, ny)) {
        queue.push({ x: nx, y: ny, entry: opp(exit), v: nv, step: next });
      } else {
        const gj = lvl.gateAt.get(edgeKey(lvl, jx, jy, exit));
        if (gj !== undefined && gj !== gi && turnOk(nv, outward(exit)) && gateMeets(lvl, heights, lvl.gates[gj]) && !reached.has(gj)) reached.set(gj, next);
      }
    }
  }
  return { reached, used };
}

/** Whether the land meets gate g at the gate's height, so track can run onto it. */
export const gateMeets = (lvl: Level, H: Heights, g: Gate) => edgeZ(lvl, H, g.x, g.y, g.dir) === g.z;

const edgeMid = (x: number, y: number, d: Dir): Point => [x + 0.5 + MID[d][0] / 2, y + 0.5 + MID[d][1] / 2];

/** How far trains run beyond the edge of the map, in tiles. */
export const OUTSIDE = 2;

/**
 * A point on a train's way: x and y in tiles, height in height steps, the
 * height of the tunnel it is in (or -1 in the open), and how far into the
 * tunnel it is, in tiles from the nearer portal (up to 1).
 */
export type PathPoint = [x: number, y: number, z: number, tunnel: number, depth: number];

/**
 * A train's way: a polyline from beyond the entry gate to beyond the exit,
 * and for each stretch between two points of it, the piece it runs along
 * (tile * 6 + piece), or -1 beyond the map and in tunnels.
 */
export interface TrainPath {
  points: PathPoint[];
  pieces: number[];
}

/** A chain of steps as a polyline, from beyond the entry gate to beyond the exit. */
function stepsToPath(lvl: Level, H: Heights, last: Step): TrainPath {
  const steps: Step[] = [];
  for (let s: Step | null = last; s; s = s.prev) steps.unshift(s);
  const first = steps[0];
  const at = (x: number, y: number, d: Dir, out = 0, tunnel = -1, depth = 0): PathPoint => {
    const [fx, fy] = edgeMid(x, y, d);
    return [fx + DX[d] * out, fy + DY[d] * out, tunnel >= 0 ? tunnel : edgeZ(lvl, H, x, y, d), tunnel, depth];
  };
  const points: PathPoint[] = [at(first.x, first.y, first.entry, OUTSIDE), at(first.x, first.y, first.entry)];
  const pieces: number[] = [-1];
  const push = (piece: number, ...pts: PathPoint[]) => {
    for (const p of pts) {
      points.push(p);
      pieces.push(piece);
    }
  };
  let end: [number, number] = [first.x, first.y];
  for (const s of steps) {
    end = [s.x, s.y];
    const t = s.tunnel;
    if (t) {
      // Straight and level from portal to portal, at the tunnel's height.
      const j = tunnelExit(t, s.y * lvl.w + s.x).j;
      const jx = j % lvl.w, jy = Math.floor(j / lvl.w);
      const back = opp(s.exit);
      push(-1, at(s.x, s.y, s.entry, 0, t.z, 0), at(s.x, s.y, s.exit, 0, t.z, 1), at(jx, jy, back, 0, t.z, 1), at(jx, jy, s.exit, 0, t.z, 0));
      end = [jx, jy];
      push(-1, at(end[0], end[1], s.exit));
    } else {
      push((s.y * lvl.w + s.x) * 6 + pieceIndex(s.entry, s.exit), at(end[0], end[1], s.exit));
    }
  }
  push(-1, at(end[0], end[1], last.exit, OUTSIDE));
  return { points, pieces };
}

/**
 * Places where a piece visibly meets the next tile but no train can pass:
 * a 90 degree kink, or track that reaches a gate at the wrong height.
 */
export function findBreaks(lvl: Level, s: State, tunnels: Map<number, Tunnel>): Point3[] {
  const { tracks } = s;
  const breaks = new Map<string, Point3>();
  for (let y = 0; y < lvl.h; y++) {
    for (let x = 0; x < lvl.w; x++) {
      const i = y * lvl.w + x;
      const m = tracks[i];
      // Each way out of this tile, with the heading of a train leaving by it.
      const ends: [Dir, Vec][] = [];
      if (isTunnel(m)) {
        const t = tunnels.get(i);
        if (t) ends.push([opp(tunnelIn(t, i)), outward(opp(tunnelIn(t, i)))]);
      } else {
        for (let p = 0; p < 6; p++) if (hasPiece(m, p)) for (const e of PIECES[p]) ends.push([e, pieceVec(otherEnd(p, e), e)]);
      }
      for (const [e, v] of ends) {
        const nx = x + DX[e], ny = y + DY[e];
        if (!inBounds(lvl, nx, ny)) continue;
        const j = ny * lvl.w + nx;
        const ent = opp(e);
        let touching = false, ok = false;
        for (const [exit, , , tunnel] of moves(tracks, tunnels, j, ent)) {
          touching = true;
          if (turnOk(v, tunnel ? outward(exit) : pieceVec(ent, exit))) ok = true;
        }
        if (touching && !ok) breaks.set(`${Math.min(i, j)}:${Math.max(i, j)}`, [...edgeMid(x, y, e), edgeZ(lvl, s.heights, x, y, e)]);
      }
    }
  }
  for (const g of lvl.gates) {
    if (gateMeets(lvl, s.heights, g) || !moves(tracks, tunnels, g.y * lvl.w + g.x, g.dir).length) continue;
    breaks.set(`gate:${g.x},${g.y},${g.dir}`, [...edgeMid(g.x, g.y, g.dir), Math.max(g.z, edgeZ(lvl, s.heights, g.x, g.y, g.dir))]);
  }
  return [...breaks.values()];
}

export interface RouteStatus {
  color: string;
  connected: boolean;
  /** Trains of this line can reach another colour's gate, or another line's trains can reach this one's. */
  conflict: boolean;
  /** Where trains run, beyond the map at both ends. */
  path: TrainPath | null;
}

export interface Analysis {
  routes: RouteStatus[];
  /** tile * 6 + piece (see tunnelKey for tunnels) -> colours whose trains can run over it. */
  pieceColors: Map<number, Set<string>>;
  /** Gates whose line is running. */
  running: Set<number>;
  cost: CostBreakdown;
  breaks: Point3[];
  /** Tunnel by entrance tile. */
  tunnels: Map<number, Tunnel>;
  /** Every route connected and no conflicts, ignoring the budget. */
  connected: boolean;
  won: boolean;
}

export function analyze(lvl: Level, s: State, budget: number): Analysis {
  const pieceColors = new Map<number, Set<string>>();
  const conflict = new Set<string>();
  const paths: Record<string, TrainPath> = {};
  const tunnels = tunnelPartners(lvl, s);
  lvl.gates.forEach((g, gi) => {
    const { reached, used } = explore(lvl, s, tunnels, gi);
    for (const k of used) {
      if (!pieceColors.has(k)) pieceColors.set(k, new Set());
      pieceColors.get(k)!.add(g.color);
    }
    for (const [gj, step] of reached) {
      const other = lvl.gates[gj];
      if (other.color !== g.color) {
        conflict.add(g.color);
        conflict.add(other.color);
      } else if (!g.out && other.out) {
        paths[g.color] = stepsToPath(lvl, s.heights, step);
      }
    }
  });
  const cost = costOf(lvl, s);
  const routes = lvl.colors.map((c) => ({ color: c, connected: !!paths[c], conflict: conflict.has(c), path: paths[c] ?? null }));
  const running = new Set<number>();
  for (const r of routes) {
    if (r.connected && !r.conflict) running.add(lvl.pairs[r.color].entry).add(lvl.pairs[r.color].exit);
  }
  const connected = routes.every((r) => r.connected && !r.conflict);
  return { routes, pieceColors, running, cost, breaks: findBreaks(lvl, s, tunnels), tunnels, connected, won: connected && cost.total <= budget };
}

// ---------------------------------------------------------------------------
// Solver: finds a cheap valid layout on the level's own ground, without
// terraforming, tunnels included. Used to set each level's budget and for the
// "show a solution" button. Not guaranteed optimal, so players may beat it.

interface SolverStep extends Step {
  p: number;
  prev: SolverStep | null;
}
type Routes = Record<string, SolverStep | null>;

function edgeId(lvl: Level, x: number, y: number, d: Dir): number {
  if (d === N) return (y * lvl.w + x) * 2;
  if (d === S) return ((y + 1) * lvl.w + x) * 2;
  if (d === W) return (y * (lvl.w + 1) + x) * 2 + 1;
  return (y * (lvl.w + 1) + x + 1) * 2 + 1;
}

class Heap<T extends { cost: number }> {
  private a: T[] = [];
  get size() {
    return this.a.length;
  }
  push(item: T) {
    const a = this.a;
    a.push(item);
    for (let i = a.length - 1; i > 0;) {
      const p = (i - 1) >> 1;
      if (a[p].cost <= a[i].cost) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  pop(): T {
    const a = this.a;
    const top = a[0];
    const last = a.pop()!;
    if (a.length) {
      a[0] = last;
      for (let i = 0; ;) {
        const l = i * 2 + 1, r = l + 1;
        let m = i;
        if (l < a.length && a[l].cost < a[m].cost) m = l;
        if (r < a.length && a[r].cost < a[m].cost) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
}

const dirKey = (v: Vec) => (Math.sign(v[0]) + 1) * 3 + Math.sign(v[1]) + 1;

/**
 * Cheapest route for one colour, alongside the track in `base`. edgeCost(eid)
 * is the extra cost of using an edge (Infinity when it is off limits).
 * Returns undefined when there is none.
 */
/** The tunnel an entrance on each tile would make, where there can be one. */
const tunnelSites = new WeakMap<Level, (Tunnel | null)[]>();
function tunnelSite(lvl: Level, i: number): Tunnel | null {
  let sites = tunnelSites.get(lvl);
  if (!sites) {
    sites = lvl.terrain.map((_, k) => {
      const t = tunnelFrom(lvl, lvl.heights, k);
      return typeof t === 'string' || !buildable(lvl, t.a) || !buildable(lvl, t.b) || underWater(lvl, t) ? null : t;
    });
    tunnelSites.set(lvl, sites);
  }
  return sites[i];
}

function route(lvl: Level, color: string, base: Tracks, edgeCost: (eid: number) => number): SolverStep | undefined {
  const { entry, exit } = lvl.pairs[color];
  const goal = lvl.gates[exit];
  const best = new Map<number, number>();
  const others = tunnelsOf(lvl, { tracks: base, heights: lvl.heights });
  type Node = Head & { cost: number; step: SolverStep | null; done: boolean };
  const heap = new Heap<Node>();
  // The solver never terraforms: a gate the land doesn't meet can't be used.
  if (!gateMeets(lvl, lvl.heights, lvl.gates[entry]) || !gateMeets(lvl, lvl.heights, goal)) return undefined;
  heap.push({ ...arrival(lvl.gates[entry]), step: null, cost: 0, done: false });
  while (heap.size) {
    const node = heap.pop();
    if (node.done) return node.step!;
    const { x, y, entry: ent, v, cost } = node;
    const i = y * lvl.w + x;
    const key = (i * 4 + ent) * 9 + dirKey(v);
    if (best.has(key) && best.get(key)! <= cost) continue;
    best.set(key, cost);
    if (!buildable(lvl, i)) continue;
    // Into a tunnel here, if one can be dug: out at the other end.
    const t = tunnelSite(lvl, i);
    if (t && ent === opp(tunnelIn(t, i))) {
      const { j, out } = tunnelExit(t, i);
      const mask = tunnelMask(t.dir);
      const free = (k: number) => !base[k] || base[k] === mask;
      const extra = edgeCost(edgeId(lvl, j % lvl.w, Math.floor(j / lvl.w), out));
      if (free(i) && free(j) && extra < Infinity && turnOk(v, outward(out)) && !others.some((u) => u.a !== t.a && tunnelsClash(t, u))) {
        const trees = [i, j].filter((k) => lvl.terrain[k] === 'T' && !base[k]).length * TREE_COST;
        const step: SolverStep = { x, y, entry: ent, exit: out, tunnel: t, p: straightPiece(t.dir), prev: node.step };
        const c = cost + t.tiles.length * TUNNEL_COST + trees + extra;
        const jx = j % lvl.w, jy = Math.floor(j / lvl.w), nx = jx + DX[out], ny = jy + DY[out];
        if (inBounds(lvl, nx, ny)) heap.push({ cost: c, x: nx, y: ny, entry: opp(out), v: outward(out), step, done: false });
        else if (jx === goal.x && jy === goal.y && out === goal.dir) heap.push({ cost: c, x: jx, y: jy, entry: ent, v: outward(out), step, done: true });
      }
    }
    if (isTunnel(base[i])) continue;
    const before = base[i] ? tileFoundation(lvl, lvl.heights, i, base[i]) : F_NONE;
    for (let ex = 0 as Dir; ex < 4; ex++) {
      if (ex === ent) continue;
      const nv = pieceVec(ent, ex);
      if (!turnOk(v, nv)) continue;
      const p = pieceIndex(ent, ex);
      const f = tileFoundation(lvl, lvl.heights, i, base[i] | (1 << p));
      if (f === F_INVALID) continue;
      const extra = edgeCost(edgeId(lvl, x, y, ex));
      if (extra === Infinity) continue;
      const c = PIECE_COST + (lvl.terrain[i] === 'T' && !base[i] ? TREE_COST : 0) + (f !== F_NONE && before === F_NONE ? FOUNDATION_COST : 0) + extra;
      const step: SolverStep = { x, y, entry: ent, exit: ex, p, prev: node.step };
      const nx = x + DX[ex], ny = y + DY[ex];
      if (inBounds(lvl, nx, ny)) {
        heap.push({ cost: cost + c, x: nx, y: ny, entry: opp(ex), v: nv, step, done: false });
      } else if (x === goal.x && y === goal.y && ex === goal.dir && turnOk(nv, outward(ex))) {
        heap.push({ cost: cost + c, x, y, entry: ent, v: nv, step, done: true });
      }
    }
  }
  return undefined;
}

function build(lvl: Level, routes: Routes): Tracks {
  const tracks = new Uint8Array(lvl.w * lvl.h);
  // Something else on a tunnel entrance makes an invalid mask, which costs Infinity.
  const put = (i: number, mask: number) => (tracks[i] = (isTunnel(tracks[i]) || isTunnel(mask)) && tracks[i] && tracks[i] !== mask ? 255 : tracks[i] | mask);
  for (const c in routes) {
    for (let s = routes[c]; s; s = s.prev) {
      if (s.tunnel) {
        put(s.tunnel.a, tunnelMask(s.tunnel.dir));
        put(s.tunnel.b, tunnelMask(s.tunnel.dir));
      } else put(s.y * lvl.w + s.x, 1 << s.p);
    }
  }
  return tracks;
}

const layoutCost = (lvl: Level, routes: Routes) => costOf(lvl, { tracks: build(lvl, routes), heights: lvl.heights }).total;

/** Edge -> colours using it. */
function usage(lvl: Level, routes: Routes) {
  const use = new Map<number, Set<string>>();
  const add = (eid: number, c: string) => {
    if (!use.has(eid)) use.set(eid, new Set());
    use.get(eid)!.add(c);
  };
  for (const c in routes) {
    for (let s = routes[c]; s; s = s.prev) {
      add(edgeId(lvl, s.x, s.y, s.entry), c);
      const j = s.tunnel ? tunnelExit(s.tunnel, s.y * lvl.w + s.x).j : s.y * lvl.w + s.x;
      add(edgeId(lvl, j % lvl.w, Math.floor(j / lvl.w), s.exit), c);
    }
  }
  return use;
}

const strictCost = (use: Map<number, Set<string>>, color: string) => (eid: number) => {
  const u = use.get(eid);
  return u && (u.size > 1 || !u.has(color)) ? Infinity : 0;
};

function without(routes: Routes, c: string): Routes {
  const r = { ...routes };
  delete r[c];
  return r;
}

/** Rip up and re-route each colour while that keeps getting cheaper. */
function improve(lvl: Level, routes: Routes) {
  let cost = layoutCost(lvl, routes);
  for (let improved = true; improved;) {
    improved = false;
    for (const c of lvl.colors) {
      const others = without(routes, c);
      const r = route(lvl, c, build(lvl, others), strictCost(usage(lvl, others), c));
      if (r === undefined) continue;
      const next = { ...others, [c]: r };
      const nc = layoutCost(lvl, next);
      if (nc < cost) {
        routes = next;
        cost = nc;
        improved = true;
      }
    }
  }
  return { cost, routes };
}

function permutations<T>(arr: T[]): T[][] {
  if (arr.length <= 1) return [arr.slice()];
  return arr.flatMap((x, i) => permutations([...arr.slice(0, i), ...arr.slice(i + 1)]).map((rest) => [x, ...rest]));
}

/** Greedy: route colours one after another in the given order. */
function sequential(lvl: Level, order: string[]): Routes | null {
  const routes: Routes = {};
  for (const c of order) {
    const r = route(lvl, c, build(lvl, routes), strictCost(usage(lvl, routes), c));
    if (r === undefined) return null;
    routes[c] = r;
  }
  return routes;
}

/**
 * Negotiated congestion (PathFinder style): routes may overlap at a price
 * that rises each round, until no edge is shared by two colours.
 */
function negotiate(lvl: Level, order: string[], rounds = 60): Routes | null {
  const hist = new Map<number, number>();
  let present = PIECE_COST / 2;
  let routes: Routes = {};
  for (let round = 0; round < rounds; round++) {
    for (const c of order) {
      const others = without(routes, c);
      const use = usage(lvl, others);
      const r = route(lvl, c, build(lvl, others), (eid) => {
        let k = 0;
        for (const col of use.get(eid) ?? []) if (col !== c) k++;
        return k * present + (hist.get(eid) ?? 0);
      });
      if (r === undefined) return null;
      routes = { ...others, [c]: r };
    }
    let clash = false;
    for (const [eid, u] of usage(lvl, routes)) {
      if (u.size > 1) {
        clash = true;
        hist.set(eid, (hist.get(eid) ?? 0) + PIECE_COST / 2);
      }
    }
    if (!clash) return routes;
    present *= 1.5;
  }
  return null;
}

export interface Solution {
  cost: number;
  tracks: Tracks;
}

export function solve(lvl: Level): Solution | null {
  const orders = permutations(lvl.colors);
  const starts = [...orders.map((o) => sequential(lvl, o)), ...orders.slice(0, 6).map((o) => negotiate(lvl, o))];
  let best: { cost: number; routes: Routes } | null = null;
  for (const routes of starts) {
    if (!routes) continue;
    const r = improve(lvl, routes);
    if (r.cost < Infinity && (!best || r.cost < best.cost)) best = r;
  }
  return best && { cost: best.cost, tracks: build(lvl, best.routes) };
}

// ---------------------------------------------------------------------------
// Random levels

/** Small seeded PRNG (mulberry32), so a seed always gives the same level. */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function randomLevel(seed: number, size = 8): { def: LevelDef; level: Level; solution: Solution } {
  const rand = rng(seed);
  const pick = (n: number) => Math.floor(rand() * n);
  for (let attempt = 0; ; attempt++) {
    // Hills: a few round bumps on a gently tilted plain, rounded to whole steps.
    const H = new Uint8Array((size + 1) * (size + 1));
    const bumps = Array.from({ length: 2 + pick(3) }, () => ({ x: rand() * size, y: rand() * size, r: 1.5 + rand() * 2.5, z: 1 + rand() * 2.5 }));
    const tx = rand() * 0.3 - 0.15, ty = rand() * 0.3 - 0.15;
    for (let y = 0; y <= size; y++) {
      for (let x = 0; x <= size; x++) {
        let z = 0.6 + tx * (x - size / 2) + ty * (y - size / 2);
        for (const b of bumps) z += b.z * Math.max(0, 1 - Math.hypot(x - b.x, y - b.y) / b.r);
        H[y * (size + 1) + x] = Math.max(0, Math.min(MAX_HEIGHT - 2, Math.round(z)));
      }
    }
    fixHeights(H, size, size);
    const flatAt = (x: number, y: number) => tileSlope(H, size, x, y).s === 0;
    const low = (x: number, y: number) => flatAt(x, y) && tileSlope(H, size, x, y).z === 0;

    const grid: string[][] = Array.from({ length: size }, () => Array(size).fill('.'));
    // Water in the low, flat places; woods anywhere; houses on flat ground.
    const blob = (ch: string, n: number, len: number, ok: (x: number, y: number) => boolean) => {
      for (let b = 0; b < n; b++) {
        let x = pick(size), y = pick(size);
        for (let k = 0; k < len; k++) {
          if (ok(x, y) && grid[y][x] === '.') grid[y][x] = ch;
          const d = pick(4);
          x = Math.min(size - 1, Math.max(0, x + DX[d]));
          y = Math.min(size - 1, Math.max(0, y + DY[d]));
        }
      }
    };
    blob('~', 1 + pick(2), 3 + pick(6), low);
    blob('T', 2 + pick(3), 2 + pick(4), () => true);
    blob('H', pick(3), 1 + pick(3), flatAt);

    // Gates on the edges, one entry and one exit per colour, never two on one tile.
    const pairs = 2 + pick(2);
    const border = Array.from({ length: size + 2 }, (_, r) =>
      Array.from({ length: size + 2 }, (_, c) => (r === 0 || c === 0 || r === size + 1 || c === size + 1 ? ' ' : grid[r - 1][c - 1])),
    );
    const usedTiles = new Set<number>();
    const spots: { r: number; c: number; x: number; y: number; side: number }[] = [];
    for (let k = 0; k < size; k++) {
      spots.push({ r: 0, c: k + 1, x: k, y: 0, side: 0 });
      spots.push({ r: k + 1, c: size + 1, x: size - 1, y: k, side: 1 });
      spots.push({ r: size + 1, c: k + 1, x: k, y: size - 1, side: 2 });
      spots.push({ r: k + 1, c: 0, x: 0, y: k, side: 3 });
    }
    const free = () => spots.filter((s) => !usedTiles.has(s.y * size + s.x) && grid[s.y][s.x] !== '~' && grid[s.y][s.x] !== 'H');
    let placed = true;
    for (let c = 0; c < pairs && placed; c++) {
      const a = free();
      if (!a.length) {
        placed = false;
        break;
      }
      const from = a[pick(a.length)];
      usedTiles.add(from.y * size + from.x);
      // The exit goes on another side, or far along the same one.
      const b = free().filter((s) => s.side !== from.side || Math.abs(s.x - from.x) + Math.abs(s.y - from.y) >= size / 2);
      if (!b.length) {
        placed = false;
        break;
      }
      const to = b[pick(b.length)];
      usedTiles.add(to.y * size + to.x);
      border[from.r][from.c] = 'abcde'[c];
      border[to.r][to.c] = 'ABCDE'[c];
    }
    if (!placed) continue;

    const def: LevelDef = {
      name: `Random #${seed}`,
      map: border.map((r) => r.join('')),
      heights: Array.from({ length: size + 1 }, (_, y) => Array.from(H.subarray(y * (size + 1), (y + 1) * (size + 1))).join('')),
    };
    const level = parseLevel(def);
    if (levelProblems(level).length) continue;
    const solution = solve(level);
    if (solution) return { def, level, solution };
  }
}
