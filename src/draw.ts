// Isometric canvas drawing for the board, with OpenGFX sprites (see
// src/assets/opengfx/README.md).
//
// The game's square grid is shown the way OpenTTD shows its map: tile (0, 0) at
// the top, game x running down-right and game y down-left. All drawing is in
// "world pixels", where a tile is 64x32 like an OpenTTD sprite and one height
// step is 8 pixels; the caller scales the context to fit.
import {
  COLORS,
  DEPTH,
  DX,
  DY,
  edgeZ,
  hasPiece,
  isRamp,
  layerZ,
  linksAt,
  MID,
  opp,
  OUTSIDE,
  PIECES,
  rampPiece,
  rampUp,
  trackZ,
  type Analysis,
  type Dir,
  type Level,
  type Mark,
  type PathPoint,
  type Point,
  type Point3,
  type State,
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
  /** A tap would lay or take up a tunnel entrance whose high edge is `up`. */
  | { kind: 'ramp'; x: number; y: number; up: Dir; removing: boolean; problem: string | null }
  /** A tap would raise (dir 1) or lower (dir -1) this corner. */
  | { kind: 'corner'; cx: number; cy: number; dir: 1 | -1 };

export interface Scene {
  level: Level;
  state: State;
  /** The layer on view: 0 is the surface, higher is deeper underground. */
  layer: number;
  analysis: Analysis;
  hover: Hover | null;
  /** Seconds since start, for animation. */
  time: number;
  /** Trees in full, or cut down to stumps. */
  trees: boolean;
  /** Houses in full, or only their low walls. */
  buildings: boolean;
}

const TILE_W = 64;
const TILE_H = 32;
/** Pixels per height step. */
const Z = 8;
/** Room around the map for gates, trees and buildings. */
const MARGIN_X = 56;
const TOP = 72;
/** Below the map: the cut face of the land, as deep as the deepest layer's. */
const BOTTOM = 44 - layerZ(DEPTH) * Z;
/** How far the cut face of the land reaches below the ground on view, in height steps. */
const SKIRT = 1.5;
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
    const top = Math.max(...lvl.heights) * Z;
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

export function groundZ(lvl: Level, H: Heights, fx: number, fy: number): number {
  const x = Math.min(lvl.w - 1, Math.max(0, Math.floor(fx))), y = Math.min(lvl.h - 1, Math.max(0, Math.floor(fy)));
  return surfaceZ(tileCorners(H, lvl.w, x, y), fx - x, fy - y);
}

/** Corner heights of the surface a tile shows: the ground, or the top of its track's foundation. */
function topCorners(lvl: Level, s: State, x: number, y: number): [number, number, number, number] {
  const mask = s.tracks[y * lvl.w + x];
  if (!mask) return tileCorners(s.heights, lvl.w, x, y);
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

/** The tile under a screen point (in world pixels) on `layer`: on the surface, the frontmost one whose ground covers it. */
export function pickTile(lvl: Level, s: State, sx: number, sy: number, layer = 0): Pick {
  const L = layout(lvl);
  if (layer > 0) {
    // Underground the ground is flat.
    const a = (sx - L.ox) / (TILE_W / 2), b = (sy + layerZ(layer) * Z - L.oy) / (TILE_H / 2);
    const fx = (a + b) / 2, fy = (b - a) / 2;
    const x = Math.floor(fx), y = Math.floor(fy);
    const inside = x >= 0 && y >= 0 && x < lvl.w && y < lvl.h;
    const cx = Math.min(lvl.w - 1, Math.max(0, x)), cy = Math.min(lvl.h - 1, Math.max(0, y));
    return { x: cx, y: cy, u: fx - cx, v: fy - cy, inside };
  }
  for (let y = lvl.h - 1; y >= 0; y--) {
    for (let x = lvl.w - 1; x >= 0; x--) {
      const c = topCorners(lvl, s, x, y);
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

/** The edge of a tile nearest a point (u, v) in it. */
export function nearestEdge(u: number, v: number): Dir {
  const d = [v, 1 - u, 1 - v, u];
  return d.indexOf(Math.min(...d)) as Dir;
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
/** [yard, house] pairs. */
const HOUSES = [[1487, 1488], [1489, 1490], [1491, 1492], [1493, 1494], [1495, 1496]];
const ENGINE = 2929; // + view
const WAGON = 2733; // + view
const TRACK_Y_SPRITE = 1011;
const FOUNDATION_BASE = 989; // + slope: leveled foundations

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

/** The ballast strip of a piece, as a polygon in tiles with heights; za and zb are the heights at its two ends. */
function piecePolygon(x: number, y: number, p: number, za: number, zb: number, w = 0.19): Point3[] {
  const [a, b] = PIECES[p];
  const [ax, ay] = edgeMid(x, y, a), [bx, by] = edgeMid(x, y, b);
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
  const { level: lvl, state, analysis } = s;
  const { tracks, heights: H } = state;
  const water = `${WATER}/${Math.floor(s.time * 2.5) % 5}`;
  for (let y = 0; y < lvl.h; y++) {
    for (let x = 0; x < lvl.w; x++) {
      const i = y * lvl.w + x;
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
      drawTrackTile(ctx, px, py + t.z * Z, t.s, t.z, maskToBits(mask));
      // Colour the ballast of each piece in the colour of the trains that use it,
      // then lay its rails again on top where the piece is level (OpenGFX has
      // no rails-only sprites for slopes; there the rails show through).
      ctx.save();
      for (let p = 0; p < 6; p++) {
        if (!hasPiece(mask, p)) continue;
        const tint = pieceTint(analysis.pieceColors.get(i * 6 + p), s.time);
        if (!tint) continue;
        const [a, b] = PIECES[p];
        const za = edgeZ(lvl, H, x, y, a), zb = edgeZ(lvl, H, x, y, b);
        fillPoly(ctx, L, piecePolygon(x, y, p, za, zb), tint);
        if (za === zb) sprite(ctx, OVERLAY[PIECE_BITS[p]], ...project(L, x, y, za));
      }
      ctx.restore();
      if (isRamp(mask)) drawRampMouth(ctx, L, x, y, rampUp(mask), t.z, true);
    }
  }
}

function fillPoly(ctx: CanvasRenderingContext2D, L: Layout, pts: Point3[], fill: string | CanvasGradient) {
  ctx.fillStyle = fill;
  ctx.beginPath();
  for (const pt of pts) ctx.lineTo(...project(L, ...pt));
  ctx.closePath();
  ctx.fill();
}

/**
 * The opening of a tunnel entrance on a tile whose high edge is `up`, at
 * height z. Seen from above (`down`) the track sinks into the dark towards
 * the far edge; seen from below it climbs towards daylight at the high edge.
 */
function drawRampMouth(ctx: CanvasRenderingContext2D, L: Layout, x: number, y: number, up: Dir, z: number, down: boolean) {
  const lo = opp(up);
  const [ux, uy] = edgeMid(x, y, up), [lx, ly] = edgeMid(x, y, lo);
  // Half the opening's width, across the track.
  const ax = DY[up] ? 0.3 : 0, ay = DX[up] ? 0.3 : 0;
  const [sx0, sy0] = project(L, ux, uy, z), [sx1, sy1] = project(L, lx, ly, z);
  const g = ctx.createLinearGradient(sx0, sy0, sx1, sy1);
  if (down) {
    g.addColorStop(0, 'rgba(12, 8, 4, 0.05)');
    g.addColorStop(0.45, 'rgba(12, 8, 4, 0.5)');
    g.addColorStop(1, 'rgba(12, 8, 4, 0.97)');
  } else {
    g.addColorStop(0, 'rgba(255, 238, 190, 0.6)');
    g.addColorStop(0.55, 'rgba(255, 238, 190, 0.12)');
    g.addColorStop(1, 'rgba(255, 238, 190, 0)');
  }
  const side = (k: number, fx: number, fy: number): Point3 => [fx + ax * k, fy + ay * k, z];
  fillPoly(ctx, L, [side(-1, ux, uy), side(1, ux, uy), side(1, lx, ly), side(-1, lx, ly)], g);
  // Stone kerbs along both sides, and a lintel across the end the track disappears into.
  const line = (a: Point3, b: Point3, color: string, width: number) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(...project(L, ...a));
    ctx.lineTo(...project(L, ...b));
    ctx.stroke();
  };
  ctx.lineCap = 'round';
  for (const k of [-1, 1]) line(side(k, ux, uy), side(k, lx, ly), '#cfc6b3', 2);
  const [ex, ey] = down ? [lx, ly] : [ux, uy];
  line(side(-1.15, ex, ey), side(1.15, ex, ey), down ? '#cfc6b3' : '#fff4d6', 3);
}

/** The cut faces of the land along the two front edges of the map, from the ground on view down. */
function drawSkirt(ctx: CanvasRenderingContext2D, s: Scene, L: Layout) {
  const { level: lvl } = s;
  const H = s.state.heights;
  const W1 = lvl.w + 1;
  const under = s.layer > 0;
  const top = (cx: number, cy: number) => (under ? layerZ(s.layer) : H[cy * W1 + cx]);
  const base = (under ? layerZ(s.layer) : 0) - SKIRT;
  const face = (pts: [number, number][], fill: string) => {
    ctx.beginPath();
    for (const [cx, cy] of pts) ctx.lineTo(...project(L, cx, cy, top(cx, cy)));
    for (let k = pts.length - 1; k >= 0; k--) ctx.lineTo(...project(L, pts[k][0], pts[k][1], base));
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
  };
  face(Array.from({ length: lvl.h + 1 }, (_, k) => [lvl.w, k] as [number, number]), '#6e5434');
  face(Array.from({ length: lvl.w + 1 }, (_, k) => [k, lvl.h] as [number, number]), '#574129');
  // Strata lines.
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.18)';
  ctx.lineWidth = 1;
  for (let z = base + SKIRT; z >= base; z -= 0.5) {
    ctx.beginPath();
    ctx.moveTo(...project(L, lvl.w, 0, z));
    ctx.lineTo(...project(L, lvl.w, lvl.h, z));
    ctx.lineTo(...project(L, 0, lvl.h, z));
    ctx.stroke();
  }
}

// ---------------------------------------------------------------------------
// Underground: a flat layer of earth with tunnels, and faint outlines of what
// lies above.

const EARTH = ['#5b4630', '#574330', '#5f4a33', '#54412d'];
const TUNNEL_BALLAST = '#8b8273';

function drawUnderground(ctx: CanvasRenderingContext2D, s: Scene, L: Layout) {
  const { level: lvl, state, analysis } = s;
  const { tracks } = state;
  const v = s.layer, z = layerZ(v), wh = lvl.w * lvl.h;
  const diamond = (x: number, y: number): Point3[] => [[x, y, z], [x + 1, y, z], [x + 1, y + 1, z], [x, y + 1, z]];
  // Earth, a little uneven, with a faint grid.
  for (let y = 0; y < lvl.h; y++) {
    for (let x = 0; x < lvl.w; x++) fillPoly(ctx, L, diamond(x, y), EARTH[Math.floor(hash(y * lvl.w + x + v * 131, 7) * EARTH.length)]);
  }
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.16)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let k = 0; k <= lvl.w; k++) {
    ctx.moveTo(...project(L, k, 0, z));
    ctx.lineTo(...project(L, k, lvl.h, z));
  }
  for (let k = 0; k <= lvl.h; k++) {
    ctx.moveTo(...project(L, 0, k, z));
    ctx.lineTo(...project(L, lvl.w, k, z));
  }
  ctx.stroke();

  // What lies above: water and houses on the surface, and track on the layers above.
  for (let y = 0; y < lvl.h; y++) {
    for (let x = 0; x < lvl.w; x++) {
      const t = lvl.terrain[y * lvl.w + x];
      if (t === '~') fillPoly(ctx, L, diamond(x, y), 'rgba(70, 140, 230, 0.28)');
      else if (t === 'H') fillPoly(ctx, L, [[x + 0.15, y + 0.15, z], [x + 0.85, y + 0.15, z], [x + 0.85, y + 0.85, z], [x + 0.15, y + 0.85, z]], 'rgba(235, 225, 205, 0.16)');
    }
  }
  ctx.lineCap = 'round';
  ctx.lineWidth = 2;
  for (let u = 0; u < v; u++) {
    ctx.strokeStyle = `rgba(255, 255, 255, ${0.32 / (v - u)})`;
    ctx.beginPath();
    for (let i = 0; i < wh; i++) {
      // Entrances down into this layer are drawn in full below.
      if (u === v - 1 && isRamp(tracks[u * wh + i])) continue;
      const x = i % lvl.w, y = Math.floor(i / lvl.w);
      for (const link of linksAt(lvl, tracks, u, i, false)) {
        ctx.moveTo(...project(L, ...edgeMid(x, y, link.a), z));
        ctx.lineTo(...project(L, ...edgeMid(x, y, link.b), z));
      }
    }
    ctx.stroke();
  }

  // Track on this layer.
  for (let y = 0; y < lvl.h; y++) {
    for (let x = 0; x < lvl.w; x++) {
      const i = y * lvl.w + x;
      const k = v * wh + i;
      const m = tracks[k], above = tracks[k - wh];
      // A tunnel entrance going down from here, or one coming down from above.
      const ramp = isRamp(m) ? m : isRamp(above) ? above : 0;
      const pieces: [number, number][] = ramp ? [[rampPiece(ramp), (isRamp(m) ? k : k - wh) * 6 + rampPiece(ramp)]] : [];
      if (!ramp) for (let p = 0; p < 6; p++) if (hasPiece(m, p)) pieces.push([p, k * 6 + p]);
      for (const [p] of pieces) fillPoly(ctx, L, piecePolygon(x, y, p, z, z, 0.24), TUNNEL_BALLAST);
      for (const [p, key] of pieces) {
        const tint = pieceTint(analysis.pieceColors.get(key), s.time);
        if (tint) fillPoly(ctx, L, piecePolygon(x, y, p, z, z), tint);
        sprite(ctx, OVERLAY[PIECE_BITS[p]], ...project(L, x, y, z));
      }
      if (ramp) drawRampMouth(ctx, L, x, y, rampUp(ramp), z, isRamp(m));
    }
  }
}

// ---------------------------------------------------------------------------
// Gates: a stretch of track leading off the map, fading out, and an arrow.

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
    grad.addColorStop(0, 'rgba(0,0,0,0.9)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    g.globalCompositeOperation = 'destination-in';
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);
    fadeCache.set(key, c);
  }
  return { canvas: c, ox, oy };
}

function drawGateTrack(ctx: CanvasRenderingContext2D, s: Scene, L: Layout, front: boolean) {
  const { level: lvl } = s;
  for (const g of lvl.gates) {
    if ((g.dir === 1 || g.dir === 2) !== front) continue;
    const z = edgeZ(lvl, s.state.heights, g.x, g.y, g.dir);
    const [px, py] = project(L, g.x + DX[g.dir], g.y + DY[g.dir], z);
    const { canvas, ox, oy } = fadedTrack(g.dir === 0 || g.dir === 2 ? 1012 : 1011, g.dir);
    ctx.drawImage(canvas, Math.round(px) + ox, Math.round(py) + oy);
  }
}

function drawGateMarks(ctx: CanvasRenderingContext2D, s: Scene, L: Layout) {
  const { level: lvl, analysis } = s;
  lvl.gates.forEach((g, gi) => {
    const z = edgeZ(lvl, s.state.heights, g.x, g.y, g.dir);
    const [mx, my] = edgeMid(g.x, g.y, g.dir);
    const ox = DX[g.dir], oy = DY[g.dir];
    // An arrow lying on the ground just off the map, pointing the way trains go.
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

function sceneryThings(ctx: CanvasRenderingContext2D, s: Scene, L: Layout, out: Thing[]) {
  const { level: lvl } = s;
  const { tracks, heights: H } = s.state;
  for (let y = 0; y < lvl.h; y++) {
    for (let x = 0; x < lvl.w; x++) {
      const i = y * lvl.w + x;
      const kind = lvl.terrain[i];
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

/** How a point on a train's way looks from `layer`: its height and opacity, or null where it can't be seen. */
function seenFrom(p: PathPoint, layer: number): { z: number; alpha: number } | null {
  const t = p[4];
  if (t === layer) return { z: p[2], alpha: 1 };
  // Going into the ground at an entrance on this layer, or coming out of one from the layer above.
  if (t > layer && t < layer + 1) return { z: p[2], alpha: layer + 1 - t };
  if (t < layer && t > layer - 1) return { z: p[3], alpha: t - layer + 1 };
  return null;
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
function trainThings(ctx: CanvasRenderingContext2D, L: Layout, lvl: Level, layer: number, path: PathPoint[], color: string, time: number, seed: number, out: Thing[]) {
  const { total, at } = polylineSampler(path);
  const len = CAR * CARS;
  const travel = total - len;
  const speed = 1.6; // tiles per second
  const run = travel / speed, gap = 1.2 + (seed % 3) * 0.4;
  const u = (time + seed * 1.9) % (run + gap);
  if (u > run) return;
  const tail = u * speed;
  // Fade in and out over the stretch beyond the edge of the map.
  const fade = (fx: number, fy: number) => {
    const o = Math.max(-fx, fx - lvl.w, -fy, fy - lvl.h, 0);
    return Math.min(1, Math.max(0, (OUTSIDE - 0.5 - o) / (OUTSIDE - 0.9)));
  };
  for (let k = 0; k < CARS; k++) {
    const mid = tail + (k + 0.5) * CAR;
    const [ax, ay] = at(mid - CAR * 0.4);
    const [bx, by] = at(mid + CAR * 0.4);
    const p = at(mid);
    const seen = seenFrom(p, layer);
    if (!seen) continue;
    const name = `${(k === CARS - 1 ? ENGINE : WAGON) + view(bx - ax, by - ay)}/${color}`;
    const l = Math.hypot(bx - ax, by - ay) || 1;
    const hx = Math.abs(bx - ax) / l * 0.22 + 0.08, hy = Math.abs(by - ay) / l * 0.22 + 0.08;
    out.push(thing(ctx, L, name, [p[0], p[1], seen.z], [p[0] - hx, p[0] + hx, p[1] - hy, p[1] + hy], fade(p[0], p[1]) * seen.alpha));
  }
}

// ---------------------------------------------------------------------------
// Markers drawn over everything.

function drawBreaks(ctx: CanvasRenderingContext2D, L: Layout, breaks: Mark[], layer: number) {
  for (const [bx, by, bz, bl] of breaks) {
    if (bl !== layer) continue;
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

function outlineTile(ctx: CanvasRenderingContext2D, L: Layout, lvl: Level, s: State, layer: number, x: number, y: number) {
  const z = layerZ(layer);
  const [hw, hs, he, hn] = layer ? [z, z, z, z] : topCorners(lvl, s, x, y);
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
  outlineTile(ctx, L, lvl, state, s.layer, h.x, h.y);
  ctx.strokeStyle = h.kind !== 'tile' ? (removing || bad ? 'rgba(255,60,60,0.5)' : 'rgba(255,255,255,0.4)') : color;
  ctx.lineWidth = 1.5;
  ctx.stroke();
  if (h.kind === 'tile') return;
  // The piece a tap would lay (white) or take up (red); for an entrance, an arrow the way down.
  const [a, b] = h.kind === 'ramp' ? [h.up, opp(h.up)] : PIECES[h.piece];
  const pa = project(L, ...edgeMid(h.x, h.y, a), trackZ(lvl, state.heights, s.layer, h.x, h.y, a));
  const pb = project(L, ...edgeMid(h.x, h.y, b), trackZ(lvl, state.heights, s.layer, h.x, h.y, b));
  if (h.kind === 'ramp') {
    const dx = pb[0] - pa[0], dy = pb[1] - pa[1], l = Math.hypot(dx, dy) || 1;
    const ux = dx / l, uy = dy / l, r = 7;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(pb[0] + ux * 2, pb[1] + uy * 2);
    ctx.lineTo(pb[0] - ux * r - uy * r * 0.8, pb[1] - uy * r + ux * r * 0.8);
    ctx.lineTo(pb[0] - ux * r + uy * r * 0.8, pb[1] - uy * r - ux * r * 0.8);
    ctx.closePath();
    ctx.fill();
    pb[0] -= ux * r;
    pb[1] -= uy * r;
  }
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
  const surface = s.layer === 0;
  const things: Thing[] = [];
  if (surface) {
    drawGateTrack(ctx, s, L, false);
    drawGround(ctx, s, L);
    drawSkirt(ctx, s, L);
    drawGateTrack(ctx, s, L, true);
    sceneryThings(ctx, s, L, things);
  } else {
    // The layers of earth above are lifted off: only this one is drawn.
    drawUnderground(ctx, s, L);
    drawSkirt(ctx, s, L);
  }
  s.analysis.routes.forEach((r, k) => {
    if (r.path && !r.conflict) trainThings(ctx, L, s.level, s.layer, r.path, r.color, s.time, k, things);
  });
  for (const t of sortThings(things)) t.draw();

  drawBreaks(ctx, L, s.analysis.breaks, s.layer);
  if (surface) drawGateMarks(ctx, s, L);
  if (s.hover) drawHover(ctx, L, s, s.hover);
}
