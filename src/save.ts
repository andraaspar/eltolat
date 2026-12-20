// Keeps the board and its undo history of each level in localStorage, so
// that they survive the page being reloaded, as mobile browsers do when they
// drop a tab that was in the background.

import type { BridgeDef, Level, State } from './game/core.ts';

const KEY = 'eltolat.board.';
/** Ids of the saved boards, most recently saved first. */
const INDEX_KEY = 'eltolat.boards';
/** How many boards are kept: the oldest go first. */
const MAX_BOARDS = 30;
const VERSION = 1;

export interface Board {
  state: State;
  history: State[];
}

interface SavedState {
  t: string;
  h: string;
  b: [number, number][];
}

interface Saved {
  v: number;
  /** The level as it was when saved: a board saved on a level that has changed since is dropped. */
  level: string;
  state: SavedState;
  history: SavedState[];
}

/** A short fingerprint of what a level is made of, for telling whether it has changed. */
function fingerprint(lvl: Level): string {
  const s = JSON.stringify([lvl.w, lvl.h, lvl.terrain.join(''), Array.from(lvl.heights), lvl.gates]);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}

function toBase64(a: Uint8Array): string {
  let s = '';
  for (const v of a) s += String.fromCharCode(v);
  return btoa(s);
}

function fromBase64(s: string): Uint8Array {
  const bin = atob(s);
  const a = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
  return a;
}

const encode = (s: State): SavedState => ({ t: toBase64(s.tracks), h: toBase64(s.heights), b: s.bridges.map((d) => [d.a, d.b]) });

/** The state saved as s, or null if it doesn't fit the level. */
function decode(lvl: Level, s: SavedState): State | null {
  const tracks = fromBase64(s.t), heights = fromBase64(s.h);
  const tiles = lvl.w * lvl.h;
  if (tracks.length !== tiles || heights.length !== (lvl.w + 1) * (lvl.h + 1)) return null;
  if (!Array.isArray(s.b)) return null;
  const bridges: BridgeDef[] = [];
  for (const d of s.b) {
    if (!Array.isArray(d) || !d.every((i) => Number.isInteger(i) && i >= 0 && i < tiles)) return null;
    bridges.push({ a: d[0], b: d[1] });
  }
  return { tracks, heights, bridges };
}

function readIndex(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(INDEX_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function writeIndex(ids: string[]) {
  localStorage.setItem(INDEX_KEY, JSON.stringify(ids));
}

/** The board saved for game id on level lvl, if there is one that still fits it. */
export function loadBoard(id: string, lvl: Level): Board | null {
  try {
    const raw = localStorage.getItem(KEY + id);
    if (!raw) return null;
    const v = JSON.parse(raw) as Saved;
    if (v.v !== VERSION || v.level !== fingerprint(lvl)) return null;
    const state = decode(lvl, v.state);
    if (!state) return null;
    const history: State[] = [];
    for (const h of v.history ?? []) {
      const s = decode(lvl, h);
      if (!s) return null;
      history.push(s);
    }
    return { state, history };
  } catch {
    return null;
  }
}

/**
 * Saves the board for game id, or forgets it if there's nothing to keep: no
 * track, the land as the level starts and nothing to undo.
 */
export function saveBoard(id: string, lvl: Level, board: Board) {
  const { state, history } = board;
  const fits = (s: State) => s.tracks.length === lvl.w * lvl.h && s.heights.length === lvl.heights.length;
  if (!fits(state) || !history.every(fits)) return;
  const blank =
    !history.length && !state.bridges.length && !state.tracks.some((m) => m) && state.heights.every((v, i) => v === lvl.heights[i]);
  try {
    const ids = readIndex().filter((x) => x !== id);
    if (blank) {
      localStorage.removeItem(KEY + id);
      writeIndex(ids);
      return;
    }
    const saved: Saved = { v: VERSION, level: fingerprint(lvl), state: encode(state), history: history.map(encode) };
    const raw = JSON.stringify(saved);
    ids.unshift(id);
    while (ids.length > MAX_BOARDS) localStorage.removeItem(KEY + ids.pop()!);
    // Out of room: drop the oldest boards until it fits.
    for (;;) {
      try {
        localStorage.setItem(KEY + id, raw);
        break;
      } catch (e) {
        if (ids.length <= 1) throw e;
        localStorage.removeItem(KEY + ids.pop()!);
      }
    }
    writeIndex(ids);
  } catch {
    // No storage (private mode, full or turned off): the board just isn't kept.
  }
}
