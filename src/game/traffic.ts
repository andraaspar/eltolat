// Trains and signals. No DOM here, so it also runs in Node.
//
// Wherever the track of two running lines touches (two pieces crossing on a
// tile, joining at an edge, or one piece used by both), the touching pieces
// form a block that one train at a time may be in. Each line gets a signal
// before each stretch of blocks it runs through, standing on the right of the
// track as OpenTTD's path signals do: a train reserves every block of the
// stretch at once as it comes up to the signal, and if another train holds
// any of them, the signal is red and the train stops in front of it. A block
// is freed when the last car of the train holding it has left it.
//
// Blocks closer together along a line than a train's length are taken as one
// stretch, so a train never waits while it still holds a block behind it.

import { DX, DY, inBounds, opp, PIECES, type Analysis, type Level, type PathPoint, type TrainPath } from './core.ts';

export const CAR = 0.5; // car length in tiles, as in OpenTTD
export const CARS = 3;
export const TRAIN_LENGTH = CAR * CARS;
/** Tiles per second, and tiles per second squared. */
const MAX_SPEED = 1.6;
const ACCEL = 0.8;
const DECEL = 1.6;
/** A train reserves its way this far ahead of where it would have to start braking, in tiles. */
const LOOKAHEAD = 0.5;
/** Room kept between a train and a block it doesn't hold, in tiles. */
const CLEAR = 0.15;
/** How far before its blocks a stopped train's front is, and its signal stands, in tiles. */
const STOP = 0.24;
const SIGNAL_AT = 0.14;
/** How far to the right of the track a signal stands, in tiles. */
const SIGNAL_SIDE = 0.3;

/**
 * The sprite (OpenTTD's SignalOffsets) of a signal whose lights face each of
 * the 8 directions, from game +x clockwise: SE, S, SW, W, NW, N, NE, E. Most
 * are named for the way their lights face, but SIGNAL_TO_SOUTHEAST (2) and
 * SIGNAL_TO_NORTHWEST (3) for the way trains go past them: OpenTTD draws 2
 * for trains heading south-east on track Y, so its lights face north-west.
 */
const FACING = [3, 6, 0, 5, 2, 7, 1, 4];

/** Where a signal stands: x and y in tiles, the height and tunnel of the track beside it, and its sprite's facing. */
export interface SignalSpot {
  at: PathPoint;
  facing: number;
}

interface Cluster {
  /** Along the line, in tiles: where its first block starts, and where trains stop for it. */
  start: number;
  stop: number;
  /** Each block it holds, with where the line's train leaves it for good. */
  blocks: { id: number; leave: number }[];
  signal: SignalSpot;
}

interface Line {
  color: string;
  /** The route's index among the level's, to stagger the trains. */
  seed: number;
  path: TrainPath;
  /** Distance along the path to each of its points, in tiles. */
  cum: number[];
  total: number;
  clusters: Cluster[];
  /** Stretches along the line where trains go slower, in tiles, with their top speed. */
  slow: { from: number; to: number; v: number }[];
  /** The path, to tell whether a line changed. */
  key: string;
}

/** A point at distance s along a path. */
export function pathAt(points: PathPoint[], cum: number[], s: number): PathPoint {
  s = Math.min(cum[cum.length - 1], Math.max(0, s));
  let k = 1;
  while (k < cum.length - 1 && cum[k] < s) k++;
  const f = (s - cum[k - 1]) / (cum[k] - cum[k - 1] || 1);
  const a = points[k - 1], b = points[k];
  return a.map((c, n) => c + (b[n] - c) * f) as PathPoint;
}

export function cumulative(points: PathPoint[]): number[] {
  const cum = [0];
  for (let k = 1; k < points.length; k++) cum.push(cum[k - 1] + Math.hypot(points[k][0] - points[k - 1][0], points[k][1] - points[k - 1][1]));
  return cum;
}

/** Whether two pieces on one tile touch: they share an edge, or are the two straights crossing. */
const piecesTouch = (p: number, q: number) => p === q || PIECES[p].some((e) => PIECES[q].includes(e)) || p + q === 1;

/** Works out the blocks, the stretches of them each line runs through, and the signals in front of them. */
function plan(lvl: Level, analysis: Analysis): Line[] {
  const lines: Line[] = [];
  analysis.routes.forEach((r, seed) => {
    if (!r.path || r.conflict) return;
    const cum = cumulative(r.path.points);
    const slow = r.path.slow.map((z) => ({ from: cum[z.from], to: cum[z.to], v: z.speed * MAX_SPEED }));
    lines.push({ color: r.color, seed, path: r.path, cum, total: cum[cum.length - 1], clusters: [], slow, key: JSON.stringify(r.path.points) });
  });

  // Piece -> the lines that run over it.
  const users = new Map<number, Set<number>>();
  lines.forEach((l, n) => {
    for (const k of l.path.pieces) {
      if (k < 0) continue;
      if (!users.has(k)) users.set(k, new Set());
      users.get(k)!.add(n);
    }
  });
  // Whether pieces used by these lines belong to different trains.
  const apart = (a: Set<number>, b: Set<number>) => [...a].some((m) => [...b].some((n) => m !== n));

  // Union-find over the pieces that another line's piece touches.
  const parent = new Map<number, number>();
  const find = (k: number): number => {
    let r = k;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(k, r);
    return r;
  };
  const union = (a: number, b: number) => {
    for (const k of [a, b]) if (!parent.has(k)) parent.set(k, k);
    parent.set(find(a), find(b));
  };
  for (const [k, us] of users) {
    const i = Math.floor(k / 6), p = k % 6;
    const x = i % lvl.w, y = Math.floor(i / lvl.w);
    if (us.size > 1) union(k, k);
    for (let q = 0; q < 6; q++) {
      const other = users.get(i * 6 + q);
      if (q !== p && other && piecesTouch(p, q) && apart(us, other)) union(k, i * 6 + q);
    }
    // Pieces meeting this one's ends on the next tiles.
    for (const e of PIECES[p]) {
      const nx = x + DX[e], ny = y + DY[e];
      if (!inBounds(lvl, nx, ny)) continue;
      const j = ny * lvl.w + nx;
      for (let q = 0; q < 6; q++) {
        const other = users.get(j * 6 + q);
        if (other && PIECES[q].includes(opp(e)) && apart(us, other)) union(k, j * 6 + q);
      }
    }
  }

  for (const l of lines) {
    // Where along the line it is in each block.
    const spans: { id: number; from: number; to: number }[] = [];
    l.path.pieces.forEach((k, n) => {
      if (k < 0 || !parent.has(k)) return;
      const id = find(k), last = spans[spans.length - 1];
      if (last && last.id === id && Math.abs(last.to - l.cum[n]) < 1e-9) last.to = l.cum[n + 1];
      else spans.push({ id, from: l.cum[n], to: l.cum[n + 1] });
    });
    // Stretches: blocks too close together for a whole train to wait between them go together.
    const groups: (typeof spans)[] = [];
    for (const s of spans) {
      const g = groups[groups.length - 1];
      if (g && s.from - g[g.length - 1].to < TRAIN_LENGTH + STOP + CLEAR) g.push(s);
      else groups.push([s]);
    }
    l.clusters = groups.map((g) => {
      const start = g[0].from;
      const leave = new Map<number, number>();
      for (const s of g) leave.set(s.id, Math.max(leave.get(s.id) ?? 0, s.to + CLEAR));
      return {
        start,
        stop: Math.max(TRAIN_LENGTH, start - STOP),
        blocks: [...leave].map(([id, at]) => ({ id, leave: at })),
        signal: signalSpot(l, start - SIGNAL_AT),
      };
    });
  }
  return lines;
}

/** A signal at distance s along a line, on the right of the track, facing the trains coming. */
function signalSpot(l: Line, s: number): SignalSpot {
  const a = pathAt(l.path.points, l.cum, s - 0.05), b = pathAt(l.path.points, l.cum, s + 0.05);
  const p = pathAt(l.path.points, l.cum, s);
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len = Math.hypot(dx, dy) || 1;
  // Game x and y turn the same way as the screen's x and y, so the right of (dx, dy) is (-dy, dx).
  const at: PathPoint = [p[0] - (dy / len) * SIGNAL_SIDE, p[1] + (dx / len) * SIGNAL_SIDE, p[2], p[3], p[4]];
  const octant = (Math.round(Math.atan2(-dy, -dx) / (Math.PI / 4)) + 8) % 8;
  return { at, facing: FACING[octant] };
}

interface Train {
  line: Line;
  /** Distance of the front of the train along its line, in tiles, and its speed. */
  head: number;
  v: number;
  /** The next stretch of blocks it hasn't reserved. */
  next: number;
  /** Blocks it holds, with where it leaves each. */
  held: Map<number, number>;
  /** Between trains: seconds until the next one comes in. */
  wait: number;
  running: boolean;
}

export interface TrainView {
  color: string;
  seed: number;
  points: PathPoint[];
  cum: number[];
  /** Distance of the back of the train along its line. */
  tail: number;
}

export interface SignalView extends SignalSpot {
  green: boolean;
}

/** Seconds between one train of a line leaving and the next coming in. */
const gapOf = (seed: number) => 1.2 + (seed % 3) * 0.4;

export class Traffic {
  private trains: Train[] = [];
  /** Block -> colours of the trains holding it. */
  private holders = new Map<number, Set<string>>();

  /** Takes the routes of a new analysis. Trains on lines that didn't change keep running. */
  sync(lvl: Level, analysis: Analysis) {
    const old = new Map(this.trains.map((t) => [t.line.color, t]));
    this.holders = new Map();
    this.trains = plan(lvl, analysis).map((line) => {
      const o = old.get(line.color);
      if (o && o.line.key === line.key) {
        const t: Train = { ...o, line, held: new Map(), next: 0 };
        // Keep the blocks of stretches it has passed the signal of and not yet left.
        if (t.running) {
          const tail = t.head - TRAIN_LENGTH;
          for (const c of line.clusters) {
            if (c.stop >= t.head - 1e-6) break;
            t.next++;
            for (const b of c.blocks) if (b.leave > tail) this.hold(t, b.id, b.leave);
          }
        }
        return t;
      }
      return { line, head: 0, v: 0, next: 0, held: new Map(), wait: line.seed * 1.3, running: false };
    });
  }

  private hold(t: Train, id: number, leave: number) {
    t.held.set(id, leave);
    if (!this.holders.has(id)) this.holders.set(id, new Set());
    this.holders.get(id)!.add(t.line.color);
  }

  /** Whether a block is held by a train of another colour. */
  private taken(id: number, color: string) {
    const h = this.holders.get(id);
    return !!h && [...h].some((c) => c !== color);
  }

  /** Moves everything on by dt seconds. */
  step(dt: number) {
    for (const t of this.trains) {
      const { line } = t;
      if (!t.running) {
        t.wait -= dt;
        if (t.wait > 0) continue;
        Object.assign(t, { running: true, head: TRAIN_LENGTH, v: MAX_SPEED, next: 0 });
      }
      // Free the blocks the whole train has left.
      const tail = t.head - TRAIN_LENGTH;
      for (const [id, leave] of t.held) {
        if (tail < leave) continue;
        t.held.delete(id);
        this.holders.get(id)?.delete(line.color);
      }
      // Reserve the way ahead, stretch by stretch, as far as it is free.
      let limit = line.total;
      while (t.next < line.clusters.length) {
        const c = line.clusters[t.next];
        const brake = (t.v * t.v) / (2 * DECEL);
        if (c.stop - t.head > brake + LOOKAHEAD || c.blocks.some((b) => this.taken(b.id, line.color))) {
          limit = c.stop;
          break;
        }
        for (const b of c.blocks) this.hold(t, b.id, b.leave);
        t.next++;
      }
      // Speed up, or brake to stop at the limit, and to keep to the speed limits of slow stretches.
      const room = Math.max(0, limit - t.head);
      let top = MAX_SPEED;
      for (const z of line.slow) {
        if (z.from < t.head && z.to > t.head - TRAIN_LENGTH) top = Math.min(top, z.v);
        else if (z.from >= t.head) top = Math.min(top, Math.sqrt(z.v * z.v + 2 * DECEL * (z.from - t.head)));
      }
      t.v = Math.min(top, t.v + ACCEL * dt, Math.sqrt(2 * DECEL * room));
      t.head = Math.min(limit, t.head + t.v * dt);
      if (t.head >= line.total - 1e-9) {
        for (const id of t.held.keys()) this.holders.get(id)?.delete(line.color);
        t.held.clear();
        t.running = false;
        t.wait = gapOf(line.seed);
      }
    }
  }

  /** The trains on the map. */
  get trainViews(): TrainView[] {
    return this.trains
      .filter((t) => t.running)
      .map((t) => ({ color: t.line.color, seed: t.line.seed, points: t.line.path.points, cum: t.line.cum, tail: t.head - TRAIN_LENGTH }));
  }

  /** Every signal: green where the stretch behind it is free or held by its own line's train. */
  get signals(): SignalView[] {
    return this.trains.flatMap((t) =>
      t.line.clusters.map((c) => ({ ...c.signal, green: !c.blocks.some((b) => this.taken(b.id, t.line.color)) })),
    );
  }
}
