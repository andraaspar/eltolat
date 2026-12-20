// Solves the hand-made levels and stores each solution with its level in
// src/game/levels.ts (the `solution` field), so the game needn't run the
// solver as a level loads. Run it after changing a level or the solver;
// npm run check-levels says when a stored solution is out of date.
// Run: npm run solve-levels -- [name]   (a name solves only the levels whose names contain it)
import { readFileSync, writeFileSync } from 'node:fs';
import { encodeSolution, levelProblems, parseLevel, solve, type SolutionDef } from '../src/game/core.ts';
import { LEVELS } from '../src/game/levels.ts';

const FILE = new URL('../src/game/levels.ts', import.meta.url);
const only = process.argv.slice(2).find((a) => !a.startsWith('-'))?.toLowerCase();

/** The `solution` field as written in levels.ts, indented for a level's properties. */
function format(sol: SolutionDef): string[] {
  return [
    '    solution: {',
    `      cost: ${sol.cost},`,
    '      tracks: [',
    ...sol.tracks.map((row) => `        '${row}',`),
    '      ],',
    ...(sol.bridges ? [`      bridges: [${sol.bridges.map(({ a, b }) => `{ a: ${a}, b: ${b} }`).join(', ')}],`] : []),
    '    },',
  ];
}

const lines = readFileSync(FILE, 'utf8').split('\n');
let failed = false;
for (const def of LEVELS) {
  if (only && !def.name.toLowerCase().includes(only)) continue;
  const lvl = parseLevel(def);
  const problems = levelProblems(lvl);
  const sol = problems.length ? null : solve(lvl);
  if (!sol) {
    console.log(`✗ ${def.name}: ${problems.length ? problems.join('; ') : 'no solution found'}`);
    failed = true;
    continue;
  }
  // The level's entry: from its name to the line closing it.
  const start = lines.indexOf(`    name: '${def.name.replace(/[\\']/g, '\\$&')}',`);
  const end = lines.findIndex((l, k) => k > start && /^ {2}\},?$/.test(l));
  if (start < 0 || end < 0) {
    console.log(`✗ ${def.name}: can't find the level in levels.ts`);
    failed = true;
    continue;
  }
  // Take out the old solution, if any, and put the new one at the end of the entry.
  const from = lines.findIndex((l, k) => k > start && k < end && l === '    solution: {');
  const to = from < 0 ? -1 : lines.findIndex((l, k) => k > from && l === '    },');
  const block = format(encodeSolution(lvl, sol));
  if (from >= 0 && to >= 0 && to < end) {
    lines.splice(end, 0, ...block);
    lines.splice(from, to - from + 1);
  } else lines.splice(end, 0, ...block);
  const was = def.solution?.cost;
  console.log(`✓ ${def.name}: cost ${sol.cost}${was === undefined ? ' (new)' : was !== sol.cost ? ` (was ${was})` : ''}`);
}
writeFileSync(FILE, lines.join('\n'));
process.exit(failed ? 1 : 0);
