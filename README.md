# Eltolat — rail puzzle

A tiny puzzle game loosely inspired by OpenTTD's train tracks. On an 8×8 map, lay
track so that every station is connected to its partner of the same colour,
within the budget. No depots, no buying trains: once a line is connected, a train
starts running on it.

## Rules

- Drag across tiles to lay track. Right-drag (or the Remove tool) clears tiles. `Z` undoes.
- Each tile holds OpenTTD-style track pieces: two straights and four corner
  diagonals. A tile can hold several pieces: crossings, junctions, or two
  diagonals on opposite corners.
- Trains enter and leave a station along its platform, from either end.
- Trains can't turn more than 45° from one piece to the next. A red ✕ marks a
  joint no train can pass.
- Lines of different colours must never join.
- Each piece costs $100, plus $50 per wooded tile. The budget is the cost of the
  solver's own solution, so it can sometimes be beaten.

## Development

Vite + Solid 2 + TypeScript. Needs Node 22.12 or newer.

```sh
npm install
npm run dev           # dev server
npm run build         # type-check and build to dist/
npm run check-levels  # solve every level and verify the solution (-- -v to print them)
```

- `src/game/core.ts`: rules, train reachability, the solver and the random map generator (no DOM)
- `src/game/levels.ts`: hand-made levels, with the map legend in `parseLevel`
- `src/draw.ts`: canvas rendering
- `src/Board.tsx`, `src/App.tsx`: UI

## Deploying

```sh
npm run deploy  # build, then push dist/ to the gh-pages branch
```

The site is served from the `gh-pages` branch at https://andraaspar.github.io/eltolat/
