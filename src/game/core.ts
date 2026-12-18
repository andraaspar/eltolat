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
//
// Under the surface (layer 0) lie DEPTH layers of earth (layers 1, 2, ...),
// where track runs in tunnels. A tunnel tile holds a single piece, or two
// diagonals on opposite corners: tunnels never cross or join. A tunnel
// entrance is a straight ramp on one tile, from its high edge on one layer to
// the opposite edge on the layer below; it fills that tile on both layers.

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
/** A tunnel piece. */
export const TUNNEL_COST = 150;
/** A tunnel entrance, its ramp included. */
export const PORTAL_COST = 300;

/** Layers of earth under the surface. Layer 0 is the surface, DEPTH the deepest. */
export const DEPTH = 3;
export const LAYERS = DEPTH + 1;
/** Height of an underground layer's track, in height steps. */
export const layerZ = (layer: number) => -1.5 * layer;

/** Mask bit: the tile holds a tunnel entrance going down from this layer, along its straight piece. */
export const RAMP = 64;
/** Mask bit: the entrance's high edge is the straight's second edge (S or W), not its first (N or E). */
export const RAMP_FLIP = 128;
/** The mask of a tunnel entrance whose high edge is `up`. */
export const rampMask = (up: Dir) => RAMP | (up === N || up === S ? 1 : 2) | (up === S || up === W ? RAMP_FLIP : 0);
export const isRamp = (mask: number) => (mask & RAMP) !== 0;
/** The straight piece a tunnel entrance runs along. */
export const rampPiece = (mask: number) => (mask & 2 ? 1 : 0);
/** The high edge of a tunnel entrance, where it meets its own layer. */
export const rampUp = (mask: number): Dir => PIECES[rampPiece(mask)][mask & RAMP_FLIP ? 1 : 0];
/** Underground, a tile holds one piece or two diagonals on opposite corners. */
export const tunnelMaskOk = (mask: number) => (mask & (mask - 1)) === 0 || mask === 0b010100 || mask === 0b101000;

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

/**
 * One bitmask per tile and layer, layer by layer (surface first): bit p set
 * means piece p is laid there; RAMP marks a tunnel entrance.
 */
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
/** Tracks for a level, all layers empty. */
export const emptyTracks = (lvl: Level): Tracks => new Uint8Array(LAYERS * lvl.w * lvl.h);
/** The mask of tile i on the layer above holds a tunnel entrance that comes down into this one. */
export const rampAbove = (lvl: Level, tracks: Tracks, layer: number, i: number) => layer > 0 && isRamp(tracks[(layer - 1) * lvl.w * lvl.h + i]);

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

/** Height of track on `layer` where it crosses edge d of tile (x, y). */
export function trackZ(lvl: Level, H: Heights, layer: number, x: number, y: number, d: Dir): number {
  return layer ? layerZ(layer) : edgeZ(lvl, H, x, y, d);
}

/** The foundation tile i needs for its track, or F_INVALID when the track can't sit on this slope. */
export function tileFoundation(lvl: Level, H: Heights, i: number, mask: number): number {
  return railFoundation(tileSlope(H, lvl.w, i % lvl.w, Math.floor(i / lvl.w)).s, maskToBits(mask));
}

/** Why piece p can't be added to tile i on `layer`, or null if it can. */
export function buildProblem(lvl: Level, s: State, layer: number, i: number, p: number): string | null {
  const m = s.tracks[layer * lvl.w * lvl.h + i];
  if (isRamp(m) || rampAbove(lvl, s.tracks, layer, i)) return 'A tunnel entrance is in the way.';
  if (layer > 0) return tunnelMaskOk(m | (1 << p)) ? null : 'Tunnels can’t cross or join.';
  const t = lvl.terrain[i];
  if (t === '~') return 'Can’t build on water.';
  if (t === 'H') return 'A house is in the way.';
  if (tileFoundation(lvl, s.heights, i, m | (1 << p)) === F_INVALID) return 'Can’t build this piece on that slope.';
  return null;
}

/** Why a tunnel entrance can't go down from tile i on `layer`, or null if it can. */
export function rampProblem(lvl: Level, s: State, layer: number, i: number): string | null {
  if (layer >= DEPTH) return 'Can’t dig any deeper.';
  const wh = lvl.w * lvl.h;
  if (s.tracks[layer * wh + i] || rampAbove(lvl, s.tracks, layer, i)) return 'Clear the tile first.';
  if (s.tracks[(layer + 1) * wh + i]) return 'There is a tunnel in the way below.';
  if (layer > 0) return null;
  const t = lvl.terrain[i];
  if (t === '~') return 'Can’t dig under water from here.';
  if (t === 'H') return 'A house is in the way.';
  if (tileSlope(s.heights, lvl.w, i % lvl.w, Math.floor(i / lvl.w)).s) return 'Tunnel entrances need flat ground.';
  return null;
}

/** Whether the tunnel entrance on tile i of `layer` is laid out right. */
function rampOk(lvl: Level, tracks: Tracks, H: Heights, layer: number, i: number): boolean {
  const wh = lvl.w * lvl.h;
  const m = tracks[layer * wh + i];
  if (m !== rampMask(rampUp(m)) || layer >= DEPTH || tracks[(layer + 1) * wh + i] || rampAbove(lvl, tracks, layer, i)) return false;
  return layer > 0 || (buildable(lvl, i) && !tileSlope(H, lvl.w, i % lvl.w, Math.floor(i / lvl.w)).s);
}

/** Raise (dir 1) or lower (dir -1) the corner (cx, cy): the new state, or why it can't be done. */
export function terraform(lvl: Level, s: State, cx: number, cy: number, dir: 1 | -1): State | string {
  const r = terraformCorner(s.heights, lvl.w, lvl.h, cx, cy, dir);
  if (typeof r === 'string') return r;
  for (const i of r.tiles) {
    const t = lvl.terrain[i];
    if (t === 'H') return 'A house is in the way.';
    if (t === '~') return 'Water is in the way.';
    if (isRamp(s.tracks[i])) return 'Take up the tunnel entrance first.';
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
  /** Tunnel pieces and entrances. */
  tunnels: number;
  total: number;
}

export function costOf(lvl: Level, s: State): CostBreakdown {
  let track = 0, trees = 0, foundations = 0, terraform = 0, tunnels = 0;
  const wh = lvl.w * lvl.h;
  for (let k = 0; k < s.tracks.length; k++) {
    const m = s.tracks[k];
    if (!m) continue;
    const layer = Math.floor(k / wh), i = k % wh;
    if (isRamp(m)) {
      tunnels += PORTAL_COST;
      if (!rampOk(lvl, s.tracks, s.heights, layer, i)) tunnels = Infinity;
      if (layer === 0 && lvl.terrain[i] === 'T') trees += TREE_COST;
      continue;
    }
    if (layer > 0) {
      for (let p = 0; p < 6; p++) if (hasPiece(m, p)) tunnels += TUNNEL_COST;
      if (!tunnelMaskOk(m) || rampAbove(lvl, s.tracks, layer, i)) tunnels = Infinity;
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
  /** Layers at the entry and exit edges: they differ on a tunnel entrance. */
  layer: number;
  exitLayer: number;
  prev: Step | null;
}

/** A train about to enter tile (x, y) on `layer` through edge `entry`, moving along `v`. */
interface Head {
  x: number;
  y: number;
  layer: number;
  entry: Dir;
  v: Vec;
  step: Step | null;
}

/** A train coming onto the map through gate g. */
const arrival = (g: Gate): Head => ({ x: g.x, y: g.y, layer: 0, entry: g.dir, v: [-DX[g.dir] * 2, -DY[g.dir] * 2], step: null });

/** A way through a tile: a piece, or a tunnel entrance from edge a on layer la to edge b on layer lb. */
export interface Link {
  /** (layer * w * h + tile) * 6 + piece, for the layer the piece is stored on. */
  key: number;
  a: Dir;
  b: Dir;
  la: number;
  lb: number;
}

/** The pieces of tile i on `layer`, and with `withAbove` the tunnel entrance coming down into it from the layer above. */
export function linksAt(lvl: Level, tracks: Tracks, layer: number, i: number, withAbove: boolean): Link[] {
  const wh = lvl.w * lvl.h;
  const k = layer * wh + i, m = tracks[k];
  const out: Link[] = [];
  if (isRamp(m)) {
    const up = rampUp(m);
    out.push({ key: k * 6 + rampPiece(m), a: up, b: opp(up), la: layer, lb: layer + 1 });
  } else {
    for (let p = 0; p < 6; p++) if (hasPiece(m, p)) out.push({ key: k * 6 + p, a: PIECES[p][0], b: PIECES[p][1], la: layer, lb: layer });
  }
  if (withAbove && layer > 0 && isRamp(tracks[k - wh])) {
    const ma = tracks[k - wh], up = rampUp(ma);
    out.push({ key: (k - wh) * 6 + rampPiece(ma), a: up, b: opp(up), la: layer - 1, lb: layer });
  }
  return out;
}

/** Where a link that starts at edge `e` on `layer` leads: its other edge and that edge's layer. */
function follow(link: Link, e: Dir, layer: number): [Dir, number] | null {
  if (link.a === e && link.la === layer) return [link.b, link.lb];
  if (link.b === e && link.lb === layer) return [link.a, link.la];
  return null;
}

/**
 * Follow every way a train coming in through gate `gi` could run. Returns the
 * other gates it can leave by (with the last step that got there) and every
 * piece it can run over, as link keys.
 */
export function explore(lvl: Level, tracks: Tracks, gi: number) {
  const seen = new Set<number>();
  const reached = new Map<number, Step>();
  const used = new Set<number>();
  const queue = [arrival(lvl.gates[gi])];
  while (queue.length) {
    const { x, y, layer, entry, v, step } = queue.shift()!;
    for (const link of linksAt(lvl, tracks, layer, y * lvl.w + x, true)) {
      const to = follow(link, entry, layer);
      if (!to) continue;
      const [exit, exitLayer] = to;
      const nv = pieceVec(entry, exit);
      if (!turnOk(v, nv)) continue;
      const key = link.key * 4 + exit;
      if (seen.has(key)) continue;
      seen.add(key);
      used.add(link.key);
      const next: Step = { x, y, entry, exit, layer, exitLayer, prev: step };
      const nx = x + DX[exit], ny = y + DY[exit];
      if (inBounds(lvl, nx, ny)) {
        queue.push({ x: nx, y: ny, layer: exitLayer, entry: opp(exit), v: nv, step: next });
      } else if (exitLayer === 0) {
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
/** How far a train sinks into a tunnel entrance, or rises out of one, in height steps, as seen from either layer. */
export const RAMP_DIP = 1;

/**
 * A point on a train's way: x and y in tiles, its height as seen from its own
 * layer or the one above (za) and from the one below (zb), and its layer.
 * Across a tunnel entrance the layer runs from one whole number to the next,
 * and za and zb differ, so the train can fade into the ground on one layer
 * and out of it on the other.
 */
export type PathPoint = [x: number, y: number, za: number, zb: number, layer: number];

/** A chain of steps as a polyline, from beyond the entry gate to beyond the exit. */
function stepsToPath(lvl: Level, H: Heights, last: Step): PathPoint[] {
  const steps: Step[] = [];
  for (let s: Step | null = last; s; s = s.prev) steps.unshift(s);
  const first = steps[0];
  const at = (x: number, y: number, d: Dir, layer: number, out = 0): PathPoint => {
    const [fx, fy] = edgeMid(x, y, d);
    const z = trackZ(lvl, H, layer, x, y, d);
    return [fx + DX[d] * out, fy + DY[d] * out, z, z, layer];
  };
  const pts: PathPoint[] = [at(first.x, first.y, first.entry, 0, OUTSIDE), at(first.x, first.y, first.entry, 0)];
  for (const s of steps) {
    if (s.layer !== s.exitLayer) {
      // A tunnel entrance: both ends again, with the heights each layer sees.
      const up = Math.min(s.layer, s.exitLayer);
      const upEdge = s.layer === up ? s.entry : s.exit;
      const zu = trackZ(lvl, H, up, s.x, s.y, upEdge), zl = layerZ(up + 1);
      for (const [d, layer] of [[s.entry, s.layer], [s.exit, s.exitLayer]] as const) {
        const [fx, fy] = edgeMid(s.x, s.y, d);
        pts.push(layer === up ? [fx, fy, zu, zl + RAMP_DIP, layer] : [fx, fy, zu - RAMP_DIP, zl, layer]);
      }
    }
    pts.push(at(s.x, s.y, s.exit, s.exitLayer));
  }
  pts.push(at(last.x, last.y, last.exit, 0, OUTSIDE));
  return pts;
}

/** A spot on a layer: x and y in tiles, height in height steps, layer. */
export type Mark = [x: number, y: number, z: number, layer: number];

/**
 * Places where a piece visibly meets the next tile but no train can pass:
 * a 90 degree kink.
 */
export function findBreaks(lvl: Level, s: State): Mark[] {
  const { tracks } = s;
  const breaks = new Map<string, Mark>();
  for (let layer = 0; layer < LAYERS; layer++) {
    for (let y = 0; y < lvl.h; y++) {
      for (let x = 0; x < lvl.w; x++) {
        const i = y * lvl.w + x;
        for (const link of linksAt(lvl, tracks, layer, i, false)) {
          for (const [e, le, o] of [[link.a, link.la, link.b], [link.b, link.lb, link.a]] as const) {
            const v = pieceVec(o, e);
            const nx = x + DX[e], ny = y + DY[e];
            if (!inBounds(lvl, nx, ny)) continue;
            const j = ny * lvl.w + nx;
            const ent = opp(e);
            let touching = false, ok = false;
            for (const other of linksAt(lvl, tracks, le, j, true)) {
              const to = follow(other, ent, le);
              if (!to) continue;
              touching = true;
              if (turnOk(v, pieceVec(ent, to[0]))) ok = true;
            }
            if (touching && !ok) breaks.set(`${le}:${Math.min(i, j)}:${Math.max(i, j)}`, [...edgeMid(x, y, e), trackZ(lvl, s.heights, le, x, y, e), le]);
          }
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
  path: PathPoint[] | null;
}

export interface Analysis {
  routes: RouteStatus[];
  /** Link key ((layer * w * h + tile) * 6 + piece) -> colours whose trains can run over it. */
  pieceColors: Map<number, Set<string>>;
  /** Gates whose line is running. */
  running: Set<number>;
  cost: CostBreakdown;
  breaks: Mark[];
  /** Every route connected and no conflicts, ignoring the budget. */
  connected: boolean;
  won: boolean;
}

export function analyze(lvl: Level, s: State, budget: number): Analysis {
  const pieceColors = new Map<number, Set<string>>();
  const conflict = new Set<string>();
  const paths: Record<string, PathPoint[]> = {};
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
// terraforming, tunnels included. Used to set each level's budget and for the
// "show a solution" button. Not guaranteed optimal, so players may beat it.

interface SolverStep extends Step {
  p: number;
  /** A tunnel entrance's mask, and the layer it is stored on; 0 for a plain piece. */
  ramp: number;
  rampLayer: number;
  prev: SolverStep | null;
}
type Routes = Record<string, SolverStep | null>;

/** A number for edge d of tile (x, y) on `layer`, the same from both tiles that share it. */
function edgeId(lvl: Level, x: number, y: number, d: Dir, layer: number): number {
  const base = layer * 2 * (lvl.w + 1) * (lvl.h + 1);
  if (d === N) return base + (y * lvl.w + x) * 2;
  if (d === S) return base + ((y + 1) * lvl.w + x) * 2;
  if (d === W) return base + (y * (lvl.w + 1) + x) * 2 + 1;
  return base + (y * (lvl.w + 1) + x + 1) * 2 + 1;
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
  const wh = lvl.w * lvl.h;
  const best = new Map<number, number>();
  type Node = Head & { cost: number; step: SolverStep | null; done: boolean };
  const heap = new Heap<Node>();
  heap.push({ ...arrival(lvl.gates[entry]), step: null, cost: 0, done: false });
  /** Where a tunnel entrance may be laid on the surface. */
  const portalGround = (i: number) => buildable(lvl, i) && !tileSlope(lvl.heights, lvl.w, i % lvl.w, Math.floor(i / lvl.w)).s;
  while (heap.size) {
    const node = heap.pop();
    if (node.done) return node.step!;
    const { x, y, layer, entry: ent, v, cost } = node;
    const i = y * lvl.w + x;
    const key = ((layer * wh + i) * 4 + ent) * 9 + dirKey(v);
    if (best.has(key) && best.get(key)! <= cost) continue;
    best.set(key, cost);
    const k = layer * wh + i, m = base[k];
    const above = layer > 0 ? base[k - wh] : 0;
    const go = (ex: Dir, lx: number, p: number, c: number, ramp: number, rampLayer: number) => {
      const nv = pieceVec(ent, ex);
      if (!turnOk(v, nv)) return;
      const extra = edgeCost(edgeId(lvl, x, y, ex, lx));
      if (extra === Infinity) return;
      const step: SolverStep = { x, y, entry: ent, exit: ex, layer, exitLayer: lx, p, ramp, rampLayer, prev: node.step };
      const nx = x + DX[ex], ny = y + DY[ex];
      if (inBounds(lvl, nx, ny)) {
        heap.push({ cost: cost + c + extra, x: nx, y: ny, layer: lx, entry: opp(ex), v: nv, step, done: false });
      } else if (lx === 0 && x === goal.x && y === goal.y && ex === goal.dir && turnOk(nv, outward(ex))) {
        heap.push({ cost: cost + c + extra, x, y, layer: lx, entry: ent, v: nv, step, done: true });
      }
    };
    // Plain pieces.
    if ((layer > 0 || buildable(lvl, i)) && !isRamp(m) && !isRamp(above)) {
      const before = layer === 0 && m ? tileFoundation(lvl, lvl.heights, i, m) : F_NONE;
      for (let ex = 0 as Dir; ex < 4; ex++) {
        if (ex === ent) continue;
        const p = pieceIndex(ent, ex);
        const nm = m | (1 << p);
        let c = TUNNEL_COST;
        if (layer === 0) {
          const f = tileFoundation(lvl, lvl.heights, i, nm);
          if (f === F_INVALID) continue;
          c = PIECE_COST + (lvl.terrain[i] === 'T' && !m ? TREE_COST : 0) + (f !== F_NONE && before === F_NONE ? FOUNDATION_COST : 0);
        } else if (!tunnelMaskOk(nm)) continue;
        go(ex, layer, p, c, 0, 0);
      }
    }
    const ex = opp(ent);
    // Down a tunnel entrance laid on this layer, high edge first.
    if (layer < DEPTH) {
      const rm = rampMask(ent);
      if ((m === 0 || m === rm) && !base[k + wh] && !isRamp(above) && (layer > 0 || portalGround(i))) {
        go(ex, layer + 1, rampPiece(rm), PORTAL_COST + (layer === 0 && lvl.terrain[i] === 'T' && !m ? TREE_COST : 0), rm, layer);
      }
    }
    // Up a tunnel entrance laid on the layer above.
    if (layer > 0) {
      const rm = rampMask(ex);
      const higher = layer > 1 ? base[k - 2 * wh] : 0;
      if (!m && (above === 0 || above === rm) && !isRamp(higher) && (layer > 1 || portalGround(i))) {
        go(ex, layer - 1, rampPiece(rm), PORTAL_COST + (layer === 1 && lvl.terrain[i] === 'T' && !above ? TREE_COST : 0), rm, layer - 1);
      }
    }
  }
  return undefined;
}

function build(lvl: Level, routes: Routes): Tracks {
  const tracks = emptyTracks(lvl);
  const wh = lvl.w * lvl.h;
  for (const c in routes) {
    for (let s = routes[c]; s; s = s.prev) {
      const i = s.y * lvl.w + s.x;
      if (s.ramp) {
        const k = s.rampLayer * wh + i;
        // Two different things on one tile make an invalid mask, which costs Infinity.
        tracks[k] = tracks[k] && tracks[k] !== s.ramp ? 255 : s.ramp;
      } else {
        const k = s.layer * wh + i;
        tracks[k] = isRamp(tracks[k]) ? 255 : tracks[k] | (1 << s.p);
      }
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
      add(edgeId(lvl, s.x, s.y, s.entry, s.layer), c);
      add(edgeId(lvl, s.x, s.y, s.exit, s.exitLayer), c);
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
