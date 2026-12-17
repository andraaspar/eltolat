# Eltolat — rail puzzle

A tiny isometric puzzle game loosely inspired by OpenTTD's train tracks, drawn with
[OpenGFX](https://github.com/OpenTTD/OpenGFX) sprites. On an 8×8 map, lay
track so that every station is connected to its partner of the same colour,
within the budget. No depots, no buying trains: once a line is connected, a train
starts running on it.

## Rules

- Pick a direction (`-` `\` `|` `/`, or keys 1–4) and tap a tile to lay that piece;
  tap it again to take it up. `|` and `-` are corner diagonals: the half of the
  tile you tap picks which one. 🧹 (or right-click) clears a tile. `Z` undoes.
- Pinch or scroll to zoom the map, drag to move it.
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
npm run build-sprites -- <OpenGFX checkout>  # rebuild the sprite atlas
```

- `src/game/core.ts`: rules, train reachability, the solver and the random map generator (no DOM)
- `src/game/levels.ts`: hand-made levels, with the map legend in `parseLevel`
- `src/draw.ts`: isometric canvas rendering with OpenGFX sprites
- `src/assets/opengfx/`: the sprite atlas, made by `tools/build-sprites.ts`, with its licence and credits
- `src/Board.tsx`, `src/App.tsx`: UI

## Graphics

The terrain, track, station, house, tree and train sprites come from
[OpenGFX](https://github.com/OpenTTD/OpenGFX), the free base graphics set for
OpenTTD, © the OpenGFX team, under the GNU GPL version 2 (see
`src/assets/opengfx/`). To rebuild the atlas:

```sh
git clone --depth 1 https://github.com/OpenTTD/OpenGFX.git ../OpenGFX
npm run build-sprites -- ../OpenGFX
```

Stations and trains are recoloured with OpenTTD's company colour remaps, one per line.

## Deploying

```sh
npm run deploy  # build, then push dist/ to the gh-pages branch
```

The site is served from the `gh-pages` branch at https://andraaspar.github.io/eltolat/
