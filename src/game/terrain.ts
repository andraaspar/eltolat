// Terrain and rail-on-slope rules, ported from OpenTTD (rail_cmd.cpp,
// landscape.cpp, terraform_cmd.cpp and slope_func.h). No DOM here.
//
// Heights live on tile corners, as in OpenTTD: a map of w x h tiles has
// (w + 1) x (h + 1) corner heights. Corners that share a tile edge differ by at
// most 1, so a tile is flat, sloped, or steep (one corner 2 above the opposite).
//
// Naming follows OpenTTD, whose north corner is the top of a tile on screen.
// The game's own tile (x, y) has its OpenTTD N corner at corner (x, y), E at
// (x + 1, y), S at (x + 1, y + 1) and W at (x, y + 1).

export const MAX_HEIGHT = 7;

// Corners, numbered as OpenTTD does.
export type Corner = 0 | 1 | 2 | 3;
export const CORNER_W: Corner = 0, CORNER_S: Corner = 1, CORNER_E: Corner = 2, CORNER_N: Corner = 3;
export const oppositeCorner = (c: Corner): Corner => (c ^ 2) as Corner;

// Slopes: one bit per raised corner, plus steep and half-tile flags.
export const SLOPE_FLAT = 0, SLOPE_W = 1, SLOPE_S = 2, SLOPE_E = 4, SLOPE_N = 8, SLOPE_STEEP = 16;
export const SLOPE_NW = SLOPE_N | SLOPE_W, SLOPE_SW = SLOPE_S | SLOPE_W, SLOPE_SE = SLOPE_S | SLOPE_E, SLOPE_NE = SLOPE_N | SLOPE_E;
export const SLOPE_EW = SLOPE_E | SLOPE_W, SLOPE_NS = SLOPE_N | SLOPE_S, SLOPE_ELEVATED = 15;
const SLOPE_HALFTILE = 0x20;

export const isSteep = (s: number) => (s & SLOPE_STEEP) !== 0;
export const isHalftile = (s: number) => (s & SLOPE_HALFTILE) !== 0;
export const removeHalftile = (s: number) => s & 0x1f;
const complement = (s: number) => s ^ SLOPE_ELEVATED;
export const slopeWithOneCorner = (c: Corner) => 1 << c;
export const slopeWithThreeCorners = (c: Corner) => complement(slopeWithOneCorner(c));
const steepSlope = (c: Corner) => SLOPE_STEEP | slopeWithThreeCorners(oppositeCorner(c));
const halftileSlope = (s: number, c: Corner) => s | SLOPE_HALFTILE | (c << 6);
export const isOneCornerRaised = (s: number) => s === SLOPE_W || s === SLOPE_S || s === SLOPE_E || s === SLOPE_N;
export const isThreeCornersRaised = (s: number) => !isHalftile(s) && !isSteep(s) && isOneCornerRaised(complement(s));

export function highestCorner(s: number): Corner {
  s = removeHalftile(s);
  if (isSteep(s)) return oppositeCorner(highestCorner(complement(s & SLOPE_ELEVATED)));
  return (s === SLOPE_W ? CORNER_W : s === SLOPE_S ? CORNER_S : s === SLOPE_E ? CORNER_E : CORNER_N);
}

/** Height of a corner above the tile's lowest corner. */
export function slopeZInCorner(s: number, c: Corner) {
  return ((s & slopeWithOneCorner(c)) !== 0 ? 1 : 0) + (s === steepSlope(c) ? 1 : 0);
}

// Track bits, as OpenTTD's: X runs along the game's N-S axis, Y along E-W.
export const TRACK_X = 1, TRACK_Y = 2, TRACK_UPPER = 4, TRACK_LOWER = 8, TRACK_LEFT = 16, TRACK_RIGHT = 32;
export const TRACK_ALL = 63, TRACK_HORZ = TRACK_UPPER | TRACK_LOWER, TRACK_VERT = TRACK_LEFT | TRACK_RIGHT;
/** The game's piece p (see core.ts) is OpenTTD's track bit PIECE_BITS[p]. */
export const PIECE_BITS = [TRACK_X, TRACK_Y, TRACK_RIGHT, TRACK_LOWER, TRACK_LEFT, TRACK_UPPER] as const;
export const cornerToTrackBits = (c: Corner) => [TRACK_LEFT, TRACK_LOWER, TRACK_RIGHT, TRACK_UPPER][c];

export function maskToBits(mask: number) {
  let bits = 0;
  for (let p = 0; p < 6; p++) if (mask & (1 << p)) bits |= PIECE_BITS[p];
  return bits;
}

const popcount = (n: number) => {
  let k = 0;
  for (; n; n &= n - 1) k++;
  return k;
};
const tracksOverlap = (bits: number) => popcount(bits) > 1 && bits !== TRACK_HORZ && bits !== TRACK_VERT;

// Foundations.
export const F_INVALID = -1, F_NONE = 0, F_LEVELED = 1, F_INCLINED_X = 2, F_INCLINED_Y = 3, F_STEEP_LOWER = 4, F_STEEP_BOTH = 5;
/** Half-tile foundation under corner c is F_HALFTILE + c; special anti-zig-zag rail foundation is F_RAIL + c. */
export const F_HALFTILE = 6, F_RAIL = 10;
export const isHalftileFoundation = (f: number) => f >= F_HALFTILE && f < F_RAIL;
export const isSpecialRailFoundation = (f: number) => f >= F_RAIL && f < F_RAIL + 4;
/** A foundation whose two halves are at different heights. */
export const isNonContinuous = (f: number) => f === F_STEEP_BOTH || isHalftileFoundation(f);

/** Track bits that need no foundation on each non-steep slope. */
const VALID_WITHOUT_FOUNDATION = [
  TRACK_ALL, TRACK_RIGHT, TRACK_UPPER, TRACK_X,
  TRACK_LEFT, 0, TRACK_Y, TRACK_LOWER,
  TRACK_LOWER, TRACK_Y, 0, TRACK_LEFT,
  TRACK_X, TRACK_UPPER, TRACK_RIGHT,
];
/** Track bits that may sit on a leveled foundation on each non-steep slope. */
const VALID_ON_LEVELED = [
  0, TRACK_LEFT, TRACK_LOWER, TRACK_Y | TRACK_LOWER | TRACK_LEFT,
  TRACK_RIGHT, TRACK_ALL, TRACK_X | TRACK_LOWER | TRACK_RIGHT, TRACK_ALL,
  TRACK_UPPER, TRACK_X | TRACK_UPPER | TRACK_LEFT, TRACK_ALL, TRACK_ALL,
  TRACK_Y | TRACK_UPPER | TRACK_RIGHT, TRACK_ALL, TRACK_ALL,
];

/** OpenTTD's GetRailFoundation: the foundation a set of track bits needs on a slope, or F_INVALID. */
export function railFoundation(tileh: number, bits: number): number {
  if (!bits) return F_NONE;
  if (isSteep(tileh)) {
    if (bits === TRACK_X) return F_INCLINED_X;
    if (bits === TRACK_Y) return F_INCLINED_Y;
    const hc = highestCorner(tileh);
    const higher = cornerToTrackBits(hc);
    if (bits === higher) return F_HALFTILE + hc;
    if (tracksOverlap(bits | higher)) return F_INVALID;
    return bits & higher ? F_STEEP_BOTH : F_STEEP_LOWER;
  }
  if ((bits & ~VALID_WITHOUT_FOUNDATION[tileh]) === 0) return F_NONE;
  const validOnLeveled = (bits & ~VALID_ON_LEVELED[tileh]) === 0;
  let corner: Corner;
  switch (bits) {
    case TRACK_LEFT: corner = CORNER_W; break;
    case TRACK_LOWER: corner = CORNER_S; break;
    case TRACK_RIGHT: corner = CORNER_E; break;
    case TRACK_UPPER: corner = CORNER_N; break;
    case TRACK_HORZ:
      if (tileh === SLOPE_N) return F_HALFTILE + CORNER_N;
      if (tileh === SLOPE_S) return F_HALFTILE + CORNER_S;
      return validOnLeveled ? F_LEVELED : F_INVALID;
    case TRACK_VERT:
      if (tileh === SLOPE_W) return F_HALFTILE + CORNER_W;
      if (tileh === SLOPE_E) return F_HALFTILE + CORNER_E;
      return validOnLeveled ? F_LEVELED : F_INVALID;
    case TRACK_X:
      if (isOneCornerRaised(tileh)) return F_INCLINED_X;
      return validOnLeveled ? F_LEVELED : F_INVALID;
    case TRACK_Y:
      if (isOneCornerRaised(tileh)) return F_INCLINED_Y;
      return validOnLeveled ? F_LEVELED : F_INVALID;
    default:
      return validOnLeveled ? F_LEVELED : F_INVALID;
  }
  // A single diagonal piece.
  if (!validOnLeveled) return F_INVALID;
  if (isThreeCornersRaised(tileh)) return F_LEVELED;
  if ((tileh & slopeWithThreeCorners(oppositeCorner(corner))) === slopeWithOneCorner(corner)) return F_HALFTILE + corner;
  return F_RAIL + corner;
}

/** OpenTTD's ApplyFoundationToSlope: how much a foundation lifts the tile, and the slope on top. */
export function applyFoundation(f: number, s: number): { dz: number; s: number } {
  if (f === F_NONE || f === F_INVALID) return { dz: 0, s };
  if (f === F_LEVELED) return { dz: 1 + (isSteep(s) ? 1 : 0), s: SLOPE_FLAT };
  if (f !== F_STEEP_BOTH && isHalftileFoundation(f)) return { dz: 0, s: halftileSlope(s, (f - F_HALFTILE) as Corner) };
  if (isSpecialRailFoundation(f)) return { dz: 0, s: slopeWithThreeCorners(oppositeCorner((f - F_RAIL) as Corner)) };
  const dz = isSteep(s) ? 1 : 0;
  const hc = highestCorner(s);
  switch (f) {
    case F_INCLINED_X:
      return { dz, s: hc === CORNER_W || hc === CORNER_S ? SLOPE_SW : SLOPE_NE };
    case F_INCLINED_Y:
      return { dz, s: hc === CORNER_S || hc === CORNER_E ? SLOPE_SE : SLOPE_NW };
    case F_STEEP_LOWER:
      return { dz, s: slopeWithOneCorner(hc) };
    default: // F_STEEP_BOTH
      return { dz, s: halftileSlope(slopeWithOneCorner(hc), hc) };
  }
}

// ---------------------------------------------------------------------------
// Height maps

export type Heights = Uint8Array;

/** Corner index of a tile's OpenTTD corner c. */
export function cornerIndex(w: number, x: number, y: number, c: Corner) {
  const dx = c === CORNER_E || c === CORNER_S ? 1 : 0;
  const dy = c === CORNER_S || c === CORNER_W ? 1 : 0;
  return (y + dy) * (w + 1) + x + dx;
}

/** Heights of a tile's corners, by OpenTTD corner (W, S, E, N). */
export function tileCorners(H: Heights, w: number, x: number, y: number): [number, number, number, number] {
  const i = y * (w + 1) + x;
  return [H[i + w + 1], H[i + w + 2], H[i + 1], H[i]];
}

/** OpenTTD's GetTileSlopeZ: the tile's slope and its lowest corner height. */
export function tileSlope(H: Heights, w: number, x: number, y: number): { s: number; z: number } {
  const [hw, hs, he, hn] = tileCorners(H, w, x, y);
  const z = Math.min(hw, hs, he, hn), top = Math.max(hw, hs, he, hn);
  let s = top > z + 1 ? SLOPE_STEEP : SLOPE_FLAT;
  if (hw > z) s |= SLOPE_W;
  if (hs > z) s |= SLOPE_S;
  if (he > z) s |= SLOPE_E;
  if (hn > z) s |= SLOPE_N;
  return { s, z };
}

/**
 * OpenTTD's TestAutoslopeOnRailTile and TerraformTile_Rail: can the ground
 * under this track change from one slope to another without moving the track?
 */
export function trackSurvives(bits: number, zOld: number, sOld: number, zNew: number, sNew: number): boolean {
  const fNew = railFoundation(sNew, bits);
  let autoslope = false;
  if (fNew !== F_INVALID) {
    const a = applyFoundation(railFoundation(sOld, bits), sOld);
    const b = applyFoundation(fNew, sNew);
    const zo = zOld + a.dz, zn = zNew + b.dz;
    const corner = bits === TRACK_LEFT ? CORNER_W : bits === TRACK_LOWER ? CORNER_S : bits === TRACK_RIGHT ? CORNER_E : bits === TRACK_UPPER ? CORNER_N : -1;
    if (corner < 0) autoslope = zo === zn && a.s === b.s;
    else autoslope = zo + slopeZInCorner(removeHalftile(a.s), corner as Corner) === zn + slopeZInCorner(removeHalftile(b.s), corner as Corner);
  }
  if (autoslope) return true;
  // A single diagonal piece lets the far corner move freely.
  const allowed = bits === TRACK_RIGHT ? CORNER_W : bits === TRACK_UPPER ? CORNER_S : bits === TRACK_LEFT ? CORNER_E : bits === TRACK_LOWER ? CORNER_N : -1;
  if (allowed < 0) return false;
  const fOld = railFoundation(sOld, bits);
  if (sOld !== SLOPE_NS && sOld !== SLOPE_EW && isSpecialRailFoundation(fOld)) return false;
  for (let c = 0 as Corner; c < 4; c++) {
    if (c === allowed) continue;
    if (zOld + slopeZInCorner(sOld, c) !== zNew + slopeZInCorner(sNew, c)) return false;
  }
  return true;
}

export interface Terraformed {
  heights: Heights;
  /** Corners moved, each by one step. */
  moved: number;
  /** Tiles touching a moved corner. */
  tiles: Set<number>;
}

/**
 * OpenTTD's TerraformTileHeight: raise or lower one corner by a step,
 * dragging neighbouring corners along so no two adjacent corners differ by
 * more than 1. Returns the new heights or an error message. The caller checks
 * what stands on the tiles.
 */
export function terraformCorner(H: Heights, w: number, h: number, cx: number, cy: number, dir: 1 | -1): Terraformed | string {
  const W1 = w + 1;
  const next = new Map<number, number>();
  const get = (i: number) => next.get(i) ?? H[i];
  let error = '';
  const set = (x: number, y: number, height: number): boolean => {
    if (height < 0) return !(error = 'Already at sea level.');
    if (height > MAX_HEIGHT) return !(error = 'Too high.');
    const i = y * W1 + x;
    next.set(i, height);
    for (const [nx, ny] of [[x, y - 1], [x + 1, y], [x, y + 1], [x - 1, y]]) {
      if (nx < 0 || ny < 0 || nx > w || ny > h) continue;
      const r = get(ny * W1 + nx);
      const diff = height - r;
      if (Math.abs(diff) > 1 && !set(nx, ny, r + diff - Math.sign(diff))) return false;
    }
    return true;
  };
  if (!set(cx, cy, H[cy * W1 + cx] + dir)) return error;
  const heights = H.slice();
  const tiles = new Set<number>();
  for (const [i, v] of next) {
    heights[i] = v;
    const x = i % W1, y = Math.floor(i / W1);
    for (const [tx, ty] of [[x - 1, y - 1], [x, y - 1], [x - 1, y], [x, y]]) {
      if (tx >= 0 && ty >= 0 && tx < w && ty < h) tiles.add(ty * w + tx);
    }
  }
  return { heights, moved: next.size, tiles };
}

/** Lower corners until no two adjacent ones differ by more than 1. */
export function fixHeights(H: Heights, w: number, h: number) {
  const W1 = w + 1;
  for (let changed = true; changed;) {
    changed = false;
    for (let y = 0; y <= h; y++) {
      for (let x = 0; x <= w; x++) {
        const i = y * W1 + x;
        let m = H[i];
        if (x > 0) m = Math.min(m, H[i - 1] + 1);
        if (x < w) m = Math.min(m, H[i + 1] + 1);
        if (y > 0) m = Math.min(m, H[i - W1] + 1);
        if (y < h) m = Math.min(m, H[i + W1] + 1);
        if (m < H[i]) {
          H[i] = m;
          changed = true;
        }
      }
    }
  }
}
