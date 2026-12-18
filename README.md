# Eltolat — rail puzzle

A tiny isometric puzzle game loosely inspired by OpenTTD's train tracks, drawn with
[OpenGFX](https://github.com/OpenTTD/OpenGFX) sprites. On an 8×8 map of hills,
lay track so that trains coming in at each entry on the edge of the map can run
through to the exit of the same colour, within the budget. No depots, no buying
trains: once a line is connected, trains start running on it, coming in from
beyond the map and leaving again.

## Rules

- Gates on the edge of the map show where trains come in (small letter, arrow
  pointing in) and where they must leave (capital, arrow pointing out).
- Pick a direction (`-` `\` `|` `/`, or keys 1–4) and tap a tile to lay that piece;
  tap it again to take it up. `|` and `-` are corner diagonals: the half of the
  tile you tap picks which one. 🧹 (or right-click) clears a tile. `Z` undoes.
- Raise and lower (keys 5 and 6) move the corner of a tile nearest your tap by one
  step; right-click does the opposite.
- Pinch or scroll to zoom the map, drag to move it.
- 🌳 and 🏠 (keys T and B) cut trees down to stumps and houses down to low
  walls, to see the track behind them; tap again to bring them back.
- Each tile holds OpenTTD-style track pieces: two straights and four corner
  diagonals. A tile can hold several pieces: crossings, junctions, or two
  diagonals on opposite corners.
- The land follows OpenTTD's rules: heights on tile corners, neighbouring
  corners at most one step apart, raising or lowering a corner drags the land
  around it along. Track on slopes follows OpenTTD with "build on slopes" and
  autoslope on: it climbs a slope straight up, sits on a foundation across one,
  and some pieces can't go on some slopes at all. Houses and water block
  terraforming; track stays only if it doesn't have to move.
- Tunnels run through three layers of earth under the map. The tunnel-entrance
  tool (key P) lays a straight ramp on a tile, going down from the side you tap
  to the layer below; on the surface it needs flat ground. The arrow buttons on
  the right (or ↓ and ↑) lift the earth off to show the next layer of tunnels,
  and put it back. Tunnels pass under water and houses, but never cross or join:
  a tunnel tile holds one piece, or two diagonals on opposite corners. To pass
  under another tunnel, go a layer deeper. Come back up with another entrance,
  laid from the layer above.
- Trains can't turn more than 45° from one piece to the next. A red ✕ marks a
  joint no train can pass.
- Lines of different colours must never join.
- Each piece costs $100, plus $50 per wooded tile, $50 per tile on a foundation,
  and $50 per step a corner of land is moved. A tunnel piece costs $150 and a
  tunnel entrance $300. The budget is the cost of the solver's own solution,
  which never terraforms, so it can sometimes be beaten.

## Development

Vite + Solid 2 + TypeScript. Needs Node 22.12 or newer.

```sh
npm install
npm run dev           # dev server
npm run build         # type-check and build to dist/
npm run check-levels  # solve every level and verify the solution (-- -v to print them)
npm run build-sprites -- <OpenGFX checkout>  # rebuild the sprite atlas
```

- `src/game/core.ts`: rules, tunnel layers, train reachability, the solver and the random map generator (no DOM)
- `src/game/terrain.ts`: slopes, rail foundations and terraforming, ported from OpenTTD (no DOM)
- `src/game/levels.ts`: hand-made levels, with the map legend in `parseLevel`
- `src/draw.ts`: isometric canvas rendering with OpenGFX sprites
- `src/assets/opengfx/`: the sprite atlas, made by `tools/build-sprites.ts`, with its licence and credits
- `src/Board.tsx`, `src/App.tsx`: UI

## Graphics

The terrain, foundation, track, house, tree and train sprites come from
[OpenGFX](https://github.com/OpenTTD/OpenGFX), the free base graphics set for
OpenTTD, © the OpenGFX team, under the GNU GPL version 2 (see
`src/assets/opengfx/`). To rebuild the atlas:

```sh
git clone --depth 1 https://github.com/OpenTTD/OpenGFX.git ../OpenGFX
npm run build-sprites -- ../OpenGFX
```

Trains are recoloured with OpenTTD's company colour remaps, one per line.

## Deploying

```sh
npm run deploy  # build, then push dist/ to the gh-pages branch
```

The site is served from the `gh-pages` branch at https://andraaspar.github.io/eltolat/
