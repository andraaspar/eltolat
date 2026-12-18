import { createEffect, createSignal, onSettled, Show } from 'solid-js';
import { buildable, buildProblem, hasPiece, terraform, type Analysis, type Level, type State } from './game/core.ts';
import { drawScene, headingPiece, layout, pickTile, type Heading, type Hover, type Pick, type Scene } from './draw.ts';

export type Tool = Heading | 'remove' | 'raise' | 'lower';

interface Props {
  level: Level;
  state: State;
  analysis: Analysis;
  tool: Tool;
  /** Show trees in full (else stumps) and houses in full (else low walls). */
  trees: boolean;
  buildings: boolean;
  /** A tap changed the track or the ground. */
  onEdit: (state: State) => void;
  /** A tap asked for something the rules don't allow. */
  onProblem: (message: string) => void;
}

/** Pointer travel, in CSS pixels, past which a press is a pan, not a tap. */
const TAP_SLOP = { mouse: 5, touch: 12 };
const MAX_ZOOM = 4;
/** Screen pixels per sprite pixel past which zooming in stops, on large screens. */
const MAX_SCALE = 6;

interface Pt {
  x: number;
  y: number;
}

type Gesture =
  | { kind: 'press'; id: number; start: Pt; button: number; slop: number }
  | { kind: 'pan'; id: number; start: Pt; c0: Pt }
  | { kind: 'pinch'; d0: number; z0: number; anchor: Pt }
  | null;

/** What a tap at `hit` does with `tool`: a piece to toggle, a tile to clear or a corner to move. */
function tapAction(level: Level, state: State, hit: Pick, tool: Tool, button: number): Hover | null {
  if (!hit.inside) return null;
  if (tool === 'raise' || tool === 'lower') {
    // The corner of the tile nearest the pointer; right-click does the opposite.
    const up = (tool === 'raise') !== (button === 2);
    return { kind: 'corner', cx: hit.x + (hit.u >= 0.5 ? 1 : 0), cy: hit.y + (hit.v >= 0.5 ? 1 : 0), dir: up ? 1 : -1 };
  }
  const i = hit.y * level.w + hit.x;
  if (!buildable(level, i)) return null;
  if (tool === 'remove' || button === 2) return state.tracks[i] ? { kind: 'tile', x: hit.x, y: hit.y } : null;
  const piece = headingPiece(tool, hit.u, hit.v);
  const removing = hasPiece(state.tracks[i], piece);
  return { kind: 'piece', x: hit.x, y: hit.y, piece, removing, problem: removing ? null : buildProblem(level, state, i, piece) };
}

/** Margins, in CSS pixels, that the floating buttons cover: the map is fitted inside them. */
interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

function readInsets(el: HTMLElement): Insets {
  const cs = getComputedStyle(el);
  const px = (name: string) => parseFloat(cs.getPropertyValue(name)) || 0;
  return { top: px('--inset-top'), right: px('--inset-right'), bottom: px('--inset-bottom'), left: px('--inset-left') };
}

export function Board(props: Props) {
  let canvas!: HTMLCanvasElement;
  // Latest props for the animation loop and handlers, which run outside Solid's tracking.
  let view: Omit<Scene, 'hover' | 'time'> | null = null;
  let tool: Tool = '-';
  let mouse: { client: Pt; button: number } | null = null;
  /** Camera: zoom 1 fits the whole map; c is the world point at the centre of the free area. */
  let zoom = 1;
  let c: Pt = { x: 0, y: 0 };
  let insets: Insets = { top: 0, right: 0, bottom: 0, left: 0 };
  const [zoomed, setZoomed] = createSignal(false);
  /** Zoomed in or dragged away from the centre: offer the button that shows the whole map again. */
  const [moved, setMoved] = createSignal(false);
  const pointers = new Map<number, Pt>();
  let gesture: Gesture = null;

  const world = () => layout(view!.level);

  /** The part of the canvas the buttons leave free, in CSS pixels, and the zoom-1 scale that fits the map in it. */
  function frame() {
    const L = world();
    const cw = canvas.clientWidth, ch = canvas.clientHeight;
    const w = Math.max(40, cw - insets.left - insets.right);
    const h = Math.max(40, ch - insets.top - insets.bottom);
    return {
      w,
      h,
      cx: insets.left + w / 2,
      cy: insets.top + h / 2,
      fit: Math.min(w / L.width, h / L.height),
    };
  }

  /** How far zoom can go: up to MAX_ZOOM, less where the fitted map is already large. */
  const maxZoom = () => Math.max(1.5, Math.min(MAX_ZOOM, MAX_SCALE / frame().fit));
  const clampZoom = (z: number) => Math.min(maxZoom(), Math.max(1, z));

  function setCamera(z: number, center: Pt) {
    const L = world();
    zoom = clampZoom(z);
    // Any point of the map can be dragged to the centre of the free area, at any zoom,
    // so the edges and corners can be brought out from under the buttons.
    c = {
      x: Math.min(L.width, Math.max(0, center.x)),
      y: Math.min(L.height, Math.max(0, center.y)),
    };
    setZoomed(zoom > 1.001);
    setMoved(zoom > 1.001 || Math.hypot(c.x - L.width / 2, c.y - L.height / 2) > 1);
  }
  const resetCamera = () => {
    const L = world();
    setCamera(1, { x: L.width / 2, y: L.height / 2 });
  };

  createEffect(
    () => ({ level: props.level, state: props.state, analysis: props.analysis, tool: props.tool, trees: props.trees, buildings: props.buildings }),
    (v) => {
      const newLevel = view?.level !== v.level;
      view = { level: v.level, state: v.state, analysis: v.analysis, trees: v.trees, buildings: v.buildings };
      tool = v.tool;
      if (newLevel) resetCamera();
    },
  );

  /** Client point -> point on the canvas, in CSS pixels. */
  const toLocal = (p: Pt): Pt => {
    const r = canvas.getBoundingClientRect();
    return { x: p.x - r.left, y: p.y - r.top };
  };
  /** Client point -> world pixels, through the camera. */
  const toWorld = (p: Pt): Pt => {
    const F = frame();
    const l = toLocal(p);
    const k = F.fit * zoom;
    return { x: c.x + (l.x - F.cx) / k, y: c.y + (l.y - F.cy) / k };
  };
  /** The camera centre that puts world point `w` under local point `l` at zoom `z`. */
  const centerFor = (w: Pt, l: Pt, z: number): Pt => {
    const F = frame();
    const k = F.fit * z;
    return { x: w.x - (l.x - F.cx) / k, y: w.y - (l.y - F.cy) / k };
  };
  const pickAt = (p: Pt) => {
    const w = toWorld(p);
    return pickTile(view!.level, view!.state, w.x, w.y);
  };

  onSettled(() => {
    const ctx = canvas.getContext('2d')!;
    const start = performance.now();
    let raf = 0;
    const loop = () => {
      raf = requestAnimationFrame(loop);
      if (!view) return;
      const dpr = window.devicePixelRatio || 1;
      const w = Math.round(canvas.clientWidth * dpr), h = Math.round(canvas.clientHeight * dpr);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      const F = frame();
      const k = F.fit * zoom * dpr;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, w, h);
      ctx.setTransform(k, 0, 0, k, F.cx * dpr - c.x * k, F.cy * dpr - c.y * k);
      // Pick again each frame: the ground under the pointer may have moved.
      const hover = mouse && !gesture ? tapAction(view.level, view.state, pickAt(mouse.client), tool, mouse.button) : null;
      drawScene(ctx, { ...view, hover, time: (performance.now() - start) / 1000 });
    };
    loop();

    // Keep the camera inside the map when the window, or the free area, changes size.
    const onResize = () => {
      insets = readInsets(canvas);
      if (view) setCamera(zoom, c);
    };
    onResize();
    const ro = new ResizeObserver(onResize);
    ro.observe(canvas);
    window.addEventListener('resize', onResize);

    // Wheel and Safari's gesture events need non-passive listeners.
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (!view) return;
      const p = { x: e.clientX, y: e.clientY };
      const before = toWorld(p);
      const z = clampZoom(zoom * Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0025)));
      // Keep the point under the cursor where it is.
      setCamera(z, centerFor(before, toLocal(p), z));
    };
    const stop = (e: Event) => e.preventDefault();
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('gesturestart', stop);
    canvas.addEventListener('gesturechange', stop);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      window.removeEventListener('resize', onResize);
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
    const { level, state } = view;
    const act = tapAction(level, state, pickAt(p), tool, button);
    if (!act) return;
    if (act.kind === 'corner') {
      const r = terraform(level, state, act.cx, act.cy, act.dir);
      if (typeof r === 'string') props.onProblem(r);
      else props.onEdit(r);
      return;
    }
    if (act.kind === 'piece' && act.problem) {
      props.onProblem(act.problem);
      return;
    }
    const tracks = state.tracks.slice();
    const i = act.y * level.w + act.x;
    if (act.kind === 'tile') tracks[i] = 0;
    else tracks[i] ^= 1 << act.piece;
    props.onEdit({ tracks, heights: state.heights });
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
    if (e.pointerType === 'mouse') mouse = { client: p, button: e.buttons & 2 ? 2 : 0 };
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, p);
    if (gesture?.kind === 'press' && gesture.id === e.pointerId) {
      if (Math.hypot(p.x - gesture.start.x, p.y - gesture.start.y) > gesture.slop) {
        gesture = { kind: 'pan', id: e.pointerId, start: gesture.start, c0: { ...c } };
      }
    }
    if (gesture?.kind === 'pan' && gesture.id === e.pointerId) {
      const k = frame().fit * zoom;
      setCamera(zoom, { x: gesture.c0.x - (p.x - gesture.start.x) / k, y: gesture.c0.y - (p.y - gesture.start.y) / k });
    } else if (gesture?.kind === 'pinch' && pointers.size >= 2) {
      const [a, b] = [...pointers.values()];
      const z = clampZoom((gesture.z0 * Math.hypot(a.x - b.x, a.y - b.y)) / gesture.d0);
      const mid = toLocal({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
      // Keep the world point that started under the fingers under them.
      setCamera(z, centerFor(gesture.anchor, mid, z));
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
        class={['board', { removing: props.tool === 'remove', terraforming: props.tool === 'raise' || props.tool === 'lower', zoomed: zoomed() }]}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onPointerLeave={(e) => {
          if (e.pointerType === 'mouse') mouse = null;
        }}
        onContextMenu={(e) => e.preventDefault()}
      />
      <Show when={moved()}>
        <button class="fit" onClick={resetCamera} title="Show the whole map" aria-label="Show the whole map">
          ⤢
        </button>
      </Show>
    </div>
  );
}
