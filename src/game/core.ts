// Core rules of the rail puzzle. No DOM here, so it also runs in Node
// (tools/check-levels.ts).
//
// A tile can hold up to 6 track pieces. Each piece joins two of the tile's
// edges, like track bits in OpenTTD: two straights and four short diagonals
// that cut a corner.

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
export type Terrain = '.' | 'T' | '~' | 'H' | 'S';

export interface Station {
  color: string;
  x: number;
  y: number;
  axis: 'x' | 'y';
  /** The two edges trains can enter and leave by. */
  ends: Dir[];
}

export interface LevelDef {
  name: string;
  hint?: string;
  map: string[];
  budget?: number;
}

export interface Level {
  name: string;
  hint: string;
  w: number;
  h: number;
  terrain: Terrain[];
  stations: Station[];
  /** Tile index -> station index, or -1. */
  stationAt: number[];
  colors: string[];
  /** Colour -> indices of its two stations. */
  pairs: Record<string, [number, number]>;
  budget?: number;
}

/** One bitmask per tile: bit p set means piece p is laid there. */
export type Tracks = Uint8Array;

export const opp = (d: Dir): Dir => ((d + 2) & 3) as Dir;
export const otherEnd = (p: number, e: Dir): Dir => (PIECES[p][0] === e ? PIECES[p][1] : PIECES[p][0]);
export const hasPiece = (mask: number, p: number) => (mask & (1 << p)) !== 0;

export function pieceIndex(a: Dir, b: Dir): number {
  return PIECES.findIndex(([p, q]) => (p === a && q === b) || (p === b && q === a));
}

/** Direction of travel along a piece entered from `entry` and left by `exit`. */
export function pieceVec(entry: Dir, exit: Dir): Vec {
  return [MID[exit][0] - MID[entry][0], MID[exit][1] - MID[entry][1]];
}

/** Trains may turn at most 45 degrees between consecutive pieces. */
export const turnOk = (v1: Vec, v2: Vec) => v1[0] * v2[0] + v1[1] * v2[1] > 0;

/** Direction from one tile to an adjacent one, or -1. */
export function dirBetween(ax: number, ay: number, bx: number, by: number): Dir | -1 {
  for (let d = 0; d < 4; d++) if (ax + DX[d] === bx && ay + DY[d] === by) return d as Dir;
  return -1;
}

/**
 * Level map legend:
 *   .  grass        T  trees (costs extra to clear)
 *   ~  water        H  house (cannot build)
 *   a-e  station with an east-west platform
 *   A-E  station with a north-south platform
 * The same letter (any case) marks the two ends of one route.
 */
export function parseLevel(def: LevelDef): Level {
  const rows = def.map;
  const h = rows.length;
  const w = rows[0].length;
  const terrain: Terrain[] = [];
  const stations: Station[] = [];
  const stationAt: number[] = new Array(w * h).fill(-1);
  const colors: string[] = [];
  for (let y = 0; y < h; y++) {
    if (rows[y].length !== w) throw new Error(`Level ${def.name}: row ${y} has the wrong width`);
    for (let x = 0; x < w; x++) {
      const ch = rows[y][x];
      if (/[a-e]/i.test(ch)) {
        const color = ch.toUpperCase();
        const axis = ch === ch.toLowerCase() ? 'x' : 'y';
        stationAt[y * w + x] = stations.length;
        stations.push({ color, x, y, axis, ends: axis === 'x' ? [E, W] : [N, S] });
        if (!colors.includes(color)) colors.push(color);
        terrain.push('S');
      } else if ('.T~H'.includes(ch)) {
        terrain.push(ch as Terrain);
      } else {
        throw new Error(`Level ${def.name}: unknown tile '${ch}'`);
      }
    }
  }
  colors.sort();
  const pairs: Record<string, [number, number]> = {};
  for (const c of colors) {
    const idx = stations.map((s, i) => (s.color === c ? i : -1)).filter((i) => i >= 0);
    if (idx.length !== 2) throw new Error(`Level ${def.name}: colour ${c} needs exactly 2 stations`);
    pairs[c] = [idx[0], idx[1]];
  }
  return { name: def.name, hint: def.hint ?? '', w, h, terrain, stations, stationAt, colors, pairs, budget: def.budget };
}

/** Things that make a level unfair or unsolvable before any track is laid. */
export function levelProblems(lvl: Level): string[] {
  const out: string[] = [];
  for (const st of lvl.stations) {
    let open = 0;
    for (const d of st.ends) {
      const x = st.x + DX[d], y = st.y + DY[d];
      if (!inBounds(lvl, x, y)) continue;
      const i = y * lvl.w + x;
      if (lvl.stationAt[i] >= 0) out.push(`station ${st.color} at ${st.x},${st.y} faces another station`);
      else if (buildable(lvl, i)) open++;
    }
    if (!open) out.push(`station ${st.color} at ${st.x},${st.y} has no open end`);
  }
  return out;
}

export const inBounds = (lvl: Level, x: number, y: number) => x >= 0 && y >= 0 && x < lvl.w && y < lvl.h;
export const buildable = (lvl: Level, i: number) => lvl.terrain[i] === '.' || lvl.terrain[i] === 'T';

export function trackCost(lvl: Level, tracks: Tracks): number {
  let cost = 0;
  for (let i = 0; i < tracks.length; i++) {
    const m = tracks[i];
    if (!m) continue;
    for (let p = 0; p < 6; p++) if (hasPiece(m, p)) cost += PIECE_COST;
    if (lvl.terrain[i] === 'T') cost += TREE_COST;
  }
  return cost;
}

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

function departures(st: Station): Head[] {
  return st.ends.map((d) => ({ x: st.x + DX[d], y: st.y + DY[d], entry: opp(d), v: [DX[d] * 2, DY[d] * 2] as Vec, step: null }));
}

/**
 * Follow every way a train could leave station `si`. Returns the stations it
 * can reach (with the last step that got there) and every piece it can run
 * over, as tile * 6 + piece.
 */
export function explore(lvl: Level, tracks: Tracks, si: number) {
  const seen = new Set<number>();
  const reached = new Map<number, Step | null>();
  const used = new Set<number>();
  const queue = departures(lvl.stations[si]);
  while (queue.length) {
    const { x, y, entry, v, step } = queue.shift()!;
    if (!inBounds(lvl, x, y)) continue;
    const i = y * lvl.w + x;
    const sj = lvl.stationAt[i];
    if (sj >= 0) {
      if (sj !== si && lvl.stations[sj].ends.includes(entry) && !reached.has(sj)) reached.set(sj, step);
      continue;
    }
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
      queue.push({ x: x + DX[exit], y: y + DY[exit], entry: opp(exit), v: nv, step: { x, y, entry, exit, prev: step } });
    }
  }
  return { reached, used };
}

const edgeMid = (x: number, y: number, d: Dir): Point => [x + 0.5 + MID[d][0] / 2, y + 0.5 + MID[d][1] / 2];

/** A chain of steps as a polyline in tile units, station centre to station centre. */
function stepsToPolyline(lvl: Level, fromSi: number, last: Step | null, toSi: number): Point[] {
  const steps: Step[] = [];
  for (let s = last; s; s = s.prev) steps.unshift(s);
  const a = lvl.stations[fromSi], b = lvl.stations[toSi];
  const pts: Point[] = [[a.x + 0.5, a.y + 0.5]];
  for (const s of steps) pts.push(edgeMid(s.x, s.y, s.entry));
  if (steps.length) {
    const s = steps[steps.length - 1];
    pts.push(edgeMid(s.x, s.y, s.exit));
  } else {
    pts.push([(a.x + b.x) / 2 + 0.5, (a.y + b.y) / 2 + 0.5]); // stations side by side
  }
  pts.push([b.x + 0.5, b.y + 0.5]);
  return pts;
}

/**
 * Places where a piece visibly meets the next tile but no train can pass:
 * a 90 degree kink, or running into the side of a station.
 */
export function findBreaks(lvl: Level, tracks: Tracks): Point[] {
  const breaks = new Map<string, Point>();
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
          const sj = lvl.stationAt[j];
          if (sj >= 0) {
            touching = true;
            ok = lvl.stations[sj].ends.includes(ent);
          } else {
            for (let q = 0; q < 6; q++) {
              if (!hasPiece(tracks[j], q) || !PIECES[q].includes(ent)) continue;
              touching = true;
              if (turnOk(v, pieceVec(ent, otherEnd(q, ent)))) ok = true;
            }
          }
          if (touching && !ok) breaks.set(`${Math.min(i, j)}:${Math.max(i, j)}`, edgeMid(x, y, e));
        }
      }
    }
  }
  return [...breaks.values()];
}

export interface RouteStatus {
  color: string;
  connected: boolean;
  /** A train from this route can reach another colour's station. */
  conflict: boolean;
  path: Point[] | null;
}

export interface Analysis {
  routes: RouteStatus[];
  /** tile * 6 + piece -> colours whose trains can run over it. */
  pieceColors: Map<number, Set<string>>;
  cost: number;
  breaks: Point[];
  /** Every route connected and no conflicts, ignoring the budget. */
  connected: boolean;
  won: boolean;
}

export function analyze(lvl: Level, tracks: Tracks, budget: number): Analysis {
  const pieceColors = new Map<number, Set<string>>();
  const conflict = new Set<string>();
  const paths: Record<string, Point[]> = {};
  lvl.stations.forEach((st, si) => {
    const { reached, used } = explore(lvl, tracks, si);
    for (const k of used) {
      if (!pieceColors.has(k)) pieceColors.set(k, new Set());
      pieceColors.get(k)!.add(st.color);
    }
    for (const [sj, step] of reached) {
      const other = lvl.stations[sj];
      if (other.color !== st.color) {
        conflict.add(st.color);
        conflict.add(other.color);
      } else if (!paths[st.color]) {
        paths[st.color] = stepsToPolyline(lvl, si, step, sj);
      }
    }
  });
  const cost = trackCost(lvl, tracks);
  const routes = lvl.colors.map((c) => ({ color: c, connected: !!paths[c], conflict: conflict.has(c), path: paths[c] ?? null }));
  const connected = routes.every((r) => r.connected && !r.conflict);
  return { routes, pieceColors, cost, breaks: findBreaks(lvl, tracks), connected, won: connected && cost <= budget };
}

// ---------------------------------------------------------------------------
// Solver: finds a cheap valid layout. Used to set each level's budget and for
// the "show a solution" button. Not guaranteed optimal, so players may beat it.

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
 * Cheapest route for one colour. edgeCost(eid) is the extra cost of using an
 * edge (Infinity when it is off limits). Returns undefined when there is none.
 */
function route(lvl: Level, color: string, edgeCost: (eid: number) => number): SolverStep | null | undefined {
  const [s0i, s1i] = lvl.pairs[color];
  const best = new Map<number, number>();
  const heap = new Heap<Head & { cost: number; step: SolverStep | null }>();
  for (const h of departures(lvl.stations[s0i])) heap.push({ ...h, step: null, cost: 0 });
  while (heap.size) {
    const node = heap.pop();
    const { x, y, entry, v, cost } = node;
    if (!inBounds(lvl, x, y)) continue;
    const i = y * lvl.w + x;
    const key = (i * 4 + entry) * 9 + dirKey(v);
    if (best.has(key) && best.get(key)! <= cost) continue;
    best.set(key, cost);
    const sj = lvl.stationAt[i];
    if (sj >= 0) {
      if (sj === s1i && lvl.stations[sj].ends.includes(entry)) return node.step;
      continue;
    }
    if (!buildable(lvl, i)) continue;
    for (let exit = 0 as Dir; exit < 4; exit++) {
      if (exit === entry) continue;
      const nv = pieceVec(entry, exit);
      if (!turnOk(v, nv)) continue;
      const nx = x + DX[exit], ny = y + DY[exit];
      if (!inBounds(lvl, nx, ny)) continue;
      const extra = edgeCost(edgeId(lvl, x, y, exit));
      if (extra === Infinity) continue;
      const c = PIECE_COST + (lvl.terrain[i] === 'T' ? TREE_COST : 0) + extra;
      const step: SolverStep = { x, y, entry, exit, p: pieceIndex(entry, exit), prev: node.step };
      heap.push({ cost: cost + c, x: nx, y: ny, entry: opp(exit), v: nv, step });
    }
  }
  return undefined;
}

function build(lvl: Level, routes: Routes): Tracks {
  const tracks = new Uint8Array(lvl.w * lvl.h);
  for (const c in routes) for (let s = routes[c]; s; s = s.prev) tracks[s.y * lvl.w + s.x] |= 1 << s.p;
  return tracks;
}

/** Edge -> colours using it. Station ends always belong to their colour. */
function usage(lvl: Level, routes: Routes) {
  const use = new Map<number, Set<string>>();
  const add = (eid: number, c: string) => {
    if (!use.has(eid)) use.set(eid, new Set());
    use.get(eid)!.add(c);
  };
  for (const st of lvl.stations) for (const d of st.ends) add(edgeId(lvl, st.x, st.y, d), st.color);
  for (const c in routes) {
    for (let s = routes[c]; s; s = s.prev) {
      add(edgeId(lvl, s.x, s.y, s.entry), c);
      add(edgeId(lvl, s.x, s.y, s.exit), c);
    }
  }
  return use;
}

function stationEdges(lvl: Level) {
  const owner = new Map<number, string>();
  for (const st of lvl.stations) for (const d of st.ends) owner.set(edgeId(lvl, st.x, st.y, d), st.color);
  return owner;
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
  let cost = trackCost(lvl, build(lvl, routes));
  for (let improved = true; improved;) {
    improved = false;
    for (const c of lvl.colors) {
      const others = without(routes, c);
      const r = route(lvl, c, strictCost(usage(lvl, others), c));
      if (r === undefined) continue;
      const next = { ...others, [c]: r };
      const nc = trackCost(lvl, build(lvl, next));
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
    const r = route(lvl, c, strictCost(usage(lvl, routes), c));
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
  const owner = stationEdges(lvl);
  const hist = new Map<number, number>();
  let present = PIECE_COST / 2;
  let routes: Routes = {};
  for (let round = 0; round < rounds; round++) {
    for (const c of order) {
      const others = without(routes, c);
      const use = usage(lvl, others);
      const r = route(lvl, c, (eid) => {
        const o = owner.get(eid);
        if (o && o !== c) return Infinity;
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
    if (!best || r.cost < best.cost) best = r;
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
    const grid: string[][] = Array.from({ length: size }, () => Array(size).fill('.'));
    // A few blobs of water, woods and houses.
    const blob = (ch: string, n: number, len: number) => {
      for (let b = 0; b < n; b++) {
        let x = pick(size), y = pick(size);
        for (let k = 0; k < len; k++) {
          grid[y][x] = ch;
          const d = pick(4);
          x = Math.min(size - 1, Math.max(0, x + DX[d]));
          y = Math.min(size - 1, Math.max(0, y + DY[d]));
        }
      }
    };
    blob('~', 1 + pick(2), 3 + pick(5));
    blob('T', 2 + pick(3), 2 + pick(4));
    blob('H', pick(3), 1 + pick(3));
    const pairs = 2 + pick(2);
    const letters = 'abcde';
    for (let c = 0; c < pairs; c++) {
      for (let k = 0; k < 2; k++) {
        let x: number, y: number;
        do {
          x = pick(size);
          y = pick(size);
        } while (/[a-e]/i.test(grid[y][x]));
        grid[y][x] = rand() < 0.5 ? letters[c] : letters[c].toUpperCase();
      }
    }
    const def: LevelDef = { name: `Random #${seed}`, map: grid.map((r) => r.join('')) };
    const level = parseLevel(def);
    // Skip boards where a pair is trivially adjacent.
    const tooClose = level.colors.some((c) => {
      const [a, b] = level.pairs[c].map((i) => level.stations[i]);
      return Math.abs(a.x - b.x) + Math.abs(a.y - b.y) < 3;
    });
    if (tooClose || levelProblems(level).length) continue;
    const solution = solve(level);
    if (solution) return { def, level, solution };
  }
}
