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
//
// Bridges follow OpenTTD too (CmdBuildBridge): two heads in a row or column
// at the same height, a level deck one step above them, and nothing under it
// higher than the heads. A head on flat ground (or a foundation levelled flat)
// is a ramp up to the deck; a head on a slope falling towards the bridge is
// level with the deck. Unlike OpenTTD there is one kind of bridge, which
// trains cross at full speed. Its price follows its length and how far its
// deck is above the land under it, and is higher over water (see bridgeShape); its look follows its
// length (see bridgeLook).
//
// Streets go further than OpenTTD: trains may run along a paved town street,
// in rails set into the paving, as long as they follow the road. A train can
// also cross a straight street at a level crossing, as in OpenTTD.

import {
  applyFoundation,
  F_INCLINED_X,
  F_INCLINED_Y,
  F_INVALID,
  F_LEVELED,
  F_NONE,
  fixHeights,
  isOneCornerRaised,
  isSteep,
  maskToBits,
  MAX_HEIGHT,
  railFoundation,
  SLOPE_FLAT,
  SLOPE_NE,
  SLOPE_NW,
  SLOPE_SE,
  SLOPE_SW,
  terraformCorner,
  tileCorners,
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
/** Clearing a wooded tile (trees or cacti), once per tile. */
export const TREE_COST = 50;
/** Clearing a tile of farmland, once per tile. */
export const FIELD_COST = 100;
/** A tile whose track needs a foundation, once per tile. */
export const FOUNDATION_COST = 50;
/** Moving one corner of land one step up or down. */
export const TERRAFORM_COST = 50;
/** Each tile of a tunnel, both entrances included. */
export const TUNNEL_COST = 150;
/** Each tile of a bridge, its heads included, with their track and foundations and the trees under it cleared. See bridgeShape. */
export const BRIDGE_TILE_COST = 200;
/** Each step of height between the deck and the land under it, on each tile between the heads. */
export const BRIDGE_DEPTH_COST = 50;
/** Each tile of a bridge between its heads that is over water, on top of the rest. */
export const BRIDGE_WATER_COST = 100;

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
/** A tile's terrain: see parseLevel for the legend. */
export type Terrain = '.' | ',' | 'T' | 'Y' | 'F' | '~' | 'H' | '#' | '=' | '^';
/**
 * OpenTTD's climates: temperate; arctic (sub-arctic), where the land above
 * the snow line is under snow; and tropic (sub-tropical), with desert.
 */
export type Climate = 'temperate' | 'arctic' | 'tropic';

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
  /** OpenTTD's climate: temperate if left out. */
  climate?: Climate;
  /** In the arctic, the snow line, in height steps: see snowDensity. 3 if left out. */
  snowLine?: number;
  /** Ships sailing for show, each on the body of water holding its tile: see src/game/ships.ts. */
  ships?: ShipDef[];
  /**
   * The solver's answer, worked out ahead of time by `npm run solve-levels`
   * (see encodeSolution), so the game needn't solve the level as it loads.
   * It sets the budget unless `budget` does, and "Show a solution" lays it.
   */
  solution?: SolutionDef;
}

/** A solution as stored with a level: see encodeSolution. */
export interface SolutionDef {
  cost: number;
  /** One row per row of tiles, two hex digits per tile: the tile's track mask (see Tracks). */
  tracks: string[];
  /** Bridges by the tile indices of their heads. */
  bridges?: BridgeDef[];
}

/** OpenTTD's ships: the Yate cargo ship, the MPS oil tanker, the MPS passenger ferry and the Bakewell 300 hovercraft. */
export type ShipKind = 'cargo' | 'tanker' | 'ferry' | 'hovercraft';

/** A ship for show, sailing on the water that tile (x, y) is part of. Its kind is picked for the water if left out. */
export interface ShipDef {
  x: number;
  y: number;
  kind?: ShipKind;
}

export interface Level {
  name: string;
  hint: string;
  w: number;
  h: number;
  terrain: Terrain[];
  climate: Climate;
  /** The snow line, in the arctic. */
  snowLine: number;
  /** The ground as the level starts. */
  heights: Heights;
  gates: Gate[];
  /** Boundary edge key (see edgeKey) -> gate index. */
  gateAt: Map<number, number>;
  colors: string[];
  /** Colour -> indices of its entry and exit gates. */
  pairs: Record<string, { entry: number; exit: number }>;
  /** For each street tile, the edges its road runs to: bit d for direction d. 0 off the streets. */
  roads: Uint8Array;
  budget?: number;
  ships: ShipDef[];
}

/** One bitmask per tile: bit p set means piece p is laid there; TUNNEL marks a tunnel entrance. */
export type Tracks = Uint8Array;

/** Mask bit of a tunnel entrance. Its mask also holds the straight piece the tunnel runs along. */
export const TUNNEL = 64;
export const isTunnel = (mask: number) => (mask & TUNNEL) !== 0;
/** The straight piece along direction d. */
export const straightPiece = (d: Dir) => (d === N || d === S ? 0 : 1);
export const tunnelMask = (d: Dir) => TUNNEL | (1 << straightPiece(d));
/** Mask bit of a bridge head. Its mask also holds the straight piece the bridge runs along. */
export const BRIDGE = 128;
export const isBridge = (mask: number) => (mask & BRIDGE) !== 0;
export const bridgeMask = (d: Dir) => BRIDGE | (1 << straightPiece(d));
/** A tunnel entrance or a bridge head: the end of a link, which holds nothing else. */
export const isLinkEnd = (mask: number) => (mask & (TUNNEL | BRIDGE)) !== 0;

/** A bridge as the player built it: its heads, a < b in one row or column. */
export interface BridgeDef {
  a: number;
  b: number;
}

/** What the player changes: the track, the bridges and the ground. */
export interface State {
  tracks: Tracks;
  heights: Heights;
  bridges: readonly BridgeDef[];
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
export const buildable = (lvl: Level, i: number) => '.,TYF='.includes(lvl.terrain[i]);
/** A paved town street: track on it must follow the road (see streetProblem). */
export const isStreet = (t: Terrain) => t === '=';
/** Where a tunnel entrance or a bridge head can go: not on a street. */
export const linkable = (lvl: Level, i: number) => buildable(lvl, i) && !isStreet(lvl.terrain[i]);
/** Road masks of the two straight roads: along N-S and along E-W. */
const ROAD_NS = (1 << N) | (1 << S), ROAD_EW = (1 << E) | (1 << W);

/**
 * Why track `mask` can't lie on street tile i with heights H, or null if it
 * can. Each piece must run along the road, joining two edges the road runs
 * to, or cross a straight road on flat land at a level crossing.
 */
export function streetProblem(lvl: Level, H: Heights, i: number, mask: number): string | null {
  const road = lvl.roads[i];
  for (let p = 0; p < 6; p++) {
    if (!hasPiece(mask, p)) continue;
    const [a, b] = PIECES[p];
    if (road & (1 << a) && road & (1 << b)) continue;
    const across = p === 0 ? ROAD_EW : p === 1 ? ROAD_NS : -1;
    if (road === across) {
      if (tileSlope(H, lvl.w, i % lvl.w, Math.floor(i / lvl.w)).s !== SLOPE_FLAT) return 'A level crossing needs flat land.';
      continue;
    }
    return 'Track on a street must follow the road, or cross it straight.';
  }
  return null;
}
/** A house or a city building: nothing can be built on it or over it. */
export const isBuilding = (t: Terrain) => t === 'H' || t === '#';
/** What stands on terrain t so that nothing can be built on or over it, nor the land moved, or null: a building or a crag. */
const obstacle = (t: Terrain): string | null => (isBuilding(t) ? 'A building is in the way.' : t === '^' ? 'Rock is in the way.' : null);
/** What clearing tile i to lay track costs: trees, cacti and farmland. */
export const clearCost = (lvl: Level, i: number) => {
  const t = lvl.terrain[i];
  return t === 'T' || t === 'Y' ? TREE_COST : t === 'F' ? FIELD_COST : 0;
};
/**
 * In the tropics, whether tile i is desert, as OpenTTD's tropic zones: open
 * land (.) and cacti (Y). Everything else is the normal zone: grass (,),
 * rainforest trees (T), farmland, towns and water.
 */
export const isDesert = (lvl: Level, i: number) => lvl.climate === 'tropic' && (lvl.terrain[i] === '.' || lvl.terrain[i] === 'Y');
/**
 * OpenTTD's snow on clear land and trees in the arctic (TileLoopClearAlps):
 * none below one step under the snow line (-1), then a quarter (0) to all
 * (3) of the ground, by the height of the tile's lowest corner.
 */
export function snowDensity(lvl: Level, z: number): number {
  if (lvl.climate !== 'arctic') return -1;
  const k = z - lvl.snowLine + 1;
  return k < 0 ? -1 : Math.min(k, 3);
}

// ---------------------------------------------------------------------------
// Levels

/**
 * Level map legend, inside the border:
 *   .  open land: grass, snow above the snow line, desert in the tropics
 *   ,  grass (in the tropics, the land that isn't desert)
 *   T  trees (cost extra to clear)     Y  cacti, in the desert (as trees)
 *   F  farmland (costs more to clear)  ~  water
 *   H  house                           #  city building (neither can be built on)
 *   ^  crag: bare rock on any slope, which can't be built on, bridged or moved,
 *      only tunnelled under
 *   =  paved street: its road joins the streets next to it, and where it
 *      ends it runs on straight to the far edge of the tile
 * On the border, a-e mark where trains of a colour come in, A-E where they leave,
 * and = where a street runs on off the map. A street also runs out to a gate
 * beside it.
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
        if (!'.,TYF~H#=^'.includes(ch)) throw new Error(`Level ${def.name}: unknown tile '${ch}'`);
        if (ch === 'Y' && def.climate !== 'tropic') throw new Error(`Level ${def.name}: cacti grow in the tropics only`);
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
  // Each street's road runs to the streets beside it, and off the map where the border has = or a gate.
  const roads = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (terrain[y * w + x] !== '=') continue;
      for (let d = 0 as Dir; d < 4; d++) {
        const nx = x + DX[d], ny = y + DY[d];
        const inside = nx >= 0 && ny >= 0 && nx < w && ny < h;
        if (inside ? terrain[ny * w + nx] === '=' : /[=a-e]/i.test(rows[ny + 1][nx + 1])) roads[y * w + x] |= 1 << d;
      }
      // A street that ends here runs on straight to the far edge of the tile, where the town ends.
      const r = roads[y * w + x];
      if (r && !(r & (r - 1))) roads[y * w + x] |= 1 << opp((31 - Math.clz32(r)) as Dir);
    }
  }
  const climate = def.climate ?? 'temperate';
  if (def.snowLine !== undefined && climate !== 'arctic') throw new Error(`Level ${def.name}: a snow line is for the arctic`);
  return { name: def.name, hint: def.hint ?? '', w, h, terrain, climate, snowLine: def.snowLine ?? 3, heights, gates, gateAt, colors, pairs, roads, budget: def.budget, ships: def.ships ?? [] };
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
      if ((t === '~' || isBuilding(t)) && tileSlope(lvl.heights, lvl.w, x, y).s) out.push(`${t === '~' ? 'water' : 'house'} at ${x},${y} is not flat`);
      if (isStreet(t)) {
        // As OpenTTD's town roads without foundations: flat, or a straight road straight up a slope.
        const road = lvl.roads[y * lvl.w + x];
        const slope = tileSlope(lvl.heights, lvl.w, x, y).s, up = inclinedDir(slope);
        if (slope && (up === -1 || road !== (up & 1 ? ROAD_EW : ROAD_NS))) out.push(`street at ${x},${y} is on a slope it can't climb`);
        if (!road) out.push(`street at ${x},${y} leads nowhere`);
      }
    }
  }
  for (const ship of lvl.ships) {
    if (!inBounds(lvl, ship.x, ship.y) || lvl.terrain[ship.y * lvl.w + ship.x] !== '~') out.push(`ship at ${ship.x},${ship.y} is not on water`);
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
  kind: 'tunnel';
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
    return { kind: 'tunnel', a: i, b: j, dir, z: start.z, tiles };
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
  // What stands on the tile says more than the shape of its land.
  const here = obstacle(lvl.terrain[i]) ?? (lvl.terrain[i] === '~' ? 'Can’t build on water.' : null);
  if (here) return here;
  const t = tunnelFrom(lvl, s.heights, i);
  if (typeof t === 'string') return t;
  for (const end of [t.a, t.b]) {
    const blocked = obstacle(lvl.terrain[end]);
    if (blocked) return blocked;
    if (lvl.terrain[end] === '~') return 'Can’t build on water.';
    if (isStreet(lvl.terrain[end])) return 'A tunnel can’t start in a street.';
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
      linkable(lvl, t.a) &&
      linkable(lvl, t.b) &&
      !underWater(lvl, t) &&
      tunnels.every((u, n) => n === k || !tunnelsClash(t, u)),
  );
}

// ---------------------------------------------------------------------------
// Bridges

/** OpenTTD's default max_bridge_length and max_bridge_height settings. */
const MAX_BRIDGE_LENGTH = 64;
const MAX_BRIDGE_HEIGHT = 12;

/**
 * Which of OpenTTD's rail bridge types (by its index in _orig_bridge, as in
 * bridges.json) a bridge looks like, by the tiles between its heads: the
 * steel girder for short ones, and the yellow steel suspension bridge for
 * longer ones, from the shortest that OpenTTD lets it span. Only the look is
 * OpenTTD's: trains cross every bridge at full speed.
 */
export const bridgeLook = (length: number) => (length <= 2 ? 9 : 5);

/** A bridge head: its foundation, the slope on top (flat for a ramp, inclined for a level head) and the height on top. */
export interface BridgeHead {
  f: number;
  s: number;
  z: number;
}

export interface Bridge extends BridgeDef {
  kind: 'bridge';
  /** Which of OpenTTD's bridges it looks like: see bridgeLook. */
  look: number;
  /** The way from a to b: E or S. */
  dir: Dir;
  /** Height of the track on the deck: one step above the heads. */
  z: number;
  /** Every tile, a and b included, from a to b. */
  tiles: number[];
  /** Tiles between the heads. */
  length: number;
  /** What it costs: see bridgeShape. */
  cost: number;
  heads: [BridgeHead, BridgeHead];
}

/** A tunnel or a bridge: track that leaves the ground at one end and comes back at the other. */
export type Link = Tunnel | Bridge;

/** OpenTTD's GetBridgeFoundation for a head whose bridge goes in direction d. */
export function bridgeFoundation(s: number, d: Dir): number {
  // OpenTTD's X axis is the game's N-S.
  const alongX = d === N || d === S;
  if (s === SLOPE_FLAT || ((s === SLOPE_NE || s === SLOPE_SW) && alongX) || ((s === SLOPE_NW || s === SLOPE_SE) && !alongX)) return F_NONE;
  if (isSteep(s) || isOneCornerRaised(s)) return alongX ? F_INCLINED_X : F_INCLINED_Y;
  return F_LEVELED;
}

/**
 * OpenTTD's CheckBridgeSlope: the head on tile i of a bridge going in
 * direction d from it, or null where the land slopes the wrong way. A head
 * must end up flat (a ramp) or sloping up away from the bridge (level).
 */
export function bridgeHead(lvl: { w: number }, H: Heights, i: number, d: Dir): BridgeHead | null {
  const t = tileSlope(H, lvl.w, i % lvl.w, Math.floor(i / lvl.w));
  const f = bridgeFoundation(t.s, d);
  const top = applyFoundation(f, t.s);
  if (top.s !== SLOPE_FLAT && inclinedDir(top.s) !== opp(d)) return null;
  return { f, s: top.s, z: t.z + top.dz };
}

/**
 * OpenTTD's CmdBuildBridge, as far as the land goes: the bridge with heads on
 * tiles i and j, or why there can't be one there. It costs BRIDGE_TILE_COST
 * for each of its tiles, heads included, and on each tile between the heads
 * BRIDGE_DEPTH_COST for each step the deck is above the lowest corner of the
 * land there and BRIDGE_WATER_COST more if that tile is water. A head on
 * farmland clears it at FIELD_COST; farmland under the deck stays.
 */
export function bridgeShape(lvl: Level, H: Heights, i: number, j: number): Bridge | string {
  if (i === j) return 'Can’t start and end in the same spot.';
  const [a, b] = i < j ? [i, j] : [j, i];
  const ax = a % lvl.w, ay = Math.floor(a / lvl.w), bx = b % lvl.w, by = Math.floor(b / lvl.w);
  if (ax !== bx && ay !== by) return 'Start and end must be in line.';
  const dir: Dir = ay === by ? E : S;
  const length = bx - ax + by - ay - 1;
  if (length > MAX_BRIDGE_LENGTH) return 'Bridge too long.';
  const ha = bridgeHead(lvl, H, a, dir), hb = bridgeHead(lvl, H, b, opp(dir));
  // OpenTTD compares the heights first, with whatever foundation each head gets.
  const za = ha?.z ?? tileSlope(H, lvl.w, ax, ay).z, zb = hb?.z ?? tileSlope(H, lvl.w, bx, by).z;
  if (za !== zb) return 'Bridge heads not at the same level.';
  if (!ha || !hb) return 'Land sloped in wrong direction.';
  const tiles = Array.from({ length: length + 2 }, (_, k) => (ay + DY[dir] * k) * lvl.w + ax + DX[dir] * k);
  let cost = tiles.length * BRIDGE_TILE_COST;
  for (const end of [a, b]) if (lvl.terrain[end] === 'F') cost += FIELD_COST;
  for (const k of tiles.slice(1, -1)) {
    const x = k % lvl.w, y = Math.floor(k / lvl.w);
    if (Math.max(...tileCorners(H, lvl.w, x, y)) > za) return 'Bridge is too low for the terrain.';
    const ground = tileSlope(H, lvl.w, x, y).z;
    if (za >= ground + MAX_BRIDGE_HEIGHT) return 'Bridge is too high for this terrain.';
    cost += (za + 1 - ground) * BRIDGE_DEPTH_COST + (lvl.terrain[k] === '~' ? BRIDGE_WATER_COST : 0);
  }
  return { kind: 'bridge', a, b, look: bridgeLook(length), dir, z: za + 1, tiles, length, cost, heads: [ha, hb] };
}

/** The bridges built, worked out from their definitions; one whose land no longer allows it comes out as a string. */
export function bridgesOf(lvl: Level, s: State): Bridge[] {
  const out: Bridge[] = [];
  for (const d of s.bridges) {
    const b = bridgeShape(lvl, s.heights, d.a, d.b);
    if (typeof b !== 'string') out.push(b);
  }
  return out;
}

/** The bridge over tile i, not counting its heads, if any. */
export const bridgeOver = (bridges: readonly Bridge[], i: number) => bridges.find((b) => b.tiles.includes(i) && i !== b.a && i !== b.b);

/**
 * Why bridge `br` can't be built among what is already there, or null if it
 * can: its heads need clear land that no other bridge passes over along the
 * same axis or at the same height, and nothing under it may be a house, a crag or
 * another bridge, or a bridge head along the same axis or as high as it.
 * `others` are the other bridges; with `built`, br itself stands already.
 */
export function bridgeProblem(lvl: Level, s: State, br: Bridge, others: readonly Bridge[], built = false): string | null {
  for (const end of [br.a, br.b]) {
    const blocked = obstacle(lvl.terrain[end]);
    if (blocked) return blocked;
    if (lvl.terrain[end] === '~') return 'Can’t build on water.';
    if (isStreet(lvl.terrain[end])) return 'A bridge can’t start in a street.';
    if (built ? s.tracks[end] !== bridgeMask(br.dir) : s.tracks[end]) return end === br.a ? 'Clear the tile first.' : 'Clear the tile at the other end first.';
  }
  const axis = (d: Dir) => d & 1;
  for (const end of [br.a, br.b]) {
    const over = bridgeOver(others, end);
    if (over && (axis(over.dir) === axis(br.dir) || over.z === br.z)) return 'Must demolish bridge first.';
  }
  for (const k of br.tiles.slice(1, -1)) {
    if (bridgeOver(others, k)) return 'Must demolish bridge first.';
    const blocked = obstacle(lvl.terrain[k]);
    if (blocked) return blocked;
    const head = others.find((o) => o.a === k || o.b === k);
    if (head && (axis(head.dir) === axis(br.dir) || br.z <= head.z)) return 'Must demolish bridge first.';
  }
  return null;
}

/** Why no bridge at all can have a head on tile i because of what is on it, or null if one might. */
export function bridgeHeadProblem(lvl: Level, s: State, i: number): string | null {
  const t = lvl.terrain[i];
  const blocked = obstacle(t);
  if (blocked) return blocked;
  if (t === '~') return 'Can’t build on water.';
  if (isStreet(t)) return 'A bridge can’t start in a street.';
  return s.tracks[i] ? 'Clear the tile first.' : null;
}

/** Why a bridge from tile i, tapped first, to tile j can't be built, or null if it can. */
export function newBridgeProblem(lvl: Level, s: State, i: number, j: number): string | null {
  const br = bridgeShape(lvl, s.heights, i, j);
  if (typeof br === 'string') return br;
  return bridgeHeadProblem(lvl, s, j) ?? bridgeProblem(lvl, s, br, bridgesOf(lvl, s));
}

/** Bridges whose definitions, masks and land are all right. */
function bridgesOk(lvl: Level, s: State, bridges: Bridge[]): boolean {
  let ends = 0;
  for (let i = 0; i < s.tracks.length; i++) if (isBridge(s.tracks[i])) ends++;
  if (bridges.length !== s.bridges.length || ends !== bridges.length * 2) return false;
  return bridges.every((b, k) => bridgeProblem(lvl, s, b, bridges.filter((_, n) => n !== k), true) === null);
}

/** The foundation tile i needs for its track, or F_INVALID when the track can't sit on this slope. */
export function tileFoundation(lvl: Level, H: Heights, i: number, mask: number): number {
  if (lvl.roads[i] && streetProblem(lvl, H, i, mask)) return F_INVALID;
  return railFoundation(tileSlope(H, lvl.w, i % lvl.w, Math.floor(i / lvl.w)).s, maskToBits(mask));
}

/** Why piece p can't be added to tile i, or null if it can. */
export function buildProblem(lvl: Level, s: State, i: number, p: number): string | null {
  if (isTunnel(s.tracks[i])) return 'A tunnel entrance is in the way.';
  if (isBridge(s.tracks[i])) return 'A bridge ramp is in the way.';
  const t = lvl.terrain[i];
  if (t === '~') return 'Can’t build on water.';
  const blocked = obstacle(t);
  if (blocked) return blocked;
  if (isStreet(t)) {
    const problem = streetProblem(lvl, s.heights, i, s.tracks[i] | (1 << p));
    if (problem) return problem;
  }
  if (tileFoundation(lvl, s.heights, i, s.tracks[i] | (1 << p)) === F_INVALID) return 'Can’t build this piece on that slope.';
  return null;
}

/** Raise (dir 1) or lower (dir -1) the corner (cx, cy): the new state, or why it can't be done. */
export function terraform(lvl: Level, s: State, cx: number, cy: number, dir: 1 | -1): State | string {
  const r = terraformCorner(s.heights, lvl.w, lvl.h, cx, cy, dir);
  if (typeof r === 'string') return r;
  const tunnels = tunnelsOf(lvl, s);
  const bridges = bridgesOf(lvl, s);
  for (const i of r.tiles) {
    const t = lvl.terrain[i];
    const blocked = obstacle(t);
    if (blocked) return blocked;
    if (t === '~') return 'Water is in the way.';
    if (isStreet(t)) return 'A street is in the way.';
    if (isTunnel(s.tracks[i])) return 'Take up the tunnel first.';
    const x = i % lvl.w, y = Math.floor(i / lvl.w);
    if (isBridge(s.tracks[i])) {
      // As OpenTTD with autoslope: a bridge head stays if the top of its foundation doesn't move.
      const br = bridges.find((b) => b.a === i || b.b === i);
      const d = br && (i === br.a ? br.dir : opp(br.dir));
      const before = br && bridgeHead(lvl, s.heights, i, d!), after = br && bridgeHead(lvl, r.heights, i, d!);
      if (!before || !after || before.z !== after.z || before.s !== after.s) return 'Must demolish bridge first.';
      continue;
    }
    // As OpenTTD: the land under a bridge can't come up to the bridge.
    const over = bridgeOver(bridges, i);
    if (over && dir > 0 && Math.max(...tileCorners(r.heights, lvl.w, x, y)) >= over.z) return 'Must demolish bridge first.';
    // As OpenTTD: the land over a tunnel can't come down to the tunnel's height.
    const z = tileSlope(r.heights, lvl.w, x, y).z;
    if (over && dir < 0 && over.z > z + MAX_BRIDGE_HEIGHT) return 'Afterwards the bridge above it would be too high.';
    if (dir < 0 && tunnels.some((u) => u.z >= z && u.tiles.includes(i))) return 'Excavation would damage the tunnel.';
    const bits = maskToBits(s.tracks[i]);
    if (!bits) continue;
    const a = tileSlope(s.heights, lvl.w, x, y), b = tileSlope(r.heights, lvl.w, x, y);
    if (!trackSurvives(bits, a.z, a.s, b.z, b.s)) return 'Take up the track there first.';
  }
  return { tracks: s.tracks, heights: r.heights, bridges: s.bridges };
}

export interface CostBreakdown {
  track: number;
  /** Clearing trees, cacti and farmland. */
  clearing: number;
  foundations: number;
  terraform: number;
  tunnels: number;
  bridges: number;
  total: number;
}

export function costOf(lvl: Level, s: State): CostBreakdown {
  let track = 0, clearing = 0, foundations = 0, terraform = 0;
  const all = tunnelsOf(lvl, s);
  let tunnels = all.reduce((sum, t) => sum + t.tiles.length * TUNNEL_COST, 0);
  if (!tunnelsOk(lvl, s, all)) tunnels = Infinity;
  const spans = bridgesOf(lvl, s);
  let bridges = spans.reduce((sum, b) => sum + b.cost, 0);
  if (!bridgesOk(lvl, s, spans)) bridges = Infinity;
  // Trees and farmland are cleared, once, wherever track is laid; a bridge clears its own tiles, which its price covers.
  const bridged = new Set(spans.flatMap((b) => b.tiles));
  for (let i = 0; i < s.tracks.length; i++) if (s.tracks[i] && !bridged.has(i)) clearing += clearCost(lvl, i);
  for (let i = 0; i < s.tracks.length; i++) {
    const m = s.tracks[i];
    if (!m || isLinkEnd(m)) continue;
    for (let p = 0; p < 6; p++) if (hasPiece(m, p)) track += PIECE_COST;
    const f = tileFoundation(lvl, s.heights, i, m);
    if (f === F_INVALID) foundations = Infinity;
    else if (f !== F_NONE) foundations += FOUNDATION_COST;
  }
  for (let i = 0; i < s.heights.length; i++) terraform += Math.abs(s.heights[i] - lvl.heights[i]) * TERRAFORM_COST;
  return { track, clearing, foundations, terraform, tunnels, bridges, total: track + clearing + foundations + terraform + tunnels + bridges };
}

// ---------------------------------------------------------------------------
// Trains

/** One piece a train ran along, linked back to where it came from. */
interface Step {
  x: number;
  y: number;
  entry: Dir;
  exit: Dir;
  /** Through a tunnel or over a bridge: the far end, which the train leaves by `exit`. */
  link?: Link;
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

/** The other end of a tunnel or bridge from its end i: its tile, and the way trains come out of it. */
export function linkExit(t: Link, i: number): { j: number; out: Dir } {
  return i === t.a ? { j: t.b, out: t.dir } : { j: t.a, out: opp(t.dir) };
}
/** The way into a tunnel or onto a bridge at its end i. */
export const linkIn = (t: Link, i: number): Dir => (i === t.a ? t.dir : opp(t.dir));
/** Key of a tunnel or bridge in Analysis.pieceColors, as if it were a piece on its first end. */
export const linkKey = (t: Link) => t.a * 6 + straightPiece(t.dir);

/** Where a train entering tile i by edge `entry` can go: [exit edge, tile it leaves from, key, link?]. */
function moves(tracks: Tracks, links: Map<number, Link>, i: number, entry: Dir): [Dir, number, number, Link?][] {
  const mask = tracks[i];
  if (isLinkEnd(mask)) {
    const t = links.get(i);
    if (!t || entry !== opp(linkIn(t, i))) return [];
    const { j, out } = linkExit(t, i);
    return [[out, j, linkKey(t), t]];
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
export function explore(lvl: Level, s: State, links: Map<number, Link>, gi: number) {
  const { tracks, heights } = s;
  const seen = new Set<number>();
  const reached = new Map<number, Step>();
  const used = new Set<number>();
  const queue = gateMeets(lvl, heights, lvl.gates[gi]) ? [arrival(lvl.gates[gi])] : [];
  while (queue.length) {
    const { x, y, entry, v, step } = queue.shift()!;
    const i = y * lvl.w + x;
    for (const [exit, j, key, link] of moves(tracks, links, i, entry)) {
      const nv = link ? outward(exit) : pieceVec(entry, exit);
      if (!turnOk(v, nv)) continue;
      if (seen.has(key * 4 + exit)) continue;
      seen.add(key * 4 + exit);
      used.add(key);
      const next: Step = { x, y, entry, exit, link, prev: step };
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
  /** For each point after the first, the piece the way to it runs over (tile * 6 + piece, linkKey in tunnels and on bridges), or -1. */
  pieces: number[];
}

/** Height of the track where it crosses the outer edge of a bridge head, and where it meets the deck. */
export const headOuterZ = (h: BridgeHead) => (h.s === SLOPE_FLAT ? h.z : h.z + 1);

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
    const t = s.link;
    if (t?.kind === 'tunnel') {
      // Straight and level from portal to portal, at the tunnel's height.
      const j = linkExit(t, s.y * lvl.w + s.x).j;
      const jx = j % lvl.w, jy = Math.floor(j / lvl.w);
      const back = opp(s.exit);
      push(linkKey(t), at(s.x, s.y, s.entry, 0, t.z, 0), at(s.x, s.y, s.exit, 0, t.z, 1), at(jx, jy, back, 0, t.z, 1), at(jx, jy, s.exit, 0, t.z, 0));
      end = [jx, jy];
      push(-1, at(end[0], end[1], s.exit));
    } else if (t) {
      // Up the ramp (or level from the slope), along the deck, and down again.
      const i = s.y * lvl.w + s.x, j = linkExit(t, i).j;
      const jx = j % lvl.w, jy = Math.floor(j / lvl.w);
      const [hi, hj] = i === t.a ? t.heads : [t.heads[1], t.heads[0]];
      const lift = (p: PathPoint, z: number): PathPoint => [p[0], p[1], z, -1, 0];
      push(linkKey(t), lift(at(s.x, s.y, s.entry), headOuterZ(hi)), lift(at(s.x, s.y, s.exit), t.z));
      push(linkKey(t), lift(at(jx, jy, opp(s.exit)), t.z), lift(at(jx, jy, s.exit), headOuterZ(hj)));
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
export function findBreaks(lvl: Level, s: State, links: Map<number, Link>): Point3[] {
  const { tracks } = s;
  const breaks = new Map<string, Point3>();
  for (let y = 0; y < lvl.h; y++) {
    for (let x = 0; x < lvl.w; x++) {
      const i = y * lvl.w + x;
      const m = tracks[i];
      // Each way out of this tile, with the heading of a train leaving by it.
      const ends: [Dir, Vec][] = [];
      if (isLinkEnd(m)) {
        const t = links.get(i);
        if (t) ends.push([opp(linkIn(t, i)), outward(opp(linkIn(t, i)))]);
      } else {
        for (let p = 0; p < 6; p++) if (hasPiece(m, p)) for (const e of PIECES[p]) ends.push([e, pieceVec(otherEnd(p, e), e)]);
      }
      for (const [e, v] of ends) {
        const nx = x + DX[e], ny = y + DY[e];
        if (!inBounds(lvl, nx, ny)) continue;
        const j = ny * lvl.w + nx;
        const ent = opp(e);
        let touching = false, ok = false;
        for (const [exit, , , link] of moves(tracks, links, j, ent)) {
          touching = true;
          if (turnOk(v, link ? outward(exit) : pieceVec(ent, exit))) ok = true;
        }
        if (touching && !ok) breaks.set(`${Math.min(i, j)}:${Math.max(i, j)}`, [...edgeMid(x, y, e), edgeZ(lvl, s.heights, x, y, e)]);
      }
    }
  }
  for (const g of lvl.gates) {
    if (gateMeets(lvl, s.heights, g) || !moves(tracks, links, g.y * lvl.w + g.x, g.dir).length) continue;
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
  /** tile * 6 + piece (see linkKey for tunnels and bridges) -> colours whose trains can run over it. */
  pieceColors: Map<number, Set<string>>;
  /** Gates whose line is running. */
  running: Set<number>;
  cost: CostBreakdown;
  breaks: Point3[];
  /** Tunnel by entrance tile. */
  tunnels: Map<number, Tunnel>;
  /** The bridges, and each by its heads. */
  bridges: Bridge[];
  bridgeAt: Map<number, Bridge>;
  /** Every route connected and no conflicts, ignoring the budget. */
  connected: boolean;
  won: boolean;
}

export function analyze(lvl: Level, s: State, budget: number): Analysis {
  const pieceColors = new Map<number, Set<string>>();
  const conflict = new Set<string>();
  const paths: Record<string, TrainPath> = {};
  const tunnels = tunnelPartners(lvl, s);
  const bridges = bridgesOf(lvl, s);
  const bridgeAt = new Map<number, Bridge>();
  for (const b of bridges) bridgeAt.set(b.a, b).set(b.b, b);
  const links = new Map<number, Link>([...tunnels, ...bridgeAt]);
  lvl.gates.forEach((g, gi) => {
    const { reached, used } = explore(lvl, s, links, gi);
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
  return { routes, pieceColors, running, cost, breaks: findBreaks(lvl, s, links), tunnels, bridges, bridgeAt, connected, won: connected && cost.total <= budget };
}

// ---------------------------------------------------------------------------
// Solver: finds a cheap valid layout on the level's own ground, without
// terraforming, tunnels and bridges included. Used to set each level's budget and for the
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

/** The tunnel an entrance on each tile would make, where there can be one. */
const tunnelSites = new WeakMap<Level, (Tunnel | null)[]>();
function tunnelSite(lvl: Level, i: number): Tunnel | null {
  let sites = tunnelSites.get(lvl);
  if (!sites) {
    sites = lvl.terrain.map((_, k) => {
      const t = tunnelFrom(lvl, lvl.heights, k);
      return typeof t === 'string' || !linkable(lvl, t.a) || !linkable(lvl, t.b) || underWater(lvl, t) ? null : t;
    });
    tunnelSites.set(lvl, sites);
  }
  return sites[i];
}

/** The bridges that could go from tile i in direction d, by tile i * 4 + d. */
const bridgeSiteCache = new WeakMap<Level, Bridge[][]>();
function bridgeSites(lvl: Level, i: number, d: Dir): Bridge[] {
  let sites = bridgeSiteCache.get(lvl);
  if (!sites) {
    const all: Bridge[][] = Array.from({ length: lvl.w * lvl.h * 4 }, () => []);
    const empty: State = { tracks: new Uint8Array(lvl.w * lvl.h), heights: lvl.heights, bridges: [] };
    for (let k = 0; k < lvl.w * lvl.h; k++) {
      for (const dir of [E, S] as Dir[]) {
        for (let n = 1; ; n++) {
          const x = (k % lvl.w) + DX[dir] * n, y = Math.floor(k / lvl.w) + DY[dir] * n;
          if (!inBounds(lvl, x, y)) break;
          const b = bridgeShape(lvl, lvl.heights, k, y * lvl.w + x);
          if (typeof b === 'string' || bridgeProblem(lvl, empty, b, [])) continue;
          all[b.a * 4 + b.dir].push(b);
          all[b.b * 4 + opp(b.dir)].push(b);
        }
      }
    }
    bridgeSiteCache.set(lvl, (sites = all));
  }
  return sites[i * 4 + d];
}

/** Track and bridges laid by the solver. */
interface Built {
  tracks: Tracks;
  bridges: Bridge[];
}

/**
 * Cheapest route for one colour, alongside the track and bridges in `base`.
 * edgeCost(eid) is the extra cost of using an edge (Infinity when it is off
 * limits). Returns undefined when there is none.
 */
function route(lvl: Level, color: string, built: Built, edgeCost: (eid: number) => number): SolverStep | undefined {
  const { entry, exit } = lvl.pairs[color];
  const goal = lvl.gates[exit];
  const best = new Map<number, number>();
  const base = built.tracks;
  const others = tunnelsOf(lvl, { tracks: base, heights: lvl.heights, bridges: [] });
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
    if (t && ent === opp(linkIn(t, i))) {
      const { j, out } = linkExit(t, i);
      const mask = tunnelMask(t.dir);
      const free = (k: number) => !base[k] || base[k] === mask;
      const extra = edgeCost(edgeId(lvl, j % lvl.w, Math.floor(j / lvl.w), out));
      if (free(i) && free(j) && extra < Infinity && turnOk(v, outward(out)) && !others.some((u) => u.a !== t.a && tunnelsClash(t, u))) {
        const trees = [i, j].reduce((sum, k) => sum + (base[k] ? 0 : clearCost(lvl, k)), 0);
        const step: SolverStep = { x, y, entry: ent, exit: out, link: t, p: straightPiece(t.dir), prev: node.step };
        const c = cost + t.tiles.length * TUNNEL_COST + trees + extra;
        const jx = j % lvl.w, jy = Math.floor(j / lvl.w), nx = jx + DX[out], ny = jy + DY[out];
        if (inBounds(lvl, nx, ny)) heap.push({ cost: c, x: nx, y: ny, entry: opp(out), v: outward(out), step, done: false });
        else if (jx === goal.x && jy === goal.y && out === goal.dir) heap.push({ cost: c, x: jx, y: jy, entry: ent, v: outward(out), step, done: true });
      }
    }
    // Over a bridge from here, straight on, if one can be built: down at the other end.
    for (const b of bridgeSites(lvl, i, opp(ent))) {
      const { j, out } = linkExit(b, i);
      const jx = j % lvl.w, jy = Math.floor(j / lvl.w);
      const extra = edgeCost(edgeId(lvl, jx, jy, out));
      if (base[i] || base[j] || extra === Infinity || !turnOk(v, outward(out))) continue;
      // Other bridges may cross neither this one nor its heads.
      if (built.bridges.some((u) => u.tiles.some((k) => b.tiles.includes(k)))) continue;
      const step: SolverStep = { x, y, entry: ent, exit: out, link: b, p: straightPiece(b.dir), prev: node.step };
      const c = cost + b.cost + extra;
      const nx = jx + DX[out], ny = jy + DY[out];
      if (inBounds(lvl, nx, ny)) heap.push({ cost: c, x: nx, y: ny, entry: opp(out), v: outward(out), step, done: false });
      else if (jx === goal.x && jy === goal.y && out === goal.dir) heap.push({ cost: c, x: jx, y: jy, entry: ent, v: outward(out), step, done: true });
    }
    if (isLinkEnd(base[i])) continue;
    const before = base[i] ? tileFoundation(lvl, lvl.heights, i, base[i]) : F_NONE;
    // A bridge over this tile has cleared it already.
    const clear = base[i] || built.bridges.some((u) => u.tiles.includes(i)) ? 0 : clearCost(lvl, i);
    for (let ex = 0 as Dir; ex < 4; ex++) {
      if (ex === ent) continue;
      const nv = pieceVec(ent, ex);
      if (!turnOk(v, nv)) continue;
      const p = pieceIndex(ent, ex);
      const f = tileFoundation(lvl, lvl.heights, i, base[i] | (1 << p));
      if (f === F_INVALID) continue;
      const extra = edgeCost(edgeId(lvl, x, y, ex));
      if (extra === Infinity) continue;
      const c = PIECE_COST + clear + (f !== F_NONE && before === F_NONE ? FOUNDATION_COST : 0) + extra;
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

function build(lvl: Level, routes: Routes): Built {
  const tracks = new Uint8Array(lvl.w * lvl.h);
  const bridges: Bridge[] = [];
  // Something else on a tunnel entrance or bridge head makes an invalid mask, which costs Infinity.
  const put = (i: number, mask: number) => (tracks[i] = (isLinkEnd(tracks[i]) || isLinkEnd(mask)) && tracks[i] && tracks[i] !== mask ? 255 : tracks[i] | mask);
  for (const c in routes) {
    for (let s = routes[c]; s; s = s.prev) {
      const t = s.link;
      if (t) {
        const mask = t.kind === 'tunnel' ? tunnelMask(t.dir) : bridgeMask(t.dir);
        put(t.a, mask);
        put(t.b, mask);
        if (t.kind === 'bridge') bridges.push(t);
      } else put(s.y * lvl.w + s.x, 1 << s.p);
    }
  }
  return { tracks, bridges };
}

/** What the solver built, as a state on the level's own ground. */
const builtState = (lvl: Level, b: Built): State => ({ tracks: b.tracks, heights: lvl.heights, bridges: b.bridges.map(({ a, b }) => ({ a, b })) });

const layoutCost = (lvl: Level, routes: Routes) => costOf(lvl, builtState(lvl, build(lvl, routes))).total;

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
      const j = s.link ? linkExit(s.link, s.y * lvl.w + s.x).j : s.y * lvl.w + s.x;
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
  bridges: BridgeDef[];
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
  if (!best) return null;
  const { tracks, bridges } = builtState(lvl, build(lvl, best.routes));
  return { cost: best.cost, tracks, bridges: [...bridges] };
}

/** A solution in the form a level stores it. */
export function encodeSolution(lvl: Level, sol: Solution): SolutionDef {
  const tracks = Array.from({ length: lvl.h }, (_, y) =>
    Array.from(sol.tracks.subarray(y * lvl.w, (y + 1) * lvl.w), (m) => m.toString(16).padStart(2, '0')).join(''),
  );
  return { cost: sol.cost, tracks, ...(sol.bridges.length ? { bridges: sol.bridges.map(({ a, b }) => ({ a, b })) } : {}) };
}

/** The solution a level stores, or null if it has none or it doesn't fit the map. */
export function decodeSolution(lvl: Level, def: SolutionDef | undefined): Solution | null {
  if (!def || def.tracks.length !== lvl.h || def.tracks.some((row) => !/^(?:[0-9a-f]{2})*$/.test(row) || row.length !== lvl.w * 2)) return null;
  const tracks = new Uint8Array(lvl.w * lvl.h);
  def.tracks.forEach((row, y) => {
    for (let x = 0; x < lvl.w; x++) tracks[y * lvl.w + x] = parseInt(row.slice(x * 2, x * 2 + 2), 16);
  });
  return { cost: def.cost, tracks, bridges: (def.bridges ?? []).map(({ a, b }) => ({ a, b })) };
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
