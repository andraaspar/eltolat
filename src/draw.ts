// Isometric canvas drawing for the board, with OpenGFX sprites (see
// src/assets/opengfx/README.md).
//
// The game's square grid is shown the way OpenTTD shows its map: tile (0, 0) at
// the top, game x running down-right and game y down-left. All drawing is in
// "world pixels", where a tile is 64x32 like an OpenTTD sprite and one height
// step is 8 pixels; the caller scales the context to fit.
import {
  bridgeFoundation,
  COLORS,
  isBuilding,
  isDesert,
  snowDensity,
  type Climate,
  DX,
  DY,
  edgeZ,
  hasPiece,
  headOuterZ,
  isBridge,
  isTunnel,
  MID,
  opp,
  PIECES,
  straightPiece,
  linkKey,
  type Analysis,
  type Bridge,
  type Dir,
  type Gate,
  type Level,
  type PathPoint,
  type Point,
  type Point3,
  type State,
  type Tunnel,
} from './game/core.ts';
import {
  applyFoundation,
  cornerToTrackBits,
  F_INCLINED_X,
  F_INCLINED_Y,
  F_LEVELED,
  F_NONE,
  F_RAIL,
  F_STEEP_BOTH,
  F_STEEP_LOWER,
  F_HALFTILE,
  highestCorner,
  isHalftileFoundation,
  isNonContinuous,
  isSpecialRailFoundation,
  isSteep,
  isThreeCornersRaised,
  maskToBits,
  oppositeCorner,
  railFoundation,
  removeHalftile,
  slopeWithThreeCorners,
  slopeZInCorner,
  tileCorners,
  tileSlope,
  SLOPE_EW,
  SLOPE_FLAT,
  SLOPE_NE,
  SLOPE_NS,
  SLOPE_NW,
  SLOPE_SE,
  SLOPE_SW,
  TRACK_LEFT,
  TRACK_LOWER,
  TRACK_RIGHT,
  TRACK_UPPER,
  TRACK_X,
  TRACK_Y,
  type Corner,
  type Heights,
} from './game/terrain.ts';
import { CAR, CARS, pathAt, TRAIN_LENGTH, type SignalView, type TrainView } from './game/traffic.ts';
import type { ShipView } from './game/ships.ts';
import type { AircraftView } from './game/sky.ts';
import atlasUrl from './assets/opengfx/sprites.png';
import atlasData from './assets/opengfx/sprites.json';
import bridgeData from './assets/opengfx/bridges.json';
import houseData from './assets/opengfx/houses.json';

/** A rail direction as it looks on screen. */
export type Heading = '-' | '\\' | '|' | '/';
export const HEADINGS: readonly Heading[] = ['-', '\\', '|', '/'];

export type Hover =
  /** The piece a tap would lay or take up. */
  | { kind: 'piece'; x: number; y: number; piece: number; removing: boolean; problem: string | null }
  /** A tap would clear the whole tile. */
  | { kind: 'tile'; x: number; y: number }
  /** A tap would dig this tunnel, or fill it in; null where none can be dug from the tile. */
  | { kind: 'tunnel'; x: number; y: number; tunnel: Tunnel | null; removing: boolean; problem: string | null }
  /**
   * The bridge tool on tile (x, y): start is the head tapped first, if any;
   * bridge is the one a tap would build (from start to here) or pull down
   * (tapping a head), or null.
   */
  | { kind: 'bridge'; x: number; y: number; start: number | null; bridge: Bridge | null; removing: boolean; problem: string | null }
  /** A tap would raise (dir 1) or lower (dir -1) this corner. */
  | { kind: 'corner'; cx: number; cy: number; dir: 1 | -1 };

export interface Scene {
  level: Level;
  state: State;
  analysis: Analysis;
  hover: Hover | null;
  /**
   * With the bridge tool, once a head is tapped: that head, and every bridge
   * that could be built from it, so a touch screen, with no hover, shows where
   * the other head can go.
   */
  bridgePick: { start: number; ends: Bridge[] } | null;
  /** What the last tap did or was refused, shown for a moment after it, fading out (alpha 1 to 0). */
  flash: { hover: Hover; alpha: number } | null;
  /** Seconds since start, for animation. */
  time: number;
  /** Trees in full, or cut down to stumps. */
  trees: boolean;
  /** Houses in full, or only their foundations, as when OpenTTD starts building them. */
  buildings: boolean;
  /** Dashed lines down the track in the colour of the lines that use it. */
  dashes: boolean;
  /** The land is cut away down to this height, showing the tunnels at it; null shows the whole surface. */
  cut: number | null;
  /** The trains on the map, and the signals at crossings. */
  trains: TrainView[];
  signals: SignalView[];
  /** Ships on the water and aircraft in the sky, for show. */
  ships: ShipView[];
  aircraft: AircraftView[];
}

const TILE_W = 64;
const TILE_H = 32;
/** Pixels per height step. */
const Z = 8;
/** Room around the map for gates, trees and buildings. */
const MARGIN_X = 56;
const TOP = 72;
const BOTTOM = 44;
const CONFLICT = '#ff1744';

// ---------------------------------------------------------------------------
// Layout

export interface Layout {
  width: number;
  height: number;
  /** Screen position of the top corner of tile (0, 0) at height 0. */
  ox: number;
  oy: number;
}

const layouts = new WeakMap<Level, Layout>();

/** The world rectangle, sized for the level's ground as it starts. */
export function layout(lvl: Level): Layout {
  let L = layouts.get(lvl);
  if (!L) {
    const top = Math.max(...lvl.heights, ...lvl.gates.map((g) => g.z)) * Z;
    L = {
      width: ((lvl.w + lvl.h) * TILE_W) / 2 + 2 * MARGIN_X,
      height: ((lvl.w + lvl.h) * TILE_H) / 2 + TOP + top + BOTTOM,
      ox: MARGIN_X + (lvl.h * TILE_W) / 2,
      oy: TOP + top,
    };
    layouts.set(lvl, L);
  }
  return L;
}

/** Screen position of a point given in tiles, `z` height steps up. */
function project(L: Layout, fx: number, fy: number, z = 0): Point {
  return [L.ox + ((fx - fy) * TILE_W) / 2, L.oy + ((fx + fy) * TILE_H) / 2 - z * Z];
}

/**
 * Height of the ground at a point, in height steps. Tiles fold along the
 * diagonal between the two corners at the same height, as OpenTTD's do.
 */
function surfaceZ(c: readonly [number, number, number, number], u: number, v: number): number {
  const [hw, hs, he, hn] = c;
  if (hw === he || hn !== hs) {
    // Fold along W-E: a north and a south triangle.
    return u + v < 1 ? hn + (he - hn) * u + (hw - hn) * v : hs + (hw - hs) * (1 - u) + (he - hs) * (1 - v);
  }
  return u > v ? hn + (he - hn) * u + (hs - he) * v : hn + (hw - hn) * v + (hs - hw) * u;
}

/** The ground with the land cut away down to `cut`. */
export function cutHeights(H: Heights, cut: number | null): Heights {
  return cut === null ? H : H.map((v) => Math.min(v, cut));
}

/** Whether tile (x, y) reaches above `cut`, so its top is cut away. */
export function isCut(lvl: Level, H: Heights, cut: number | null, x: number, y: number): boolean {
  return cut !== null && Math.max(...tileCorners(H, lvl.w, x, y)) > cut;
}

export function groundZ(lvl: Level, H: Heights, fx: number, fy: number): number {
  const x = Math.min(lvl.w - 1, Math.max(0, Math.floor(fx))), y = Math.min(lvl.h - 1, Math.max(0, Math.floor(fy)));
  return surfaceZ(tileCorners(H, lvl.w, x, y), fx - x, fy - y);
}

/** Corner heights of the surface a tile shows: the ground, the top of its track's foundation, or where it is cut. */
function topCorners(lvl: Level, s: State, x: number, y: number, cut: number | null): [number, number, number, number] {
  const mask = s.tracks[y * lvl.w + x];
  if (isCut(lvl, s.heights, cut, x, y)) return tileCorners(cutHeights(s.heights, cut), lvl.w, x, y);
  if (!mask || isTunnel(mask)) return tileCorners(s.heights, lvl.w, x, y);
  const t = tileSlope(s.heights, lvl.w, x, y);
  if (isBridge(mask)) {
    // The top of a bridge head's foundation, which depends only on the bridge's axis.
    const a = applyFoundation(bridgeFoundation(t.s, hasPiece(mask, 0) ? 2 : 1), t.s);
    return [0, 1, 2, 3].map((c) => t.z + a.dz + slopeZInCorner(a.s, c as Corner)) as [number, number, number, number];
  }
  const a = applyFoundation(railFoundation(t.s, maskToBits(mask)), t.s);
  const top = removeHalftile(a.s);
  return [0, 1, 2, 3].map((c) => t.z + a.dz + slopeZInCorner(top, c as Corner)) as [number, number, number, number];
}

export interface Pick {
  x: number;
  y: number;
  /** Where in the tile, 0..1 along game x and game y. */
  u: number;
  v: number;
  inside: boolean;
}

/** The tile under a screen point (in world pixels): the frontmost one whose surface covers it. */
export function pickTile(lvl: Level, s: State, sx: number, sy: number, cut: number | null = null): Pick {
  const L = layout(lvl);
  for (let y = lvl.h - 1; y >= 0; y--) {
    for (let x = lvl.w - 1; x >= 0; x--) {
      const c = topCorners(lvl, s, x, y, cut);
      const [hw, hs, he, hn] = c;
      // Corners as (u, v, screen point).
      const N = [0, 0, ...project(L, x, y, hn)], E = [1, 0, ...project(L, x + 1, y, he)];
      const S = [1, 1, ...project(L, x + 1, y + 1, hs)], W = [0, 1, ...project(L, x, y + 1, hw)];
      const tris = hw === he || hn !== hs ? [[N, E, W], [S, W, E]] : [[N, E, S], [N, S, W]];
      for (const [a, b, d] of tris) {
        const det = (b[3] - d[3]) * (a[2] - d[2]) + (d[2] - b[2]) * (a[3] - d[3]);
        if (!det) continue;
        const l1 = ((b[3] - d[3]) * (sx - d[2]) + (d[2] - b[2]) * (sy - d[3])) / det;
        const l2 = ((d[3] - a[3]) * (sx - d[2]) + (a[2] - d[2]) * (sy - d[3])) / det;
        const l3 = 1 - l1 - l2;
        if (l1 < -1e-6 || l2 < -1e-6 || l3 < -1e-6) continue;
        const u = l1 * a[0] + l2 * b[0] + l3 * d[0], v = l1 * a[1] + l2 * b[1] + l3 * d[1];
        return { x, y, u: Math.min(1, Math.max(0, u)), v: Math.min(1, Math.max(0, v)), inside: true };
      }
    }
  }
  // Off the map: the flat-ground position, clamped to the map.
  const a = (sx - L.ox) / (TILE_W / 2), b = (sy - L.oy) / (TILE_H / 2);
  const fx = (a + b) / 2, fy = (b - a) / 2;
  const clamp = (v: number, n: number) => Math.min(n - 1, Math.max(0, Math.floor(v)));
  const x = clamp(fx, lvl.w), y = clamp(fy, lvl.h);
  return { x, y, u: fx - x, v: fy - y, inside: false };
}

/**
 * The piece of a heading that a tap at (u, v) in a tile means. Straights fill
 * the tile; '|' and '-' are corner diagonals, so the half of the tile tapped
 * picks which one: game N-S runs '/' on screen, E-W '\', N-E and S-W are the
 * right and left '|', W-N and E-S the top and bottom '-'.
 */
export function headingPiece(h: Heading, u: number, v: number): number {
  switch (h) {
    case '/':
      return 0;
    case '\\':
      return 1;
    case '|':
      return u > v ? 2 : 4;
    case '-':
      return u + v < 1 ? 5 : 3;
  }
}

// ---------------------------------------------------------------------------
// Sprites

const atlas = new Image();
atlas.src = atlasUrl;
let atlasReady = false;
atlas.onload = () => (atlasReady = true);

const FRAMES = atlasData.frames as Record<string, number[]>;

/** Draws sprite `name` with its anchor at (x, y). */
function sprite(ctx: CanvasRenderingContext2D, name: string | number, x: number, y: number) {
  const f = FRAMES[name];
  if (!f) throw new Error(`No sprite ${name}`);
  const [sx, sy, w, h, ox, oy] = f;
  ctx.drawImage(atlas, sx, sy, w, h, Math.round(x) + ox, Math.round(y) + oy, w, h);
}

/** Screen rectangle a sprite covers, for working out what overlaps what. */
function spriteRect(name: string | number, x: number, y: number) {
  const [, , w, h, ox, oy] = FRAMES[name];
  return { x0: Math.round(x) + ox, y0: Math.round(y) + oy, x1: Math.round(x) + ox + w, y1: Math.round(y) + oy + h };
}

// OpenGFX sprite numbers.
const GRASS = 3981; // + slope sprite offset
const WATER = 4061; // 5 shimmer frames: 4061/0 .. 4061/4
const TREES = [1579, 1586, 1593, 1607, 1621];
const ENGINE = 2929; // + view
const WAGON = 2733; // + view
const TRACK_Y_SPRITE = 1011;
const FOUNDATION_BASE = 989; // + slope: leveled foundations
const BARE = 3924; // + slope sprite offset: bare land, where the land is cut away
/**
 * Houses: the yard and the house on it when built, and the ground and the
 * foundation (if any) of OpenTTD's first stage of building it, shown when
 * houses are lowered to see past them.
 */
const HOUSES: { built: [number, number]; site: [number, number | null] }[] = [
  { built: [1447, 1446], site: [BARE, 1444] },
  { built: [1505, 1506], site: [1501, 1502] },
  { built: [1499, 1500], site: [1497, null] },
  { built: [1574, 1575], site: [1570, 1571] },
  { built: [1511, 1512], site: [1507, 1508] },
  { built: [1517, 1518], site: [1513, 1514] },
];
const houseAt = (i: number) => HOUSES[Math.floor(hash(i, 1) * HOUSES.length)];

/** One of OpenTTD's houses that fits on a tile (see tools/build-sprites.ts), from houses.json. */
interface HouseTile {
  ground: string | null;
  building: string | null;
  /** OpenTTD's bounding box: x and y offset, x, y and z size, in its units (16 to a tile, 8 to a height step). */
  box: number[];
}
interface HouseSpec {
  id: number;
  name: string;
  zones: string[];
  /** Finished, in one or two colours. */
  built: HouseTile[];
  /** The first stage of building it. */
  site: HouseTile;
}
const HOUSE_SPECS = houseData as HouseSpec[];
/**
 * The houses a tile may have, as OpenTTD's town zones and climates pick them:
 * for a house (H), those on the edge of town; for a city building (#), those
 * in its centre, leaving out the towers, which would hide whole streets. In
 * the arctic, above or below the snow line.
 */
function houseChoices(climate: Climate, city: boolean, aboveSnow: boolean): HouseSpec[] {
  const zone = climate === 'temperate' ? 'ClimateTemperate' : climate === 'tropic' ? 'ClimateSubtropic' : aboveSnow ? 'ClimateSubarcticAboveSnow' : 'ClimateSubarcticBelowSnow';
  return HOUSE_SPECS.filter(
    (h) =>
      h.zones.includes(zone) &&
      (city
        ? h.zones.includes('TownCentre') && !/house|church/i.test(h.name) && h.built[0].box[4] <= 64
        : (h.zones.includes('TownEdge') || h.zones.includes('TownOutskirt')) && !/office/i.test(h.name)),
  );
}
/** The house standing on tile i, finished and as it is first built, or null for temperate houses, which keep HOUSES. */
function houseSpecAt(lvl: Level, H: Heights, i: number): { built: HouseTile; site: HouseTile } | null {
  const city = lvl.terrain[i] === '#';
  if (lvl.climate === 'temperate' && !city) return null;
  const x = i % lvl.w, y = Math.floor(i / lvl.w);
  // OpenTTD: above the snow line when the highest corner is.
  const above = Math.max(...tileCorners(H, lvl.w, x, y)) > lvl.snowLine;
  const list = houseChoices(lvl.climate, city, above);
  const h = list[Math.floor(hash(i, 1) * list.length)];
  return { built: h.built[Math.floor(hash(i, 2) * h.built.length)], site: h.site };
}

/** The climate's own version of sprite n, where it has one. */
function climateSprite(climate: Climate, n: number): string | number {
  if (climate === 'temperate') return n;
  const name = `${n}/${climate}`;
  return FRAMES[name] ? name : n;
}

/** How the ground of a tile looks: its climate, and whether it is under snow (in the arctic) or desert (in the tropics), as OpenTTD's snow/desert ground. */
interface Look {
  climate: Climate;
  snow: boolean;
}
const TEMPERATE: Look = { climate: 'temperate', snow: false };

/** Rail sprite n (1005..1036, the rails and the rail on grass) as it looks on this ground. */
function railSprite(look: Look, n: number): string | number {
  // OpenTTD's snow_offset: rail on snow, which the tropics have as rail on desert.
  if (look.snow && n >= 1011) n += 26;
  if (look.climate === 'arctic' && n >= 1037) return n;
  return climateSprite(look.climate, n);
}

/** A foundation sprite, by number or extra name, in the climate's colours. */
function foundationSprite(look: Look, name: string | number): string | number {
  if (typeof name === 'number') return climateSprite(look.climate, name);
  return look.climate !== 'temperate' && FRAMES[`${name}/${look.climate}`] ? `${name}/${look.climate}` : name;
}

/** Plain ground on slope s: grass, or snow or desert. */
function plainGround(look: Look, s: number): string | number {
  const off = slopeSprite(s);
  if (!look.snow) return climateSprite(look.climate, GRASS + off);
  return look.climate === 'tropic' ? `${SNOW_DESERT + 3 * 19 + off}/tropic` : SNOW_DESERT + 3 * 19 + off;
}

/** OpenTTD's _clear_land_sprites_snow_desert: 1/4 to 4/4 snow, or in the tropics desert, on every slope. */
const SNOW_DESERT = 4493;
/** A crag on slope s: bare rock, the more snow on it the higher it is (see tools/build-sprites.ts). */
const cragSprite = (lvl: Level, s: number, z: number) => `crag${(snowDensity(lvl, z) + 1) * 19 + slopeSprite(s)}`;

const deserts = new WeakMap<Level, Uint8Array>();
/**
 * OpenTTD's desert density (TileLoopClearDesert) for each tile: 0 off the
 * desert, 1 (half desert) on desert next to land that isn't, 3 (all desert)
 * elsewhere in it.
 */
function desertDensity(lvl: Level, i: number): number {
  let d = deserts.get(lvl);
  if (!d) {
    d = new Uint8Array(lvl.w * lvl.h);
    for (let k = 0; k < d.length; k++) {
      if (!isDesert(lvl, k)) continue;
      const x = k % lvl.w, y = Math.floor(k / lvl.w);
      let edge = false;
      for (let e = 0 as Dir; e < 4; e++) {
        const nx = x + DX[e], ny = y + DY[e];
        if (nx >= 0 && ny >= 0 && nx < lvl.w && ny < lvl.h && !isDesert(lvl, ny * lvl.w + nx)) edge = true;
      }
      d[k] = edge ? 1 : 3;
    }
    deserts.set(lvl, d);
  }
  return d[i];
}

/** The ground of a tile with nothing on it: grass, snow by its height, desert, or farmland (handled by the caller). */
function clearGround(lvl: Level, i: number, s: number, z: number): string | number {
  const off = slopeSprite(s);
  const desert = desertDensity(lvl, i);
  if (desert) return `${SNOW_DESERT + (desert === 1 ? 0 : 3) * 19 + off}/tropic`;
  const snow = snowDensity(lvl, z);
  if (snow >= 0) return SNOW_DESERT + snow * 19 + off;
  return climateSprite(lvl.climate, GRASS + off);
}

/**
 * OpenTTD's rail ground (TileLoop_Track): in the arctic, snow when the
 * lowest part of the highest track is above the snow line; in the tropics,
 * desert in the desert.
 */
function railLook(lvl: Level, i: number, s: number, z: number, bits: number): Look {
  if (lvl.climate === 'tropic') return { climate: 'tropic', snow: isDesert(lvl, i) };
  if (lvl.climate !== 'arctic') return TEMPERATE;
  const f = railFoundation(s, bits);
  if (f === F_NONE) {
    if (isThreeCornersRaised(s)) z++;
  } else if (f === F_INCLINED_X || f === F_INCLINED_Y) {
    if (isSteep(s)) z++;
  } else if (f === F_STEEP_LOWER) {
    z++;
  } else {
    if (isSteep(s)) z++;
    z++;
  }
  return { climate: 'arctic', snow: z > lvl.snowLine };
}

/** OpenTTD's snow or desert under a tunnel entrance or bridge head: above the snow line by its lowest corner, or in the desert. */
function linkLook(lvl: Level, i: number, z: number): Look {
  return { climate: lvl.climate, snow: lvl.climate === 'arctic' ? z > lvl.snowLine : isDesert(lvl, i) };
}

/** Full-grown trees: temperate, arctic (with their snowy versions, 56 sprites on), tropical rainforest, and cacti. */
const ARCTIC_TREES = [1712, 1719, 1726, 1733, 1740, 1747, 1754, 1761];
const RAINFOREST_TREES = [1824, 1831, 1838, 1845, 1866, 1873, 1880, 1887, 1894, 1901, 1908, 1929];
const CACTI = [1915, 1922];

/** The kind of tree tile i grows, by hash k: OpenTTD's trees for the climate, snowy where the snow is deep enough (density 2 or more). */
function treeAt(lvl: Level, i: number, k: number, z: number): number {
  const pick = (list: number[]) => list[Math.floor(hash(i, k) * list.length)];
  if (lvl.climate === 'arctic') return pick(ARCTIC_TREES) + (snowDensity(lvl, z) >= 2 ? 56 : 0);
  if (lvl.climate === 'tropic') return pick(lvl.terrain[i] === 'Y' ? CACTI : RAINFOREST_TREES);
  return pick(TREES);
}

/** Farm fields: some of OpenTTD's crops (_clear_land_sprites_farmland), + slope sprite offset. */
const FIELDS = [4145, 4183, 4221, 4259, 4278];
/** OpenTTD's _clear_land_fence_sprites: hedges and fences round fields, 6 sprites each (see FENCE_MOD). */
const FENCES = [4090, 4096, 4102, 4108, 4114, 4120];
/** OpenTTD's _fence_mod_by_tileh_sw, _se, _ne and _nw: which of a fence's sprites fits the slope, by game edge S, E, N and W. */
const FENCE_MOD: Record<Dir, number[]> = {
  2: [0, 2, 4, 0, 0, 2, 4, 0, 0, 2, 4, 0, 0, 2, 4, 0, 0, 2, 4, 0, 0, 2, 4, 4, 0, 2, 4, 2, 0, 2, 4],
  1: [1, 1, 5, 5, 3, 3, 1, 1, 1, 1, 5, 5, 3, 3, 1, 1, 1, 1, 5, 5, 3, 3, 1, 5, 1, 1, 5, 5, 3, 3, 3],
  0: [0, 0, 0, 0, 4, 4, 4, 4, 2, 2, 2, 2, 0, 0, 0, 0, 0, 0, 0, 0, 4, 4, 4, 4, 2, 2, 2, 2, 0, 2, 4],
  3: [1, 5, 1, 5, 1, 5, 1, 5, 3, 1, 3, 1, 3, 1, 3, 1, 1, 5, 1, 5, 1, 5, 1, 5, 3, 1, 3, 5, 3, 3, 3],
};

const farms = new WeakMap<Level, Int32Array>();
/** Which field tile i belongs to: the lowest tile of the patch of farmland it is in, or -1. Each patch has one crop and one kind of hedge. */
function farmAt(lvl: Level, i: number): number {
  let f = farms.get(lvl);
  if (!f) {
    f = new Int32Array(lvl.w * lvl.h).fill(-1);
    for (let k = 0; k < f.length; k++) {
      if (lvl.terrain[k] !== 'F' || f[k] >= 0) continue;
      const stack = [k];
      f[k] = k;
      while (stack.length) {
        const j = stack.pop()!;
        const x = j % lvl.w, y = Math.floor(j / lvl.w);
        for (let e = 0 as Dir; e < 4; e++) {
          const nx = x + DX[e], ny = y + DY[e], n = ny * lvl.w + nx;
          if (nx < 0 || ny < 0 || nx >= lvl.w || ny >= lvl.h || lvl.terrain[n] !== 'F' || f[n] >= 0) continue;
          f[n] = k;
          stack.push(n);
        }
      }
    }
    farms.set(lvl, f);
  }
  return f[i];
}
/** Rail tunnel entrances: + direction into the tunnel * 2, then + 1 for the front part. */
const TUNNEL_SPRITE = 2365;
/** A tunnel entrance sprite, TUNNEL_SPRITE + k, on this ground: OpenTTD's snowy (or desert) ones are 32 on. */
const tunnelSprite = (look: Look, k: number) =>
  look.snow && look.climate === 'arctic' ? TUNNEL_SPRITE + 32 + k : climateSprite(look.climate, TUNNEL_SPRITE + (look.snow ? 32 : 0) + k);
/** Flat rail recoloured for bare land, along each game direction. */
const bareTrack = (d: Dir) => `${d === 0 || d === 2 ? 1012 : 1011}/bare`;

/** OpenTTD's rail bridges (see tools/build-sprites.ts): sprites for each of its types, in its order, which bridgeLook picks from. */
interface BridgeSprites {
  name: string;
  /** By piece (OpenTTD's BridgePieces, north to middle), then axis (X = game N-S, Y = game E-W): floor, roof and pillar. */
  pieces: (string | null)[][][];
  /** Heads, by OpenTTD's ramp direction offset, level (0-3) and then ramps (4-7). */
  heads: string[];
}
const BRIDGE_SPRITES = bridgeData as BridgeSprites[];
/** OpenTTD's GetBridgeRampDirectionBaseOffset, by the game direction from a head to the other one. */
const RAMP_OFFSET = [2, 1, 0, 3];

/** OpenTTD's CalcBridgePiece, from the distances (from 1) of a middle tile to the north and south heads. */
function bridgePiece(north: number, south: number) {
  if (north === 1) return 0;
  if (south === 1) return 1;
  if (north < south) return north & 1 ? 3 : 2;
  if (north > south) return south & 1 ? 2 : 3;
  return north & 1 ? 5 : 4;
}

/** OpenTTD's _slope_to_sprite_offset: which of the 19 ground sprites shows a slope. */
const slopeSprite = (s: number) => (s < 16 ? s : ({ 23: 16, 27: 17, 29: 15, 30: 18 } as Record<number, number>)[s] ?? 0);
/** OpenTTD's _track_sloped_sprites: track on a slope, from TRACK_Y_SPRITE. */
const TRACK_SLOPED = [0, 14, 15, 22, 13, 0, 21, 17, 12, 23, 0, 18, 20, 19, 16];

/** Track sprite on flat grass for a tile holding just these bits. */
const PLAIN_TRACK: Record<number, number> = {
  [TRACK_Y]: 1011, [TRACK_X]: 1012, [TRACK_UPPER]: 1013, [TRACK_LOWER]: 1014, [TRACK_RIGHT]: 1015, [TRACK_LEFT]: 1016,
  [TRACK_X | TRACK_Y]: 1017, [TRACK_UPPER | TRACK_LOWER]: 1035, [TRACK_LEFT | TRACK_RIGHT]: 1036,
};
/** Rails without ground, one per bit, drawn over junction ballast. */
const OVERLAY: Record<number, number> = { [TRACK_X]: 1005, [TRACK_Y]: 1006, [TRACK_UPPER]: 1007, [TRACK_LOWER]: 1008, [TRACK_RIGHT]: 1009, [TRACK_LEFT]: 1010 };

/** Ballast for a junction, as OpenTTD picks it: leave grass on an unused edge. */
function junctionGround(bits: number) {
  if (!(bits & (TRACK_X | TRACK_UPPER | TRACK_RIGHT))) return 1018; // nothing reaches the NE edge
  if (!(bits & (TRACK_X | TRACK_LOWER | TRACK_LEFT))) return 1019; // SW
  if (!(bits & (TRACK_Y | TRACK_UPPER | TRACK_LEFT))) return 1020; // NW
  if (!(bits & (TRACK_Y | TRACK_LOWER | TRACK_RIGHT))) return 1021; // SE
  return 1022;
}

// Streets: OpenTTD's paved town roads, with rails set into them where trains run along them.

/**
 * A level crossing's lights flash from when a train is this far from it, in
 * tiles (a little under a second at full speed), until its last car has left.
 */
const CROSSING_WARN = 1.5;

/** The pieces (tile * 6 + piece) a train is on or coming up to, whose level crossings flash. */
function flashingPieces(trains: TrainView[]): Set<number> {
  const out = new Set<number>();
  for (const t of trains) {
    const head = t.tail + TRAIN_LENGTH;
    t.pieces.forEach((k, n) => {
      if (k >= 0 && t.cum[n] < head + CROSSING_WARN && t.cum[n + 1] > t.tail) out.add(k);
    });
  }
  return out;
}

/**
 * The step of OpenTTD's radio tower blinking, which flashes a barred
 * crossing's lights (the sprites' lit0 to lit3): its counter goes round in
 * 32 game ticks of 27 ms, one pair of lamps lit for half of them and the
 * other for the other half, with a moment at half brightness between.
 */
function blinkStep(time: number) {
  const k = Math.floor((time / (32 * 0.027)) * 32) % 32;
  return k < 3 ? 0 : k < 14 ? 1 : k < 16 ? 0 : k < 19 ? 2 : k < 30 ? 3 : 2;
}

/** OpenTTD's road bit for each game direction: N is its NE edge, E its SE, S its SW and W its NW. */
const ROAD_BIT = [8, 4, 2, 1];
/** OpenTTD's GetRoadSpriteOffset on flat land, by road bits; on a slope, by the slope. */
const ROAD_OFFSET = [0, 18, 17, 7, 16, 0, 10, 5, 15, 8, 1, 4, 9, 3, 6, 2];
const ROAD_SLOPE_OFFSET: Record<number, number> = { [SLOPE_NE]: 11, [SLOPE_SE]: 12, [SLOPE_SW]: 13, [SLOPE_NW]: 14 };
/** SPR_ROAD_PAVED_STRAIGHT_Y: the first paved road sprite. The same roads under snow start at SPR_ROAD_Y_SNOW. */
const ROAD_PAVED = 1313, ROAD_SNOW = 1351;
/** Rail across a paved road, by rail axis (OpenTTD's X, the game's N-S, first), and under snow. */
const CROSSING_PAVED = 1374, CROSSING_SNOW = 1378;

/** The road sprite offset for a road joining the edges in `dirs` (a bit per direction) on slope s. */
function roadOffset(dirs: number, s: number): number {
  if (s !== SLOPE_FLAT) return ROAD_SLOPE_OFFSET[s] ?? 0;
  let bits = 0;
  for (let d = 0; d < 4; d++) if (dirs & (1 << d)) bits |= ROAD_BIT[d];
  return ROAD_OFFSET[bits];
}

/**
 * Rails set into a street, by track bit on flat land (rail0 to rail5, in the
 * order of OVERLAY), and by slope (rail6 to rail9): a single pair, laid as
 * plain track, so the line runs on straight from track off the street.
 */
const STREET_RAIL: Record<number, string> = { [TRACK_X]: 'rail0', [TRACK_Y]: 'rail1', [TRACK_UPPER]: 'rail2', [TRACK_LOWER]: 'rail3', [TRACK_RIGHT]: 'rail4', [TRACK_LEFT]: 'rail5' };
const STREET_RAIL_SLOPED: Record<number, string> = { [SLOPE_NE]: 'rail6', [SLOPE_SE]: 'rail7', [SLOPE_SW]: 'rail8', [SLOPE_NW]: 'rail9' };

/** The paved road for road sprite offset k, under snow or not, without its centre line where rails run along it. */
const streetSprite = (snow: boolean, k: number, rails: boolean) => {
  const n = (snow ? ROAD_SNOW : ROAD_PAVED) + k;
  return rails ? `${n}/plain` : n;
};

/** The rails of track bits `bits` set into a street on slope s. */
function drawStreetRails(ctx: CanvasRenderingContext2D, bits: number, s: number, px: number, py: number) {
  if (s !== SLOPE_FLAT) {
    if (bits && STREET_RAIL_SLOPED[s]) sprite(ctx, STREET_RAIL_SLOPED[s], px, py);
    return;
  }
  for (const b of [TRACK_X, TRACK_Y, TRACK_UPPER, TRACK_LOWER, TRACK_LEFT, TRACK_RIGHT]) if (bits & b) sprite(ctx, STREET_RAIL[b], px, py);
}

/**
 * A street tile: the paved road, or a level crossing where track crosses it,
 * and rails set into the road where track runs along it, which takes the
 * road's centre line away, as on a one-way street. As OpenTTD, roads above
 * the snow line lie under snow, and a crossing is barred, its red lights
 * flashing, while a train is on it or coming up to it. (px, py) is the
 * tile's top corner; blink is the step of the flashing, or -1 if not barred.
 */
function drawStreetTile(ctx: CanvasRenderingContext2D, lvl: Level, i: number, px: number, py: number, s: number, z: number, mask: number, flashing: Set<number>, blink: number) {
  const road = lvl.roads[i];
  const snow = lvl.climate === 'arctic' && z > lvl.snowLine;
  let across = -1;
  for (const p of [0, 1]) if (hasPiece(mask, p) && !(road & (1 << PIECES[p][0]))) across = p;
  const along = across >= 0 ? mask & ~(1 << across) : mask;
  if (across >= 0) {
    const barred = flashing.has(i * 6 + across);
    // OpenTTD's barred crossing is the next sprite but one; the paved ones are in every climate's colours.
    const n = (snow ? CROSSING_SNOW : CROSSING_PAVED) + across + (barred ? 2 : 0);
    const climate = snow || lvl.climate === 'temperate' ? '' : `/${lvl.climate}`;
    sprite(ctx, `${n}${climate}${along ? '/plain' : ''}${barred ? `/lit${blink}` : ''}`, px, py);
  } else sprite(ctx, streetSprite(snow, roadOffset(road, s), along !== 0), px, py);
  drawStreetRails(ctx, maskToBits(along), s, px, py);
}

/** Cheap deterministic noise per tile, for picking trees and houses. */
function hash(i: number, k: number) {
  const s = Math.sin(i * 127.1 + k * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

// ---------------------------------------------------------------------------
// Ground: terrain, foundations and track, drawn back to front.

const edgeMid = (x: number, y: number, d: Dir): Point => [x + 0.5 + MID[d][0] / 2, y + 0.5 + MID[d][1] / 2];

/**
 * OpenTTD's DrawFoundation: the foundation sprite for a tile whose lowest
 * corner is at height z; (px, py) is its top corner at height 0. Returns the
 * slope and height on top of the foundation.
 */
function drawFoundation(ctx: CanvasRenderingContext2D, px: number, py: number, f: number, s: number, z: number, look: Look) {
  if (f === F_NONE) return { s, z };
  const at = (name: string | number, zz: number) => sprite(ctx, foundationSprite(look, name), px, py - zz * Z);
  const a = applyFoundation(f, s);
  if (isSteep(s)) {
    if (!isNonContinuous(f)) at(FOUNDATION_BASE + (s & 15), z); // lower part
    const hc = highestCorner(s);
    if (f === F_INCLINED_X || f === F_INCLINED_Y) at(`fi${hc * 2 + (f === F_INCLINED_Y ? 1 : 0)}`, z + a.dz);
    else if (isHalftileFoundation(f)) at(`fh${hc}`, z + 1);
  } else if (f === F_LEVELED) {
    at(FOUNDATION_BASE + s, z);
  } else if (isHalftileFoundation(f)) {
    at(`fh${f - F_HALFTILE}`, z);
  } else if (isSpecialRailFoundation(f)) {
    const c = (f - F_RAIL) as Corner;
    if (s === SLOPE_NS || s === SLOPE_EW) at(FOUNDATION_BASE + slopeWithThreeCorners(c), z);
    else at(`fi${2 * c + (s === SLOPE_SW || s === SLOPE_NE ? 1 : 0)}`, z);
  } else {
    at(`fi${highestCorner(s) * 2 + (f === F_INCLINED_Y ? 1 : 0)}`, z);
  }
  return { s: a.s, z: z + a.dz };
}

/** OpenTTD's _halftile_sub_sprite: the part of a tile sprite, around its anchor, that shows corner c's half. */
function clipHalftile(ctx: CanvasRenderingContext2D, x: number, y: number, c: Corner) {
  x = Math.round(x);
  y = Math.round(y);
  const big = 200;
  ctx.beginPath();
  if (c === 0) ctx.rect(x - big, y - big, big, 2 * big); // W: x < 0
  else if (c === 2) ctx.rect(x + 2, y - big, big, 2 * big); // E: x >= 2
  else if (c === 3) ctx.rect(x - big, y - big, 2 * big, big + 8); // N: y < 8
  else ctx.rect(x - big, y + 7, 2 * big, big); // S: y >= 7
  ctx.clip();
}

/** OpenTTD's DrawTrackBits: ground, foundation and rails of a tile with track. (px, py) is the tile's top corner at height 0. */
function drawTrackTile(ctx: CanvasRenderingContext2D, px: number, py: number, s: number, z: number, bits: number, look: Look) {
  let f = railFoundation(s, bits);
  let hc = -1;
  if (isNonContinuous(f)) {
    hc = f === F_STEEP_BOTH ? highestCorner(s) : f - F_HALFTILE;
    bits &= ~cornerToTrackBits(hc as Corner);
    f = f === F_STEEP_BOTH ? F_STEEP_LOWER : F_NONE;
  }
  const top = drawFoundation(ctx, px, py, f, s, z, look);
  const ty = py - top.z * Z;
  const rail = (n: number, yy: number) => sprite(ctx, railSprite(look, n), px, yy);
  if (!bits) sprite(ctx, plainGround(look, top.s), px, ty);
  else if (top.s !== SLOPE_FLAT) rail(TRACK_Y_SPRITE + TRACK_SLOPED[top.s], ty);
  else if (PLAIN_TRACK[bits]) rail(PLAIN_TRACK[bits], ty);
  else {
    rail(junctionGround(bits), ty);
    for (const b of [TRACK_X, TRACK_Y, TRACK_UPPER, TRACK_LOWER, TRACK_LEFT, TRACK_RIGHT]) if (bits & b) rail(OVERLAY[b], ty);
  }
  if (hc >= 0) {
    // The raised half: its own foundation, then the track on top.
    const c = hc as Corner;
    let zz = top.z;
    if (isSteep(top.s)) {
      zz += 1;
      sprite(ctx, foundationSprite(look, `fh${c}`), px, py - zz * Z);
    } else {
      sprite(ctx, foundationSprite(look, `fh${c}`), px, ty);
    }
    const hy = py - zz * Z;
    ctx.save();
    clipHalftile(ctx, px, hy, c);
    rail(TRACK_Y_SPRITE + TRACK_SLOPED[slopeWithThreeCorners(oppositeCorner(c))], hy);
    ctx.restore();
  }
}

/** The two ends of a piece, in the middle of the tile edges it joins, with their heights. */
function pieceEnds(lvl: Level, H: Heights, x: number, y: number, p: number): [Point3, Point3] {
  const [a, b] = PIECES[p];
  return [
    [...edgeMid(x, y, a), edgeZ(lvl, H, x, y, a)],
    [...edgeMid(x, y, b), edgeZ(lvl, H, x, y, b)],
  ];
}

/**
 * The colour of the line whose trains use a piece. Where lines of different
 * colours join, the piece takes each colour in turn.
 */
function pieceColor(colors: Set<string> | undefined, time: number): string | null {
  if (!colors || colors.size === 0) return null;
  const all = [...colors].sort();
  return all[Math.floor(time * 2.5) % all.length];
}

/** Length of a dash and the gap after it, in screen pixels at zoom 1. */
const DASH = 5;
const DASH_GAP = 4;

/**
 * A dashed line in a line's colour down the middle of a stretch of track,
 * from a to b, to show which trains use it. Each stretch fits a whole number
 * of dashes, with half a gap at each end, so the dashes run on evenly from one
 * piece to the next.
 */
function drawDashes(ctx: CanvasRenderingContext2D, L: Layout, a: Point3, b: Point3, color: string) {
  const pa = project(L, ...a), pb = project(L, ...b);
  const len = Math.hypot(pb[0] - pa[0], pb[1] - pa[1]);
  const k = len / (Math.max(1, Math.round(len / (DASH + DASH_GAP))) * (DASH + DASH_GAP));
  ctx.save();
  ctx.setLineDash([DASH * k, DASH_GAP * k]);
  ctx.lineDashOffset = (-DASH_GAP * k) / 2;
  ctx.beginPath();
  ctx.moveTo(...pa);
  ctx.lineTo(...pb);
  // A dark edge, then the colour.
  ctx.lineCap = 'round';
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.5)';
  ctx.lineWidth = 3.5;
  ctx.stroke();
  ctx.strokeStyle = COLORS[color];
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.restore();
}

function drawGround(ctx: CanvasRenderingContext2D, s: Scene, L: Layout) {
  const { level: lvl, state, analysis, cut } = s;
  const { tracks, heights: H } = state;
  const water = `${WATER}${lvl.climate === 'temperate' ? '' : `/${lvl.climate}`}/${Math.floor(s.time * 2.5) % 5}`;
  const V = cutHeights(H, cut);
  const flashing = flashingPieces(s.trains), blink = blinkStep(s.time);
  // Tunnels at the height the land is cut down to, by tile.
  const shown = new Map<number, Tunnel>();
  for (const t of analysis.tunnels.values()) if (t.z === cut) for (const i of t.tiles) shown.set(i, t);
  for (let y = 0; y < lvl.h; y++) {
    for (let x = 0; x < lvl.w; x++) {
      const i = y * lvl.w + x;
      if (isCut(lvl, H, cut, x, y)) {
        // Bare land where the earth is cut away, and any tunnel at this height in it.
        const t = tileSlope(V, lvl.w, x, y);
        const [px, py] = project(L, x, y, t.z);
        sprite(ctx, BARE + slopeSprite(t.s), px, py);
        const tunnel = shown.get(i);
        if (tunnel) {
          sprite(ctx, bareTrack(tunnel.dir), px, py);
          const color = s.dashes && pieceColor(analysis.pieceColors.get(linkKey(tunnel)), s.time);
          const [a, b] = PIECES[straightPiece(tunnel.dir)];
          if (color) drawDashes(ctx, L, [...edgeMid(x, y, a), t.z], [...edgeMid(x, y, b), t.z], color);
        }
        continue;
      }
      const t = tileSlope(H, lvl.w, x, y);
      const [px, py] = project(L, x, y, t.z);
      const kind = lvl.terrain[i];
      if (kind === '~') {
        sprite(ctx, water, px, py);
        continue;
      }
      if (isBuilding(kind)) {
        const spec = houseSpecAt(lvl, H, i);
        if (!spec) {
          const house = houseAt(i);
          sprite(ctx, s.buildings ? house.built[0] : house.site[0], px, py);
          continue;
        }
        const ground = (s.buildings ? spec.built : spec.site).ground;
        // Grass under a house is the climate's grass.
        sprite(ctx, ground === String(GRASS) || !ground ? clearGround(lvl, i, t.s, t.z) : ground, px, py);
        continue;
      }
      if (kind === '^') {
        sprite(ctx, cragSprite(lvl, t.s, t.z), px, py);
        continue;
      }
      const mask = tracks[i];
      if (kind === '=') {
        drawStreetTile(ctx, lvl, i, px, py, t.s, t.z, mask, flashing, blink);
        for (let p = 0; p < 6; p++) {
          const color = hasPiece(mask, p) && s.dashes && pieceColor(analysis.pieceColors.get(i * 6 + p), s.time);
          if (color) drawDashes(ctx, L, ...pieceEnds(lvl, H, x, y, p), color);
        }
        continue;
      }
      if (!mask) {
        sprite(ctx, kind === 'F' ? FIELDS[Math.floor(hash(farmAt(lvl, i), 5) * FIELDS.length)] + slopeSprite(t.s) : clearGround(lvl, i, t.s, t.z), px, py);
        continue;
      }
      if (isBridge(mask)) {
        // OpenTTD's bridge head: its foundation and grass here, the head itself with the things that stand up.
        const b = analysis.bridgeAt.get(i);
        const f = b ? b.heads[i === b.a ? 0 : 1].f : F_NONE;
        const look = linkLook(lvl, i, t.z);
        const top = drawFoundation(ctx, px, py + t.z * Z, f, t.s, t.z, look);
        sprite(ctx, plainGround(look, top.s), px, py + (t.z - top.z) * Z);
        continue;
      }
      if (isTunnel(mask)) {
        // OpenTTD's tunnel entrance: the back part here, the front part with the things that stand up.
        const tunnel = analysis.tunnels.get(i);
        if (!tunnel) continue;
        const d = inward(tunnel, i);
        sprite(ctx, tunnelSprite(linkLook(lvl, i, t.z), d * 2), px, py);
        const color = s.dashes && pieceColor(analysis.pieceColors.get(linkKey(tunnel)), s.time);
        // The dashes run up to the portal.
        if (color) drawDashes(ctx, L, [...edgeMid(x, y, opp(d)), t.z], [x + 0.5, y + 0.5, t.z], color);
        continue;
      }
      const bits = maskToBits(mask);
      drawTrackTile(ctx, px, py + t.z * Z, t.s, t.z, bits, railLook(lvl, i, t.s, t.z, bits));
      for (let p = 0; p < 6; p++) {
        if (!hasPiece(mask, p)) continue;
        const color = s.dashes && pieceColor(analysis.pieceColors.get(i * 6 + p), s.time);
        if (color) drawDashes(ctx, L, ...pieceEnds(lvl, H, x, y, p), color);
      }
    }
  }
}

/** The way into the tunnel at its entrance i. */
const inward = (t: Tunnel, i: number): Dir => (i === t.a ? t.dir : opp(t.dir));

/** How far down the cut faces of the land go, below height 0. */
const BASE = -1.5;
const FACE_X = '#6e5434'; // faces turned to the lower right (+x)
const FACE_Y = '#574129'; // faces turned to the lower left (+y)

/** The cut faces of the land along the two front edges of the map. */
function drawSkirt(ctx: CanvasRenderingContext2D, s: Scene, L: Layout) {
  const { level: lvl } = s;
  const H = cutHeights(s.state.heights, s.cut);
  const W1 = lvl.w + 1;
  const base = BASE;
  const face = (pts: [number, number][], fill: string) => {
    ctx.beginPath();
    for (const [cx, cy] of pts) ctx.lineTo(...project(L, cx, cy, H[cy * W1 + cx]));
    for (let k = pts.length - 1; k >= 0; k--) ctx.lineTo(...project(L, pts[k][0], pts[k][1], base));
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
  };
  face(Array.from({ length: lvl.h + 1 }, (_, k) => [lvl.w, k] as [number, number]), FACE_X);
  face(Array.from({ length: lvl.w + 1 }, (_, k) => [k, lvl.h] as [number, number]), FACE_Y);
  // Strata lines.
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.18)';
  ctx.lineWidth = 1;
  for (let z = 0; z >= base; z -= 0.5) {
    ctx.beginPath();
    ctx.moveTo(...project(L, lvl.w, 0, z));
    ctx.lineTo(...project(L, lvl.w, lvl.h, z));
    ctx.lineTo(...project(L, 0, lvl.h, z));
    ctx.stroke();
  }
}

// ---------------------------------------------------------------------------
// Gates: a block of land just outside the map at the gate's own height, with
// track on top, and an arrow.

/** Height a gate's block shows at: its own, or where the land is cut away. */
const gateTop = (g: Gate, cut: number | null) => (cut === null ? g.z : Math.min(g.z, cut));

/** How far either side of the middle of a straight track its ballast reaches, in tiles. */
const BALLAST = 0.25;

/**
 * The top of gate g's block, whose tile is (x, y) with its top corner at
 * (px, py): the ground of the tile next to it on the map (grass, snow as deep
 * as there, desert, the same field, or the street running on), with the
 * track's ballast and rails laid over it.
 */
function drawGateTop(ctx: CanvasRenderingContext2D, s: Scene, L: Layout, g: Gate, x: number, y: number, px: number, py: number) {
  const lvl = s.level;
  const i = g.y * lvl.w + g.x;
  const z = tileSlope(s.state.heights, lvl.w, g.x, g.y).z;
  const kind = lvl.terrain[i];
  const along = (1 << g.dir) | (1 << opp(g.dir));
  if (kind === '=' && lvl.roads[i] & (1 << g.dir)) {
    // The street runs on, with the rails set into it.
    const snow = lvl.climate === 'arctic' && z > lvl.snowLine;
    sprite(ctx, streetSprite(snow, roadOffset(along, SLOPE_FLAT), true), px, py);
    drawStreetRails(ctx, g.dir % 2 === 0 ? TRACK_X : TRACK_Y, SLOPE_FLAT, px, py); // N-S or E-W
    return;
  }
  const field = kind === 'F' ? FIELDS[Math.floor(hash(farmAt(lvl, i), 5) * FIELDS.length)] : null;
  sprite(ctx, field ?? clearGround(lvl, i, SLOPE_FLAT, z), px, py);
  // The ballast and rails: the track sprite, cut down to the band along its middle.
  const look: Look = { climate: lvl.climate, snow: lvl.climate === 'arctic' ? z > lvl.snowLine : isDesert(lvl, i) };
  const [ox, oy] = MID[g.dir];
  const side = (k: number): Point => [x + 0.5 - oy * k, y + 0.5 + ox * k];
  const band = [side(BALLAST), side(-BALLAST)].flatMap(([cx, cy]) => [
    project(L, cx + ox / 2, cy + oy / 2, g.z),
    project(L, cx - ox / 2, cy - oy / 2, g.z),
  ]);
  ctx.save();
  ctx.beginPath();
  for (const k of [0, 1, 3, 2]) ctx.lineTo(...band[k]);
  ctx.clip();
  sprite(ctx, railSprite(look, g.dir === 0 || g.dir === 2 ? 1012 : 1011), px, py);
  ctx.restore();
}

/** The gate blocks behind the map (front false) or in front of it (front true), back to front. */
function drawGateBlocks(ctx: CanvasRenderingContext2D, s: Scene, L: Layout, front: boolean) {
  const gates = s.level.gates.filter((g) => (g.dir === 1 || g.dir === 2) === front);
  gates.sort((a, b) => a.x + DX[a.dir] + a.y + DY[a.dir] - (b.x + DX[b.dir] + b.y + DY[b.dir]));
  for (const g of gates) {
    const x = g.x + DX[g.dir], y = g.y + DY[g.dir];
    const z = gateTop(g, s.cut);
    const quad = (pts: Point3[], fill: string) => {
      ctx.beginPath();
      for (const p of pts) ctx.lineTo(...project(L, ...p));
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
    };
    // The two faces turned to the viewer, down to the foot of the land, with strata lines.
    quad([[x + 1, y, z], [x + 1, y + 1, z], [x + 1, y + 1, BASE], [x + 1, y, BASE]], FACE_X);
    quad([[x, y + 1, z], [x + 1, y + 1, z], [x + 1, y + 1, BASE], [x, y + 1, BASE]], FACE_Y);
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.18)';
    ctx.lineWidth = 1;
    for (let k = Math.floor(z * 2) / 2; k >= BASE; k -= 0.5) {
      ctx.beginPath();
      ctx.moveTo(...project(L, x + 1, y, k));
      ctx.lineTo(...project(L, x + 1, y + 1, k));
      ctx.lineTo(...project(L, x, y + 1, k));
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.35)';
    ctx.beginPath();
    ctx.moveTo(...project(L, x + 1, y, z));
    ctx.lineTo(...project(L, x + 1, y + 1, z));
    ctx.lineTo(...project(L, x, y + 1, z));
    ctx.moveTo(...project(L, x + 1, y + 1, z));
    ctx.lineTo(...project(L, x + 1, y + 1, BASE));
    ctx.stroke();
    // The top: track, or bare land where it is cut away.
    const [px, py] = project(L, x, y, z);
    if (z < g.z) {
      sprite(ctx, BARE, px, py);
      continue;
    }
    drawGateTop(ctx, s, L, g, x, y, px, py);
    const [a, b] = PIECES[straightPiece(g.dir)];
    if (s.dashes) drawDashes(ctx, L, [...edgeMid(x, y, a), z], [...edgeMid(x, y, b), z], g.color);
  }
}

function drawGateMarks(ctx: CanvasRenderingContext2D, s: Scene, L: Layout) {
  const { level: lvl, analysis } = s;
  lvl.gates.forEach((g, gi) => {
    const z = gateTop(g, s.cut);
    const [mx, my] = edgeMid(g.x, g.y, g.dir);
    const ox = DX[g.dir], oy = DY[g.dir];
    // An arrow lying on the gate's block, pointing the way trains go.
    const sign = g.out ? 1 : -1;
    const at = (along: number, side: number) =>
      project(L, mx + ox * (0.42 + along * sign) + -oy * side, my + oy * (0.42 + along * sign) + ox * side, z);
    const running = analysis.running.has(gi);
    ctx.beginPath();
    for (const [a, b] of [[0.22, 0], [-0.04, 0.24], [-0.04, 0.1], [-0.24, 0.1], [-0.24, -0.1], [-0.04, -0.1], [-0.04, -0.24]]) ctx.lineTo(...at(a, b));
    ctx.closePath();
    ctx.fillStyle = COLORS[g.color];
    ctx.strokeStyle = running ? '#ffffff' : '#1b1f23';
    ctx.lineWidth = 1.5;
    ctx.lineJoin = 'round';
    ctx.fill();
    ctx.stroke();
    // A badge with the line's letter, standing over the arrow.
    const [bx, by] = project(L, mx + ox * 0.42, my + oy * 0.42, z);
    const r = 7, lift = 30;
    ctx.strokeStyle = 'rgba(20, 20, 20, 0.6)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(bx, by);
    ctx.lineTo(bx, by - lift + r);
    ctx.stroke();
    ctx.fillStyle = COLORS[g.color];
    ctx.strokeStyle = running ? '#ffffff' : '#1b1f23';
    ctx.beginPath();
    ctx.arc(bx, by - lift, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.font = `bold ${r * 1.3}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(g.out ? g.color : g.color.toLowerCase(), bx, by - lift + 0.5);
  });
}

// ---------------------------------------------------------------------------
// Things that stand up: trees, houses and trains. Each has a box on the
// ground (in tiles) and is drawn after everything whose box lies behind it.

interface Thing {
  /** Box, in tiles and height steps. Larger x, y or z is nearer the viewer. */
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  z0: number;
  z1: number;
  rect: { x0: number; y0: number; x1: number; y1: number };
  draw: () => void;
}

type Box = [x0: number, x1: number, y0: number, y1: number, z0: number, z1: number];

/** A sprite standing in a box; `after` draws on top of it, such as the dashes on a bridge. */
function thing(
  ctx: CanvasRenderingContext2D,
  L: Layout,
  name: string | number,
  at: Point3,
  box: Box,
  alpha = 1,
  after?: () => void,
): Thing {
  const [sx, sy] = project(L, at[0], at[1], at[2]);
  return {
    ...boxOf(box),
    rect: spriteRect(name, sx, sy),
    draw: () => {
      if (alpha <= 0) return;
      ctx.globalAlpha = alpha;
      sprite(ctx, name, sx, sy);
      ctx.globalAlpha = 1;
      after?.();
    },
  };
}

const boxOf = (box: Box) => ({ x0: box[0], x1: box[1], y0: box[2], y1: box[3], z0: box[4], z1: box[5] });

/** How tall things are, in height steps: trains and what stands beside the track stay under bridges, as in OpenTTD. */
const TREE_HEIGHT = 6;
const HOUSE_HEIGHT = 4;
const LOW_HEIGHT = 0.75;

/** A tree stump in pixels, its bottom middle on the ground: cut wood, growth ring, lit and shaded bark. */
const STUMP = ['.aaa.', 'abbba', 'kaaak', 'kkkdd', '.kkd.'];
const STUMP_COLORS: Record<string, string> = { a: '#d9b77e', b: '#a87b45', k: '#7a5230', d: '#4f3420' };

function stumpThing(ctx: CanvasRenderingContext2D, L: Layout, at: Point3, box: Box): Thing {
  const [px, py] = project(L, at[0], at[1], at[2]);
  const x = Math.round(px) - 2, y = Math.round(py) - STUMP.length + 1;
  return {
    ...boxOf(box),
    rect: { x0: x, y0: y, x1: x + 5, y1: y + STUMP.length },
    draw: () => {
      STUMP.forEach((row, r) => {
        for (let c = 0; c < row.length; c++) {
          const color = STUMP_COLORS[row[c]];
          if (!color) continue;
          ctx.fillStyle = color;
          ctx.fillRect(x + c, y + r, 1, 1);
        }
      });
    },
  };
}

const overlaps = (a: Thing['rect'], b: Thing['rect']) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
/** OpenTTD's test of whether a lies behind b: so it is along some axis. */
const behind = (a: Thing, b: Thing) => a.x1 <= b.x0 || a.y1 <= b.y0 || a.z1 <= b.z0;

/** Painter's order: back to front, settling overlaps by the ground boxes. */
function sortThings(things: Thing[]): Thing[] {
  const n = things.length;
  const depth = (t: Thing) => t.x0 + t.x1 + t.y0 + t.y1;
  things.sort((a, b) => depth(a) - depth(b));
  const after: number[][] = things.map(() => []);
  const blockers = new Array(n).fill(0);
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const a = things[i], b = things[j];
      if (!overlaps(a.rect, b.rect)) continue;
      const ab = behind(a, b), ba = behind(b, a);
      // Boxes behind each other along different axes can't really overlap on
      // screen, only their sprites' rectangles do: leave their order to the
      // others. Boxes that meet keep the rough depth order.
      if (ab && ba) continue;
      const [first, second] = ab ? [i, j] : ba ? [j, i] : [i, j];
      after[first].push(second);
      blockers[second]++;
    }
  }
  const out: Thing[] = [];
  const done = new Array(n).fill(false);
  // Kahn's algorithm, always taking the shallowest ready thing; on a cycle,
  // fall back to the shallowest remaining one.
  while (out.length < n) {
    let pick = -1;
    for (let i = 0; i < n; i++) if (!done[i] && blockers[i] === 0) { pick = i; break; }
    if (pick < 0) pick = done.indexOf(false);
    done[pick] = true;
    out.push(things[pick]);
    for (const j of after[pick]) blockers[j]--;
  }
  return out;
}

/**
 * OpenTTD's DrawClearLandFence: hedges or fences along the edges of a field
 * tile where it meets anything but the same field, at the height of the
 * edge's corner, each placed as OpenTTD places it.
 */
function fenceThings(ctx: CanvasRenderingContext2D, L: Layout, s: Scene, out: Thing[], x: number, y: number) {
  const { level: lvl } = s;
  const { tracks, heights: H } = s.state;
  const i = y * lvl.w + x;
  const farm = farmAt(lvl, i);
  const base = FENCES[Math.floor(hash(farm, 6) * FENCES.length)];
  const { s: slope } = tileSlope(H, lvl.w, x, y);
  const W1 = lvl.w + 1;
  // Corner heights: n (x, y), e (x+1, y), s (x+1, y+1), w (x, y+1).
  const cz = (cx: number, cy: number) => H[cy * W1 + cx];
  for (let d = 0 as Dir; d < 4; d++) {
    const nx = x + DX[d], ny = y + DY[d], n = ny * lvl.w + nx;
    const inside = nx >= 0 && ny >= 0 && nx < lvl.w && ny < lvl.h;
    if (inside && farmAt(lvl, n) === farm && !tracks[n]) continue;
    const name = base + FENCE_MOD[d][slope];
    // S and E fences hang from the south corner; N and W ones are drawn from the tile beyond that edge, at its south corner.
    const [ax, ay, az] = d === 2 || d === 1 ? [x, y, cz(x + 1, y + 1)] : d === 0 ? [x, y - 1, cz(x + 1, y)] : [x - 1, y, cz(x, y + 1)];
    const lo = Math.min(...tileCorners(H, lvl.w, x, y));
    out.push(thing(ctx, L, name, [ax, ay, az], [...EDGE_BOX(x, y, d), lo, lo + LOW_HEIGHT]));
  }
}

/** Thin ground boxes along each edge of a tile, for things that stand along it. */
const EDGE_BOX = (x: number, y: number, d: Dir): [number, number, number, number] => {
  const t = 0.06;
  return d === 0 ? [x, x + 1, y, y + t] : d === 1 ? [x + 1 - t, x + 1, y, y + 1] : d === 2 ? [x, x + 1, y + 1 - t, y + 1] : [x, x + t, y, y + 1];
};

function sceneryThings(ctx: CanvasRenderingContext2D, s: Scene, L: Layout, out: Thing[]) {
  const { level: lvl } = s;
  const { tracks, heights: H } = s.state;
  const bridged = new Set(s.analysis.bridges.flatMap((b) => b.tiles));
  for (let y = 0; y < lvl.h; y++) {
    for (let x = 0; x < lvl.w; x++) {
      const i = y * lvl.w + x;
      if (isCut(lvl, H, s.cut, x, y)) continue;
      const kind = lvl.terrain[i];
      const tunnel = isTunnel(tracks[i]) ? s.analysis.tunnels.get(i) : undefined;
      if (tunnel) {
        // The front of the portal: the hillside over the tunnel mouth, as OpenTTD sorts it, along the inner edge.
        const d = inward(tunnel, i);
        const look = linkLook(lvl, i, tileSlope(H, lvl.w, x, y).z);
        out.push(thing(ctx, L, tunnelSprite(look, d * 2 + 1), [x + 15 / 16, y + 15 / 16, tunnel.z], [...EDGE_BOX(x, y, d), tunnel.z, tunnel.z + 1]));
        continue;
      }
      // Trees are cleared where track is laid and under bridges.
      if ((kind === 'T' || kind === 'Y') && !tracks[i] && !bridged.has(i)) {
        const tz = tileSlope(H, lvl.w, x, y).z;
        const count = 2 + Math.floor(hash(i, 3) * 3);
        for (let k = 0; k < count; k++) {
          // Spread the trees over the four quarters of the tile.
          const q = (k + Math.floor(hash(i, 4) * 4)) % 4;
          const tx = x + 0.15 + (q & 1) * 0.45 + hash(i, k + 10) * 0.25;
          const ty = y + 0.15 + (q >> 1) * 0.45 + hash(i, k + 20) * 0.25;
          const name = treeAt(lvl, i, k + 30, tz);
          const at: Point3 = [tx, ty, groundZ(lvl, H, tx, ty)];
          const box: Box = [tx - 0.1, tx + 0.1, ty - 0.1, ty + 0.1, at[2], at[2] + TREE_HEIGHT];
          out.push(s.trees ? thing(ctx, L, name, at, box) : stumpThing(ctx, L, at, box));
        }
      } else if (isBuilding(kind)) {
        const z = tileSlope(H, lvl.w, x, y).z;
        const spec = houseSpecAt(lvl, H, i);
        if (spec) {
          // OpenTTD's box, its x axis along the game's y.
          const t = s.buildings ? spec.built : spec.site;
          const [dx, dy, sx, sy, sz] = t.box;
          const bx = x + dy / 16, by = y + dx / 16;
          if (t.building) out.push(thing(ctx, L, t.building, [bx, by, z], [bx, bx + sy / 16, by, by + sx / 16, z, z + Math.max(1, sz / Z)]));
          continue;
        }
        const house = houseAt(i);
        const name = s.buildings ? house.built[1] : house.site[1];
        if (name !== null) out.push(thing(ctx, L, name, [x, y, z], [x + 0.1, x + 0.9, y + 0.1, y + 0.9, z, z + HOUSE_HEIGHT]));
      } else if (kind === 'F' && !tracks[i]) {
        fenceThings(ctx, L, s, out, x, y);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Bridges, drawn as OpenTTD's DrawTile_TunnelBridge and DrawBridgeMiddle do.
// The boxes are OpenTTD's too, except that the floor's covers the whole tile
// under the deck (OpenTTD adds an empty box there for that), so that whatever
// is under the bridge is drawn before it.

/** OpenTTD's BRIDGE_Z_START: how far below the deck bridge sprites are placed, in pixels. */
const BRIDGE_Z_START = 3;

function bridgeThings(ctx: CanvasRenderingContext2D, s: Scene, L: Layout, out: Thing[]) {
  const { level: lvl, analysis, cut } = s;
  for (const b of analysis.bridges) {
    // Bridges above the cut are hidden with the land.
    if (cut !== null && b.z > cut) continue;
    const spr = BRIDGE_SPRITES[b.look];
    const color = s.dashes ? pieceColor(analysis.pieceColors.get(linkKey(b)), s.time) : null;
    // OpenTTD's X axis is the game's N-S.
    const axis = b.dir === 2 ? 0 : 1;
    const last = b.tiles.length - 1;
    b.tiles.forEach((i, k) => {
      const x = i % lvl.w, y = Math.floor(i / lvl.w);
      if (k === 0 || k === last) {
        const h = b.heads[k ? 1 : 0];
        const d = k ? opp(b.dir) : b.dir; // towards the other head
        const flat = h.s === SLOPE_FLAT;
        const name = spr.heads[RAMP_OFFSET[d] + (flat ? 4 : 0)];
        // A ramp's box is flat, so that a train on it is drawn after it.
        out.push(
          thing(ctx, L, name, [x, y, h.z], [x, x + 1, y, y + 1, h.z, h.z + (flat ? 0 : 1)], 1, () => {
            if (color) drawDashes(ctx, L, [...edgeMid(x, y, opp(d)), headOuterZ(h)], [...edgeMid(x, y, d), b.z], color);
          }),
        );
        return;
      }
      // The heads are north (a) and south (b) of the middle.
      const [floor, roof, pillar] = spr.pieces[bridgePiece(k, last - k)][axis];
      const z = b.z - BRIDGE_Z_START / Z;
      const dashes = () => {
        if (color) drawDashes(ctx, L, [...edgeMid(x, y, opp(b.dir)), b.z], [...edgeMid(x, y, b.dir), b.z], color);
      };
      if (floor) out.push(thing(ctx, L, floor, [x, y, z], [x, x + 1, y, y + 1, b.z - 1 / Z, b.z], 1, dashes));
      if (roof) {
        // The front of the bridge, between the train and the viewer, along the front edge.
        const at: Point3 = axis === 0 ? [x + 12 / 16, y, z] : [x, y + 12 / 16, z];
        const box: Box = axis === 0 ? [x + 15 / 16, x + 1, y, y + 1, b.z, b.z + 5] : [x, x + 1, y + 15 / 16, y + 1, b.z, b.z + 5];
        out.push(thing(ctx, L, roof, at, box));
      }
      if (pillar) pillarThings(ctx, L, s, out, pillar, x, y, axis, b.z * Z - BRIDGE_Z_START);
    });
  }
}

/**
 * OpenTTD's DrawBridgePillars: columns of pillar sprites, 8 pixels apiece,
 * from under the deck (zTop, in pixels) down to the ground at the front and
 * back edges of the tile, with half a pillar more where one side of an edge
 * is lower.
 */
function pillarThings(ctx: CanvasRenderingContext2D, L: Layout, s: Scene, out: Thing[], name: string, x: number, y: number, axis: number, zTop: number) {
  const [cw, cs, ce, cn] = topCorners(s.level, s.state, x, y, s.cut).map((v) => v * Z);
  // GetSlopePixelZOnEdge on the edges the bridge crosses: the front and back corner of each.
  const [frontN, frontS, backN, backS] = axis === 0 ? [ce, cs, cn, cw] : [cw, cs, cn, ce];
  const pillar = (fx: number, fy: number, cz: number, half: 0 | 1 | null) => {
    const [px, py] = project(L, fx, fy, cz / Z);
    const box: Box = axis === 0 ? [fx, fx + 2 / 16, y, y + 1, (cz - 5) / Z, (cz + 1) / Z] : [x, x + 1, fy, fy + 2 / 16, (cz - 5) / Z, (cz + 1) / Z];
    out.push({
      ...boxOf(box),
      rect: spriteRect(name, px, py),
      draw: () => {
        if (half === null) return sprite(ctx, name, px, py);
        // OpenTTD's half_pillar_sub_sprite: the north or south half, split a little way from the anchor.
        const ax = Math.round(px), big = 200;
        const split = ax + (axis === 0 ? -14 : 16);
        ctx.save();
        ctx.beginPath();
        if ((axis === 0) === (half === 0)) ctx.rect(split, py - big, big, 2 * big);
        else ctx.rect(split - big, py - big, big, 2 * big);
        ctx.clip();
        sprite(ctx, name, px, py);
        ctx.restore();
      },
    });
  };
  const column = (fx: number, fy: number, top: number, n: number, so: number) => {
    const bottom = Math.max(n, so);
    let cz = top;
    for (; cz >= bottom; cz -= Z) pillar(fx, fy, cz, null);
    if (n < bottom) pillar(fx, fy, cz, 0);
    if (so < bottom) pillar(fx, fy, cz, 1);
  };
  column(axis === 0 ? x + 12 / 16 : x, axis === 0 ? y : y + 12 / 16, zTop, frontN, frontS);
  // The back ones, without the top two parts, which the bridge hides.
  const top = zTop - 2 * Z;
  if (backN <= top || backS <= top) column(axis === 0 ? x + 3 / 16 : x, axis === 0 ? y : y + 3 / 16, top, backN, backS);
}

// ---------------------------------------------------------------------------
// Trains

/**
 * Whether a train is seen at a point of its way: in the open where the land
 * isn't cut away, in a tunnel only up to the middle of the entrance tile (as
 * OpenTTD hides trains a little way into the portal), or anywhere in a tunnel
 * at the height the land is cut down to.
 */
function trainSeen(lvl: Level, H: Heights, cut: number | null, p: PathPoint): boolean {
  const [fx, fy, z, tunnel, depth] = p;
  if (cut !== null && tunnel === cut) return true;
  if (tunnel >= 0 && depth >= 0.5) return false;
  // Above the cut: on a bridge, which is hidden then.
  if (cut !== null && tunnel < 0 && z > cut + 1e-6) return false;
  const x = Math.min(lvl.w - 1, Math.max(0, Math.floor(fx))), y = Math.min(lvl.h - 1, Math.max(0, Math.floor(fy)));
  return !isCut(lvl, H, cut, x, y);
}

/**
 * Sprite view for a heading in game coordinates. OpenTTD's 8 directions run
 * N, NE, E, SE, S, SW, W, NW; our 4-view sprites repeat after SE.
 */
function view(dx: number, dy: number) {
  // Game (0, -1) is OpenTTD NE; each 45 degrees clockwise is the next direction.
  const a = Math.atan2(dy, dx); // 0 = game east = OpenTTD SE
  const dir = (Math.round(a / (Math.PI / 4)) + 3 + 8) % 8;
  return dir & 3;
}

/** A train, its engine in front, coming in from beyond the entry gate and leaving beyond the exit. */
function trainThings(ctx: CanvasRenderingContext2D, L: Layout, s: Scene, train: TrainView, out: Thing[]) {
  const { level: lvl } = s;
  const at = (d: number) => pathAt(train.points, train.cum, d);
  // Fade in and out over the far end of the gate's block.
  const fade = (fx: number, fy: number) => {
    const o = Math.max(-fx, fx - lvl.w, -fy, fy - lvl.h, 0);
    return Math.min(1, Math.max(0, (1 - o) / 0.6));
  };
  for (let k = 0; k < CARS; k++) {
    const mid = train.tail + (k + 0.5) * CAR;
    const [ax, ay] = at(mid - CAR * 0.4);
    const [bx, by] = at(mid + CAR * 0.4);
    const p = at(mid);
    if (!trainSeen(lvl, s.state.heights, s.cut, p)) continue;
    const name = `${(k === CARS - 1 ? ENGINE : WAGON) + view(bx - ax, by - ay)}/${train.color}`;
    const l = Math.hypot(bx - ax, by - ay) || 1;
    const hx = Math.abs(bx - ax) / l * 0.22 + 0.08, hy = Math.abs(by - ay) / l * 0.22 + 0.08;
    out.push(thing(ctx, L, name, [p[0], p[1], p[2]], [p[0] - hx, p[0] + hx, p[1] - hy, p[1] + hy, p[2], p[2] + LOW_HEIGHT], fade(p[0], p[1])));
  }
}

/** OpenTTD's electric path signals, red or green, standing beside the track before each crossing. */
function signalThings(ctx: CanvasRenderingContext2D, L: Layout, s: Scene, out: Thing[]) {
  for (const sig of s.signals) {
    if (!trainSeen(s.level, s.state.heights, s.cut, sig.at)) continue;
    const [x, y, z] = sig.at;
    out.push(thing(ctx, L, `sig${sig.facing * 2 + (sig.green ? 1 : 0)}`, [x, y, z], [x - 0.03, x + 0.03, y - 0.03, y + 0.03, z, z + LOW_HEIGHT]));
  }
}

// ---------------------------------------------------------------------------
// Ships and aircraft, for show.

/** OpenTTD's direction (N, NE, E, SE, S, SW, W, NW) of a heading in game coordinates: the view of an 8-view sprite. */
function direction(dx: number, dy: number) {
  return (Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) + 3 + 8) % 8;
}

/** The first of the 8 views of each ship (OpenTTD's _ship_sprites), and of each plane and helicopter. */
const SHIP_SPRITES: Record<ShipView['kind'], number> = { cargo: 3677, tanker: 3669, ferry: 3685, hovercraft: 3693 };
const PLANE_SPRITES = [3773, 3765, 3781, 3797, 3805];
const HELI_SPRITES = [3813, 3893];
/** SPR_ROTOR_MOVING_1: the first of 3 frames of a turning rotor, drawn ROTOR_Z_OFFSET pixels above the helicopter. */
const ROTOR = 3902;
const ROTOR_Z = 5 / Z;

/** The company colours the atlas has a vehicle in: the recolour sprite numbers after its sprite's name. */
const colourCache = new Map<number, string[]>();
function vehicleSprite(first: number, dir: number, variant: number): string {
  let list = colourCache.get(first);
  if (!list) {
    list = Object.keys(FRAMES).filter((k) => k.startsWith(`${first}/p`)).map((k) => k.slice(k.indexOf('/')));
    colourCache.set(first, list);
  }
  return `${first + dir}${list[variant % list.length]}`;
}

/**
 * Where a ship's sprite is anchored, from the ship, in tiles, for each of its
 * 8 views: OpenTTD draws a ship at the far corner of its box (x_offs and
 * y_offs in Ship::UpdateDeltaXY, in 16ths of a tile, its x being our y), and
 * the sprites' offsets count from there. A ship heading along a tile edge
 * lies a whole tile long, so drawn from the ship itself it would sail a
 * tile off to one side.
 */
const SHIP_ANCHOR: Point[] = [0, 1, 2, 3, 4, 5, 6, 7].map((dir) =>
  dir === 1 || dir === 5 ? [-3 / 16, -1] : dir === 3 || dir === 7 ? [-1, -3 / 16] : [-3 / 16, -3 / 16],
);

function shipThings(ctx: CanvasRenderingContext2D, L: Layout, s: Scene, out: Thing[]) {
  const { level: lvl } = s;
  for (const ship of s.ships) {
    const x = Math.min(lvl.w - 1, Math.max(0, Math.floor(ship.x))), y = Math.min(lvl.h - 1, Math.max(0, Math.floor(ship.y)));
    if (isCut(lvl, s.state.heights, s.cut, x, y)) continue;
    const dir = direction(ship.dx, ship.dy);
    const name = vehicleSprite(SHIP_SPRITES[ship.kind], dir, ship.variant);
    const l = Math.hypot(ship.dx, ship.dy) || 1;
    const hx = (Math.abs(ship.dx) / l) * 0.4 + 0.12, hy = (Math.abs(ship.dy) / l) * 0.4 + 0.12;
    const [ax, ay] = SHIP_ANCHOR[dir];
    out.push(thing(ctx, L, name, [ship.x + ax, ship.y + ay, ship.z], [ship.x - hx, ship.x + hx, ship.y - hy, ship.y + hy, ship.z, ship.z + LOW_HEIGHT], ship.alpha));
  }
}

const aircraftSprite = (a: AircraftView) =>
  vehicleSprite(a.heli ? HELI_SPRITES[a.variant % HELI_SPRITES.length] : PLANE_SPRITES[a.variant % PLANE_SPRITES.length], direction(a.dx, a.dy), Math.floor(a.variant / 8));

/** Sprites as flat dark shapes, for shadows, made once each. */
const shadows = new Map<string, HTMLCanvasElement>();
function shadowOf(name: string): HTMLCanvasElement {
  let c = shadows.get(name);
  if (!c) {
    const [sx, sy, w, h] = FRAMES[name];
    c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d')!;
    g.drawImage(atlas, sx, sy, w, h, 0, 0, w, h);
    g.globalCompositeOperation = 'source-in';
    g.fillStyle = '#000';
    g.fillRect(0, 0, w, h);
    shadows.set(name, c);
  }
  return c;
}

/**
 * The shadows of aircraft on the ground, as OpenTTD casts them: on the land
 * below, moved back along its y (our x) by an eighth of the height above it
 * in its units, and darkening what they fall on. None off the map, nor
 * with the land cut away.
 */
function drawAircraftShadows(ctx: CanvasRenderingContext2D, L: Layout, s: Scene) {
  if (s.cut !== null) return;
  const { level: lvl } = s;
  for (const a of s.aircraft) {
    const ground = groundZ(lvl, s.state.heights, a.x, a.y);
    const fx = a.x - (a.z - ground) / 16, fy = a.y;
    const o = Math.max(-fx, fx - lvl.w, -fy, fy - lvl.h, 0);
    if (o > 0) continue;
    const name = aircraftSprite(a);
    const [, , , , ox, oy] = FRAMES[name];
    const [px, py] = project(L, fx, fy, groundZ(lvl, s.state.heights, fx, fy));
    ctx.globalAlpha = 0.3;
    ctx.drawImage(shadowOf(name), Math.round(px) + ox, Math.round(py) + oy);
    ctx.globalAlpha = 1;
  }
}

/** Aircraft above everything else, a helicopter's rotor turning over it. */
function drawAircraft(ctx: CanvasRenderingContext2D, L: Layout, s: Scene) {
  for (const a of s.aircraft) {
    const [px, py] = project(L, a.x, a.y, a.z);
    sprite(ctx, aircraftSprite(a), px, py);
    if (a.heli) {
      const [rx, ry] = project(L, a.x, a.y, a.z + ROTOR_Z);
      sprite(ctx, ROTOR + (Math.floor(a.age * 15) % 3), rx, ry);
    }
  }
}

// ---------------------------------------------------------------------------
// Markers drawn over everything.

function drawBreaks(ctx: CanvasRenderingContext2D, L: Layout, breaks: Point3[], cut: number | null) {
  for (const [bx, by, bz] of breaks) {
    if (cut !== null && bz > cut) continue;
    const [x, y] = project(L, bx, by, bz + 0.5);
    cross(ctx, x, y, CONFLICT);
  }
}

function cross(ctx: CanvasRenderingContext2D, x: number, y: number, fill: string) {
  const r = 5.5, k = r * 0.5;
  ctx.fillStyle = fill;
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(x - k, y - k);
  ctx.lineTo(x + k, y + k);
  ctx.moveTo(x - k, y + k);
  ctx.lineTo(x + k, y - k);
  ctx.stroke();
}

function outlineTile(ctx: CanvasRenderingContext2D, L: Layout, lvl: Level, s: State, cut: number | null, x: number, y: number) {
  const [hw, hs, he, hn] = topCorners(lvl, s, x, y, cut);
  ctx.beginPath();
  ctx.lineTo(...project(L, x, y, hn));
  ctx.lineTo(...project(L, x + 1, y, he));
  ctx.lineTo(...project(L, x + 1, y + 1, hs));
  ctx.lineTo(...project(L, x, y + 1, hw));
  ctx.closePath();
}

/** The head tapped first, pulsing, and a marker on every tile where the other head can go. */
function drawBridgePick(ctx: CanvasRenderingContext2D, L: Layout, s: Scene, pick: { start: number; ends: Bridge[] }) {
  const { level: lvl, state } = s;
  const pulse = 0.5 + 0.5 * Math.sin(s.time * 6);
  const none = pick.ends.length === 0;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const b of pick.ends) {
    const e = b.a === pick.start ? b.b : b.a;
    outlineTile(ctx, L, lvl, state, s.cut, e % lvl.w, Math.floor(e / lvl.w));
    ctx.fillStyle = `rgba(120,255,140,${0.18 + 0.22 * pulse})`;
    ctx.fill();
    ctx.strokeStyle = 'rgba(200,255,210,0.9)';
    ctx.lineWidth = 1.25;
    ctx.setLineDash([3, 3]);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  const sx = pick.start % lvl.w, sy = Math.floor(pick.start / lvl.w);
  outlineTile(ctx, L, lvl, state, s.cut, sx, sy);
  ctx.fillStyle = none ? `rgba(255,60,60,${0.25 + 0.2 * pulse})` : `rgba(255,255,255,${0.3 + 0.25 * pulse})`;
  ctx.fill();
  ctx.strokeStyle = none ? 'rgba(255,60,60,0.95)' : '#fff';
  ctx.lineWidth = 2.5;
  ctx.stroke();
  if (none) cross(ctx, ...project(L, sx + 0.5, sy + 0.5, tileSlope(state.heights, lvl.w, sx, sy).z + 0.5), CONFLICT);
}

function drawHover(ctx: CanvasRenderingContext2D, L: Layout, s: Scene, h: Hover) {
  const { level: lvl, state } = s;
  if (h.kind === 'corner') {
    const z = state.heights[h.cy * (lvl.w + 1) + h.cx];
    const [x, y] = project(L, h.cx, h.cy, z);
    ctx.fillStyle = 'rgba(255,255,255,0.95)';
    ctx.strokeStyle = '#1b1f23';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.ellipse(x, y, 6, 3, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    // An arrow up or down.
    const d = h.dir, ty = y - 14;
    ctx.beginPath();
    ctx.moveTo(x, ty - 7 * d);
    ctx.lineTo(x + 6, ty + 1 * d);
    ctx.lineTo(x + 2.5, ty + 1 * d);
    ctx.lineTo(x + 2.5, ty + 7 * d);
    ctx.lineTo(x - 2.5, ty + 7 * d);
    ctx.lineTo(x - 2.5, ty + 1 * d);
    ctx.lineTo(x - 6, ty + 1 * d);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    return;
  }
  const bad = h.kind !== 'tile' && !!h.problem;
  const removing = h.kind === 'tile' || h.removing;
  const color = removing || bad ? 'rgba(255,60,60,0.95)' : 'rgba(255,255,255,0.9)';
  if (h.kind === 'bridge') {
    // The heads, and the way over the bridge: up from each outer edge to the deck.
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    const b = h.bridge;
    const tiles = new Set([h.y * lvl.w + h.x, ...(h.start !== null ? [h.start] : []), ...(b ? [b.a, b.b] : [])]);
    for (const i of tiles) {
      outlineTile(ctx, L, lvl, state, s.cut, i % lvl.w, Math.floor(i / lvl.w));
      ctx.stroke();
    }
    if (!b) {
      if (bad) cross(ctx, ...project(L, h.x + 0.5, h.y + 0.5, tileSlope(state.heights, lvl.w, h.x, h.y).z + 0.5), CONFLICT);
      return;
    }
    const ax = b.a % lvl.w, ay = Math.floor(b.a / lvl.w), bx = b.b % lvl.w, by = Math.floor(b.b / lvl.w);
    const pts = [
      project(L, ...edgeMid(ax, ay, opp(b.dir)), headOuterZ(b.heads[0])),
      project(L, ...edgeMid(ax, ay, b.dir), b.z),
      project(L, ...edgeMid(bx, by, opp(b.dir)), b.z),
      project(L, ...edgeMid(bx, by, b.dir), headOuterZ(b.heads[1])),
    ];
    ctx.lineWidth = 4;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.setLineDash(removing || bad ? [3, 4] : []);
    ctx.beginPath();
    for (const p of pts) ctx.lineTo(...p);
    ctx.stroke();
    ctx.setLineDash([]);
    if (bad) cross(ctx, (pts[1][0] + pts[2][0]) / 2, (pts[1][1] + pts[2][1]) / 2, CONFLICT);
    return;
  }
  if (h.kind === 'tunnel') {
    // Both entrances, and the tunnel between them, straight and level.
    const t = h.tunnel;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    for (const i of t ? [t.a, t.b] : [h.y * lvl.w + h.x]) {
      outlineTile(ctx, L, lvl, state, s.cut, i % lvl.w, Math.floor(i / lvl.w));
      ctx.stroke();
    }
    if (!t) {
      if (bad) cross(ctx, ...project(L, h.x + 0.5, h.y + 0.5, tileSlope(state.heights, lvl.w, h.x, h.y).z + 0.5), CONFLICT);
      return;
    }
    const ends = [t.a, t.b].map((i, k) => project(L, ...edgeMid(i % lvl.w, Math.floor(i / lvl.w), k ? t.dir : opp(t.dir)), t.z));
    ctx.lineWidth = 4;
    ctx.lineCap = 'round';
    ctx.setLineDash([5, 5]);
    ctx.beginPath();
    ctx.moveTo(...ends[0]);
    ctx.lineTo(...ends[1]);
    ctx.stroke();
    ctx.setLineDash([]);
    if (bad) cross(ctx, (ends[0][0] + ends[1][0]) / 2, (ends[0][1] + ends[1][1]) / 2, CONFLICT);
    return;
  }
  outlineTile(ctx, L, lvl, state, s.cut, h.x, h.y);
  ctx.strokeStyle = h.kind === 'piece' ? (removing || bad ? 'rgba(255,60,60,0.5)' : 'rgba(255,255,255,0.4)') : color;
  ctx.lineWidth = 1.5;
  ctx.stroke();
  if (h.kind !== 'piece') return;
  // The piece a tap would lay (white) or take up (red).
  const [a, b] = PIECES[h.piece];
  const pa = project(L, ...edgeMid(h.x, h.y, a), edgeZ(lvl, state.heights, h.x, h.y, a));
  const pb = project(L, ...edgeMid(h.x, h.y, b), edgeZ(lvl, state.heights, h.x, h.y, b));
  ctx.strokeStyle = color;
  ctx.lineWidth = 4;
  ctx.lineCap = 'round';
  ctx.setLineDash(removing || bad ? [3, 4] : []);
  ctx.beginPath();
  ctx.moveTo(...pa);
  ctx.lineTo(...pb);
  ctx.stroke();
  ctx.setLineDash([]);
  if (bad) cross(ctx, (pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2, CONFLICT);
}

// ---------------------------------------------------------------------------

/** Draws the scene; the context must already be scaled to world pixels. */
export function drawScene(ctx: CanvasRenderingContext2D, s: Scene) {
  const L = layout(s.level);
  if (!atlasReady) return;
  ctx.imageSmoothingEnabled = false;
  drawGateBlocks(ctx, s, L, false);
  drawGround(ctx, s, L);
  drawSkirt(ctx, s, L);
  drawGateBlocks(ctx, s, L, true);
  drawAircraftShadows(ctx, L, s);

  const things: Thing[] = [];
  sceneryThings(ctx, s, L, things);
  bridgeThings(ctx, s, L, things);
  signalThings(ctx, L, s, things);
  shipThings(ctx, L, s, things);
  for (const t of s.trains) trainThings(ctx, L, s, t, things);
  for (const t of sortThings(things)) t.draw();
  drawAircraft(ctx, L, s);

  drawBreaks(ctx, L, s.analysis.breaks, s.cut);
  drawGateMarks(ctx, s, L);
  if (s.bridgePick) drawBridgePick(ctx, L, s, s.bridgePick);
  if (s.flash) {
    ctx.save();
    ctx.globalAlpha = s.flash.alpha;
    drawHover(ctx, L, s, s.flash.hover);
    ctx.restore();
  }
  if (s.hover) drawHover(ctx, L, s, s.hover);
}
