// Builds the sprite atlas in src/assets/opengfx/ from an OpenGFX source checkout.
//
//   git clone --depth 1 https://github.com/OpenTTD/OpenGFX.git /some/dir
//   npm run build-sprites -- /some/dir
//
// Each sprite keeps its OpenGFX sprite number as its name, so the numbers in
// src/draw.ts can be looked up in OpenGFX's sprites/base/*.pnml. The rectangles
// and offsets below are copied from those files (templates expanded).
//
// OpenGFX is GPL-2.0; the generated atlas is too. See src/assets/opengfx/README.md.
import { readFileSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { decode, encode } from 'fast-png';

const src = process.argv[2];
if (!src) {
  console.error('Usage: npm run build-sprites -- <path to OpenGFX source checkout>');
  process.exit(1);
}
const OUT = new URL('../src/assets/opengfx/', import.meta.url).pathname;
/** Licence and credits also go here, so the built site carries them. */
const PUBLIC = new URL('../public/opengfx/', import.meta.url).pathname;

const INFRA = 'sprites/png/infrastructure/infra06.png';
const STATION = 'sprites/png/stations/RevStatBuilding_DanMacK.png';
const HOUSES = 'sprites/png/houses/buildings.png';
const ENGINES = 'sprites/png/trains/temperate_engines_28px.png';
const WAGONS = 'sprites/png/trains/temperate_railwagons_28px.png';
const tree = (name: string) => `sprites/png/trees/temperate/${name}.gimp.png`;

/** [sprite number, file, x, y, w, h, x offset, y offset] */
type Def = [number, string, number, number, number, number, number, number];

const PLAIN: Def[] = [
  [3981, 'sprites/png/terrain/grass-temperate.gimp.png', 1, 1, 64, 31, -31, 0], // flat grass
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
  // Two parallel diagonals: upper + lower, left + right.
  [1035, INFRA, 402, 152, 64, 31, -31, 0],
  [1036, INFRA, 482, 152, 64, 31, -31, 0],
  // Full-grown temperate trees.
  [1579, tree('tree_wide_01_leaf'), 150, 0, 45, 80, -24, -73],
  [1586, tree('tree_wide_02_leaf'), 150, 0, 45, 80, -24, -73],
  [1593, tree('tree_wide_03_conifer'), 150, 0, 45, 80, -24, -73],
  [1607, tree('tree_wide_05_leaf'), 150, 0, 45, 80, -24, -73],
  [1621, tree('tree_wide_07_leaf'), 150, 0, 45, 80, -24, -73],
  // Small houses: yard, then the house on it.
  [1487, HOUSES, 82, 3288, 64, 35, -31, -4],
  [1488, HOUSES, 226, 3288, 26, 28, -18, -5],
  [1489, HOUSES, 322, 3336, 64, 35, -31, -4],
  [1490, HOUSES, 466, 3336, 26, 28, -8, -4],
  [1491, HOUSES, 434, 2904, 64, 35, -31, -4],
  [1492, HOUSES, 754, 2904, 30, 29, -17, -6],
  [1493, HOUSES, 258, 3480, 64, 35, -31, -4],
  [1494, HOUSES, 434, 3480, 28, 27, -14, -7],
  [1495, HOUSES, 386, 3624, 64, 35, -31, -4],
  [1496, HOUSES, 626, 3624, 26, 29, -14, -10],
];

/** Sprites drawn in each line's colour (OpenTTD's company colour). */
const COMPANY: Def[] = [
  // Station platforms: Y front, X rear, Y rear, X front; buildings X, Y.
  [1069, INFRA, 34, 4696, 42, 26, -9, -6],
  [1070, INFRA, 82, 4696, 42, 26, -31, -6],
  [1071, INFRA, 130, 4696, 42, 26, -9, -6],
  [1072, INFRA, 178, 4696, 42, 26, -31, -6],
  [1073, STATION, 14, 4, 42, 32, -31, -12],
  [1074, STATION, 62, 4, 42, 32, -9, -12],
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
    const png = decode(readFileSync(join(src, file)));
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
for (const [color, ramp] of Object.entries(REMAPS)) {
  const remap = new Map(ramp.map((to, k) => [CC_START + k, to]));
  for (const def of COMPANY) sprites.push(cut(def, `${def[0]}/${color}`, remap));
}
for (let f = 0; f < WATER_RAMP.length; f++) {
  const remap = new Map(WATER_RAMP.map((from, k) => [from, WATER_RAMP[(k + f) % WATER_RAMP.length]]));
  sprites.push(cut(WATER, `${WATER[0]}/${f}`, remap));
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
writeFileSync(join(OUT, 'sprites.json'), JSON.stringify({ frames }, null, 0).replace(/\],/g, '],\n') + '\n');
copyFileSync(join(src, 'LICENSE'), join(OUT, 'LICENSE'));

let commit = 'unknown';
try {
  commit = execFileSync('git', ['-C', src, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
} catch {
  // Not a git checkout: leave the commit unknown.
}
const readme = readFileSync(join(src, 'README.md'), 'utf8');
const credits = readme.slice(readme.indexOf('## 6.0 Credits'));
writeFileSync(
  join(OUT, 'README.md'),
  `# OpenGFX sprites

\`sprites.png\` holds sprites cut from [OpenGFX](https://github.com/OpenTTD/OpenGFX),
the free base graphics set for OpenTTD, by \`tools/build-sprites.ts\`. Some are
recoloured (station and train company colours, water shimmer); nothing else is
changed. \`sprites.json\` gives each sprite's rectangle in the atlas and its
offset, keyed by its OpenGFX sprite number.

Source: https://github.com/OpenTTD/OpenGFX, commit ${commit}.

OpenGFX Graphics Base Set for OpenTTD, Copyright (C) 2007-2016 by the OpenGFX team.
It is free software; you can redistribute it and/or modify it under the terms of
the GNU General Public License version 2 as published by the Free Software
Foundation. See \`LICENSE\`. The OpenGFX source, including the original images
these sprites were cut from, is at the link above.

${credits.replace(/^## 6.0 Credits/, '## OpenGFX credits')}`,
);

mkdirSync(PUBLIC, { recursive: true });
for (const f of ['LICENSE', 'README.md']) copyFileSync(join(OUT, f), join(PUBLIC, f));

console.log(`${sprites.length} sprites -> ${ATLAS_W}x${ATLAS_H} atlas in ${OUT}`);
