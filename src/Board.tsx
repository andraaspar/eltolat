import { createEffect, createSignal, onSettled, Show } from 'solid-js';
import {
  buildable,
  buildProblem,
  hasPiece,
  isRamp,
  rampMask,
  rampProblem,
  rampUp,
  terraform,
  type Analysis,
  type Level,
  type State,
} from './game/core.ts';
import { drawScene, headingPiece, layout, nearestEdge, pickTile, type Heading, type Hover, type Pick, type Scene } from './draw.ts';

export type Tool = Heading | 'tunnel' | 'remove' | 'raise' | 'lower';

interface Props {
  level: Level;
  state: State;
  analysis: Analysis;
  /** The layer on view: 0 is the surface. */
  layer: number;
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
/** Seconds the earth takes to lift off, or settle back, when the layer on view changes. */
const LAYER_FADE = 0.35;
/** How far it lifts, in world pixels. */
const LAYER_LIFT = 40;

interface Pt {
  x: number;
  y: number;
}

type Gesture =
  | { kind: 'press'; id: number; start: Pt; button: number; slop: number }
  | { kind: 'pan'; id: number; start: Pt; c0: Pt }
  | { kind: 'pinch'; d0: number; z0: number; anchor: Pt }
  | null;

/**
 * What a tap at `hit` on `layer` does with `tool`: a piece to toggle, a
 * tunnel entrance to lay or take up, a tile to clear or a corner to move.
 */
function tapAction(level: Level, state: State, layer: number, hit: Pick, tool: Tool, button: number): Hover | null {
  if (!hit.inside) return null;
  if (tool === 'raise' || tool === 'lower') {
    if (layer > 0) return null;
    // The corner of the tile nearest the pointer; right-click does the opposite.
    const up = (tool === 'raise') !== (button === 2);
    return { kind: 'corner', cx: hit.x + (hit.u >= 0.5 ? 1 : 0), cy: hit.y + (hit.v >= 0.5 ? 1 : 0), dir: up ? 1 : -1 };
  }
  const { x, y } = hit;
  const i = y * level.w + x, wh = level.w * level.h;
  if (layer === 0 && !buildable(level, i)) return null;
  const m = state.tracks[layer * wh + i];
  const above = layer > 0 ? state.tracks[(layer - 1) * wh + i] : 0;
  if (tool === 'remove' || button === 2) return m || isRamp(above) ? { kind: 'tile', x, y } : null;
  if (tool === 'tunnel') {
    // Tap an entrance, from either layer, to take it up; else lay one going down from here, its high edge the side tapped.
    const ramp = isRamp(m) ? m : isRamp(above) ? above : 0;
    if (ramp) return { kind: 'ramp', x, y, up: rampUp(ramp), removing: true, problem: null };
    return { kind: 'ramp', x, y, up: nearestEdge(hit.u, hit.v), removing: false, problem: rampProblem(level, state, layer, i) };
  }
  const piece = headingPiece(tool, hit.u, hit.v);
  const removing = !isRamp(m) && hasPiece(m, piece);
  return { kind: 'piece', x, y, piece, removing, problem: removing ? null : buildProblem(level, state, layer, i, piece) };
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
  /** The layer last drawn, and the change of layer being animated. */
  let shown = 0;
  let change: { from: number; to: number; t0: number } | null = null;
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
    () => ({
      level: props.level,
      state: props.state,
      analysis: props.analysis,
      layer: props.layer,
      tool: props.tool,
      trees: props.trees,
      buildings: props.buildings,
    }),
    (v) => {
      const newLevel = view?.level !== v.level;
      view = { level: v.level, state: v.state, analysis: v.analysis, layer: v.layer, trees: v.trees, buildings: v.buildings };
      tool = v.tool;
      if (newLevel) {
        resetCamera();
        shown = v.layer;
        change = null;
      }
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
    return pickTile(view!.level, view!.state, w.x, w.y, view!.layer);
  };

  onSettled(() => {
    const ctx = canvas.getContext('2d')!;
    const start = performance.now();
    let raf = 0;
    /** The upper of two layers, drawn over the lower one while the layer on view changes. */
    const upper = document.createElement('canvas');
    const loop = () => {
      raf = requestAnimationFrame(loop);
      if (!view) return;
      const dpr = window.devicePixelRatio || 1;
      const w = Math.round(canvas.clientWidth * dpr), h = Math.round(canvas.clientHeight * dpr);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      const now = performance.now();
      const time = (now - start) / 1000;
      if (view.layer !== shown) {
        change = { from: shown, to: view.layer, t0: now };
        shown = view.layer;
      }
      const p = change ? (now - change.t0) / 1000 / LAYER_FADE : 1;
      if (p >= 1) change = null;
      const F = frame();
      const k = F.fit * zoom * dpr;
      const transform = (g: CanvasRenderingContext2D, dy = 0) => {
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.clearRect(0, 0, w, h);
        g.setTransform(k, 0, 0, k, F.cx * dpr - c.x * k, F.cy * dpr - c.y * k + dy * k);
      };
      if (change) {
        // Going deeper the earth above lifts off and fades; going up it settles back.
        const deeper = change.to > change.from;
        const e = 1 - (1 - p) * (1 - p);
        const lift = deeper ? e : 1 - e;
        transform(ctx);
        drawScene(ctx, { ...view, layer: Math.max(change.from, change.to), hover: null, time });
        if (upper.width !== w || upper.height !== h) {
          upper.width = w;
          upper.height = h;
        }
        const g = upper.getContext('2d')!;
        transform(g, -lift * LAYER_LIFT);
        drawScene(g, { ...view, layer: Math.min(change.from, change.to), hover: null, time });
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalAlpha = 1 - lift;
        ctx.drawImage(upper, 0, 0);
        ctx.globalAlpha = 1;
        return;
      }
      transform(ctx);
      // Pick again each frame: the ground under the pointer may have moved.
      const hover = mouse && !gesture ? tapAction(view.level, view.state, view.layer, pickAt(mouse.client), tool, mouse.button) : null;
      drawScene(ctx, { ...view, hover, time });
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
    const { level, state, layer } = view;
    const hit = pickAt(p);
    if ((tool === 'raise' || tool === 'lower') && layer > 0 && hit.inside) {
      props.onProblem('Go back up to the surface to move land.');
      return;
    }
    const act = tapAction(level, state, layer, hit, tool, button);
    if (!act) return;
    if (act.kind === 'corner') {
      const r = terraform(level, state, act.cx, act.cy, act.dir);
      if (typeof r === 'string') props.onProblem(r);
      else props.onEdit(r);
      return;
    }
    if (act.kind !== 'tile' && act.problem) {
      props.onProblem(act.problem);
      return;
    }
    const tracks = state.tracks.slice();
    const wh = level.w * level.h;
    const k = layer * wh + act.y * level.w + act.x;
    // Taking up a tile or an entrance underground may mean the entrance that comes down from the layer above.
    const own = tracks[k] !== 0;
    if (act.kind === 'tile') tracks[own ? k : k - wh] = 0;
    else if (act.kind === 'ramp') {
      if (act.removing) tracks[isRamp(tracks[k]) ? k : k - wh] = 0;
      else tracks[k] = rampMask(act.up);
    } else tracks[k] ^= 1 << act.piece;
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
        class={[
          'board',
          {
            removing: props.tool === 'remove',
            terraforming: (props.tool === 'raise' || props.tool === 'lower') && props.layer === 0,
            zoomed: zoomed(),
          },
        ]}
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
