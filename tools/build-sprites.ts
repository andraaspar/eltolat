// Builds the sprite atlas in src/assets/opengfx/ from an OpenGFX source checkout.
//
//   git clone --depth 1 https://github.com/OpenTTD/OpenGFX.git /some/dir
//   git clone --depth 1 https://github.com/OpenTTD/OpenTTD.git /other/dir
//   npm run build-sprites -- /some/dir /other/dir
//
// Each sprite keeps its OpenGFX sprite number as its name, so the numbers in
// src/draw.ts can be looked up in OpenGFX's sprites/base/*.pnml. The rectangles
// and offsets below are copied from those files (templates expanded).
//
// The signals come from OpenTTD's own base graphics (media/baseset/openttd/
// signals.png and signals.nfo), which OpenGFX doesn't have. Which bridge
// sprites make up each type of rail bridge, and their recolouring, comes from
// OpenTTD's source (src/table/bridge_land.h, sprites.h and english.txt).
//
// OpenGFX and OpenTTD are GPL-2.0; the generated atlas is too. See
// src/assets/opengfx/README.md.
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { decode, encode } from 'fast-png';

const src = process.argv[2];
const openttd = process.argv[3];
if (!src || !openttd) {
  console.error('Usage: npm run build-sprites -- <OpenGFX source checkout> <OpenTTD source checkout>');
  process.exit(1);
}
const OUT = new URL('../src/assets/opengfx/', import.meta.url).pathname;
/** Licence and credits also go here, so the built site carries them. */
const PUBLIC = new URL('../public/opengfx/', import.meta.url).pathname;

const INFRA = 'sprites/png/infrastructure/infra06.png';
const LANDSCAPE = 'sprites/png/landscape/landscape031.png';
const GRASS = 'sprites/png/terrain/grass-temperate.gimp.png';
const BARE = 'sprites/png/terrain/bare-03-temperate.png';
const HOUSES = 'sprites/png/houses/buildings.png';
const ENGINES = 'sprites/png/trains/temperate_engines_28px.png';
const WAGONS = 'sprites/png/trains/temperate_railwagons_28px.png';
const tree = (name: string) => `sprites/png/trees/temperate/${name}.gimp.png`;

/** [sprite number, file, x, y, w, h, x offset, y offset] */
type Def = [number, string, number, number, number, number, number, number];

/** OpenGFX's tmpl_groundtiles: the 19 ground sprites of one terrain type, flat first. */
const GROUND_TILES: [number, number, number, number][] = [
  [0, 31, 0], [80, 31, 0], [160, 23, 0], [240, 23, 0],
  [320, 31, 0], [398, 31, 0], [478, 23, 0], [558, 23, 0],
  [638, 39, -8], [718, 39, -8], [798, 31, -8], [878, 31, -8],
  [958, 39, -8], [1038, 39, -8], [1118, 31, -8], [1196, 47, -16],
  [1276, 15, 0], [1356, 31, -8], [1436, 31, -8],
].map(([x, h, oy]) => [x + 1, 1, h, oy]);

const PLAIN: Def[] = [
  // Grass on every slope: flat, the 14 other non-steep slopes, then the 4 steep ones.
  ...GROUND_TILES.map(([x, y, h, oy], k): Def => [3981 + k, GRASS, x, y, 64, h, -31, oy]),
  // Bare land on every slope, in the same order.
  ...GROUND_TILES.map(([x, y, h, oy], k): Def => [3924 + k, BARE, x, y, 64, h, -31, oy]),
  // Rail tunnel entrances, by direction into the tunnel (NE, SE, SW, NW): the
  // back part, drawn as ground, then the front part, drawn over what is behind it.
  [2365, INFRA, 466, 3608, 64, 39, -31, -8],
  [2366, INFRA, 546, 3608, 64, 39, -31, -38],
  [2367, INFRA, 626, 3608, 64, 23, -31, 0],
  [2368, INFRA, 706, 3608, 64, 23, -31, -30],
  [2369, INFRA, 2, 3672, 64, 23, -31, 0],
  [2370, INFRA, 82, 3672, 64, 23, -31, -30],
  [2371, INFRA, 162, 3672, 64, 39, -31, -8],
  [2372, INFRA, 242, 3672, 64, 39, -31, -38],
  // Rail overlays (one track bit each, no ground): X, Y, upper, lower, right, left.
  [1005, INFRA, 66, 8, 40, 21, -19, 5],
  [1006, INFRA, 114, 8, 40, 21, -19, 5],
  [1007, INFRA, 162, 8, 40, 7, -19, 4],
  [1008, INFRA, 210, 8, 40, 7, -19, 20],
  [1009, INFRA, 258, 8, 12, 19, 11, 6],
  [1010, INFRA, 290, 8, 12, 19, -21, 6],
  // Flat rail on grass: Y, X, upper, lower, right, left, crossing.
  [1011, INFRA, 82, 40, 64, 31, -31, 0],
  [1012, INFRA, 162, 40, 64, 31, -31, 0],
  [1013, INFRA, 242, 40, 64, 31, -31, 0],
  [1014, INFRA, 322, 40, 64, 31, -31, 0],
  [1015, INFRA, 402, 40, 64, 31, -31, 0],
  [1016, INFRA, 482, 40, 64, 31, -31, 0],
  [1017, INFRA, 562, 40, 64, 31, -31, 0],
  // Ballast for junctions: no NE edge, no SW, no NW, no SE, all edges.
  [1018, INFRA, 642, 40, 64, 31, -31, 0],
  [1019, INFRA, 722, 40, 64, 31, -31, 0],
  [1020, INFRA, 2, 88, 64, 31, -31, 0],
  [1021, INFRA, 82, 88, 64, 31, -31, 0],
  [1022, INFRA, 162, 88, 64, 31, -31, 0],
  // Rail on slopes, one sprite per slope (see _track_sloped_sprites in OpenTTD's rail_cmd.cpp).
  [1023, INFRA, 242, 88, 64, 39, -31, -8],
  [1024, INFRA, 322, 88, 64, 31, -31, 0],
  [1025, INFRA, 402, 88, 64, 31, -31, 0],
  [1026, INFRA, 482, 88, 64, 23, -31, 0],
  [1027, INFRA, 562, 88, 64, 31, -31, -8],
  [1028, INFRA, 642, 88, 64, 23, -31, 0],
  [1029, INFRA, 722, 88, 64, 31, -31, -8],
  [1030, INFRA, 2, 152, 64, 39, -31, -8],
  [1031, INFRA, 82, 152, 64, 39, -31, -8],
  [1032, INFRA, 162, 152, 64, 23, -31, 0],
  [1033, INFRA, 242, 152, 64, 23, -31, 0],
  [1034, INFRA, 322, 152, 64, 39, -31, -8],
  // Two parallel diagonals: upper + lower, left + right.
  [1035, INFRA, 402, 152, 64, 31, -31, 0],
  [1036, INFRA, 482, 152, 64, 31, -31, 0],
  // Leveled foundations, one per non-flat slope (989 + slope).
  [990, LANDSCAPE, 210, 1176, 64, 40, -31, -9],
  [991, LANDSCAPE, 290, 1176, 64, 32, -31, -9],
  [992, LANDSCAPE, 370, 1176, 64, 32, -31, -9],
  [993, LANDSCAPE, 450, 1176, 64, 40, -31, -9],
  [994, LANDSCAPE, 530, 1176, 64, 40, -31, -9],
  [995, LANDSCAPE, 610, 1176, 64, 32, -31, -9],
  [996, LANDSCAPE, 690, 1176, 64, 32, -31, -9],
  [997, LANDSCAPE, 2, 1240, 64, 40, -31, -9],
  [998, LANDSCAPE, 82, 1240, 64, 40, -31, -9],
  [999, LANDSCAPE, 162, 1240, 64, 32, -31, -9],
  [1000, LANDSCAPE, 242, 1240, 64, 32, -31, -9],
  [1001, LANDSCAPE, 322, 1240, 64, 40, -31, -9],
  [1002, LANDSCAPE, 402, 1240, 64, 40, -31, -9],
  [1003, LANDSCAPE, 482, 1240, 64, 32, -31, -9],
  // Full-grown temperate trees.
  [1579, tree('tree_wide_01_leaf'), 150, 0, 45, 80, -24, -73],
  [1586, tree('tree_wide_02_leaf'), 150, 0, 45, 80, -24, -73],
  [1593, tree('tree_wide_03_conifer'), 150, 0, 45, 80, -24, -73],
  [1607, tree('tree_wide_05_leaf'), 150, 0, 45, 80, -24, -73],
  [1621, tree('tree_wide_07_leaf'), 150, 0, 45, 80, -24, -73],
  // Houses, as OpenTTD builds them: the yard and house when finished, and the
  // first stage of building them (a foundation), shown when houses are lowered.
  [1444, HOUSES, 258, 3000, 26, 29, -14, -5],
  [1446, HOUSES, 322, 3000, 26, 29, -14, -5],
  [1447, HOUSES, 82, 3000, 64, 35, -31, -4],
  [1497, 'sprites/png/houses/base-1497.png', 2, 88, 64, 31, -31, 0],
  [1499, 'sprites/png/houses/base-1499.png', 2, 88, 64, 31, -31, 0],
  [1500, 'sprites/png/houses/base-1500.png', 2, 19, 64, 100, -31, -69],
  [1501, HOUSES, 274, 3192, 64, 35, -31, -4],
  [1502, HOUSES, 514, 3192, 38, 24, -16, -1],
  [1505, HOUSES, 434, 3192, 64, 35, -31, -4],
  [1506, HOUSES, 610, 3192, 38, 24, -16, -1],
  [1507, HOUSES, 226, 3768, 64, 35, -31, -4],
  [1508, HOUSES, 466, 3768, 36, 28, -18, -8],
  [1511, HOUSES, 386, 3768, 64, 35, -31, -4],
  [1512, HOUSES, 562, 3768, 36, 28, -18, -8],
  [1513, HOUSES, 706, 3816, 64, 35, -31, -4],
  [1514, HOUSES, 306, 3864, 32, 27, -12, -9],
  [1517, HOUSES, 82, 3864, 64, 35, -31, -4],
  [1518, HOUSES, 402, 3864, 32, 27, -12, -9],
  [1570, HOUSES, 194, 2696, 64, 35, -31, -4],
  [1571, HOUSES, 578, 2696, 32, 27, -17, -11],
  [1574, HOUSES, 354, 2696, 64, 35, -31, -4],
  [1575, HOUSES, 674, 2696, 32, 27, -17, -11],
];

/**
 * Foundations from OpenGFX's extra set (sprites/extra/extra-foundations.pnml,
 * temperate, first block): named by kind, as they have no base sprite number.
 * Inclined ones are numbered corner * 2 + (Y axis ? 1 : 0), half-tile ones by
 * corner (W, S, E, N). The half-tile offsets are moved back to the tile's own
 * origin, undoing OpenTTD's half-tile bounding box shift.
 */
const EXTRA: [string, string, number, number, number, number, number, number][] = [
  ['fi0', LANDSCAPE, 210, 1560, 64, 40, -31, -9],
  ['fi1', LANDSCAPE, 290, 1560, 64, 40, -31, -9],
  ['fi2', LANDSCAPE, 370, 1560, 64, 32, -31, -9],
  ['fi3', LANDSCAPE, 450, 1560, 64, 32, -31, -9],
  ['fi4', LANDSCAPE, 530, 1560, 64, 40, -31, -9],
  ['fi5', LANDSCAPE, 610, 1560, 64, 40, -31, -9],
  ['fi6', LANDSCAPE, 690, 1560, 64, 40, -31, -9],
  ['fi7', LANDSCAPE, 2, 1624, 64, 40, -31, -9],
  ['fh0', LANDSCAPE, 562, 2008, 64, 40, -15 - 16, -17 + 8],
  ['fh1', LANDSCAPE, 642, 2008, 64, 33, -31, -25 + 16],
  ['fh2', LANDSCAPE, 722, 2008, 64, 40, -47 + 16, -17 + 8],
  ['fh3', LANDSCAPE, 2, 2072, 64, 33, -31, -9],
];

/** Sprites drawn in each line's colour (OpenTTD's company colour). */
const COMPANY: Def[] = [
  // SH/Hendry 25 diesel engine, 4 views (N, NE, E, SE; the other 4 mirror these).
  [2929, ENGINES, 111, 93, 8, 28, -3, -18],
  [2930, ENGINES, 127, 93, 20, 22, -14, -15],
  [2931, ENGINES, 159, 93, 29, 18, -16, -14],
  [2932, ENGINES, 207, 93, 20, 22, -6, -15],
  // Passenger wagon, 4 views.
  [2733, WAGONS, 6, 2, 8, 22, -3, -12],
  [2734, WAGONS, 22, 2, 20, 16, -14, -9],
  [2735, WAGONS, 54, 2, 29, 12, -16, -8],
  [2736, WAGONS, 102, 2, 20, 16, -6, -9],
];

// Company colour ramp (palette 0xC6..0xCD) and what each line's colour maps it
// to, from OpenGFX's base-0775-recolor.pnml.
const CC_START = 0xc6;
const range = (start: number) => Array.from({ length: 8 }, (_, k) => start + k);
const REMAPS: Record<string, number[]> = {
  A: [0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xa4, 0xa5, 0xa6], // red
  B: range(0x92), // blue
  C: range(0x3e), // yellow
  D: range(0x88), // purple
  E: [0x52, 0x53, 0x54, 0x55, 0xce, 0xcf, 0xd0, 0xd1], // green
};

// OpenTTD's PALETTE_TO_BARE_LAND (sprite 791 in base-0775-recolor.pnml): rail
// on bare land, as OpenTTD draws track on barren ground. Used for track in
// tunnels, seen with the land above cut away.
const BARE_LAND = new Map([
  [0x1c, 0x7c], [0x1d, 0x7e], [0x1e, 0x3a],
  [0x51, 0x69], [0x52, 0x6a], [0x53, 0x6b], [0x54, 0x6c], [0x55, 0x6d], [0x56, 0x6d],
  [0x5a, 0x7b], [0x5d, 0x7d], [0x5e, 0x7f],
]);
/** Flat rail along game Y and X, to recolour. */
const ON_BARE_LAND = [1011, 1012];

// Electric path signals from OpenTTD's signals.nfo: sprites 112..127 of its
// first block (SPR_SIGNALS_BASE - 16 + SIGTYPE_PBS * 16 + 64 in rail_cmd.cpp's
// DrawSingleSignal). Sprite `sig<n>` is n = facing * 2 + (green ? 1 : 0), with
// facing as OpenTTD's SignalOffsets: SW, NE, SE, NW, E, W, S, N.
const SIGNALS = 'media/baseset/openttd/signals.png';
const SIGNAL_X = [418, 434, 450, 466, 482, 498, 514, 530, 546, 562, 578, 594, 610, 626, 642, 658];
const SIGNAL_DEFS: Def[] = SIGNAL_X.map((x): Def => [0, SIGNALS, x, 88, 6, 19, -2, -17]);

// Bridges. OpenTTD's src/table/bridge_land.h says which base sprites, in
// which colours, make up each of its 13 bridge types; the sprites themselves
// are OpenGFX's (sprites/base/base-2437-bridges.pnml). Only the rail entries
// are kept: for each middle piece (north, south, inner north, inner south,
// middle odd, middle even) the floor, the front and the pillar along OpenTTD's
// X and Y axes, and the 8 heads. They go to bridges.json, keyed like the atlas.
const BRIDGE_PNML = 'sprites/base/base-2437-bridges.pnml';
// OpenTTD's structure recolours (sprites 795..801 in OpenGFX's
// base-0775-recolor.pnml), by the name used in the atlas.
const STRUCT_PALETTES: Record<string, string> = {
  PALETTE_TO_STRUCT_BROWN: 'brown',
  PALETTE_TO_STRUCT_RED: 'red',
  PALETTE_TO_STRUCT_CONCRETE: 'concrete',
  PALETTE_TO_STRUCT_YELLOW: 'yellow',
};

// Water: palette 0xD9..0xDD, cycled for a gentle shimmer.
const WATER: Def = [4061, 'sprites/png/terrain/waterfeatures/seashore_temperate.gimp.png', 1, 1, 64, 31, -31, 0];
const WATER_RAMP = [0xd9, 0xda, 0xdb, 0xdc, 0xdd];

// ---------------------------------------------------------------------------
// OpenGFX's sprite files, read in full: every base_graphics block in a list
// of pnml files, its templates expanded, by sprite number. A climate's
// replacement sprites (sprites/arctic, sprites/tropical) are numbered within
// that climate's own file, and map onto base sprite numbers by OpenTTD's
// src/table/landscape_sprite.h, as OpenTTD loads them.

type Entry = Def | Map<number, number>;
type Climate = 'arctic' | 'tropic';

/** OpenGFX's templates (sprites/templates/sprite_templates.pnml): name -> parameters and body. */
const templates = new Map<string, { params: string[]; body: string }>();
for (const m of readFileSync(join(src, 'sprites/templates/sprite_templates.pnml'), 'utf8').matchAll(/template\s+(\w+)\s*\(([^)]*)\)\s*\{((?:[^{}]|\{[^{}]*\})*)\}/g)) {
  templates.set(m[1], { params: m[2].split(',').map((p) => p.trim()).filter(Boolean), body: m[3] });
}

/** An arithmetic expression of numbers, as in a pnml sprite rectangle. */
function evaluate(expr: string): number {
  if (!/^[\d\s+\-*/()]+$/.test(expr)) fail(`can't evaluate ${expr}`);
  return Function(`"use strict"; return (${expr});`)() as number;
}

/** The sprites in the body of a base_graphics block, its templates expanded, in order. */
function entries(body: string, file: string, vars: Record<string, string> = {}): Entry[] {
  const sub = (v: string) => v.trim().replace(/\b[A-Za-z_]\w*\b/g, (w) => vars[w] ?? w);
  const out: Entry[] = [];
  body = body.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const re = /\[([^\]]*)\]|(\w+)\s*\(([^)]*)\)|recolour_sprite\s*\{([^}]*)\}/g;
  for (const m of body.matchAll(re)) {
    if (m[1] !== undefined) {
      const f = m[1].split(',').map(sub);
      const nums = f.slice(0, 6).map(evaluate);
      const named = f.slice(6).find((v) => /^".*"$/.test(v));
      out.push([0, named ? named.slice(1, -1) : file, ...(nums as [number, number, number, number, number, number])]);
    } else if (m[2]) {
      const t = templates.get(m[2]) ?? fail(`no template ${m[2]}`);
      const args = m[3].split(',').map(sub);
      const v: Record<string, string> = {};
      t.params.forEach((p, k) => (v[p] = args[k]?.startsWith('"') ? args[k] : `(${args[k]})`));
      out.push(...entries(t.body, file, v));
    } else {
      out.push(recolour(m[4]));
    }
  }
  return out;
}

/** A recolour sprite's body: palette index -> index. */
function recolour(body: string): Map<number, number> {
  const map = new Map<number, number>();
  for (const line of body.split(';')) {
    const r = line.trim().match(/^(0x[0-9A-F]+)(?:\.\.(0x[0-9A-F]+))?:\s*(0x[0-9A-F]+)(?:\.\.(0x[0-9A-F]+))?$/i);
    if (!r) continue;
    const a = Number(r[1]), b = r[2] ? Number(r[2]) : a, to = Number(r[3]);
    for (let k = a; k <= b; k++) map.set(k, r[4] ? to + (k - a) : to);
  }
  return map;
}

/** Every sprite in the pnml files of a directory, by its number there. */
function readSpriteDir(dir: string): Map<number, Entry> {
  const out = new Map<number, Entry>();
  for (const f of readdirSync(join(src, dir)).filter((f) => f.endsWith('.pnml')).sort()) {
    const text = readFileSync(join(src, dir, f), 'utf8');
    for (const m of text.matchAll(/base_graphics\s+\w+\(\s*(\d+)\s*,\s*"([^"]*)"\s*\)\s*\{((?:[^{}]|\{[^{}]*\})*)\}/g)) {
      let list: Entry[];
      try {
        list = entries(m[3], m[2]);
      } catch {
        continue; // Templates from elsewhere (faces, vehicles): sprites not used here.
      }
      list.forEach((e, k) => {
        if (Array.isArray(e)) e[0] = Number(m[1]) + k;
        out.set(Number(m[1]) + k, e);
      });
    }
  }
  return out;
}

const BASE_SPRITES = readSpriteDir('sprites/base');
const sprite = (n: number): Def => {
  const e = BASE_SPRITES.get(n);
  return Array.isArray(e) ? e : fail(`no OpenGFX sprite ${n}`);
};
const palette = (n: number): Map<number, number> => {
  const e = BASE_SPRITES.get(n);
  return e instanceof Map ? e : fail(`no OpenGFX recolour sprite ${n}`);
};

/** A climate's replacement sprites, by the base sprite they replace. */
function readClimate(climate: Climate): Map<number, Def> {
  const text = readFileSync(join(openttd, 'src/table/landscape_sprite.h'), 'utf8');
  const name = climate === 'arctic' ? 'arctic' : 'tropic';
  const block = text.match(new RegExp(`_landscape_spriteindexes_${name}\\[\\] = \\{([^;]*)\\};`))![1];
  const local = readSpriteDir(`sprites/${climate === 'arctic' ? 'arctic' : 'tropical'}`);
  const out = new Map<number, Def>();
  let k = 0;
  for (const m of block.matchAll(/\{\s*(0x[0-9A-Fa-f]+),\s*(0x[0-9A-Fa-f]+)\s*\}/g)) {
    for (let n = Number(m[1]); n <= Number(m[2]); n++, k++) {
      const e = local.get(k);
      if (Array.isArray(e)) out.set(n, [n, e[1], e[2], e[3], e[4], e[5], e[6], e[7]]);
    }
  }
  return out;
}
const CLIMATES: Record<Climate, Map<number, Def>> = { arctic: readClimate('arctic'), tropic: readClimate('tropic') };

/** The 19 sprites of one ground type on every slope, from its first sprite number. */
const groundSet = (first: number) => Array.from({ length: 19 }, (_, k) => first + k);
const span = (first: number, n: number) => Array.from({ length: n }, (_, k) => first + k);

/** Base sprites cut as they are, by number. */
const MORE: number[] = [
  // Snow on every slope, 1/4 to 4/4 (OpenTTD's _clear_land_sprites_snow_desert).
  ...groundSet(4493), ...groundSet(4512), ...groundSet(4531), ...groundSet(4550),
  // Rail on snow: the same 26 sprites as rail on grass, from 1037 (OpenTTD's snow_offset).
  ...span(1037, 26),
  // Rail tunnel entrances on snow (OpenTTD's tunnel sprite + 32).
  ...span(2397, 8),
  // Farm fields on every slope: some of OpenTTD's _clear_land_sprites_farmland, and the hedges and fences round them.
  ...[4145, 4183, 4221, 4259, 4278].flatMap(groundSet),
  ...span(4090, 36),
  // Concrete, under town buildings.
  1420,
  // Paved town roads with sidewalks, in OpenTTD's road sprite order (GetRoadSpriteOffset),
  // and the same roads under snow.
  ...span(1313, 19), ...span(1351, 19),
  // Rail across a paved road (SPR_CROSSING_OFF_X_RAIL + 4, by rail axis), and on snow (+ 8).
  1374, 1375, 1378, 1379,
  // Arctic trees, full-grown (the 4th of each 7), and their snowy versions.
  ...[1709, 1716, 1723, 1730, 1737, 1744, 1751, 1758].flatMap((n) => [n + 3, n + 56 + 3]),
  // Tropical trees, full-grown: rainforest trees and palms, and cacti.
  ...[1821, 1828, 1835, 1842, 1863, 1870, 1877, 1884, 1891, 1898, 1905, 1926, 1912, 1919].map((n) => n + 3),
];

/**
 * Ships and aircraft drawn for show: the first of the 8 views of each (OpenTTD's
 * _ship_sprites and _aircraft_sprite), and the company colours to cut it in.
 * Ships: Yate cargo ship, MPS oil tanker, MPS passenger ferry, Bakewell 300
 * hovercraft. Aircraft: Sampson U52, Coleman Count, FFP Dart, Darwin 200,
 * Bakewell Cotswald LB-3, then the Tricario and Guru X2 helicopters.
 */
const WHITE = 790, RED = 779, LIGHT_BLUE = 780, DARK_GREEN = 782, GREY = 789, ORANGE = 787, CREAM = 784, DARK_BLUE = 775, GREEN = 781, YELLOW = 778;
const VEHICLES: [number, number[]][] = [
  [3677, [WHITE, DARK_GREEN]], [3669, [RED, GREY]], [3685, [WHITE, LIGHT_BLUE]], [3693, [ORANGE]],
  [3773, [CREAM]], [3765, [DARK_BLUE]], [3781, [WHITE]], [3797, [RED]], [3805, [GREEN]],
  [3813, [YELLOW]], [3893, [ORANGE]],
];

/**
 * OpenTTD's company colour recolour sprites, 775 to 790 (OpenGFX's
 * base-0775-recolor.pnml), which write the company colour ramp with the
 * CC1 and CC1_RANGE macros defined there.
 */
const COMPANY_COLOURS: Map<number, number>[] = (() => {
  const text = readFileSync(join(src, 'sprites/base/base-0775-recolor.pnml'), 'utf8');
  const block = text.slice(text.indexOf('base_graphics spr775('));
  const out = [...block.slice(0, block.indexOf('\n}')).matchAll(/recolour_sprite\s*\{([^}]*)\}/g)].map((m) => {
    const range = m[1].match(/CC1_RANGE\((0x[0-9A-F]+)\)/i);
    const list = range ? range.slice(1).flatMap((v) => Array.from({ length: 8 }, (_, k) => Number(v) + k)) : m[1].match(/CC1\(([^)]*)\)/)?.[1].split(',').map(Number);
    if (list?.length !== 8) fail(`can't read company colour ${m[1].trim()}`);
    return new Map(list.map((to, k) => [CC_START + k, to]));
  });
  if (out.length !== 16) fail(`found ${out.length} company colours`);
  return out;
})();

/** Base sprites a climate replaces, cut as that climate has them, named number/climate. */
const CLIMATE_SPRITES: Record<Climate, number[]> = {
  // Grass, rail on grass and its overlays, tunnel entrances, foundations.
  arctic: [...groundSet(3981), ...span(1005, 32), ...span(2365, 8), ...span(990, 14), 1374, 1375],
  // The same, and desert (1/2 and full, in place of snow), rail on it and tunnels in it.
  tropic: [...groundSet(3981), ...span(1005, 32), ...span(2365, 8), ...span(990, 14), 1374, 1375, ...groundSet(4493), ...groundSet(4550), ...span(1037, 26), ...span(2397, 8)],
};

/**
 * Rails set into a street: a single pair of rails, as plain track has, with
 * the sleepers left out so the road shows between them. On flat land they are
 * OpenTTD's rail overlays (1005 to 1010, one per track bit: X, Y, upper,
 * lower, right, left), named rail0 to rail5; on a slope, OpenGFX's sloped
 * rails from its extra set (OpenTTD's SPR_TRACKS_FOR_SLOPES_RAIL_BASE, the
 * first 4 of sprites/extra/extra-sloped-tracks.pnml, for slopes NE, SE, SW
 * and NW), named rail6 to rail9.
 */
function readSlopedRails(): Def[] {
  const text = readFileSync(join(src, 'sprites/extra/extra-sloped-tracks.pnml'), 'utf8');
  const m = text.match(/replacenew\s*\(\s*SLOPED_RAILS\s*,\s*"([^"]+)"\s*\)\s*\{([^}]*)\}/) ?? fail('no sloped rails in extra-sloped-tracks.pnml');
  return entries(m[2], m[1]).slice(0, 4).map((e) => (Array.isArray(e) ? e : fail('a sloped rail is a recolour sprite')));
}
/**
 * Takes the sleepers out of a rail overlay, leaving a single pair of rails set
 * into the road. Each rail keeps its lit head and the mid grey beside it,
 * which together run as an unbroken line (the head alone is a pixel a row in
 * some directions, broken); its darker shading varies from row to row, which
 * ballast hides but a road would show, so it goes, and a groove one pixel
 * deep runs along under the rail instead. The rail is polished brighter; on
 * a slope, where its head and side take turns along it and would look
 * dashed, it is all head.
 */
const railsOnly = (sloped: boolean) => (idx: Uint8Array, w: number, h: number, palette: number[][]) => {
  const rail = idx.map((v) => {
    const [r, , b] = palette[v] ?? [0, 0, 0];
    return v === 0 || b < r ? 0 : r >= 100 || (sloped && r >= 80) ? RAIL_HEAD : r >= 80 ? RAIL_SIDE : 0;
  });
  // A diagonal rail is a run of a few pixels a row, mostly the same few; a run
  // with a stray pixel at either end is cut back to the usual run, so the
  // line runs smooth.
  const runs: [number, number][] = [];
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      if (!rail[j * w + i] || (i > 0 && rail[j * w + i - 1])) continue;
      let e = i;
      while (e + 1 < w && rail[j * w + e + 1]) e++;
      runs.push([j * w + i, j * w + e + 1]);
    }
  }
  const look = ([a, b]: [number, number]) => String.fromCharCode(...rail.subarray(a, b));
  const count = new Map<string, number>();
  for (const r of runs) if (r[1] - r[0] >= 2 && r[1] - r[0] <= 4) count.set(look(r), (count.get(look(r)) ?? 0) + 1);
  const usual = [...count].sort((x, y) => y[1] - x[1])[0]?.[0];
  if (usual) {
    for (const r of runs) {
      const at = look(r).indexOf(usual);
      if (at < 0 || r[1] - r[0] === usual.length) continue;
      rail.fill(0, r[0], r[0] + at);
      rail.fill(0, r[0] + at + usual.length, r[1]);
    }
  }
  if (sloped) {
    // On a gentle slope the rail steps down a row a pixel or two late here
    // and there, leaving a gap between one row's run and the next row's: fill
    // it, a pixel on to each run (the lower one if there is just one).
    const rows: [number, number][][] = Array.from({ length: h }, () => []);
    for (let j = 0; j < h; j++) {
      for (let i = 0; i < w; i++) {
        if (!rail[j * w + i] || (i > 0 && rail[j * w + i - 1])) continue;
        let e = i;
        while (e + 1 < w && rail[j * w + e + 1]) e++;
        rows[j].push([i, e + 1]);
      }
    }
    const fill = (j: number, i: number) => (rail[j * w + i] = RAIL_HEAD);
    for (let j = 1; j < h; j++) {
      for (const [ua, ub] of rows[j - 1]) {
        for (const [la, lb] of rows[j]) {
          // The upper run ends left of where the lower one starts, or starts right of where it ends.
          for (const [from, to, upperFirst] of [[ub, la, true], [lb, ua, false]] as const) {
            const gap = to - from;
            if (gap < 1 || gap > 2) continue;
            if (gap === 1) fill(j, from);
            else if (upperFirst) (fill(j - 1, from), fill(j, from + 1));
            else (fill(j, from), fill(j - 1, from + 1));
          }
        }
      }
    }
  }
  for (let k = 0; k < w * h; k++) idx[k] = rail[k] || (k >= w && rail[k - w] ? RAIL_GROOVE : 0);
};
/** Polished steel, its side, and the dark groove under it (palette indices). */
const RAIL_HEAD = 10, RAIL_SIDE = 245, RAIL_GROOVE = 216;

/** Turns the grass of a ground sprite, whose colours have less blue than green, to stone: greys of OpenTTD's palette (1 to 15), a little darker. The snow stays. */
function toStone(idx: Uint8Array, w: number, h: number, palette: number[][]) {
  for (let k = 0; k < w * h; k++) {
    if (!idx[k]) continue;
    const [r, g, b] = palette[idx[k]];
    if (b >= g) continue;
    idx[k] = Math.max(2, Math.min(9, Math.round((r * 0.3 + g * 0.59 + b * 0.11) / 16)));
  }
}

/** The white of a paved road's centre line, and the grey it is shaded with. */
const LINE = 15, LINE_SHADE = 245;
/**
 * Takes the centre line off a paved road, as for a one-way street: each pixel
 * of the line, and of its shading, takes the road surface just above or below
 * it, across the line.
 */
function withoutCentreLine(idx: Uint8Array, w: number, h: number) {
  const at = (i: number, j: number) => (i >= 0 && i < w && j >= 0 && j < h ? idx[j * w + i] : 0);
  const line = new Set<number>();
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      if (at(i, j) !== LINE) continue;
      line.add(j * w + i);
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) if (at(i + di, j + dj) === LINE_SHADE) line.add((j + dj) * w + i + di);
    }
  }
  const road = (k: number) => idx[k] !== 0 && !line.has(k);
  const fill = new Map<number, number>();
  for (const k of line) {
    const from = [-2, 2, -3, 3, -1, 1].map((d) => k + d * w).find((n) => n >= 0 && n < w * h && road(n));
    fill.set(k, from === undefined ? idx[k] : idx[from]);
  }
  for (const [k, v] of fill) idx[k] = v;
}

// ---------------------------------------------------------------------------

interface Indexed {
  w: number;
  h: number;
  data: Uint8Array;
  palette: number[][];
}

const files = new Map<string, Indexed>();
function load(file: string): Indexed {
  let img = files.get(file);
  if (!img) {
    const png = decode(readFileSync(file.startsWith('media/') ? join(openttd, file) : join(src, file)));
    if (!png.palette || png.channels !== 1 || png.depth !== 8) throw new Error(`${file}: expected an 8-bit palette image`);
    img = { w: png.width, h: png.height, data: png.data as Uint8Array, palette: png.palette };
    files.set(file, img);
  }
  return img;
}

interface Sprite {
  name: string;
  w: number;
  h: number;
  ox: number;
  oy: number;
  rgba: Uint8Array;
}

/**
 * OpenTTD's own palette (src/table/palettes.h). OpenGFX's image files leave
 * indices 1 to 9 as magenta placeholders, which some recolour sprites (such
 * as PALETTE_TO_STRUCT_WHITE on houses) map onto, as do a few pixels of
 * their own: OpenTTD, which reads the indices, draws them in its greys.
 */
const OTTD_PALETTE = [...readFileSync(join(openttd, 'src/table/palettes.h'), 'utf8').split('static const Palette _palette')[1].matchAll(/M\(\s*(\d+),\s*(\d+),\s*(\d+)\)/g)]
  .slice(0, 255)
  .map((m) => [Number(m[1]), Number(m[2]), Number(m[3])]);
const colourOf = (img: Indexed, idx: number) => (idx >= 1 && idx <= 9 ? OTTD_PALETTE[idx - 1] : img.palette[idx]);

/** Cuts def's rectangle; edit, if given, may change its palette indices first (0 is transparent). */
function cut(def: Def, name: string, remap: Map<number, number> = new Map(), edit?: (idx: Uint8Array, w: number, h: number, palette: number[][]) => void): Sprite {
  const [, file, x, y, w, h, ox, oy] = def;
  const img = load(file);
  const idx = new Uint8Array(w * h);
  for (let j = 0; j < h; j++) idx.set(img.data.subarray((y + j) * img.w + x, (y + j) * img.w + x + w), j * w);
  edit?.(idx, w, h, img.palette);
  const rgba = new Uint8Array(w * h * 4);
  for (let k = 0; k < w * h; k++) {
    if (idx[k] === 0) continue; // index 0 is transparent
    const to = remap.get(idx[k]);
    const [r, g, b] = colourOf(img, to ?? idx[k]);
    rgba.set([r, g, b, 255], k * 4);
  }
  return { name, w, h, ox, oy, rgba };
}

/**
 * OpenTTD's radio tower blinking (DoPaletteAnimations in src/palette.cpp),
 * which also flashes the lights of a barred level crossing: palette 239 and
 * 240 are red, bright, half or dark, one pair of lamps lit while the other
 * is out. BLINK_STEPS are the steps it goes through, as the brightness (an
 * index into BLINK_RED) of 239 and of 240.
 */
const BLINK_LAMPS = [239, 240];
const BLINK_RED = [255, 128, 20];
const BLINK_STEPS: [number, number][] = [[0, 1], [0, 2], [1, 0], [2, 0]];

/** Cuts a sprite with flashing lamps, in one step of the blinking. */
function cutFlashing(def: Def, name: string, lit: [number, number], edit?: (idx: Uint8Array, w: number, h: number, palette: number[][]) => void): Sprite {
  let lamps = new Uint8Array();
  const s = cut(def, name, undefined, (idx, w, h, palette) => {
    edit?.(idx, w, h, palette);
    lamps = idx.slice();
  });
  let found = 0;
  lamps.forEach((v, k) => {
    const n = BLINK_LAMPS.indexOf(v);
    if (n < 0) return;
    s.rgba.set([BLINK_RED[lit[n]], 0, 0, 255], k * 4);
    found |= 1 << n;
  });
  if (found !== 3) fail(`${name} has no flashing lamps`);
  return s;
}

const sprites: Sprite[] = [];
for (const def of PLAIN) sprites.push(cut(def, String(def[0])));
for (const [name, ...rest] of EXTRA) sprites.push(cut([0, ...rest], name));
for (const [color, ramp] of Object.entries(REMAPS)) {
  const remap = new Map(ramp.map((to, k) => [CC_START + k, to]));
  for (const def of COMPANY) sprites.push(cut(def, `${def[0]}/${color}`, remap));
}
SIGNAL_DEFS.forEach((def, n) => sprites.push(cut(def, `sig${n}`)));
for (const n of ON_BARE_LAND) sprites.push(cut(PLAIN.find((d) => d[0] === n)!, `${n}/bare`, BARE_LAND));
for (let f = 0; f < WATER_RAMP.length; f++) {
  const remap = new Map(WATER_RAMP.map((from, k) => [from, WATER_RAMP[(k + f) % WATER_RAMP.length]]));
  sprites.push(cut(WATER, `${WATER[0]}/${f}`, remap));
}
const bridges = readBridges();
for (const [name, def, remap] of bridges.sprites) sprites.push(cut(def, name, remap));

for (const n of MORE) sprites.push(cut(sprite(n), String(n)));
// Rails set into streets, and the streets and level crossings they run along without their centre line, named number/plain.
[...span(1005, 6).map(sprite), ...readSlopedRails()].forEach((def, k) => sprites.push(cut(def, `rail${k}`, undefined, railsOnly(k >= 6))));
for (const n of [...span(1313, 19), ...span(1351, 19), 1374, 1375, 1378, 1379]) sprites.push(cut(sprite(n), `${n}/plain`, undefined, withoutCentreLine));
for (const climate of ['arctic', 'tropic'] as const) {
  for (const n of [1374, 1375]) sprites.push(cut(CLIMATES[climate].get(n) ?? fail(`${climate} has no sprite ${n}`), `${n}/${climate}/plain`, undefined, withoutCentreLine));
}
// Level crossings with their lights flashing, while a train comes: OpenTTD's barred crossings (crossing + 2),
// paved and under snow, in each climate, with and without the centre line, in each step of the blinking.
for (const n of [1376, 1377, 1380, 1381]) {
  const defs: [Def, string][] = [[sprite(n), String(n)]];
  if (n < 1380) for (const climate of ['arctic', 'tropic'] as const) defs.push([CLIMATES[climate].get(n) ?? fail(`${climate} has no sprite ${n}`), `${n}/${climate}`]);
  for (const [def, name] of defs) {
    BLINK_STEPS.forEach((lit, f) => {
      sprites.push(cutFlashing(def, `${name}/lit${f}`, lit));
      sprites.push(cutFlashing(def, `${name}/plain/lit${f}`, lit, withoutCentreLine));
    });
  }
}
// Crags, on every slope: bare rock, then rock with a dusting of snow, a bit more on the peaks, so it
// never looks like the open snow. Each is
// the arctic ground with its grass turned to grey stone, with OpenGFX's rocks (OpenTTD's SPR_OVERLAY_ROCKS_BASE) laid over it.
{
  const text = readFileSync(join(src, 'sprites/extra/extra-overlay-rocks.pnml'), 'utf8');
  const m = text.match(/replacenew\s*\(\s*OVERLAY_ROCKS\s*,\s*"([^"]+)"\s*\)\s*\{([^}]*)\}/) ?? fail('no rocks in extra-overlay-rocks.pnml');
  const rocks = entries(m[2], m[1]) as Def[];
  if (rocks.length !== 5 * 19) fail(`found ${rocks.length} rock sprites`);
  const grounds = [...groundSet(3981).map((n) => CLIMATES.arctic.get(n) ?? fail(`arctic has no sprite ${n}`)), ...[4493, 4493, 4493, 4512].flatMap(groundSet).map(sprite)];
  grounds.forEach((def, k) => {
    const s = cut(def, `crag${k}`, undefined, toStone), over = cut(rocks[k < 19 ? k : 19 + (k % 19)], '');
    if (over.w !== s.w || over.h !== s.h) fail(`rocks ${k} don't fit the ground`);
    for (let p = 0; p < s.w * s.h; p++) if (over.rgba[p * 4 + 3] && s.rgba[p * 4 + 3]) s.rgba.set(over.rgba.subarray(p * 4, p * 4 + 4), p * 4);
    sprites.push(s);
  });
}
for (const [climate, list] of Object.entries(CLIMATE_SPRITES) as [Climate, number[]][]) {
  for (const n of list) sprites.push(cut(CLIMATES[climate].get(n) ?? fail(`${climate} has no sprite ${n}`), `${n}/${climate}`));
  // Water, shimmering as in the temperate set.
  const water = CLIMATES[climate].get(WATER[0]) ?? fail(`${climate} has no water`);
  for (let f = 0; f < WATER_RAMP.length; f++) {
    const remap = new Map(WATER_RAMP.map((from, k) => [from, WATER_RAMP[(k + f) % WATER_RAMP.length]]));
    sprites.push(cut(water, `${WATER[0]}/${climate}/${f}`, remap));
  }
}
// The extra foundations of each climate: the same sprites, in the same order, in that climate's block.
{
  const text = readFileSync(join(src, 'sprites/extra/extra-foundations.pnml'), 'utf8');
  const block = (c: string) => {
    const at = text.indexOf(`climate == CLIMATE_${c}`);
    return entries(text.slice(text.indexOf('{', text.indexOf('replacenew', at)) + 1, text.indexOf('\n\t}', at)), '') as Def[];
  };
  const temperate = block('TEMPERATE');
  for (const [climate, c] of [['arctic', 'ARCTIC'], ['tropic', 'TROPICAL']] as const) {
    const own = block(c);
    for (const [name, file, x, y, ...rest] of EXTRA) {
      const k = temperate.findIndex((d) => d[1] === file && d[2] === x && d[3] === y);
      if (k < 0) fail(`no extra foundation at ${x},${y}`);
      const [, f2, x2, y2, w2, h2] = own[k];
      sprites.push(cut([0, f2, x2, y2, w2, h2, rest[2], rest[3]], `${name}/${climate}`));
    }
  }
}
// Ships and aircraft, 8 views each (OpenTTD's directions N to NW), in
// company colours (recolour sprites 775 + OpenTTD's Colours), as OpenTTD
// draws them; helicopter rotors stopped and turning. Named number/p<recolour>.
for (const [first, pals] of VEHICLES) {
  for (const pal of pals) for (let k = 0; k < 8; k++) sprites.push(cut(sprite(first + k), `${first + k}/p${pal}`, COMPANY_COLOURS[pal - 775]));
}
for (const n of span(3901, 4)) sprites.push(cut(sprite(n), String(n)));
const houses = readHouses();
for (const [name, def, remap] of houses) sprites.push(cut(def, name, remap));

/**
 * Reads OpenTTD's houses (src/table/town_land.h) and writes houses.json: for
 * each house that fits on one tile, outside Toyland, its name, the zones
 * OpenTTD builds it in, and its ground and building, when finished (one for
 * each of its colours) and in the first stage of building it, with the box
 * OpenTTD sorts the building by. Returns the sprites to cut, by atlas name:
 * the sprite number, then /p and the recolour sprite if recoloured.
 */
function readHouses() {
  const ottd = (f: string) => readFileSync(join(openttd, f), 'utf8');
  const ids = new Map<string, number>();
  for (const m of ottd('src/table/sprites.h').matchAll(/static const (?:SpriteID|PaletteID)\s+(\w+)\s*=\s*(0x[0-9A-Fa-f]+|\d+)\s*;/g)) ids.set(m[1], Number(m[2]));
  const value = (v: string) => (/^(0x[0-9A-Fa-f]+|\d+)$/.test(v) ? Number(v) : v === 'PAL_NONE' ? 0 : ids.get(v) ?? fail(`unknown sprite ${v}`));
  const land = ottd('src/table/town_land.h');
  const tiles = [...land.matchAll(/^\s*M\(([^)]*)\)/gm)].map((m) => m[1].split(',').map((v) => v.trim()));
  const specs = [...land.matchAll(/MS\(([^;]*?)\),\s*\/\/\s*([0-9A-F]{2})/g)];
  if (tiles.length !== specs.length * 16) fail(`found ${tiles.length} house tiles for ${specs.length} houses`);
  const strings = new Map([...ottd('src/lang/english.txt').matchAll(/^(STR_\w+)\s*:(.*)$/gm)].map((m) => [m[1], m[2].trim()]));
  const wanted = new Map<string, [Def, Map<number, number>]>();
  const use = (s: string, p: string): string | null => {
    const n = value(s), pal = value(p);
    if (!n) return null;
    const name = pal ? `${n}/p${pal}` : String(n);
    defs.set(name, [sprite(n), pal ? palette(pal) : new Map()]);
    return name;
  };
  const defs = new Map<string, [Def, Map<number, number>]>();
  const tile = (t: string[]) => ({ ground: use(t[0], t[1]), building: use(t[2], t[3]), box: t.slice(4, 9).map(Number) });
  const out = [];
  for (const [n, m] of specs.entries()) {
    const zones = (m[1].match(/HouseZones\(\{([^}]*)\}/)?.[1] ?? '').match(/HouseZone::\w+/g)?.map((z) => z.slice(11)) ?? [];
    const name = strings.get(m[1].match(/(STR_TOWN_BUILDING_NAME_\w+)/)![1]) ?? '';
    if (!m[1].includes('BuildingFlag::Size1x1') || zones.includes('ClimateToyland') || /statue|fountain|park/i.test(name)) continue;
    const built = [0, 1, 2, 3].map((c) => tile(tiles[n * 16 + c * 4 + 3]));
    out.push({
      id: n,
      name,
      zones,
      // Two of its colours at most, to keep the atlas small.
      built: built.filter((b, k) => built.findIndex((o) => o.ground === b.ground && o.building === b.building) === k).slice(0, 2),
      site: tile(tiles[n * 16]),
    });
  }
  for (const h of out) for (const t of [...h.built, h.site]) for (const n of [t.ground, t.building]) if (n) wanted.set(n, defs.get(n)!);
  writeFileSync(join(OUT, 'houses.json'), `[\n${out.map((h) => JSON.stringify(h)).join(',\n')}\n]\n`);
  return [...wanted].map(([name, [def, remap]]) => [name, def, remap] as const);
}

/** OpenGFX's simple sprite definitions in a pnml file: number -> definition. */
function readPnml(file: string): Map<number, Def> {
  const out = new Map<number, Def>();
  const re = /base_graphics\s+\w+\((\d+),\s*"([^"]+)"\)\s*\{\s*\[([^\]]+)\]/g;
  for (const m of readFileSync(join(src, file), 'utf8').matchAll(re)) {
    const [x, y, w, h, ox, oy] = m[3].split(',').map((v) => Number(v.trim()));
    out.set(Number(m[1]), [Number(m[1]), m[2], x, y, w, h, ox, oy]);
  }
  return out;
}

/** OpenGFX's recolour sprites from base_graphics spr<n>: palette index -> index, one map each. */
function readRecolours(file: string, first: number): Map<number, number>[] {
  const text = readFileSync(join(src, file), 'utf8');
  const block = text.slice(text.indexOf(`base_graphics spr${first}(`));
  const end = block.indexOf('\n}');
  const out: Map<number, number>[] = [];
  for (const m of block.slice(0, end).matchAll(/recolour_sprite\s*\{([^}]*)\}/g)) {
    const map = new Map<number, number>();
    for (const line of m[1].split(';')) {
      const r = line.trim().match(/^(0x[0-9A-F]+)(?:\.\.(0x[0-9A-F]+))?:\s*(0x[0-9A-F]+)(?:\.\.(0x[0-9A-F]+))?$/i);
      if (!r) continue;
      const a = Number(r[1]), b = r[2] ? Number(r[2]) : a, to = Number(r[3]);
      for (let k = a; k <= b; k++) map.set(k, r[4] ? to + (k - a) : to);
    }
    out.push(map);
  }
  return out;
}

/**
 * Reads OpenTTD's bridge sprite tables and writes bridges.json. Returns the
 * sprites to cut, by atlas name: the sprite number, then /palette if recoloured.
 */
function readBridges() {
  const ottd = (f: string) => readFileSync(join(openttd, f), 'utf8');
  const ids = new Map<string, number>();
  for (const m of ottd('src/table/sprites.h').matchAll(/static const (?:SpriteID|PaletteID)\s+(\w+)\s*=\s*(0x[0-9A-Fa-f]+|\d+)\s*;/g)) ids.set(m[1], Number(m[2]));
  const value = (v: string) => (/^(0x[0-9A-Fa-f]+|\d+)$/.test(v) ? Number(v) : ids.get(v) ?? fail(`unknown sprite ${v}`));
  const land = ottd('src/table/bridge_land.h');
  // _bridge_sprite_table_<name>[] = { {sprite, palette}, ... }
  const tables = new Map<string, [number, string][]>();
  for (const m of land.matchAll(/static const PalSpriteID (_bridge_sprite_table_\w+)\[\] = \{([^;]*)\};/g)) {
    tables.set(m[1], [...m[2].matchAll(/\{\s*(\w+)\s*,\s*(\w+)\s*\}/g)].map((e) => [value(e[1]), e[2]]));
  }
  // _bridge_sprite_table_<type>[] = { the 7 tables }, and the list of types.
  const lists = new Map<string, string[]>();
  for (const m of land.matchAll(/static const std::span<const PalSpriteID> (\w+)\[\] = \{([^}]*)\};/g)) lists.set(m[1], m[2].match(/\w+/g)!);
  const types = land.match(/_bridge_sprite_table\[MAX_BRIDGES\] = \{([^}]*)\}/)![1].match(/\w+/g)!;
  const strings = new Map([...ottd('src/lang/english.txt').matchAll(/^(STR_\w+)\s*:(.*)$/gm)].map((m) => [m[1], m[2].trim()]));
  const specs = [...land.matchAll(/\{(?:CalendarTime::MIN_YEAR|TimerGameCalendar::Year\{\d+\}),\s*(\d+),\s*(UINT16_MAX|\d+),\s*(\d+),\s*(\d+),\s*(0x[0-9A-F]+),\s*(\w+),\s*(STR_\w+)/g)];
  if (specs.length !== types.length) fail(`found ${specs.length} bridge specs for ${types.length} sprite tables`);

  const pnml = readPnml(BRIDGE_PNML);
  const recolours = readRecolours('sprites/base/base-0775-recolor.pnml', 795);
  const order = ['BLUE', 'BROWN', 'WHITE', 'RED', 'GREEN', 'CONCRETE', 'YELLOW'];
  const wanted = new Map<string, [Def, Map<number, number>]>();
  const use = ([sprite, pal]: [number, string]): string | null => {
    if (!sprite) return null;
    const def = pnml.get(sprite) ?? fail(`no OpenGFX sprite ${sprite}`);
    if (pal === 'PAL_NONE') {
      wanted.set(String(sprite), [def, new Map()]);
      return String(sprite);
    }
    const name = `${sprite}/${STRUCT_PALETTES[pal] ?? fail(`unexpected palette ${pal}`)}`;
    wanted.set(name, [def, recolours[order.indexOf(pal.replace('PALETTE_TO_STRUCT_', ''))]]);
    return name;
  };
  const out = types.map((type, n) => {
    const pieces = lists.get(type)!.map((t) => tables.get(t)!);
    const [, min, max, price, speed, gui, guiPal, name] = specs[n];
    return {
      name: strings.get(name) ?? name,
      min: Number(min),
      max: max === 'UINT16_MAX' ? 65535 : Number(max),
      price: Number(price),
      speed: Number(speed),
      gui: use([Number(gui), guiPal]),
      // Rail entries only: 0..2 along X, 4..6 along Y.
      pieces: pieces.slice(0, 6).map((t) => [t.slice(0, 3).map(use), t.slice(4, 7).map(use)]),
      heads: pieces[6].slice(0, 8).map(use),
    };
  });
  writeFileSync(join(OUT, 'bridges.json'), `[\n${out.map((b) => JSON.stringify(b)).join(',\n')}\n]\n`);
  return { sprites: [...wanted].map(([name, [def, remap]]) => [name, def, remap] as const) };
}

function fail(message: string): never {
  throw new Error(message);
}

// Shelf-pack into a fixed-width atlas, tallest first, with 1px gaps. A sprite wanted twice is packed once.
const ATLAS_W = 512;
const order = [...new Map(sprites.map((s) => [s.name, s])).values()].sort((a, b) => b.h - a.h || b.w - a.w);
const pos = new Map<string, [number, number]>();
let cx = 0, cy = 0, shelf = 0;
for (const s of order) {
  if (cx + s.w > ATLAS_W) {
    cx = 0;
    cy += shelf + 1;
    shelf = 0;
  }
  pos.set(s.name, [cx, cy]);
  cx += s.w + 1;
  shelf = Math.max(shelf, s.h);
}
const ATLAS_H = cy + shelf;
const atlas = new Uint8Array(ATLAS_W * ATLAS_H * 4);
const frames: Record<string, number[]> = {};
for (const s of order) {
  const [x, y] = pos.get(s.name)!;
  for (let j = 0; j < s.h; j++) atlas.set(s.rgba.subarray(j * s.w * 4, (j + 1) * s.w * 4), ((y + j) * ATLAS_W + x) * 4);
  frames[s.name] = [x, y, s.w, s.h, s.ox, s.oy];
}

mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, 'sprites.png'), encodeIndexed(ATLAS_W, ATLAS_H, atlas));

/**
 * The atlas as a palette image: every colour in it comes from OpenTTD's
 * palette, so there are at most 256, which makes the file far smaller than
 * full colour. Transparent is the first entry, as tRNS lists them in order.
 */
function encodeIndexed(width: number, height: number, rgba: Uint8Array) {
  const index = new Map<number, number>([[0, 0]]);
  const palette: number[][] = [[0, 0, 0, 0]];
  const data = new Uint8Array(width * height);
  for (let k = 0; k < width * height; k++) {
    const a = rgba[k * 4 + 3];
    const key = a ? ((rgba[k * 4] << 16) | (rgba[k * 4 + 1] << 8) | rgba[k * 4 + 2]) + 1 : 0;
    let n = index.get(key);
    if (n === undefined) {
      n = palette.length;
      index.set(key, n);
      palette.push([rgba[k * 4], rgba[k * 4 + 1], rgba[k * 4 + 2], 255]);
    }
    data[k] = n;
  }
  if (palette.length > 256) return encode({ width, height, data: rgba, depth: 8, channels: 4 });
  return encode({ width, height, data, depth: 8, channels: 1, palette });
}
writeFileSync(join(OUT, 'sprites.json'), JSON.stringify({ size: [ATLAS_W, ATLAS_H], frames }, null, 0).replace(/\],/g, '],\n') + '\n');
copyFileSync(join(src, 'LICENSE'), join(OUT, 'LICENSE'));

function commitOf(dir: string) {
  try {
    return execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return 'unknown'; // Not a git checkout.
  }
}
const commit = commitOf(src);
const readme = readFileSync(join(src, 'README.md'), 'utf8');
const credits = readme.slice(readme.indexOf('## 6.0 Credits'));
writeFileSync(
  join(OUT, 'README.md'),
  `# OpenGFX sprites

\`sprites.png\` holds sprites cut from [OpenGFX](https://github.com/OpenTTD/OpenGFX),
the free base graphics set for OpenTTD, by \`tools/build-sprites.ts\`. Some are
recoloured (train company colours, water shimmer, and bridges with OpenGFX's
own recolour sprites, as OpenTTD recolours them), and the streets that rails
run along, and those rails, are edited as described under Streets; nothing
else is changed, but for the crags (\`crag0\` on): OpenGFX's sub-arctic grass and
snow with the grass turned to grey stone, and its rocks laid over them.
\`sprites.json\` gives each sprite's rectangle in the atlas and its
offset, keyed by its OpenGFX sprite number; foundations and rocks from OpenGFX's extra
set, which have no base sprite number, are named in \`tools/build-sprites.ts\`.

Source: https://github.com/OpenTTD/OpenGFX, commit ${commit}.

OpenGFX Graphics Base Set for OpenTTD, Copyright (C) 2007-2016 by the OpenGFX team.
It is free software; you can redistribute it and/or modify it under the terms of
the GNU General Public License version 2 as published by the Free Software
Foundation. See \`LICENSE\`. The OpenGFX source, including the original images
these sprites were cut from, is at the link above.

## Signals

The signals (\`sig0\` to \`sig15\`: OpenTTD's electric path signals, red and
green, facing each of the 8 directions) are cut unchanged from OpenTTD's own
base graphics, \`media/baseset/openttd/signals.png\`, with the offsets from
\`signals.nfo\` next to it: "Pre-signal, semaphore, and PBS graphics by Michael
Blunck". OpenTTD is free software under the GNU General Public License version 2.

Source: https://github.com/OpenTTD/OpenTTD, commit ${commitOf(openttd)}.

## Bridges

The bridge sprites are OpenGFX's. \`bridges.json\` says which of them make up
each type of rail bridge (its heads, and the floor, front and pillars of each
piece of its middle), with its recolouring, as OpenTTD's
\`src/table/bridge_land.h\` lays them out, and gives each type's name,
lengths, price and speed from OpenTTD's \`_orig_bridge\` table and English
strings.

## Houses

\`houses.json\` lists OpenTTD's houses that fit on one tile, outside Toyland,
as OpenTTD's \`src/table/town_land.h\` defines them: each house's name, the
climates and town zones it is built in, and the OpenGFX sprites for its ground
and building, finished and while being built, with the box OpenTTD sorts the
building by. The snow, desert, farmland and fence sprites, and the sub-arctic
and sub-tropical replacements, are OpenGFX's too.

## Streets

The paved town roads, the roads under snow and the level crossings are
OpenGFX's base sprites. Where rails run along a street, its road and level
crossing are drawn without their centre line, as on a one-way street
(\`<sprite>/plain\`): each pixel of the line, and of the grey it is shaded
with, takes the road surface just across the line. The rails set into the
streets are a single pair, laid as plain track: \`rail0\` to \`rail5\` are
OpenGFX's rail overlays (base sprites 1005 to 1010), and \`rail6\` to
\`rail9\` its rails for slopes, from its extra set
(\`sprites/extra/extra-sloped-tracks.pnml\`), with the sleepers and the
rails' dark shading taken out, the rails drawn lighter, a dark groove under
each, and stray pixels and gaps along the rails evened out, so they run as
smooth lines on the road.

## Ships and aircraft

The ships (the Yate cargo ship, the MPS oil tanker, the MPS passenger ferry
and the Bakewell 300 hovercraft), the planes (the Sampson U52, the Coleman
Count, the FFP Dart, the Darwin 200 and the Bakewell Cotswald LB-3), the
Tricario and Guru X2 helicopters and their rotors are OpenGFX's base sprites,
8 views each, picked by OpenTTD's \`_ship_sprites\` (\`src/ship_cmd.cpp\`) and
\`_aircraft_sprite\` (\`src/aircraft_cmd.cpp\`). They are recoloured with
OpenTTD's company colours (OpenGFX's recolour sprites 775 to 790), named
\`<sprite>/p<recolour sprite>\`.

${credits.replace(/^## 6.0 Credits/, '## OpenGFX credits')}`,
);

mkdirSync(PUBLIC, { recursive: true });
for (const f of ['LICENSE', 'README.md']) copyFileSync(join(OUT, f), join(PUBLIC, f));

console.log(`${order.length} sprites -> ${ATLAS_W}x${ATLAS_H} atlas in ${OUT}`);
