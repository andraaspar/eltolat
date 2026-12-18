// Core rules of the rail puzzle. No DOM here, so it also runs in Node
// (tools/check-levels.ts).
//
// A tile can hold up to 6 track pieces. Each piece joins two of the tile's
// edges, like track bits in OpenTTD: two straights and four short diagonals
// that cut a corner. The ground has heights on its corners and follows
// OpenTTD's rules for slopes, foundations and terraforming (see terrain.ts).
//
// Trains come in from beyond the map at an entry gate on its edge and must
// leave by the exit gate of the same colour.

import {
  F_INVALID,
  F_NONE,
  fixHeights,
  maskToBits,
  MAX_HEIGHT,
  railFoundation,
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

/** One bitmask per tile: bit p set means piece p is laid there. */
export type Tracks = Uint8Array;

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
      gates.push({ color: ch.toUpperCase(), x, y, dir, out: ch === ch.toUpperCase() });
    }
  }
  const heights = new Uint8Array((w + 1) * (h + 1)).fill(1);
  if (def.heights) {
    if (def.heights.length !== h + 1 || def.heights.some((r) => r.length !== w + 1)) {
      throw new Error(`Level ${def.name}: heights must be ${w + 1} x ${h + 1}`);
    }
    for (let y = 0; y <= h; y++) for (let x = 0; x <= w; x++) heights[y * (w + 1) + x] = Number(def.heights[y][x]);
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
  }
  return out;
}

// ---------------------------------------------------------------------------
// Building and terraforming

/** Height of the track where it crosses edge d of tile (x, y): the higher corner of that edge, as in OpenTTD. */
export function edgeZ(lvl: Level, H: Heights, x: number, y: number, d: Dir): number {
  const W1 = lvl.w + 1;
  const n = H[y * W1 + x], e = H[y * W1 + x + 1], s = H[(y + 1) * W1 + x + 1], w = H[(y + 1) * W1 + x];
  return d === N ? Math.max(n, e) : d === E ? Math.max(e, s) : d === S ? Math.max(s, w) : Math.max(w, n);
}

/** The foundation tile i needs for its track, or F_INVALID when the track can't sit on this slope. */
export function tileFoundation(lvl: Level, H: Heights, i: number, mask: number): number {
  return railFoundation(tileSlope(H, lvl.w, i % lvl.w, Math.floor(i / lvl.w)).s, maskToBits(mask));
}

/** Why piece p can't be added to tile i, or null if it can. */
export function buildProblem(lvl: Level, s: State, i: number, p: number): string | null {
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
  for (const i of r.tiles) {
    const t = lvl.terrain[i];
    if (t === 'H') return 'A house is in the way.';
    if (t === '~') return 'Water is in the way.';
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
  total: number;
}

export function costOf(lvl: Level, s: State): CostBreakdown {
  let track = 0, trees = 0, foundations = 0, terraform = 0;
  for (let i = 0; i < s.tracks.length; i++) {
    const m = s.tracks[i];
    if (!m) continue;
    for (let p = 0; p < 6; p++) if (hasPiece(m, p)) track += PIECE_COST;
    if (lvl.terrain[i] === 'T') trees += TREE_COST;
    const f = tileFoundation(lvl, s.heights, i, m);
    if (f === F_INVALID) foundations = Infinity;
    else if (f !== F_NONE) foundations += FOUNDATION_COST;
  }
  for (let i = 0; i < s.heights.length; i++) terraform += Math.abs(s.heights[i] - lvl.heights[i]) * TERRAFORM_COST;
  return { track, trees, foundations, terraform, total: track + trees + foundations + terraform };
}

// ---------------------------------------------------------------------------
// Trains

/** One piece a train ran along, linked back to where it came from. */
interface Step {
  x: number;
  y: number;
  entry: Dir;
  exit: Dir;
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

/**
 * Follow every way a train coming in through gate `gi` could run. Returns the
 * other gates it can leave by (with the last step that got there) and every
 * piece it can run over, as tile * 6 + piece.
 */
export function explore(lvl: Level, tracks: Tracks, gi: number) {
  const seen = new Set<number>();
  const reached = new Map<number, Step>();
  const used = new Set<number>();
  const queue = [arrival(lvl.gates[gi])];
  while (queue.length) {
    const { x, y, entry, v, step } = queue.shift()!;
    const i = y * lvl.w + x;
    const mask = tracks[i];
    for (let p = 0; p < 6; p++) {
      if (!hasPiece(mask, p) || !PIECES[p].includes(entry)) continue;
      const exit = otherEnd(p, entry);
      const nv = pieceVec(entry, exit);
      if (!turnOk(v, nv)) continue;
      const key = (i * 6 + p) * 4 + exit;
      if (seen.has(key)) continue;
      seen.add(key);
      used.add(i * 6 + p);
      const next: Step = { x, y, entry, exit, prev: step };
      const nx = x + DX[exit], ny = y + DY[exit];
      if (inBounds(lvl, nx, ny)) {
        queue.push({ x: nx, y: ny, entry: opp(exit), v: nv, step: next });
      } else {
        const gj = lvl.gateAt.get(edgeKey(lvl, x, y, exit));
        if (gj !== undefined && gj !== gi && turnOk(nv, outward(exit)) && !reached.has(gj)) reached.set(gj, next);
      }
    }
  }
  return { reached, used };
}

const edgeMid = (x: number, y: number, d: Dir): Point => [x + 0.5 + MID[d][0] / 2, y + 0.5 + MID[d][1] / 2];

/** How far trains run beyond the edge of the map, in tiles. */
export const OUTSIDE = 2;

/** A chain of steps as a 3D polyline, from beyond the entry gate to beyond the exit. */
function stepsToPath(lvl: Level, H: Heights, last: Step): Point3[] {
  const steps: Step[] = [];
  for (let s: Step | null = last; s; s = s.prev) steps.unshift(s);
  const first = steps[0];
  const at = (x: number, y: number, d: Dir, out = 0): Point3 => {
    const [fx, fy] = edgeMid(x, y, d);
    return [fx + DX[d] * out, fy + DY[d] * out, edgeZ(lvl, H, x, y, d)];
  };
  const pts: Point3[] = [at(first.x, first.y, first.entry, OUTSIDE), at(first.x, first.y, first.entry)];
  for (const s of steps) pts.push(at(s.x, s.y, s.exit));
  pts.push(at(last.x, last.y, last.exit, OUTSIDE));
  return pts;
}

/**
 * Places where a piece visibly meets the next tile but no train can pass:
 * a 90 degree kink.
 */
export function findBreaks(lvl: Level, s: State): Point3[] {
  const { tracks } = s;
  const breaks = new Map<string, Point3>();
  for (let y = 0; y < lvl.h; y++) {
    for (let x = 0; x < lvl.w; x++) {
      const i = y * lvl.w + x;
      for (let p = 0; p < 6; p++) {
        if (!hasPiece(tracks[i], p)) continue;
        for (const e of PIECES[p]) {
          const v = pieceVec(otherEnd(p, e), e);
          const nx = x + DX[e], ny = y + DY[e];
          if (!inBounds(lvl, nx, ny)) continue;
          const j = ny * lvl.w + nx;
          const ent = opp(e);
          let touching = false, ok = false;
          for (let q = 0; q < 6; q++) {
            if (!hasPiece(tracks[j], q) || !PIECES[q].includes(ent)) continue;
            touching = true;
            if (turnOk(v, pieceVec(ent, otherEnd(q, ent)))) ok = true;
          }
          if (touching && !ok) breaks.set(`${Math.min(i, j)}:${Math.max(i, j)}`, [...edgeMid(x, y, e), edgeZ(lvl, s.heights, x, y, e)]);
        }
      }
    }
  }
  return [...breaks.values()];
}

export interface RouteStatus {
  color: string;
  connected: boolean;
  /** Trains of this line can reach another colour's gate, or another line's trains can reach this one's. */
  conflict: boolean;
  /** Where trains run, beyond the map at both ends. */
  path: Point3[] | null;
}

export interface Analysis {
  routes: RouteStatus[];
  /** tile * 6 + piece -> colours whose trains can run over it. */
  pieceColors: Map<number, Set<string>>;
  /** Gates whose line is running. */
  running: Set<number>;
  cost: CostBreakdown;
  breaks: Point3[];
  /** Every route connected and no conflicts, ignoring the budget. */
  connected: boolean;
  won: boolean;
}

export function analyze(lvl: Level, s: State, budget: number): Analysis {
  const pieceColors = new Map<number, Set<string>>();
  const conflict = new Set<string>();
  const paths: Record<string, Point3[]> = {};
  lvl.gates.forEach((g, gi) => {
    const { reached, used } = explore(lvl, s.tracks, gi);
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
  return { routes, pieceColors, running, cost, breaks: findBreaks(lvl, s), connected, won: connected && cost.total <= budget };
}

// ---------------------------------------------------------------------------
// Solver: finds a cheap valid layout on the level's own ground, without
// terraforming. Used to set each level's budget and for the "show a solution"
// button. Not guaranteed optimal, so players may beat it.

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
function route(lvl: Level, color: string, base: Tracks, edgeCost: (eid: number) => number): SolverStep | undefined {
  const { entry, exit } = lvl.pairs[color];
  const goal = lvl.gates[exit];
  const best = new Map<number, number>();
  type Node = Head & { cost: number; step: SolverStep | null; done: boolean };
  const heap = new Heap<Node>();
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
  for (const c in routes) for (let s = routes[c]; s; s = s.prev) tracks[s.y * lvl.w + s.x] |= 1 << s.p;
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
      add(edgeId(lvl, s.x, s.y, s.exit), c);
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
