// Ships sailing for show. No DOM here, so it also runs in Node.
//
// A level names a tile of water for each of its ships, and the ship sails
// the body of water that tile is part of: the water tiles joined to it along
// their edges. Where that water runs off the map in two places or more (a
// river or a canal), ships come in from beyond one end, sail through and
// leave beyond another, one after another, every so often. On water that
// doesn't (a lake), the ship wanders round it for ever. Ships go from tile
// to tile in OpenTTD's 8 directions, cutting no corners of the land, along a
// smoothed path, and pass under bridges as trains do. Where a ship is is a
// function of time alone, worked out once per level.

import { DX, DY, inBounds, type Level, type Point, type ShipDef, type ShipKind } from './core.ts';
import { tileCorners } from './terrain.ts';

/** A ship as drawn: where it is (x and y in tiles, z in height steps), the way it heads, and how far it has faded in. */
export interface ShipView {
  /** Which of the level's ships it is. */
  ship: number;
  kind: ShipKind;
  /** Picks the ship's colour among those its kind comes in. */
  variant: number;
  x: number;
  y: number;
  z: number;
  /** The way it heads, in game coordinates; not normalised. */
  dx: number;
  dy: number;
  alpha: number;
}

/** Tiles per second: a ship is far slower than a train, the hovercraft the fastest. */
const SPEED: Record<ShipKind, number> = { cargo: 0.45, tanker: 0.4, ferry: 0.6, hovercraft: 0.85 };
/** How far beyond the edge of the map a ship comes in and leaves, in tiles. */
const OFF_MAP = 1.3;
/** Seconds between one ship leaving a river and the next coming in. */
const GAP_MIN = 4, GAP_MAX = 14;
const LEGS = 16;

/** The 8 directions, clockwise from game +x. */
const DIRS: Point[] = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];

/** A stretch of a ship's way, sailed from time `start` of the route's period, at its speed. */
interface Leg {
  points: Point[];
  /** Distance along the leg at each point. */
  cum: number[];
  start: number;
}

interface Route {
  kind: ShipKind;
  variant: number;
  z: number;
  speed: number;
  legs: Leg[];
  /** The route repeats after this many seconds. */
  period: number;
  /** Seconds into the period at time 0, to stagger ships. */
  phase: number;
}

const routes = new WeakMap<Level, Route[]>();

/** The ships of a level at `time` seconds. */
export function shipViews(lvl: Level, time: number): ShipView[] {
  let list = routes.get(lvl);
  if (!list) {
    list = lvl.ships.map((ship, k) => makeRoute(lvl, ship, k));
    routes.set(lvl, list);
  }
  const out: ShipView[] = [];
  for (const [ship, r] of list.entries()) {
    const t = (((time + r.phase) % r.period) + r.period) % r.period;
    for (const leg of r.legs) {
      const d = (t - leg.start) * r.speed;
      const len = leg.cum[leg.cum.length - 1];
      if (d < 0 || d > len) continue;
      const [x, y] = pointAt(leg, d);
      const [ax, ay] = pointAt(leg, d - 0.25), [bx, by] = pointAt(leg, d + 0.25);
      const o = Math.max(-x, x - lvl.w, -y, y - lvl.h, 0);
      const alpha = Math.min(1, Math.max(0, (1 - o) / 0.6));
      if (alpha > 0) out.push({ ship, kind: r.kind, variant: r.variant, x, y, z: r.z, dx: bx - ax || (by - ay ? 0 : 1), dy: by - ay, alpha });
      break;
    }
  }
  return out;
}

function pointAt(leg: Leg, d: number): Point {
  const { points: p, cum } = leg;
  if (p.length === 1) return p[0];
  const len = cum[cum.length - 1];
  // A closed leg (a lake) wraps round; an open one stops at its ends.
  d = p.length > 2 && p[0][0] === p[p.length - 1][0] && p[0][1] === p[p.length - 1][1] ? ((d % len) + len) % len : Math.min(len, Math.max(0, d));
  let k = 1;
  while (k < cum.length - 1 && cum[k] < d) k++;
  const f = (d - cum[k - 1]) / (cum[k] - cum[k - 1] || 1);
  return [p[k - 1][0] + (p[k][0] - p[k - 1][0]) * f, p[k - 1][1] + (p[k][1] - p[k - 1][1]) * f];
}

function leg(points: Point[], start: number): Leg {
  const cum = [0];
  for (let k = 1; k < points.length; k++) cum.push(cum[k - 1] + Math.hypot(points[k][0] - points[k - 1][0], points[k][1] - points[k - 1][1]));
  return { points, cum, start };
}

function makeRoute(lvl: Level, ship: ShipDef, index: number): Route {
  const rand = random(hashString(lvl.name) ^ (index * 0x9e3779b1));
  const water = (x: number, y: number) => inBounds(lvl, x, y) && lvl.terrain[y * lvl.w + x] === '~';
  const id = (x: number, y: number) => y * lvl.w + x;
  // The body of water, joined along tile edges.
  const body = new Set([id(ship.x, ship.y)]);
  const stack = [id(ship.x, ship.y)];
  while (stack.length) {
    const i = stack.pop()!, x = i % lvl.w, y = Math.floor(i / lvl.w);
    for (let d = 0; d < 4; d++) {
      const nx = x + DX[d], ny = y + DY[d];
      if (water(nx, ny) && !body.has(id(nx, ny))) {
        body.add(id(nx, ny));
        stack.push(id(nx, ny));
      }
    }
  }
  const z = Math.min(...tileCorners(lvl.heights, lvl.w, ship.x, ship.y));
  const inBody = (x: number, y: number) => inBounds(lvl, x, y) && body.has(id(x, y));
  /** The tiles a ship can sail to from tile i: in 8 directions, the diagonals only between two water tiles. */
  const next = (i: number): [number, number][] => {
    const x = i % lvl.w, y = Math.floor(i / lvl.w);
    const out: [number, number][] = [];
    DIRS.forEach(([dx, dy], k) => {
      if (inBody(x + dx, y + dy) && (dx === 0 || dy === 0 || (inBody(x + dx, y) && inBody(x, y + dy)))) out.push([id(x + dx, y + dy), k]);
    });
    return out;
  };
  /** The shortest way from tile a to tile b, both included. */
  const path = (a: number, b: number): number[] => {
    const from = new Map([[a, a]]);
    const queue = [a];
    for (let q = 0; q < queue.length && !from.has(b); q++) {
      for (const [n] of next(queue[q])) {
        if (!from.has(n)) {
          from.set(n, queue[q]);
          queue.push(n);
        }
      }
    }
    const out = [b];
    while (out[0] !== a) out.unshift(from.get(out[0])!);
    return out;
  };
  const centre = (i: number): Point => [(i % lvl.w) + 0.5, Math.floor(i / lvl.w) + 0.5];

  // Where the water runs off the map: a tile on the edge, and the way out.
  const exits: { tile: number; out: Point }[] = [];
  for (const i of body) {
    const x = i % lvl.w, y = Math.floor(i / lvl.w);
    for (let d = 0; d < 4; d++) {
      if (!inBounds(lvl, x + DX[d], y + DY[d])) exits.push({ tile: i, out: [x + 0.5 + DX[d] * (0.5 + OFF_MAP), y + 0.5 + DY[d] * (0.5 + OFF_MAP)] });
    }
  }
  const through = new Set(exits.map((e) => e.tile)).size >= 2;
  const big = body.size >= 10;
  const kinds: ShipKind[] = through ? (big ? ['cargo', 'tanker', 'ferry'] : ['cargo', 'ferry']) : big ? ['ferry', 'hovercraft'] : ['ferry'];
  const kind = ship.kind ?? kinds[Math.floor(rand() * kinds.length)];
  const speed = SPEED[kind];
  const variant = Math.floor(rand() * 1000);

  if (through) {
    // Ships sail from one end to another, far from it, and the next one comes in a while later.
    const legs: Leg[] = [];
    let t = 0;
    let from = exits[Math.floor(rand() * exits.length)];
    for (let n = 0; n < LEGS; n++) {
      const far = exits.map((e) => (e.tile === from.tile ? -1 : path(from.tile, e.tile).length));
      const best = Math.max(...far);
      const choices = exits.filter((_, k) => far[k] >= Math.max(1, best * 0.6));
      const to = choices[Math.floor(rand() * choices.length)];
      const points = smooth([from.out, ...path(from.tile, to.tile).map(centre), to.out], false);
      const l = leg(points, t);
      legs.push(l);
      t += l.cum[l.cum.length - 1] / speed + GAP_MIN + rand() * (GAP_MAX - GAP_MIN);
      // Often the next ship comes back the way this one went.
      from = rand() < 0.5 ? to : exits[Math.floor(rand() * exits.length)];
    }
    return { kind, variant, z, speed, legs, period: t, phase: rand() * t };
  }

  // A lake: wander round it, mostly straight on, turning 45° now and then, and
  // turning further only where the shore leaves no other way.
  const start = id(ship.x, ship.y);
  if (body.size < 2) return { kind, variant, z, speed, legs: [leg([centre(start)], 0)], period: 1, phase: 0 };
  let at = start;
  let heading = next(at)[Math.floor(rand() * next(at).length)][1];
  const tiles = [at];
  for (let n = 0; n < Math.max(80, body.size * 8); n++) {
    const options = next(at).map(([i, k]) => ({ i, k, turn: Math.min((k - heading + 8) % 8, (heading - k + 8) % 8) }));
    const least = Math.min(...options.map((o) => Math.max(o.turn, 1)));
    const weighted = options.flatMap((o) => (o.turn === 0 ? [o, o, o, o, o] : o.turn <= least ? [o] : []));
    const pick = weighted[Math.floor(rand() * weighted.length)];
    at = pick.i;
    heading = pick.k;
    tiles.push(at);
  }
  tiles.push(...path(at, start).slice(1));
  const points = smooth(tiles.map(centre), true);
  const l = leg(points, 0);
  const period = l.cum[l.cum.length - 1] / speed;
  return { kind, variant, z, speed, legs: [l], period, phase: rand() * period };
}

/** Chaikin's corner cutting, twice: the ends of an open path stay; a closed one (first point = last) stays closed. */
function smooth(points: Point[], closed: boolean): Point[] {
  let p = points.filter((q, k) => k === 0 || q[0] !== points[k - 1][0] || q[1] !== points[k - 1][1]);
  // Where the ship turns back, at the end of a creek, it comes round in a tight loop rather than in a moment.
  p = p.flatMap((b, k): Point[] => {
    const a = p[k - 1], c = p[k + 1];
    if (!a || !c || a[0] !== c[0] || a[1] !== c[1]) return [b];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const [fx, fy] = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
    return [
      [b[0] - fx * 0.1 + fy * 0.25, b[1] - fy * 0.1 - fx * 0.25],
      [b[0] + fx * 0.3, b[1] + fy * 0.3],
      [b[0] - fx * 0.1 - fy * 0.25, b[1] - fy * 0.1 + fx * 0.25],
    ];
  });
  for (let pass = 0; pass < 2; pass++) {
    const out: Point[] = closed ? [] : [p[0]];
    for (let k = 0; k < p.length - 1; k++) {
      const [ax, ay] = p[k], [bx, by] = p[k + 1];
      const q: Point = [ax * 0.75 + bx * 0.25, ay * 0.75 + by * 0.25], r: Point = [ax * 0.25 + bx * 0.75, ay * 0.25 + by * 0.75];
      if (closed || k > 0) out.push(q);
      if (closed || k < p.length - 2) out.push(r);
    }
    if (closed) out.push(out[0]);
    else out.push(p[p.length - 1]);
    p = out;
  }
  return p;
}

function hashString(s: string): number {
  let h = 2166136261;
  for (let k = 0; k < s.length; k++) h = Math.imul(h ^ s.charCodeAt(k), 16777619);
  return h >>> 0;
}

/** A small seeded random number generator (mulberry32). */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
