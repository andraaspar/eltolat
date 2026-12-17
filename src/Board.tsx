import { createEffect, createSignal, onSettled, Show } from 'solid-js';
import { buildable, hasPiece, type Analysis, type Level, type Tracks } from './game/core.ts';
import { drawScene, headingPiece, layout, pickTile, type Heading, type Hover, type Pick, type Scene } from './draw.ts';

export type Tool = Heading | 'remove';

interface Props {
  level: Level;
  tracks: Tracks;
  analysis: Analysis;
  tool: Tool;
  /** A tap changed the track. */
  onEdit: (tracks: Tracks) => void;
}

/** Pointer travel, in CSS pixels, past which a press is a pan, not a tap. */
const TAP_SLOP = { mouse: 5, touch: 12 };
const MAX_ZOOM = 4;

interface Pt {
  x: number;
  y: number;
}

type Gesture =
  | { kind: 'press'; id: number; start: Pt; button: number; slop: number }
  | { kind: 'pan'; id: number; start: Pt; c0: Pt }
  | { kind: 'pinch'; d0: number; z0: number; anchor: Pt }
  | null;

/** What a tap at `hit` does with `tool`: the piece to toggle, or -1 to clear the tile. */
function tapAction(level: Level, tracks: Tracks, hit: Pick, tool: Tool, button: number): Hover | null {
  if (!hit.inside) return null;
  const i = hit.y * level.w + hit.x;
  if (!buildable(level, i)) return null;
  if (tool === 'remove' || button === 2) return tracks[i] ? { x: hit.x, y: hit.y, piece: -1, removing: true } : null;
  const piece = headingPiece(tool, hit.u, hit.v);
  return { x: hit.x, y: hit.y, piece, removing: hasPiece(tracks[i], piece) };
}

export function Board(props: Props) {
  let canvas!: HTMLCanvasElement;
  // Latest props for the animation loop and handlers, which run outside Solid's tracking.
  let view: Omit<Scene, 'hover' | 'time'> | null = null;
  let tool: Tool = '-';
  let mouse: { pick: Pick; button: number } | null = null;
  /** Camera: zoom 1 shows the whole map; c is the world point at the centre. */
  let zoom = 1;
  let c: Pt = { x: 0, y: 0 };
  const [zoomed, setZoomed] = createSignal(false);
  const pointers = new Map<number, Pt>();
  let gesture: Gesture = null;

  const world = () => layout(view!.level);

  function setCamera(z: number, center: Pt) {
    const L = world();
    zoom = Math.min(MAX_ZOOM, Math.max(1, z));
    const hw = L.width / 2 / zoom, hh = L.height / 2 / zoom;
    c = {
      x: Math.min(L.width - hw, Math.max(hw, center.x)),
      y: Math.min(L.height - hh, Math.max(hh, center.y)),
    };
    setZoomed(zoom > 1.001);
  }
  const resetCamera = () => {
    const L = world();
    setCamera(1, { x: L.width / 2, y: L.height / 2 });
  };

  createEffect(
    () => ({ level: props.level, tracks: props.tracks, analysis: props.analysis, tool: props.tool }),
    (v) => {
      const newLevel = view?.level !== v.level;
      view = { level: v.level, tracks: v.tracks, analysis: v.analysis };
      tool = v.tool;
      if (newLevel) resetCamera();
    },
  );

  /** Client point -> point on the canvas in world pixels at zoom 1. */
  const toBase = (p: Pt): Pt => {
    const L = world();
    const r = canvas.getBoundingClientRect();
    return { x: ((p.x - r.left) / r.width) * L.width, y: ((p.y - r.top) / r.height) * L.height };
  };
  /** Client point -> world pixels, through the camera. */
  const toWorld = (p: Pt): Pt => {
    const L = world();
    const b = toBase(p);
    return { x: c.x + (b.x - L.width / 2) / zoom, y: c.y + (b.y - L.height / 2) / zoom };
  };
  const pickAt = (p: Pt) => {
    const w = toWorld(p);
    return pickTile(view!.level, w.x, w.y);
  };

  onSettled(() => {
    const ctx = canvas.getContext('2d')!;
    const start = performance.now();
    let frame = 0;
    const loop = () => {
      frame = requestAnimationFrame(loop);
      if (!view) return;
      const dpr = window.devicePixelRatio || 1;
      const L = world();
      const scale = (canvas.clientWidth * dpr) / L.width;
      const w = Math.round(L.width * scale), h = Math.round(L.height * scale);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      const k = scale * zoom;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, w, h);
      ctx.setTransform(k, 0, 0, k, w / 2 - c.x * k, h / 2 - c.y * k);
      const hover = mouse && !gesture ? tapAction(view.level, view.tracks, mouse.pick, tool, mouse.button) : null;
      drawScene(ctx, { ...view, hover, time: (performance.now() - start) / 1000 });
    };
    loop();

    // Wheel and Safari's gesture events need non-passive listeners.
    const onWheel = (e: WheelEvent) => {
      // Zooming out from the whole map scrolls the page instead.
      if (!view || (zoom <= 1 && e.deltaY > 0)) return;
      e.preventDefault();
      const p = { x: e.clientX, y: e.clientY };
      const before = toWorld(p);
      const L = world();
      const b = toBase(p);
      const z = Math.min(MAX_ZOOM, Math.max(1, zoom * Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0025))));
      // Keep the point under the cursor where it is.
      setCamera(z, { x: before.x - (b.x - L.width / 2) / z, y: before.y - (b.y - L.height / 2) / z });
    };
    const stop = (e: Event) => e.preventDefault();
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('gesturestart', stop);
    canvas.addEventListener('gesturechange', stop);
    return () => {
      cancelAnimationFrame(frame);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('gesturestart', stop);
      canvas.removeEventListener('gesturechange', stop);
    };
  });

  function startPinch() {
    const [a, b] = [...pointers.values()];
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    gesture = { kind: 'pinch', d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, z0: zoom, anchor: toWorld(mid) };
  }

  /** A finger is still down after a pinch: it pans from here. */
  function startPan(id: number) {
    gesture = { kind: 'pan', id, start: pointers.get(id)!, c0: { ...c } };
  }

  function tap(p: Pt, button: number) {
    if (!view) return;
    const act = tapAction(view.level, view.tracks, pickAt(p), tool, button);
    if (!act) return;
    const next = view.tracks.slice();
    const i = act.y * view.level.w + act.x;
    if (act.piece < 0) next[i] = 0;
    else next[i] ^= 1 << act.piece;
    props.onEdit(next);
  }

  const onPointerDown = (e: PointerEvent) => {
    if (!view || (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 2)) return;
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    const p = { x: e.clientX, y: e.clientY };
    pointers.set(e.pointerId, p);
    if (pointers.size === 1) {
      gesture = { kind: 'press', id: e.pointerId, start: p, button: e.button, slop: e.pointerType === 'mouse' ? TAP_SLOP.mouse : TAP_SLOP.touch };
    } else if (pointers.size === 2) {
      startPinch();
    }
  };

  const onPointerMove = (e: PointerEvent) => {
    if (!view) return;
    const p = { x: e.clientX, y: e.clientY };
    if (e.pointerType === 'mouse') mouse = { pick: pickAt(p), button: e.buttons & 2 ? 2 : 0 };
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, p);
    const L = world();
    if (gesture?.kind === 'press' && gesture.id === e.pointerId) {
      if (Math.hypot(p.x - gesture.start.x, p.y - gesture.start.y) > gesture.slop) {
        gesture = { kind: 'pan', id: e.pointerId, start: gesture.start, c0: { ...c } };
      }
    }
    if (gesture?.kind === 'pan' && gesture.id === e.pointerId) {
      const a = toBase(gesture.start), b = toBase(p);
      setCamera(zoom, { x: gesture.c0.x - (b.x - a.x) / zoom, y: gesture.c0.y - (b.y - a.y) / zoom });
    } else if (gesture?.kind === 'pinch' && pointers.size >= 2) {
      const [a, b] = [...pointers.values()];
      const z = Math.min(MAX_ZOOM, Math.max(1, (gesture.z0 * Math.hypot(a.x - b.x, a.y - b.y)) / gesture.d0));
      const mid = toBase({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
      // Keep the world point that started under the fingers under them.
      setCamera(z, { x: gesture.anchor.x - (mid.x - L.width / 2) / z, y: gesture.anchor.y - (mid.y - L.height / 2) / z });
    }
  };

  const onPointerUp = (e: PointerEvent) => {
    if (!pointers.has(e.pointerId)) return;
    const p = { x: e.clientX, y: e.clientY };
    pointers.delete(e.pointerId);
    if (gesture?.kind === 'press' && gesture.id === e.pointerId && e.type === 'pointerup') tap(p, gesture.button);
    if (pointers.size === 1) startPan([...pointers.keys()][0]);
    else if (pointers.size === 0) gesture = null;
  };

  return (
    <div class="board-frame">
      <canvas
        ref={canvas}
        class={['board', { removing: props.tool === 'remove', zoomed: zoomed() }]}
        style={{ 'aspect-ratio': `${layout(props.level).width} / ${layout(props.level).height}` }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onPointerLeave={(e) => {
          if (e.pointerType === 'mouse') mouse = null;
        }}
        onContextMenu={(e) => e.preventDefault()}
      />
      <Show when={zoomed()}>
        <button class="fit" onClick={resetCamera} title="Show the whole map" aria-label="Show the whole map">
          ⤢
        </button>
      </Show>
    </div>
  );
}
