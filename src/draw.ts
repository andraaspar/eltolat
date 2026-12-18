// Isometric canvas drawing for the board, with OpenGFX sprites (see
// src/assets/opengfx/README.md).
//
// The game's square grid is shown the way OpenTTD shows its map: tile (0, 0) at
// the top, game x running down-right and game y down-left. All drawing is in
// "world pixels", where a tile is 64x32 like an OpenTTD sprite and one height
// step is 8 pixels; the caller scales the context to fit.
import {
  COLORS,
  DX,
  DY,
  edgeZ,
  hasPiece,
  isTunnel,
  MID,
  opp,
  PIECES,
  straightPiece,
  tunnelKey,
  type Analysis,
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
  maskToBits,
  oppositeCorner,
  PIECE_BITS,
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
import atlasUrl from './assets/opengfx/sprites.png';
import atlasData from './assets/opengfx/sprites.json';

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
  /** A tap would raise (dir 1) or lower (dir -1) this corner. */
  | { kind: 'corner'; cx: number; cy: number; dir: 1 | -1 };

export interface Scene {
  level: Level;
  state: State;
  analysis: Analysis;
  hover: Hover | null;
  /** Seconds since start, for animation. */
  time: number;
  /** Trees in full, or cut down to stumps. */
  trees: boolean;
  /** Houses in full, or only their low walls. */
  buildings: boolean;
  /** The land is cut away down to this height, showing the tunnels at it; null shows the whole surface. */
  cut: number | null;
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

/** CSS that shows sprite `name` from the atlas, scaled to `size` pixels across, for buttons. */
export function spriteStyle(name: string, size: number): Record<string, string> {
  const [x, y, w, h] = FRAMES[name];
  const k = size / w;
  const [aw, ah] = atlasData.size;
  return {
    width: `${size}px`,
    height: `${h * k}px`,
    'background-image': `url(${atlasUrl})`,
    'background-size': `${aw * k}px ${ah * k}px`,
    'background-position': `${-x * k}px ${-y * k}px`,
  };
}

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
/** [yard, house] pairs. */
const HOUSES = [[1487, 1488], [1489, 1490], [1491, 1492], [1493, 1494], [1495, 1496]];
const ENGINE = 2929; // + view
const WAGON = 2733; // + view
const TRACK_Y_SPRITE = 1011;
const FOUNDATION_BASE = 989; // + slope: leveled foundations
const BARE = 3924; // + slope sprite offset: bare land, where the land is cut away
/** Rail tunnel entrances: + direction into the tunnel * 2, then + 1 for the front part. */
const TUNNEL_SPRITE = 2365;
/** Flat rail recoloured for bare land, along each game direction. */
const bareTrack = (d: Dir) => `${d === 0 || d === 2 ? 1012 : 1011}/bare`;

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

/** Cheap deterministic noise per tile, for picking trees and houses. */
function hash(i: number, k: number) {
  const s = Math.sin(i * 127.1 + k * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

function withAlpha(hex: string, a: number) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${n >> 16}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

// ---------------------------------------------------------------------------
// Ground: terrain, foundations and track, drawn back to front.

const edgeMid = (x: number, y: number, d: Dir): Point => [x + 0.5 + MID[d][0] / 2, y + 0.5 + MID[d][1] / 2];

/**
 * OpenTTD's DrawFoundation: the foundation sprite for a tile whose lowest
 * corner is at height z; (px, py) is its top corner at height 0. Returns the
 * slope and height on top of the foundation.
 */
function drawFoundation(ctx: CanvasRenderingContext2D, px: number, py: number, f: number, s: number, z: number) {
  if (f === F_NONE) return { s, z };
  const at = (name: string | number, zz: number) => sprite(ctx, name, px, py - zz * Z);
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
function drawTrackTile(ctx: CanvasRenderingContext2D, px: number, py: number, s: number, z: number, bits: number) {
  let f = railFoundation(s, bits);
  let hc = -1;
  if (isNonContinuous(f)) {
    hc = f === F_STEEP_BOTH ? highestCorner(s) : f - F_HALFTILE;
    bits &= ~cornerToTrackBits(hc as Corner);
    f = f === F_STEEP_BOTH ? F_STEEP_LOWER : F_NONE;
  }
  const top = drawFoundation(ctx, px, py, f, s, z);
  const ty = py - top.z * Z;
  if (!bits) sprite(ctx, GRASS + slopeSprite(top.s), px, ty);
  else if (top.s !== SLOPE_FLAT) sprite(ctx, TRACK_Y_SPRITE + TRACK_SLOPED[top.s], px, ty);
  else if (PLAIN_TRACK[bits]) sprite(ctx, PLAIN_TRACK[bits], px, ty);
  else {
    sprite(ctx, junctionGround(bits), px, ty);
    for (const b of [TRACK_X, TRACK_Y, TRACK_UPPER, TRACK_LOWER, TRACK_LEFT, TRACK_RIGHT]) if (bits & b) sprite(ctx, OVERLAY[b], px, ty);
  }
  if (hc >= 0) {
    // The raised half: its own foundation, then the track on top.
    const c = hc as Corner;
    let zz = top.z;
    if (isSteep(top.s)) {
      zz += 1;
      sprite(ctx, `fh${c}`, px, py - zz * Z);
    } else {
      sprite(ctx, `fh${c}`, px, ty);
    }
    const hy = py - zz * Z;
    ctx.save();
    clipHalftile(ctx, px, hy, c);
    sprite(ctx, TRACK_Y_SPRITE + TRACK_SLOPED[slopeWithThreeCorners(oppositeCorner(c))], px, hy);
    ctx.restore();
  }
}

/** The ballast strip of a piece, as a polygon in tiles with heights, for tinting. */
function piecePolygon(lvl: Level, H: Heights, x: number, y: number, p: number): Point3[] {
  const [a, b] = PIECES[p];
  const za = edgeZ(lvl, H, x, y, a), zb = edgeZ(lvl, H, x, y, b);
  const [ax, ay] = edgeMid(x, y, a), [bx, by] = edgeMid(x, y, b);
  const w = 0.19;
  // Points across each end, along that end's edge.
  const across = (d: Dir, mx: number, my: number, k: number): Point => (d === 0 || d === 2 ? [mx + k * w, my] : [mx, my + k * w]);
  const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
  const zAt = ([fx, fy]: Point): Point3 => {
    const t = Math.min(1, Math.max(0, ((fx - ax) * dx + (fy - ay) * dy) / len2));
    return [fx, fy, za + (zb - za) * t];
  };
  const pts = [across(a, ax, ay, -1), across(a, ax, ay, 1), across(b, bx, by, -1), across(b, bx, by, 1)];
  // The strip is convex: order its corners around the middle.
  const cx = (ax + bx) / 2, cy = (ay + by) / 2;
  pts.sort((p, q) => Math.atan2(p[1] - cy, p[0] - cx) - Math.atan2(q[1] - cy, q[0] - cx));
  return pts.map(zAt);
}

function pieceTint(colors: Set<string> | undefined, time: number): string | null {
  if (!colors || colors.size === 0) return null;
  if (colors.size > 1) return withAlpha(CONFLICT, 0.5 + 0.3 * Math.sin(time * 6));
  return withAlpha(COLORS[[...colors][0]], 0.45);
}

function drawGround(ctx: CanvasRenderingContext2D, s: Scene, L: Layout) {
  const { level: lvl, state, analysis, cut } = s;
  const { tracks, heights: H } = state;
  const water = `${WATER}/${Math.floor(s.time * 2.5) % 5}`;
  const V = cutHeights(H, cut);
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
          const tint = pieceTint(analysis.pieceColors.get(tunnelKey(tunnel)), s.time);
          const p = straightPiece(tunnel.dir);
          if (tint) {
            fillPoly(ctx, L, piecePolygon(lvl, V, x, y, p), tint);
            sprite(ctx, OVERLAY[PIECE_BITS[p]], px, py);
          }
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
      if (kind === 'H') {
        sprite(ctx, HOUSES[Math.floor(hash(i, 1) * HOUSES.length)][0], px, py);
        continue;
      }
      const mask = tracks[i];
      if (!mask) {
        sprite(ctx, GRASS + slopeSprite(t.s), px, py);
        continue;
      }
      if (isTunnel(mask)) {
        // OpenTTD's tunnel entrance: the back part here, the front part with the things that stand up.
        const tunnel = analysis.tunnels.get(i);
        if (!tunnel) continue;
        const d = inward(tunnel, i);
        sprite(ctx, TUNNEL_SPRITE + d * 2, px, py);
        const tint = pieceTint(analysis.pieceColors.get(tunnelKey(tunnel)), s.time);
        if (tint) {
          // Colour the track up to the portal.
          const [ox, oy] = edgeMid(x, y, opp(d));
          const ax = DY[d] ? 0.19 : 0, ay = DX[d] ? 0.19 : 0;
          const mx = x + 0.5, my = y + 0.5;
          fillPoly(ctx, L, [[ox - ax, oy - ay, t.z], [ox + ax, oy + ay, t.z], [mx + ax, my + ay, t.z], [mx - ax, my - ay, t.z]], tint);
        }
        continue;
      }
      drawTrackTile(ctx, px, py + t.z * Z, t.s, t.z, maskToBits(mask));
      // Colour the ballast of each piece in the colour of the trains that use it,
      // then lay its rails again on top where the piece is level (OpenGFX has
      // no rails-only sprites for slopes; there the rails show through).
      ctx.save();
      for (let p = 0; p < 6; p++) {
        if (!hasPiece(mask, p)) continue;
        const tint = pieceTint(analysis.pieceColors.get(i * 6 + p), s.time);
        if (!tint) continue;
        fillPoly(ctx, L, piecePolygon(lvl, H, x, y, p), tint);
        const [a, b] = PIECES[p];
        const za = edgeZ(lvl, H, x, y, a);
        if (za === edgeZ(lvl, H, x, y, b)) sprite(ctx, OVERLAY[PIECE_BITS[p]], ...project(L, x, y, za));
      }
      ctx.restore();
    }
  }
}

/** The way into the tunnel at its entrance i. */
const inward = (t: Tunnel, i: number): Dir => (i === t.a ? t.dir : opp(t.dir));

function fillPoly(ctx: CanvasRenderingContext2D, L: Layout, pts: Point3[], fill: string) {
  ctx.fillStyle = fill;
  ctx.beginPath();
  for (const pt of pts) ctx.lineTo(...project(L, ...pt));
  ctx.closePath();
  ctx.fill();
}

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
// track on top fading out away from the map, and an arrow.

const fadeCache = new Map<string, HTMLCanvasElement>();

/** A track sprite fading out towards edge d of its tile, drawn into its own canvas. */
function fadedTrack(name: number, d: Dir): { canvas: HTMLCanvasElement; ox: number; oy: number } {
  const [sx, sy, w, h, ox, oy] = FRAMES[name];
  const key = `${name}/${d}`;
  let c = fadeCache.get(key);
  if (!c) {
    c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d')!;
    g.drawImage(atlas, sx, sy, w, h, 0, 0, w, h);
    // Edge midpoints relative to the sprite's anchor, then to the canvas.
    const mid = (e: Dir): Point => [(MID[e][0] - MID[e][1]) * 16 - ox, 16 + (MID[e][0] + MID[e][1]) * 8 - oy];
    const [x0, y0] = mid(opp(d)), [x1, y1] = mid(d);
    const grad = g.createLinearGradient(x0, y0, x1, y1);
    grad.addColorStop(0, 'rgba(0,0,0,1)');
    grad.addColorStop(0.3, 'rgba(0,0,0,1)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    g.globalCompositeOperation = 'destination-in';
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);
    fadeCache.set(key, c);
  }
  return { canvas: c, ox, oy };
}

/** Height a gate's block shows at: its own, or where the land is cut away. */
const gateTop = (g: Gate, cut: number | null) => (cut === null ? g.z : Math.min(g.z, cut));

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
    // The top: grass and track, or bare land where it is cut away.
    const [px, py] = project(L, x, y, z);
    if (z < g.z) {
      sprite(ctx, BARE, px, py);
      continue;
    }
    sprite(ctx, GRASS, px, py);
    const { canvas, ox, oy } = fadedTrack(g.dir === 0 || g.dir === 2 ? 1012 : 1011, g.dir);
    ctx.drawImage(canvas, Math.round(px) + ox, Math.round(py) + oy);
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
  /** Ground box, in tiles. Larger x or y is nearer the viewer. */
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  rect: { x0: number; y0: number; x1: number; y1: number };
  draw: () => void;
}

function thing(
  ctx: CanvasRenderingContext2D,
  L: Layout,
  name: string | number,
  at: Point3,
  box: [number, number, number, number],
  alpha = 1,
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
    },
  };
}

const boxOf = (box: [number, number, number, number]) => ({ x0: box[0], x1: box[1], y0: box[2], y1: box[3] });

/** A tree stump in pixels, its bottom middle on the ground: cut wood, growth ring, lit and shaded bark. */
const STUMP = ['.aaa.', 'abbba', 'kaaak', 'kkkdd', '.kkd.'];
const STUMP_COLORS: Record<string, string> = { a: '#d9b77e', b: '#a87b45', k: '#7a5230', d: '#4f3420' };

function stumpThing(ctx: CanvasRenderingContext2D, L: Layout, at: Point3, box: [number, number, number, number]): Thing {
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

/** Wall colours: tops, faces turned to the lower left (+y) and to the lower right (+x). */
const WALL = { top: '#e2d6c1', y: '#b3a48c', x: '#8c7f6b', floor: '#6f6759' };
/** Wall height in height steps, and thickness in tiles. */
const WALL_Z = 0.75;
const WALL_T = 0.07;

/** What is left of a house: knee-high walls around its yard, with a doorway in the front. */
function wallsThing(ctx: CanvasRenderingContext2D, L: Layout, x: number, y: number, z: number): Thing {
  const a = x + 0.14, b = x + 0.86, c = y + 0.14, d = y + 0.86, t = WALL_T, h = z + WALL_Z;
  const quad = (pts: Point3[], fill: string) => {
    ctx.fillStyle = fill;
    ctx.beginPath();
    for (const p of pts) ctx.lineTo(...project(L, ...p));
    ctx.closePath();
    ctx.fill();
  };
  /** A wall block from (x0, y0) to (x1, y1): its top and the faces a viewer sees. */
  const block = (x0: number, x1: number, y0: number, y1: number) => {
    quad([[x0, y1, z], [x1, y1, z], [x1, y1, h], [x0, y1, h]], WALL.y);
    quad([[x1, y0, z], [x1, y1, z], [x1, y1, h], [x1, y0, h]], WALL.x);
    quad([[x0, y0, h], [x1, y0, h], [x1, y1, h], [x0, y1, h]], WALL.top);
  };
  const corners = [project(L, a, c, h), project(L, b, d, z), project(L, a, d, z), project(L, b, c, z)];
  const xs = corners.map((p) => p[0]), ys = corners.map((p) => p[1]);
  const door = (c + d) / 2;
  return {
    ...boxOf([a, b, c, d]),
    rect: { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) },
    draw: () => {
      // The yard sprite leaves the house's footprint black: floor it over.
      quad([[a, c, z], [b, c, z], [b, d, z], [a, d, z]], WALL.floor);
      // Back to front: the two back walls, then the two front ones.
      block(a, b, c, c + t);
      block(a, a + t, c + t, d);
      block(a + t, b, d - t, d);
      block(b - t, b, c + t, door - 0.08);
      block(b - t, b, door + 0.08, d - t);
    },
  };
}

const overlaps = (a: Thing['rect'], b: Thing['rect']) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
const behind = (a: Thing, b: Thing) => a.x1 <= b.x0 || a.y1 <= b.y0;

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
      // Unclear cases keep the rough depth order.
      const [first, second] = ab && !ba ? [i, j] : ba && !ab ? [j, i] : [i, j];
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

/** Thin ground boxes along each edge of a tile, for things that stand along it. */
const EDGE_BOX = (x: number, y: number, d: Dir): [number, number, number, number] => {
  const t = 0.06;
  return d === 0 ? [x, x + 1, y, y + t] : d === 1 ? [x + 1 - t, x + 1, y, y + 1] : d === 2 ? [x, x + 1, y + 1 - t, y + 1] : [x, x + t, y, y + 1];
};

function sceneryThings(ctx: CanvasRenderingContext2D, s: Scene, L: Layout, out: Thing[]) {
  const { level: lvl } = s;
  const { tracks, heights: H } = s.state;
  for (let y = 0; y < lvl.h; y++) {
    for (let x = 0; x < lvl.w; x++) {
      const i = y * lvl.w + x;
      if (isCut(lvl, H, s.cut, x, y)) continue;
      const kind = lvl.terrain[i];
      const tunnel = isTunnel(tracks[i]) ? s.analysis.tunnels.get(i) : undefined;
      if (tunnel) {
        // The front of the portal: the hillside over the tunnel mouth, as OpenTTD sorts it, along the inner edge.
        const d = inward(tunnel, i);
        out.push(thing(ctx, L, TUNNEL_SPRITE + d * 2 + 1, [x + 15 / 16, y + 15 / 16, tunnel.z], EDGE_BOX(x, y, d)));
        continue;
      }
      // Trees are cleared where track is laid.
      if (kind === 'T' && !tracks[i]) {
        const count = 2 + Math.floor(hash(i, 3) * 3);
        for (let k = 0; k < count; k++) {
          // Spread the trees over the four quarters of the tile.
          const q = (k + Math.floor(hash(i, 4) * 4)) % 4;
          const tx = x + 0.15 + (q & 1) * 0.45 + hash(i, k + 10) * 0.25;
          const ty = y + 0.15 + (q >> 1) * 0.45 + hash(i, k + 20) * 0.25;
          const name = TREES[Math.floor(hash(i, k + 30) * TREES.length)];
          const at: Point3 = [tx, ty, groundZ(lvl, H, tx, ty)];
          const box: [number, number, number, number] = [tx - 0.1, tx + 0.1, ty - 0.1, ty + 0.1];
          out.push(s.trees ? thing(ctx, L, name, at, box) : stumpThing(ctx, L, at, box));
        }
      } else if (kind === 'H') {
        const z = tileSlope(H, lvl.w, x, y).z;
        out.push(
          s.buildings
            ? thing(ctx, L, HOUSES[Math.floor(hash(i, 1) * HOUSES.length)][1], [x, y, z], [x + 0.1, x + 0.9, y + 0.1, y + 0.9])
            : wallsThing(ctx, L, x, y, z),
        );
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Trains

function polylineSampler(pts: PathPoint[]) {
  const cum = [0];
  for (let k = 1; k < pts.length; k++) cum.push(cum[k - 1] + Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]));
  const total = cum[cum.length - 1];
  const at = (s: number): PathPoint => {
    s = Math.min(total, Math.max(0, s));
    let k = 1;
    while (k < cum.length - 1 && cum[k] < s) k++;
    const f = (s - cum[k - 1]) / (cum[k] - cum[k - 1] || 1);
    const a = pts[k - 1], b = pts[k];
    return a.map((c, n) => c + (b[n] - c) * f) as PathPoint;
  };
  return { total, at };
}

/**
 * Whether a train is seen at a point of its way: in the open where the land
 * isn't cut away, in a tunnel only up to the middle of the entrance tile (as
 * OpenTTD hides trains a little way into the portal), or anywhere in a tunnel
 * at the height the land is cut down to.
 */
function trainSeen(lvl: Level, H: Heights, cut: number | null, p: PathPoint): boolean {
  const [fx, fy, , tunnel, depth] = p;
  if (cut !== null && tunnel === cut) return true;
  if (tunnel >= 0 && depth >= 0.5) return false;
  const x = Math.min(lvl.w - 1, Math.max(0, Math.floor(fx))), y = Math.min(lvl.h - 1, Math.max(0, Math.floor(fy)));
  return !isCut(lvl, H, cut, x, y);
}

const CAR = 0.5; // car length in tiles, as in OpenTTD
const CARS = 3;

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

/** A train comes in from beyond the entry gate, runs through and leaves beyond the exit, again and again. */
function trainThings(ctx: CanvasRenderingContext2D, L: Layout, s: Scene, path: PathPoint[], color: string, seed: number, out: Thing[]) {
  const { level: lvl, time } = s;
  const { total, at } = polylineSampler(path);
  const len = CAR * CARS;
  const travel = total - len;
  const speed = 1.6; // tiles per second
  const run = travel / speed, gap = 1.2 + (seed % 3) * 0.4;
  const u = (time + seed * 1.9) % (run + gap);
  if (u > run) return;
  const tail = u * speed;
  // Fade in and out over the far end of the gate's block.
  const fade = (fx: number, fy: number) => {
    const o = Math.max(-fx, fx - lvl.w, -fy, fy - lvl.h, 0);
    return Math.min(1, Math.max(0, (1 - o) / 0.6));
  };
  for (let k = 0; k < CARS; k++) {
    const mid = tail + (k + 0.5) * CAR;
    const [ax, ay] = at(mid - CAR * 0.4);
    const [bx, by] = at(mid + CAR * 0.4);
    const p = at(mid);
    if (!trainSeen(lvl, s.state.heights, s.cut, p)) continue;
    const name = `${(k === CARS - 1 ? ENGINE : WAGON) + view(bx - ax, by - ay)}/${color}`;
    const l = Math.hypot(bx - ax, by - ay) || 1;
    const hx = Math.abs(bx - ax) / l * 0.22 + 0.08, hy = Math.abs(by - ay) / l * 0.22 + 0.08;
    out.push(thing(ctx, L, name, [p[0], p[1], p[2]], [p[0] - hx, p[0] + hx, p[1] - hy, p[1] + hy], fade(p[0], p[1])));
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

  const things: Thing[] = [];
  sceneryThings(ctx, s, L, things);
  s.analysis.routes.forEach((r, k) => {
    if (r.path && !r.conflict) trainThings(ctx, L, s, r.path, r.color, k, things);
  });
  for (const t of sortThings(things)) t.draw();

  drawBreaks(ctx, L, s.analysis.breaks, s.cut);
  drawGateMarks(ctx, s, L);
  if (s.hover) drawHover(ctx, L, s, s.hover);
}
