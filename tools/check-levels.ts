// Checks the solution stored with every level against the game's own rules,
// then runs its trains for a while: every line's trains must keep getting
// through, and trains of different lines must never meet. It also solves each
// level afresh: a stored solution the solver no longer gives is out of date
// (npm run solve-levels stores new ones). Random levels are solved as in the game.
// Run: npm run check-levels -- [-v] [name]   (a name checks only the levels whose names contain it)
import { parseLevel, levelProblems, solve, analyze, randomLevel, decodeSolution, costOf, hasPiece, isTunnel, isBridge, type Level, type Solution } from '../src/game/core.ts';
import { LEVELS } from '../src/game/levels.ts';
import { CAR, CARS, MAX_SPEED, pathAt, Traffic } from '../src/game/traffic.ts';
import { shipViews } from '../src/game/ships.ts';

const GLYPH = ['│', '─', '└', '┌', '┐', '┘'];
const verbose = process.argv.includes('-v');
const only = process.argv.slice(2).find((a) => !a.startsWith('-'))?.toLowerCase();

function show(lvl: Level, map: string[], { tracks, bridges }: Solution) {
  const decks = new Set<number>();
  for (const br of bridges) {
    const step = Math.floor(br.a / lvl.w) === Math.floor(br.b / lvl.w) ? 1 : lvl.w;
    for (let i = Math.min(br.a, br.b) + step; i < Math.max(br.a, br.b); i += step) decks.add(i);
  }
  for (let r = 0; r < lvl.h + 2; r++) {
    let row = '  ';
    for (let c = 0; c < lvl.w + 2; c++) {
      const x = c - 1, y = r - 1;
      const inside = x >= 0 && y >= 0 && x < lvl.w && y < lvl.h;
      const m = inside ? tracks[y * lvl.w + x] : 0;
      const bits = [0, 1, 2, 3, 4, 5].filter((p) => hasPiece(m, p));
      const deck = inside && decks.has(y * lvl.w + x);
      row += isTunnel(m) ? '∩' : isBridge(m) ? '╪' : bits.length === 1 ? GLYPH[bits[0]] : bits.length > 1 ? '┼' : deck ? '═' : map[r][c];
    }
    console.log(row);
  }
}

/**
 * Sails the level's ships for `secs` seconds: where one went ashore (its
 * middle or its bow or stern over land on the map), or a ship that never
 * showed, or null.
 */
function shipProblem(lvl: Level, secs = 900): string | null {
  const seen = new Set<number>();
  const onLand = (x: number, y: number) => x >= 0 && y >= 0 && x < lvl.w && y < lvl.h && lvl.terrain[Math.floor(y) * lvl.w + Math.floor(x)] !== '~';
  for (let t = 0; t < secs; t += 0.25) {
    for (const v of shipViews(lvl, t)) {
      seen.add(v.ship);
      const l = Math.hypot(v.dx, v.dy);
      const [ux, uy] = [(v.dx / l) * 0.3, (v.dy / l) * 0.3];
      if ([[0, 0], [ux, uy], [-ux, -uy]].some(([ex, ey]) => onLand(v.x + ex, v.y + ey))) return `a ship goes ashore at ${v.x.toFixed(2)},${v.y.toFixed(2)}`;
    }
  }
  return seen.size < lvl.ships.length ? 'a ship never sails' : null;
}

/** Runs the trains for `secs` seconds: why they failed, or null. */
function trafficProblem(lvl: Level, sol: Solution, secs = 240): string | null {
  const a = analyze(lvl, { tracks: sol.tracks, heights: lvl.heights, bridges: sol.bridges }, Infinity);
  const traffic = new Traffic();
  traffic.sync(lvl, a);
  const dt = 1 / 30;
  const runs = new Map<string, number>(), last = new Map<string, number>(), length = new Map<string, number>();
  for (let k = 0; k < secs / dt; k++) {
    traffic.step(dt);
    const trains = traffic.trainViews;
    for (const t of trains) {
      length.set(t.color, t.cum[t.cum.length - 1]);
      if (t.tail < (last.get(t.color) ?? Infinity) - 1) runs.set(t.color, (runs.get(t.color) ?? 0) + 1);
      last.set(t.color, t.tail);
    }
    const cars = trains.flatMap((t) => Array.from({ length: CARS }, (_, c) => ({ color: t.color, p: pathAt(t.points, t.cum, t.tail + (c + 0.5) * CAR) })));
    for (const A of cars) {
      for (const B of cars) {
        // Cars in tunnels at other heights, or on the surface over them, pass, as do cars on bridges and under them.
        if (A.color < B.color && A.p[3] === B.p[3] && Math.abs(A.p[2] - B.p[2]) < 0.75 && Math.hypot(A.p[0] - B.p[0], A.p[1] - B.p[1]) < 0.4) {
          return `trains ${A.color} and ${B.color} meet at ${A.p[0].toFixed(1)},${A.p[1].toFixed(1)}`;
        }
      }
    }
  }
  // A train that never waits makes a run every length / MAX_SPEED seconds, plus a
  // pause of under 2 s before the next: a long line makes fewer runs.
  const stuck = lvl.colors.filter((c) => (runs.get(c) ?? 0) < Math.min(10, (0.75 * secs) / ((length.get(c) ?? 0) / MAX_SPEED + 2)));
  return stuck.length ? `line ${stuck.join(', ')} hardly runs` : null;
}

const bridgeNote = (sol: Solution) => (sol.bridges.length ? `, ${sol.bridges.length} bridge${sol.bridges.length > 1 ? 's' : ''}` : '');

let failed = false;
for (const def of LEVELS) {
  if (only && !def.name.toLowerCase().includes(only)) continue;
  const lvl = parseLevel(def);
  for (const problem of levelProblems(lvl)) {
    console.log(`✗ ${def.name}: ${problem}`);
    failed = true;
  }
  const ships = shipProblem(lvl);
  if (ships) {
    console.log(`✗ ${def.name}: ${ships}`);
    failed = true;
  }
  const sol = decodeSolution(lvl, def.solution);
  if (!sol) {
    console.log(`✗ ${def.name}: ${def.solution ? 'the stored solution doesn’t fit the map' : 'no stored solution'}: run npm run solve-levels`);
    failed = true;
    continue;
  }
  const t0 = performance.now();
  const fresh = solve(lvl);
  const ms = (performance.now() - t0).toFixed(0);
  const state = { tracks: sol.tracks, heights: lvl.heights, bridges: sol.bridges };
  const stale = !fresh || fresh.cost !== sol.cost || fresh.tracks.some((m, i) => m !== sol.tracks[i]) || JSON.stringify(fresh.bridges) !== JSON.stringify(sol.bridges);
  const traffic = trafficProblem(lvl, sol);
  const wrongCost = costOf(lvl, state).total !== sol.cost;
  const ok = analyze(lvl, state, sol.cost).won && !traffic && !wrongCost && !stale;
  if (!ok) failed = true;
  const notes = [
    wrongCost && `it costs ${costOf(lvl, state).total}, not the ${sol.cost} stored`,
    stale && `out of date: the solver now gives ${fresh ? `cost ${fresh.cost}${bridgeNote(fresh)}` : 'no solution'} (run npm run solve-levels)`,
    traffic,
  ].filter(Boolean);
  console.log(`${ok ? '✓' : '✗'} ${def.name}: cost ${sol.cost}${bridgeNote(sol)} (solved again in ${ms} ms)${notes.length ? `: ${notes.join('; ')}` : ''}`);
  if (verbose) show(lvl, def.map, sol);
}

for (const seed of only ? [] : [1, 2, 3, 42, 1234]) {
  const t0 = performance.now();
  const { def, level, solution } = randomLevel(seed);
  const traffic = trafficProblem(level, solution);
  const ok = analyze(level, { tracks: solution.tracks, heights: level.heights, bridges: solution.bridges }, solution.cost).won && !traffic;
  if (!ok) failed = true;
  console.log(`${ok ? '✓' : '✗'} ${def.name}: ${level.colors.length} routes, cost ${solution.cost}${bridgeNote(solution)} (${(performance.now() - t0).toFixed(0)} ms)${traffic ? `: ${traffic}` : ''}`);
  if (verbose) show(level, def.map, solution);
}
process.exit(failed ? 1 : 0);
