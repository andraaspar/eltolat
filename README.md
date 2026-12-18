# Eltolat — rail puzzle

A tiny isometric puzzle game loosely inspired by OpenTTD's train tracks, drawn with
[OpenGFX](https://github.com/OpenTTD/OpenGFX) sprites. On an 8×8 map of hills,
lay track so that trains coming in at each entry on the edge of the map can run
through to the exit of the same colour, within the budget. No depots, no buying
trains: once a line is connected, trains start running on it, coming in from
beyond the map and leaving again.

## Rules

- Gates are blocks of land just outside the map showing where trains come in
  (small letter, arrow pointing in) and where they must leave (capital, arrow
  pointing out). Each gate sits at a fixed height that terraforming never
  changes: track only runs onto it where it crosses the edge of the map at the
  gate's height, otherwise a red ✕ marks the gap. A level can set a gate's
  height with `gateHeights`; by default it is the height of the land there as
  the level starts.
- Pick a direction (`-` `\` `|` `/`, or keys 1–4) and tap a tile to lay that piece;
  tap it again to take it up. `|` and `-` are corner diagonals: the half of the
  tile you tap picks which one. The dynamite (or right-click) clears a tile.
  `Z` undoes.
- Raise and lower (keys 5 and 6) move the corner of a tile nearest your tap by one
  step; right-click does the opposite.
- Tunnels follow OpenTTD: with the tunnel tool (key U), tap a slope that runs
  straight up into a hill. The tunnel runs straight and level into the hill at
  the height of the foot of the slope, and comes out at the first tile at that
  same height, which must slope the other way. Unlike OpenTTD, a tunnel can't
  run under water. Tunnels at the same height can't cross; tunnels at
  different heights can. Land can't be lowered into a tunnel,
  and a tunnel entrance can't be terraformed or hold other track.
- Bridges follow OpenTTD too: with the bridge tool (key H), tap the tiles for
  its two heads, in one row or column, and the bridge is built. Once the first
  head is tapped it pulses, and the tiles where the other head can go are
  marked green. On a touch screen, holding a finger down shows the bridge
  that letting go would build, and each tap shows for a moment what it built or why
  it couldn't. Unlike OpenTTD
  there is just one kind of bridge, which trains cross at full speed. Its price
  follows its length and its height above the land, and spans over water cost
  more (see below). Its look follows its length: a steel
  girder bridge for up to 2 tiles between the heads, a cantilever for up to 7
  and a tubular one beyond that, each one of OpenTTD's bridges fast enough for
  the trains. A head
  on flat land is a ramp up to the deck; a head on a slope rising away from the
  bridge is level with it. Other slopes get OpenTTD's bridge foundation where
  that makes them one of these, and can't hold a head otherwise. Both heads
  must end up at the same height; the deck is one step above them, must be
  clear of the land under it and at most 12 steps above it, and may be
  between 0 and 64 tiles long. Water, track and
  tunnel entrances can be under a bridge, and trains run on under it; houses
  can't, and trees under it are cleared. Bridges can't cross each other, nor can
  a head stand under another bridge along the same way or at the same height.
  The bridge tool or the dynamite on a
  head pulls the bridge down. With autoslope, a head's land can only move in
  ways that keep the head as it is, and land under a bridge can't be raised
  into it or lowered so far that the bridge would be too high.
- Go deeper (↓) cuts the land away one step of height at a time to show the
  tunnels at that height and the trains in them; go back up (↑) brings it back.
  Tunnels can be taken up from the cut view too. Bridges above the cut are
  hidden with the land.
- Pinch or scroll to zoom the map, drag to move it.
- The tree and house buttons (keys T and B) cut trees down to stumps and houses
  down to their foundations, to see the track behind them; tap again to bring
  them back.
- Track that trains run on has a dashed line down the middle in the colour of
  their line. Where lines of different colours join, the dashes take each
  colour in turn.
  The dashes button (key L) hides and shows them.
- Each tile holds OpenTTD-style track pieces: two straights and four corner
  diagonals. A tile can hold several pieces: crossings, junctions, or two
  diagonals on opposite corners.
- The land follows OpenTTD's rules: heights on tile corners, neighbouring
  corners at most one step apart, raising or lowering a corner drags the land
  around it along. Track on slopes follows OpenTTD with "build on slopes" and
  autoslope on: it climbs a slope straight up, sits on a foundation across one,
  and some pieces can't go on some slopes at all. Houses and water block
  terraforming; track stays only if it doesn't have to move.
- Trains can't turn more than 45° from one piece to the next. A red ✕ marks a
  joint no train can pass.
- Lines of different colours must never join.
- Where the track of two running lines crosses or touches, signals go up by
  themselves: OpenTTD's electric path signals, on the right of the track
  just before the crossing, one for each line. A train coming up to a signal
  reserves the crossing; while another line's train holds it, the signal is
  red and the train brakes and waits in front of it. Crossings closer together
  than a train's length are reserved together, so trains never lock each
  other out.
- Each piece costs $100, plus $50 per wooded tile, $50 per tile on a foundation,
  $50 per step a corner of land is moved, and $150 per tile of tunnel, both
  entrances included. A bridge costs $200 for each of its tiles, its heads
  included, with no base price: their track and foundations and clearing the
  trees under it are included. On each tile between the heads it costs $50
  more for each step the deck is above the lowest corner of the land there,
  and $100 more if that tile is water. The budget is the cost of the solver's own solution,
  which never terraforms, so it can sometimes be beaten.

## Development

Vite + Solid 2 + TypeScript. Needs Node 22.12 or newer.

```sh
npm install
npm run dev           # dev server
npm run build         # type-check and build to dist/
npm run check-levels  # solve every level, verify the solution and run its trains (-- -v to print them)
npm run build-sprites -- <OpenGFX checkout> <OpenTTD checkout>  # rebuild the sprite atlas
```

- `src/game/core.ts`: rules, tunnels, bridges, train reachability, the solver and the random map generator (no DOM)
- `src/game/traffic.ts`: trains and signals: blocks at crossings, reservations, braking (no DOM)
- `src/game/terrain.ts`: slopes, rail foundations and terraforming, ported from OpenTTD (no DOM)
- `src/game/levels.ts`: hand-made levels, with the map legend in `parseLevel`
- `src/draw.ts`: isometric canvas rendering with OpenGFX sprites
- `src/assets/opengfx/`: the sprite atlas, made by `tools/build-sprites.ts`, with its licence and credits
- `src/Board.tsx`, `src/App.tsx`, `src/Icons.tsx`: UI and its button icons

## Graphics

The terrain, bare land, foundation, track, tunnel, bridge, house, tree and
train sprites come from
[OpenGFX](https://github.com/OpenTTD/OpenGFX), the free base graphics set for
OpenTTD, © the OpenGFX team, under the GNU GPL version 2 (see
`src/assets/opengfx/`). The signals come from OpenTTD's own base graphics
(`media/baseset/openttd/signals.png` in
[OpenTTD](https://github.com/OpenTTD/OpenTTD), also GPL version 2). Which
bridge sprites make up each of OpenTTD's types of bridge, which the game picks its looks from, how they are recoloured and where
they are drawn follows OpenTTD's source (`src/table/bridge_land.h`,
`src/tunnelbridge_cmd.cpp`). To rebuild the atlas:

```sh
git clone --depth 1 https://github.com/OpenTTD/OpenGFX.git ../OpenGFX
git clone --depth 1 https://github.com/OpenTTD/OpenTTD.git ../OpenTTD
npm run build-sprites -- ../OpenGFX ../OpenTTD
```

Trains are recoloured with OpenTTD's company colour remaps, one per line. The
track keeps OpenGFX's own colours; the dashed line showing which line uses it
is drawn over it.

The button icons are single-colour SVG line drawings in `src/Icons.tsx`,
drawn in the button's text colour.

## Deploying

```sh
npm run deploy  # build, then push dist/ to the gh-pages branch
```

The site is served from the `gh-pages` branch at https://andraaspar.github.io/eltolat/
