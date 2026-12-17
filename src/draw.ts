// Canvas drawing for the board. Everything is in pixels; `t` is the tile size.
import { COLORS, MID, PIECES, hasPiece, type Analysis, type Dir, type Level, type Point, type Tracks } from './game/core.ts';

export interface Scene {
  level: Level;
  tracks: Tracks;
  analysis: Analysis;
  hover: { x: number; y: number } | null;
  removing: boolean;
  /** Seconds since start, for animation. */
  time: number;
}

const GRASS = ['#86b553', '#81b04e'];
const WATER = '#4a8fc9';
const BALLAST = '#a89f91';
const SLEEPER = '#6b4b32';
const RAIL = '#e3e7ea';
const RAIL_SHADOW = '#3f3a36';
const CONFLICT = '#ff1744';

/** Cheap deterministic noise per tile, for placing trees etc. */
function hash(i: number, k: number) {
  const s = Math.sin(i * 127.1 + k * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

function withAlpha(hex: string, a: number) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${n >> 16}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

function shade(hex: string, f: number) {
  const n = parseInt(hex.slice(1), 16);
  const c = (v: number) => Math.round(Math.min(255, Math.max(0, v * f)));
  return `rgb(${c(n >> 16)}, ${c((n >> 8) & 255)}, ${c(n & 255)})`;
}

// ---------------------------------------------------------------------------
// Terrain

function drawTerrain(ctx: CanvasRenderingContext2D, lvl: Level, t: number, time: number) {
  for (let y = 0; y < lvl.h; y++) {
    for (let x = 0; x < lvl.w; x++) {
      const i = y * lvl.w + x;
      const px = x * t, py = y * t;
      const kind = lvl.terrain[i];
      ctx.fillStyle = kind === '~' ? WATER : GRASS[(x + y) & 1];
      ctx.fillRect(px, py, t + 0.5, t + 0.5);
      if (kind === '~') drawWaves(ctx, px, py, t, i, time);
      if (kind === 'T') drawTrees(ctx, px, py, t, i);
      if (kind === 'H') drawHouse(ctx, px, py, t, i);
    }
  }
}

function drawWaves(ctx: CanvasRenderingContext2D, px: number, py: number, t: number, i: number, time: number) {
  ctx.strokeStyle = 'rgba(255,255,255,0.35)';
  ctx.lineWidth = Math.max(1, t * 0.025);
  for (let k = 0; k < 2; k++) {
    const wx = px + t * (0.2 + hash(i, k) * 0.45) + Math.sin(time * 0.8 + i + k) * t * 0.04;
    const wy = py + t * (0.25 + k * 0.45);
    ctx.beginPath();
    ctx.arc(wx, wy, t * 0.1, Math.PI * 1.15, Math.PI * 1.85);
    ctx.arc(wx + t * 0.18, wy, t * 0.1, Math.PI * 1.15, Math.PI * 1.85);
    ctx.stroke();
  }
}

function drawTrees(ctx: CanvasRenderingContext2D, px: number, py: number, t: number, i: number) {
  const trees: [number, number, number][] = [];
  for (let k = 0; k < 4; k++) {
    trees.push([0.22 + hash(i, k) * 0.56, 0.22 + hash(i, k + 9) * 0.56, 0.14 + hash(i, k + 5) * 0.06]);
  }
  trees.sort((a, b) => a[1] - b[1]);
  for (const [tx, ty, r] of trees) {
    const cx = px + tx * t, cy = py + ty * t;
    ctx.fillStyle = 'rgba(0,0,0,0.18)';
    ctx.beginPath();
    ctx.ellipse(cx + r * t * 0.3, cy + r * t * 0.5, r * t, r * t * 0.6, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#2f6b2a';
    ctx.beginPath();
    ctx.arc(cx, cy, r * t, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#4c9a3c';
    ctx.beginPath();
    ctx.arc(cx - r * t * 0.3, cy - r * t * 0.3, r * t * 0.5, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawHouse(ctx: CanvasRenderingContext2D, px: number, py: number, t: number, i: number) {
  const roofs = ['#b5523b', '#8d5a3b', '#6d6e7a'];
  const roof = roofs[Math.floor(hash(i, 1) * roofs.length)];
  const m = t * 0.14;
  const w = t - m * 2, h = t - m * 2;
  ctx.fillStyle = 'rgba(0,0,0,0.22)';
  ctx.fillRect(px + m + t * 0.05, py + m + t * 0.06, w, h);
  ctx.fillStyle = roof;
  ctx.fillRect(px + m, py + m, w, h);
  // Ridge and the two roof halves.
  ctx.fillStyle = shade(roof, 1.18);
  ctx.fillRect(px + m, py + m, w, h / 2);
  ctx.strokeStyle = shade(roof, 0.7);
  ctx.lineWidth = Math.max(1, t * 0.03);
  ctx.strokeRect(px + m, py + m, w, h);
  ctx.beginPath();
  ctx.moveTo(px + m, py + t / 2);
  ctx.lineTo(px + t - m, py + t / 2);
  ctx.stroke();
  // Chimney.
  ctx.fillStyle = '#5b4a42';
  ctx.fillRect(px + t * (0.25 + hash(i, 2) * 0.4), py + m + h * 0.12, t * 0.1, t * 0.12);
}

// ---------------------------------------------------------------------------
// Track

const edgePoint = (cx: number, cy: number, t: number, d: Dir): Point => [cx + (MID[d][0] * t) / 2, cy + (MID[d][1] * t) / 2];

/**
 * The two rails of a piece, each from one edge to the other. Rail ends sit on
 * the edge at a fixed offset, so pieces in neighbouring tiles always line up.
 */
function railLines(cx: number, cy: number, t: number, a: Dir, b: Dir, gauge: number): [Point, Point][] {
  const ends = (d: Dir): [Point, Point] => {
    const [mx, my] = edgePoint(cx, cy, t, d);
    const tx = -MID[d][1], ty = MID[d][0];
    return [[mx + tx * gauge, my + ty * gauge], [mx - tx * gauge, my - ty * gauge]];
  };
  const [p1, p2] = ends(a);
  const [q1, q2] = ends(b);
  const len = (u: Point, v: Point) => Math.hypot(u[0] - v[0], u[1] - v[1]);
  // The pairing with the shorter total length is the one that does not cross.
  return len(p1, q1) + len(p2, q2) <= len(p1, q2) + len(p2, q1)
    ? [[p1, q1], [p2, q2]]
    : [[p1, q2], [p2, q1]];
}

function line(ctx: CanvasRenderingContext2D, a: Point, b: Point) {
  ctx.beginPath();
  ctx.moveTo(a[0], a[1]);
  ctx.lineTo(b[0], b[1]);
  ctx.stroke();
}

interface PieceDraw {
  cx: number;
  cy: number;
  a: Dir;
  b: Dir;
  tint: string | null;
}

function drawPieces(ctx: CanvasRenderingContext2D, pieces: PieceDraw[], t: number) {
  ctx.lineCap = 'round';
  // Ballast first, under everything.
  for (const p of pieces) {
    const A = edgePoint(p.cx, p.cy, t, p.a), B = edgePoint(p.cx, p.cy, t, p.b);
    ctx.lineWidth = t * 0.44;
    ctx.strokeStyle = BALLAST;
    line(ctx, A, B);
    if (p.tint) {
      ctx.lineWidth = t * 0.44;
      ctx.strokeStyle = p.tint;
      line(ctx, A, B);
    }
  }
  // Sleepers.
  for (const p of pieces) {
    const A = edgePoint(p.cx, p.cy, t, p.a), B = edgePoint(p.cx, p.cy, t, p.b);
    const dx = B[0] - A[0], dy = B[1] - A[1];
    const len = Math.hypot(dx, dy);
    const ux = dx / len, uy = dy / len;
    const n = Math.max(2, Math.round(len / (t * 0.17)));
    ctx.strokeStyle = SLEEPER;
    ctx.lineWidth = Math.max(1.5, t * 0.06);
    ctx.lineCap = 'butt';
    for (let k = 0; k < n; k++) {
      const f = (k + 0.5) / n;
      const sx = A[0] + dx * f, sy = A[1] + dy * f;
      const hw = t * 0.17;
      line(ctx, [sx - uy * hw, sy + ux * hw], [sx + uy * hw, sy - ux * hw]);
    }
  }
  // Rails.
  ctx.lineCap = 'round';
  for (const pass of [0, 1]) {
    for (const p of pieces) {
        ctx.strokeStyle = pass ? RAIL : RAIL_SHADOW;
      ctx.lineWidth = Math.max(1, t * (pass ? 0.028 : 0.055));
      for (const [u, v] of railLines(p.cx, p.cy, t, p.a, p.b, t * 0.1)) line(ctx, u, v);
    }
  }
}

function pieceTint(colors: Set<string> | undefined, time: number): string | null {
  if (!colors || colors.size === 0) return null;
  if (colors.size > 1) return withAlpha(CONFLICT, 0.55 + 0.3 * Math.sin(time * 6));
  return withAlpha(COLORS[[...colors][0]], 0.6);
}

function drawTrack(ctx: CanvasRenderingContext2D, s: Scene, t: number) {
  const { level: lvl, tracks, analysis } = s;
  const pieces: PieceDraw[] = [];
  for (let y = 0; y < lvl.h; y++) {
    for (let x = 0; x < lvl.w; x++) {
      const i = y * lvl.w + x;
      const cx = (x + 0.5) * t, cy = (y + 0.5) * t;
      const st = lvl.stationAt[i];
      if (st >= 0) {
        const { ends, color } = lvl.stations[st];
        pieces.push({ cx, cy, a: ends[0], b: ends[1], tint: withAlpha(COLORS[color], 0.6) });
        continue;
      }
      for (let p = 0; p < 6; p++) {
        if (!hasPiece(tracks[i], p)) continue;
        const [a, b] = PIECES[p];
        pieces.push({ cx, cy, a, b, tint: pieceTint(analysis.pieceColors.get(i * 6 + p), s.time) });
      }
    }
  }
  drawPieces(ctx, pieces, t);
}

function drawStations(ctx: CanvasRenderingContext2D, lvl: Level, t: number, analysis: Analysis) {
  for (const st of lvl.stations) {
    const px = st.x * t, py = st.y * t;
    const color = COLORS[st.color];
    const horiz = st.axis === 'x';
    // Platforms on both sides of the track.
    ctx.fillStyle = '#d7dadc';
    ctx.strokeStyle = '#8a9197';
    ctx.lineWidth = Math.max(1, t * 0.02);
    for (const side of [-1, 1]) {
      const off = side * t * 0.33;
      const [rx, ry, rw, rh] = horiz
        ? [px + t * 0.06, py + t / 2 + off - t * 0.11, t * 0.88, t * 0.22]
        : [px + t / 2 + off - t * 0.11, py + t * 0.06, t * 0.22, t * 0.88];
      ctx.fillRect(rx, ry, rw, rh);
      ctx.strokeRect(rx, ry, rw, rh);
      // Coloured canopy stripe.
      ctx.fillStyle = color;
      if (horiz) ctx.fillRect(rx + rw * 0.2, ry + rh * 0.3, rw * 0.6, rh * 0.4);
      else ctx.fillRect(rx + rw * 0.3, ry + rh * 0.2, rw * 0.4, rh * 0.6);
      ctx.fillStyle = '#d7dadc';
    }
    // Station sign.
    const route = analysis.routes.find((r) => r.color === st.color);
    const r = t * 0.17;
    const sx = px + t * 0.5 + (horiz ? 0 : t * 0.33), sy = py + t * 0.5 + (horiz ? -t * 0.33 : 0);
    ctx.fillStyle = color;
    ctx.strokeStyle = route?.connected && !route.conflict ? '#ffffff' : '#263238';
    ctx.lineWidth = Math.max(1.5, t * 0.04);
    ctx.beginPath();
    ctx.arc(sx, sy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.font = `bold ${Math.round(r * 1.25)}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(st.color, sx, sy + r * 0.06);
  }
}

function drawBreaks(ctx: CanvasRenderingContext2D, breaks: Point[], t: number) {
  for (const [bx, by] of breaks) {
    const x = bx * t, y = by * t, r = t * 0.12;
    ctx.fillStyle = CONFLICT;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = Math.max(1.5, t * 0.035);
    ctx.lineCap = 'round';
    const k = r * 0.5;
    line(ctx, [x - k, y - k], [x + k, y + k]);
    line(ctx, [x - k, y + k], [x + k, y - k]);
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

const CAR = 0.52; // car spacing, in tiles
const CARS = 3;

function drawTrain(ctx: CanvasRenderingContext2D, path: Point[], color: string, t: number, time: number, seed: number) {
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
    const ang = Math.atan2(by - ay, bx - ax);
    const isLoco = forward ? k === CARS - 1 : k === 0;
    ctx.save();
    ctx.translate(mx * t, my * t);
    ctx.rotate(ang);
    const w = CAR * 0.86 * t, h = t * 0.26;
    ctx.fillStyle = 'rgba(0,0,0,0.25)';
    ctx.fillRect(-w / 2 + t * 0.03, -h / 2 + t * 0.04, w, h);
    ctx.fillStyle = isLoco ? shade(color, 0.7) : color;
    ctx.strokeStyle = '#1d1d1d';
    ctx.lineWidth = Math.max(1, t * 0.025);
    ctx.beginPath();
    ctx.roundRect(-w / 2, -h / 2, w, h, h * 0.3);
    ctx.fill();
    ctx.stroke();
    if (isLoco) {
      // Cab windows at the front.
      ctx.fillStyle = '#f5f5dc';
      const front = forward ? 1 : -1;
      ctx.fillRect(front * w * 0.28 - w * 0.08, -h * 0.3, w * 0.16, h * 0.6);
    } else {
      ctx.fillStyle = 'rgba(255,255,255,0.55)';
      ctx.fillRect(-w * 0.35, -h * 0.12, w * 0.7, h * 0.24);
    }
    ctx.restore();
  }
}

// ---------------------------------------------------------------------------

export function drawScene(ctx: CanvasRenderingContext2D, size: number, s: Scene) {
  const t = size / s.level.w;
  ctx.clearRect(0, 0, size, size);
  drawTerrain(ctx, s.level, t, s.time);
  drawTrack(ctx, s, t);
  drawStations(ctx, s.level, t, s.analysis);
  drawBreaks(ctx, s.analysis.breaks, t);
  s.analysis.routes.forEach((r, k) => {
    if (r.path && !r.conflict) drawTrain(ctx, r.path, COLORS[r.color], t, s.time, k);
  });
  if (s.hover) {
    ctx.strokeStyle = s.removing ? 'rgba(255,60,60,0.9)' : 'rgba(255,255,255,0.75)';
    ctx.lineWidth = Math.max(2, t * 0.04);
    ctx.strokeRect(s.hover.x * t + 1, s.hover.y * t + 1, t - 2, t - 2);
  }
}
