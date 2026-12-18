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
import { readFileSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs';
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

function cut(def: Def, name: string, remap: Map<number, number> = new Map()): Sprite {
  const [, file, x, y, w, h, ox, oy] = def;
  const img = load(file);
  const rgba = new Uint8Array(w * h * 4);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      let idx = img.data[(y + j) * img.w + x + i];
      if (idx === 0) continue; // index 0 is transparent
      idx = remap.get(idx) ?? idx;
      const [r, g, b] = img.palette[idx];
      rgba.set([r, g, b, 255], (j * w + i) * 4);
    }
  }
  return { name, w, h, ox, oy, rgba };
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

// Shelf-pack into a fixed-width atlas, tallest first, with 1px gaps.
const ATLAS_W = 512;
const order = [...sprites].sort((a, b) => b.h - a.h || b.w - a.w);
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
for (const s of sprites) {
  const [x, y] = pos.get(s.name)!;
  for (let j = 0; j < s.h; j++) atlas.set(s.rgba.subarray(j * s.w * 4, (j + 1) * s.w * 4), ((y + j) * ATLAS_W + x) * 4);
  frames[s.name] = [x, y, s.w, s.h, s.ox, s.oy];
}

mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, 'sprites.png'), encode({ width: ATLAS_W, height: ATLAS_H, data: atlas, depth: 8, channels: 4 }));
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
own recolour sprites, as OpenTTD recolours them); nothing else is
changed. \`sprites.json\` gives each sprite's rectangle in the atlas and its
offset, keyed by its OpenGFX sprite number; foundations from OpenGFX's extra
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

${credits.replace(/^## 6.0 Credits/, '## OpenGFX credits')}`,
);

mkdirSync(PUBLIC, { recursive: true });
for (const f of ['LICENSE', 'README.md']) copyFileSync(join(OUT, f), join(PUBLIC, f));

console.log(`${sprites.length} sprites -> ${ATLAS_W}x${ATLAS_H} atlas in ${OUT}`);
