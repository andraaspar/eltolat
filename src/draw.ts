// Isometric canvas drawing for the board, with OpenGFX sprites (see
// src/assets/opengfx/README.md).
//
// The game's square grid is shown the way OpenTTD shows its map: tile (0, 0) at
// the top, game x running down-right and game y down-left. All drawing is in
// "world pixels", where a tile is 64x32 like an OpenTTD sprite; the caller
// scales the context to fit.
import { COLORS, MID, PIECES, hasPiece, type Analysis, type Dir, type Level, type Point, type Tracks } from './game/core.ts';
import atlasUrl from './assets/opengfx/sprites.png';
import atlasData from './assets/opengfx/sprites.json';

/** A rail direction as it looks on screen. */
export type Heading = '-' | '\\' | '|' | '/';
export const HEADINGS: readonly Heading[] = ['-', '\\', '|', '/'];

export interface Hover {
  x: number;
  y: number;
  /** The piece a tap would lay or take up, or -1 for the whole tile. */
  piece: number;
  removing: boolean;
}

export interface Scene {
  level: Level;
  tracks: Tracks;
  analysis: Analysis;
  hover: Hover | null;
  /** Seconds since start, for animation. */
  time: number;
}

const TILE_W = 64;
const TILE_H = 32;
/** Room above the top tile for trees and buildings. */
const TOP = 64;
const BOTTOM = 8;
const CONFLICT = '#ff1744';

// ---------------------------------------------------------------------------
// Layout

export interface Layout {
  width: number;
  height: number;
  /** Screen position of the top corner of tile (0, 0). */
  ox: number;
  oy: number;
}

export function layout(lvl: Level): Layout {
  return {
    width: ((lvl.w + lvl.h) * TILE_W) / 2,
    height: ((lvl.w + lvl.h) * TILE_H) / 2 + TOP + BOTTOM,
    ox: (lvl.h * TILE_W) / 2,
    oy: TOP,
  };
}

/** Screen position of a point given in tiles, `z` pixels above the ground. */
function project(L: Layout, fx: number, fy: number, z = 0): Point {
  return [L.ox + ((fx - fy) * TILE_W) / 2, L.oy + ((fx + fy) * TILE_H) / 2 - z];
}

export interface Pick {
  x: number;
  y: number;
  /** Where in the tile, 0..1 along game x and game y. */
  u: number;
  v: number;
  inside: boolean;
}

/** The tile under a screen point (in world pixels), clamped to the map. */
export function pickTile(lvl: Level, sx: number, sy: number): Pick {
  const L = layout(lvl);
  const a = (sx - L.ox) / (TILE_W / 2), b = (sy - L.oy) / (TILE_H / 2);
  const fx = (a + b) / 2, fy = (b - a) / 2;
  const clamp = (v: number, n: number) => Math.min(n - 1, Math.max(0, Math.floor(v)));
  const inside = fx >= 0 && fy >= 0 && fx < lvl.w && fy < lvl.h;
  const x = clamp(fx, lvl.w), y = clamp(fy, lvl.h);
  return { x, y, u: fx - x, v: fy - y, inside };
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
const GRASS = 3981;
const WATER = 4061; // 5 shimmer frames: 4061/0 .. 4061/4
const TREES = [1579, 1586, 1593, 1607, 1621];
/** [yard, house] pairs. */
const HOUSES = [[1487, 1488], [1489, 1490], [1491, 1492], [1493, 1494], [1495, 1496]];
const ENGINE = 2929; // + view
const WAGON = 2733; // + view

// OpenTTD track bits, and which one each of the game's pieces is. Game north is
// OpenTTD's north-east edge, game east its south-east edge, and so on.
const X = 1, Y = 2, UPPER = 4, LOWER = 8, LEFT = 16, RIGHT = 32;
const PIECE_BITS = [X, Y, RIGHT, LOWER, LEFT, UPPER];
/** Track sprite on grass for a tile holding just these bits. */
const PLAIN_TRACK: Record<number, number> = {
  [Y]: 1011, [X]: 1012, [UPPER]: 1013, [LOWER]: 1014, [RIGHT]: 1015, [LEFT]: 1016,
  [X | Y]: 1017, [UPPER | LOWER]: 1035, [LEFT | RIGHT]: 1036,
};
/** Rails without ground, one per bit, drawn over ballast. */
const OVERLAY: Record<number, number> = { [X]: 1005, [Y]: 1006, [UPPER]: 1007, [LOWER]: 1008, [RIGHT]: 1009, [LEFT]: 1010 };

/** Ballast for a junction, as OpenTTD picks it: leave grass on an unused edge. */
function junctionGround(bits: number) {
  if (!(bits & (X | UPPER | RIGHT))) return 1018; // nothing reaches the NE edge
  if (!(bits & (X | LOWER | LEFT))) return 1019; // SW
  if (!(bits & (Y | UPPER | LEFT))) return 1020; // NW
  if (!(bits & (Y | LOWER | RIGHT))) return 1021; // SE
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
// Ground: terrain and track, all flat, drawn back to front.

function diamond(ctx: CanvasRenderingContext2D, L: Layout, x: number, y: number) {
  ctx.beginPath();
  for (const [cx, cy] of [[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1]]) ctx.lineTo(...project(L, cx, cy));
  ctx.closePath();
}

const edgeMid = (x: number, y: number, d: Dir): Point => [x + 0.5 + MID[d][0] / 2, y + 0.5 + MID[d][1] / 2];

function pieceTint(colors: Set<string> | undefined, time: number): string | null {
  if (!colors || colors.size === 0) return null;
  if (colors.size > 1) return withAlpha(CONFLICT, 0.5 + 0.3 * Math.sin(time * 6));
  return withAlpha(COLORS[[...colors][0]], 0.45);
}

function drawGround(ctx: CanvasRenderingContext2D, s: Scene, L: Layout) {
  const { level: lvl, tracks, analysis } = s;
  const water = `${WATER}/${Math.floor(s.time * 2.5) % 5}`;
  for (let y = 0; y < lvl.h; y++) {
    for (let x = 0; x < lvl.w; x++) {
      const i = y * lvl.w + x;
      const [px, py] = project(L, x, y);
      const kind = lvl.terrain[i];
      const st = lvl.stationAt[i];
      if (st >= 0) {
        sprite(ctx, lvl.stations[st].axis === 'x' ? 1011 : 1012, px, py);
        continue;
      }
      if (kind === '~') {
        sprite(ctx, water, px, py);
        continue;
      }
      if (kind === 'H') {
        sprite(ctx, HOUSES[Math.floor(hash(i, 1) * HOUSES.length)][0], px, py);
        continue;
      }
      const mask = tracks[i];
      let bits = 0;
      for (let p = 0; p < 6; p++) if (hasPiece(mask, p)) bits |= PIECE_BITS[p];
      if (!bits) {
        sprite(ctx, GRASS, px, py);
        continue;
      }
      const plain = PLAIN_TRACK[bits];
      sprite(ctx, plain ?? junctionGround(bits), px, py);
      // Tint the ballast of each piece in the colour of the trains that use it,
      // then lay its rails again on top.
      for (let p = 0; p < 6; p++) {
        if (!hasPiece(mask, p)) continue;
        const tint = pieceTint(analysis.pieceColors.get(i * 6 + p), s.time);
        if (!tint && plain) continue;
        if (tint) {
          ctx.save();
          diamond(ctx, L, x, y);
          ctx.clip();
          ctx.strokeStyle = tint;
          ctx.lineWidth = 11;
          ctx.lineCap = 'butt';
          ctx.beginPath();
          ctx.moveTo(...project(L, ...edgeMid(x, y, PIECES[p][0])));
          ctx.lineTo(...project(L, ...edgeMid(x, y, PIECES[p][1])));
          ctx.stroke();
          ctx.restore();
        }
        sprite(ctx, OVERLAY[PIECE_BITS[p]], px, py);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Things that stand up: trees, houses, stations and trains. Each has a box on
// the ground (in tiles) and is drawn after everything whose box lies behind it.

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
  at: Point,
  box: [number, number, number, number],
): Thing {
  const [sx, sy] = project(L, at[0], at[1]);
  return { x0: box[0], x1: box[1], y0: box[2], y1: box[3], rect: spriteRect(name, sx, sy), draw: () => sprite(ctx, name, sx, sy) };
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
  const { level: lvl, tracks } = s;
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
          out.push(thing(ctx, L, name, [tx, ty], [tx - 0.1, tx + 0.1, ty - 0.1, ty + 0.1]));
        }
      } else if (kind === 'H') {
        out.push(thing(ctx, L, HOUSES[Math.floor(hash(i, 1) * HOUSES.length)][1], [x, y], [x + 0.1, x + 0.9, y + 0.1, y + 0.9]));
      }
    }
  }
  // Stations: a building on the far platform and a plain near platform, so
  // trains standing in the station show between them.
  for (const st of lvl.stations) {
    const { x, y } = st;
    const c = st.color;
    const t = 5 / 16; // platform depth
    if (st.axis === 'x') {
      out.push(thing(ctx, L, `1074/${c}`, [x, y], [x, x + 1, y, y + t]));
      out.push(thing(ctx, L, `1069/${c}`, [x, y + 11 / 16], [x, x + 1, y + 1 - t, y + 1]));
    } else {
      out.push(thing(ctx, L, `1073/${c}`, [x, y], [x, x + t, y, y + 1]));
      out.push(thing(ctx, L, `1072/${c}`, [x + 11 / 16, y], [x + 1 - t, x + 1, y, y + 1]));
    }
  }
}

// ---------------------------------------------------------------------------
// Trains

function polylineSampler(pts: Point[]) {
  const cum = [0];
  for (let k = 1; k < pts.length; k++) cum.push(cum[k - 1] + Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]));
  const total = cum[cum.length - 1];
  const at = (s: number): Point => {
    s = Math.min(total, Math.max(0, s));
    let k = 1;
    while (k < cum.length - 1 && cum[k] < s) k++;
    const f = (s - cum[k - 1]) / (cum[k] - cum[k - 1] || 1);
    return [pts[k - 1][0] + (pts[k][0] - pts[k - 1][0]) * f, pts[k - 1][1] + (pts[k][1] - pts[k - 1][1]) * f];
  };
  return { total, at };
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

function trainThings(ctx: CanvasRenderingContext2D, L: Layout, path: Point[], color: string, time: number, seed: number, out: Thing[]) {
  const { total, at } = polylineSampler(path);
  const len = CAR * CARS;
  const travel = total - len;
  if (travel <= 0.05) return;
  // Shuttle between the stations, easing in and out, with a short stop at each end.
  const speed = 1.4; // tiles per second
  const run = travel / speed, stop = 1.2;
  const cycle = 2 * (run + stop);
  const u = (time + seed * 1.7) % cycle;
  let f: number, forward: boolean;
  if (u < run) [f, forward] = [u / run, true];
  else if (u < run + stop) [f, forward] = [1, true];
  else if (u < 2 * run + stop) [f, forward] = [1 - (u - run - stop) / run, false];
  else [f, forward] = [0, false];
  const tail = travel * (1 - Math.cos(Math.PI * f)) / 2;

  for (let k = 0; k < CARS; k++) {
    const mid = tail + (k + 0.5) * CAR;
    const [ax, ay] = at(mid - CAR * 0.4);
    const [bx, by] = at(mid + CAR * 0.4);
    const [mx, my] = at(mid);
    const isLoco = forward ? k === CARS - 1 : k === 0;
    const name = `${(isLoco ? ENGINE : WAGON) + view(bx - ax, by - ay)}/${color}`;
    const len = Math.hypot(bx - ax, by - ay) || 1;
    const hx = Math.abs(bx - ax) / len * 0.22 + 0.08, hy = Math.abs(by - ay) / len * 0.22 + 0.08;
    out.push(thing(ctx, L, name, [mx, my], [mx - hx, mx + hx, my - hy, my + hy]));
  }
}

// ---------------------------------------------------------------------------
// Markers drawn over everything.

function drawBadges(ctx: CanvasRenderingContext2D, L: Layout, lvl: Level, analysis: Analysis) {
  for (const st of lvl.stations) {
    const route = analysis.routes.find((r) => r.color === st.color);
    const [x, y] = project(L, st.x + 0.5, st.y + 0.5, 34);
    const r = 7;
    ctx.fillStyle = COLORS[st.color];
    ctx.strokeStyle = route?.connected && !route.conflict ? '#ffffff' : '#1b1f23';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.font = `bold ${r * 1.3}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(st.color, x, y + 0.5);
  }
}

function drawBreaks(ctx: CanvasRenderingContext2D, L: Layout, breaks: Point[]) {
  for (const [bx, by] of breaks) {
    const [x, y] = project(L, bx, by, 4);
    const r = 5.5, k = r * 0.5;
    ctx.fillStyle = CONFLICT;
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
}

// ---------------------------------------------------------------------------

/** Draws the scene; the context must already be scaled to world pixels. */
export function drawScene(ctx: CanvasRenderingContext2D, s: Scene) {
  const L = layout(s.level);
  ctx.clearRect(0, 0, L.width, L.height);
  if (!atlasReady) return;
  ctx.imageSmoothingEnabled = false;
  drawGround(ctx, s, L);

  const things: Thing[] = [];
  sceneryThings(ctx, s, L, things);
  s.analysis.routes.forEach((r, k) => {
    if (r.path && !r.conflict) trainThings(ctx, L, r.path, r.color, s.time, k, things);
  });
  for (const t of sortThings(things)) t.draw();

  drawBreaks(ctx, L, s.analysis.breaks);
  drawBadges(ctx, L, s.level, s.analysis);
  if (s.hover) drawHover(ctx, L, s.hover);
}

function drawHover(ctx: CanvasRenderingContext2D, L: Layout, h: Hover) {
  const color = h.removing ? 'rgba(255,60,60,0.95)' : 'rgba(255,255,255,0.9)';
  diamond(ctx, L, h.x, h.y);
  ctx.strokeStyle = h.piece >= 0 ? (h.removing ? 'rgba(255,60,60,0.5)' : 'rgba(255,255,255,0.4)') : color;
  ctx.lineWidth = 1.5;
  ctx.stroke();
  if (h.piece < 0) return;
  // The piece a tap would lay (white) or take up (red).
  ctx.save();
  diamond(ctx, L, h.x, h.y);
  ctx.clip();
  ctx.strokeStyle = color;
  ctx.lineWidth = 4;
  ctx.lineCap = 'round';
  ctx.setLineDash(h.removing ? [3, 4] : []);
  ctx.beginPath();
  ctx.moveTo(...project(L, ...edgeMid(h.x, h.y, PIECES[h.piece][0])));
  ctx.lineTo(...project(L, ...edgeMid(h.x, h.y, PIECES[h.piece][1])));
  ctx.stroke();
  ctx.restore();
}
