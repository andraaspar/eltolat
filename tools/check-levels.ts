// Solves every level and checks the solution against the game's own rules.
// Run: npm run check-levels -- [-v]
import { parseLevel, levelProblems, solve, analyze, randomLevel, hasPiece, isRamp, rampUp, LAYERS, type Level, type Tracks } from '../src/game/core.ts';
import { LEVELS } from '../src/game/levels.ts';

const GLYPH = ['│', '─', '└', '┌', '┐', '┘'];
/** Tunnel entrances, by high edge: the way down. */
const RAMP_GLYPH = ['v', '<', '^', '>'];
const verbose = process.argv.includes('-v');

function show(lvl: Level, map: string[], tracks: Tracks) {
  const wh = lvl.w * lvl.h;
  for (let layer = 0; layer < LAYERS; layer++) {
    if (layer > 0 && !tracks.subarray(layer * wh, (layer + 1) * wh).some((m) => m)) continue;
    if (layer > 0) console.log(`  layer ${layer}:`);
    for (let r = 0; r < lvl.h + 2; r++) {
      let row = '  ';
      for (let c = 0; c < lvl.w + 2; c++) {
        const x = c - 1, y = r - 1;
        const inside = x >= 0 && y >= 0 && x < lvl.w && y < lvl.h;
        const m = inside ? tracks[layer * wh + y * lvl.w + x] : 0;
        const bits = [0, 1, 2, 3, 4, 5].filter((p) => hasPiece(m, p));
        const under = layer > 0 ? (inside ? '.' : ' ') : map[r][c];
        row += isRamp(m) ? RAMP_GLYPH[rampUp(m)] : bits.length === 1 ? GLYPH[bits[0]] : bits.length > 1 ? '┼' : under;
      }
      console.log(row);
    }
  }
}

let failed = false;
for (const def of LEVELS) {
  const lvl = parseLevel(def);
  for (const problem of levelProblems(lvl)) {
    console.log(`✗ ${def.name}: ${problem}`);
    failed = true;
  }
  const t0 = performance.now();
  const sol = solve(lvl);
  const ms = (performance.now() - t0).toFixed(0);
  if (!sol) {
    console.log(`✗ ${def.name}: no solution found (${ms} ms)`);
    failed = true;
    continue;
  }
  const ok = analyze(lvl, { tracks: sol.tracks, heights: lvl.heights }, sol.cost).won;
  if (!ok) failed = true;
  console.log(`${ok ? '✓' : '✗'} ${def.name}: cost ${sol.cost} (${ms} ms)`);
  if (verbose) show(lvl, def.map, sol.tracks);
}

for (const seed of [1, 2, 3, 42, 1234]) {
  const t0 = performance.now();
  const { def, level, solution } = randomLevel(seed);
  const ok = analyze(level, { tracks: solution.tracks, heights: level.heights }, solution.cost).won;
  if (!ok) failed = true;
  console.log(`${ok ? '✓' : '✗'} ${def.name}: ${level.colors.length} routes, cost ${solution.cost} (${(performance.now() - t0).toFixed(0)} ms)`);
  if (verbose) show(level, def.map, solution.tracks);
}
process.exit(failed ? 1 : 0);
