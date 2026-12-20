// Aircraft crossing the sky for show, once a level is solved. No DOM here.
//
// Every so often a plane or a helicopter flies straight over the map, high
// above it, in one of OpenTTD's 8 directions, from far beyond one side to
// far beyond the other. None start while the level isn't solved; those in
// the air fly on.

import { type Level, type Point } from './core.ts';

/** An aircraft as drawn: where it is (x and y in tiles, z in height steps) and the way it heads. */
export interface AircraftView {
  heli: boolean;
  /** Picks the aircraft among those of its sort. */
  variant: number;
  x: number;
  y: number;
  z: number;
  dx: number;
  dy: number;
  /** Seconds it has been flying, to turn a helicopter's rotor. */
  age: number;
}

interface Flight {
  heli: boolean;
  variant: number;
  from: Point;
  dir: Point;
  speed: number;
  z: number;
  /** How far it has flown, and how far it goes, in tiles. */
  d: number;
  len: number;
  age: number;
}

/** Tiles per second. */
const PLANE_SPEED = 3.2, HELI_SPEED = 1.6;
/** Height above the highest land, in height steps. */
const PLANE_ALT = 11, HELI_ALT = 7;
/** Seconds from solving the level to the first flight, and between flights. */
const FIRST = [2, 5], EVERY = [14, 40];
const DIRS: Point[] = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];

const between = ([a, b]: number[]) => a + Math.random() * (b - a);

export class Sky {
  private flights: Flight[] = [];
  /** Seconds to the next flight, while the level is solved. */
  private wait: number | null = null;
  private level: Level | null = null;

  /** A new level: clear the sky. */
  reset(lvl: Level) {
    this.level = lvl;
    this.flights = [];
    this.wait = null;
  }

  step(dt: number, solved: boolean) {
    for (const f of this.flights) {
      f.d += f.speed * dt;
      f.age += dt;
    }
    this.flights = this.flights.filter((f) => f.d < f.len);
    if (!solved || !this.level) {
      this.wait = null;
      return;
    }
    this.wait ??= between(FIRST);
    this.wait -= dt;
    if (this.wait <= 0) {
      this.launch(this.level);
      this.wait = between(EVERY);
    }
  }

  private launch(lvl: Level) {
    const heli = Math.random() < 0.3;
    const [dx, dy] = DIRS[Math.floor(Math.random() * 8)];
    const l = Math.hypot(dx, dy);
    const dir: Point = [dx / l, dy / l];
    // Over some point of the middle of the map, from far enough out to come in from beyond the screen.
    const c: Point = [lvl.w * (0.2 + 0.6 * Math.random()), lvl.h * (0.2 + 0.6 * Math.random())];
    const far = lvl.w + lvl.h + 6;
    this.flights.push({
      heli,
      variant: Math.floor(Math.random() * 1000),
      from: [c[0] - dir[0] * far, c[1] - dir[1] * far],
      dir,
      speed: heli ? HELI_SPEED : PLANE_SPEED,
      z: Math.max(...lvl.heights) + (heli ? HELI_ALT : PLANE_ALT),
      d: 0,
      len: 2 * far,
      age: 0,
    });
  }

  get views(): AircraftView[] {
    return this.flights.map((f) => ({
      heli: f.heli,
      variant: f.variant,
      x: f.from[0] + f.dir[0] * f.d,
      y: f.from[1] + f.dir[1] * f.d,
      z: f.z,
      dx: f.dir[0],
      dy: f.dir[1],
      age: f.age,
    }));
  }
}
