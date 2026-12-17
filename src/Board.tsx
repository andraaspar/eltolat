import { createEffect, onSettled } from 'solid-js';
import { buildable, dirBetween, hasPiece, pieceIndex, type Analysis, type Level, type Tracks } from './game/core.ts';
import { drawScene, layout, pickTile, type Scene } from './draw.ts';

export type Tool = 'build' | 'remove';

interface Props {
  level: Level;
  tracks: Tracks;
  analysis: Analysis;
  tool: Tool;
  /** A drag is starting: remember the current tracks for undo. */
  onBegin: () => void;
  onChange: (tracks: Tracks) => void;
  /** The drag ended; `changed` is false when it laid or removed nothing. */
  onEnd: (changed: boolean) => void;
}

interface Tile {
  x: number;
  y: number;
}

interface Drag {
  removing: boolean;
  path: Tile[];
  /** placed[k]: the piece this drag laid on path[k], to take back on backtrack. */
  placed: ({ i: number; p: number } | null)[];
  working: Tracks;
  changed: boolean;
}

export function Board(props: Props) {
  let canvas!: HTMLCanvasElement;
  // Latest props for the animation loop, which runs outside Solid's tracking.
  let view: Omit<Scene, 'hover' | 'removing' | 'time'> | null = null;
  let tool: Tool = 'build';
  let hover: Tile | null = null;
  let drag: Drag | null = null;

  createEffect(
    () => ({ level: props.level, tracks: props.tracks, analysis: props.analysis, tool: props.tool }),
    (v) => {
      view = { level: v.level, tracks: v.tracks, analysis: v.analysis };
      tool = v.tool;
    },
  );

  onSettled(() => {
    const ctx = canvas.getContext('2d')!;
    const start = performance.now();
    let frame = 0;
    const loop = () => {
      frame = requestAnimationFrame(loop);
      if (!view) return;
      const dpr = window.devicePixelRatio || 1;
      const L = layout(view.level);
      const scale = (canvas.clientWidth * dpr) / L.width;
      const w = Math.round(L.width * scale), h = Math.round(L.height * scale);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      const removing = drag ? drag.removing : tool === 'remove';
      drawScene(ctx, { ...view, hover, removing, time: (performance.now() - start) / 1000 });
    };
    loop();
    return () => cancelAnimationFrame(frame);
  });

  /** The tile under the pointer, clamped to the map; `inside` is false off the map. */
  const tileAt = (e: PointerEvent) => {
    const lvl = view!.level;
    const L = layout(lvl);
    const r = canvas.getBoundingClientRect();
    return pickTile(lvl, ((e.clientX - r.left) / r.width) * L.width, ((e.clientY - r.top) / r.height) * L.height);
  };
  const toTile = (t: { x: number; y: number }): Tile => ({ x: t.x, y: t.y });

  const same = (a: Tile, b: Tile) => a.x === b.x && a.y === b.y;

  function removeAt(d: Drag, tile: Tile) {
    const i = tile.y * view!.level.w + tile.x;
    if (d.working[i]) {
      d.working[i] = 0;
      d.changed = true;
    }
  }

  function buildTo(d: Drag, tile: Tile) {
    const lvl = view!.level;
    const path = d.path;
    const n = path.length;
    // Dragging back over the previous tile takes back the last piece.
    if (n >= 2 && same(tile, path[n - 2])) {
      path.pop();
      const pl = d.placed[n - 2];
      if (pl) {
        d.working[pl.i] &= ~(1 << pl.p);
        d.changed = true;
      }
      d.placed[n - 2] = null;
      return;
    }
    path.push(tile);
    if (path.length < 3) return;
    // Lay a piece on the tile we just passed through, joining where we came
    // from to where we went.
    const prev = path[n - 2], mid = path[n - 1];
    const i = mid.y * lvl.w + mid.x;
    const d1 = dirBetween(mid.x, mid.y, prev.x, prev.y);
    const d2 = dirBetween(mid.x, mid.y, tile.x, tile.y);
    d.placed[n - 1] = null;
    if (d1 === -1 || d2 === -1 || d1 === d2 || !buildable(lvl, i)) return;
    const p = pieceIndex(d1, d2);
    if (hasPiece(d.working[i], p)) return;
    d.working[i] |= 1 << p;
    d.placed[n - 1] = { i, p };
    d.changed = true;
  }

  function step(d: Drag, target: Tile) {
    // Walk one tile at a time so fast drags don't skip tiles.
    let last = d.path[d.path.length - 1];
    while (!same(last, target)) {
      const dx = target.x - last.x, dy = target.y - last.y;
      const next = Math.abs(dx) >= Math.abs(dy) ? { x: last.x + Math.sign(dx), y: last.y } : { x: last.x, y: last.y + Math.sign(dy) };
      if (d.removing) {
        d.path.push(next);
        removeAt(d, next);
      } else {
        buildTo(d, next);
      }
      last = d.path[d.path.length - 1];
      if (d.path.length > 500) break;
    }
  }

  const onPointerDown = (e: PointerEvent) => {
    if (!view || (e.button !== 0 && e.button !== 2)) return;
    e.preventDefault();
    const hit = tileAt(e);
    if (!hit.inside) return;
    canvas.setPointerCapture(e.pointerId);
    const tile = toTile(hit);
    hover = tile;
    drag = { removing: e.button === 2 || tool === 'remove', path: [tile], placed: [], working: view.tracks.slice(), changed: false };
    props.onBegin();
    if (drag.removing) {
      removeAt(drag, tile);
      if (drag.changed) props.onChange(drag.working.slice());
    }
  };

  const onPointerMove = (e: PointerEvent) => {
    if (!view) return;
    const hit = tileAt(e);
    const tile = toTile(hit);
    hover = hit.inside || drag ? tile : null;
    if (!drag) return;
    const before = drag.working.join();
    step(drag, tile);
    if (drag.working.join() !== before) props.onChange(drag.working.slice());
  };

  const onPointerUp = () => {
    if (!drag) return;
    const changed = drag.changed;
    drag = null;
    props.onEnd(changed);
  };

  return (
    <canvas
      ref={canvas}
      class={['board', { removing: props.tool === 'remove' }]}
      style={{ 'aspect-ratio': `${layout(props.level).width} / ${layout(props.level).height}` }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onPointerLeave={() => (hover = null)}
      onContextMenu={(e) => e.preventDefault()}
    />
  );
}
