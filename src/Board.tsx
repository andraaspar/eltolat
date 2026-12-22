import { createEffect, createSignal, onSettled, Show } from 'solid-js';
import {
  bridgeHeadProblem,
  bridgeShape,
  buildProblem,
  hasPiece,
  isBridge,
  isTunnel,
  newBridgeProblem,
  terraform,
  tunnelFrom,
  tunnelMask,
  tunnelProblem,
  type Analysis,
  type Bridge,
  type Level,
  type State,
} from './game/core.ts';
import { drawScene, headingPiece, isCut, layout, pickTile, type Heading, type Hover, type Pick, type Scene } from './draw.ts';
import { FitIcon } from './Icons.tsx';
import { Traffic } from './game/traffic.ts';
import { shipViews } from './game/ships.ts';
import { Sky } from './game/sky.ts';

export type Tool = Heading | 'tunnel' | 'bridge' | 'remove' | 'raise' | 'lower';

interface Props {
  level: Level;
  state: State;
  analysis: Analysis;
  /** The land is cut away down to this height, showing the tunnels at it; null shows the whole surface. */
  cut: number | null;
  tool: Tool;
  /** Show trees in full (else stumps) and houses in full (else their foundations). */
  trees: boolean;
  buildings: boolean;
  /** Show which line uses each piece of track with a dashed line in its colour. */
  dashes: boolean;
  /** With the bridge tool: the head tapped first, waiting for the other one. */
  bridgeStart: number | null;
  onBridgeStart: (i: number | null) => void;
  /** Both heads of a bridge that can be built are picked, by a tap at client point `at`: time to build it. */
  onBridge: (a: number, b: number, at: Pt) => void;
  /** A tap at client point `at` changed the track or the ground. */
  onEdit: (state: State, at: Pt) => void;
  /** A tap asked for something the rules don't allow. */
  onProblem: (message: string) => void;
}

/** Pointer travel, in CSS pixels, past which a press is a pan, not a tap. */
const TAP_SLOP = { mouse: 5, touch: 12 };
/**
 * Screen pixels per sprite pixel past which zooming in stops: far enough to
 * fill the screen with a few sprite pixels, short of where canvas coordinates
 * lose precision.
 */
const MAX_SCALE = 1000;
/** Seconds a tap with the bridge tool on a touch screen stays drawn, fading out. */
const FLASH_TIME = 1.2;

export interface Pt {
  x: number;
  y: number;
}

type Gesture =
  | { kind: 'press'; id: number; start: Pt; button: number; slop: number; touch: boolean }
  | { kind: 'pan'; id: number; start: Pt; c0: Pt }
  | { kind: 'pinch'; d0: number; z0: number; anchor: Pt }
  | null;

/**
 * What a tap at `hit` does with `tool`: a piece to toggle, a tunnel to dig or
 * fill in, a bridge head to pick, a bridge to build or pull down, a tile to
 * clear or a corner to move. Where the land is cut away, only a tunnel seen
 * there can be filled in.
 */
function tapAction(
  level: Level,
  state: State,
  analysis: Analysis,
  cut: number | null,
  hit: Pick,
  tool: Tool,
  button: number,
  bridgeStart: number | null,
): Hover | null {
  if (!hit.inside) return null;
  const { x, y } = hit;
  const i = y * level.w + x;
  const clearing = tool === 'remove' || tool === 'tunnel' || button === 2;
  if (isCut(level, state.heights, cut, x, y)) {
    const t = [...analysis.tunnels.values()].find((u) => u.z === cut && u.tiles.includes(i));
    return t && clearing ? { kind: 'tunnel', x, y, tunnel: t, removing: true, problem: null } : null;
  }
  // A bridge head: the bridge tool, the dynamite and right-click pull the whole bridge down.
  if (isBridge(state.tracks[i]) && (tool === 'remove' || button === 2 || (tool === 'bridge' && bridgeStart === null))) {
    return { kind: 'bridge', x, y, start: null, bridge: analysis.bridgeAt.get(i) ?? null, removing: true, problem: null };
  }
  if (tool === 'bridge') {
    if (bridgeStart === null || bridgeStart === i) {
      const problem = bridgeStart === null ? bridgeHeadProblem(level, state, i) : null;
      return { kind: 'bridge', x, y, start: bridgeStart, bridge: null, removing: false, problem };
    }
    const b = bridgeShape(level, state.heights, bridgeStart, i);
    const problem = typeof b === 'string' ? b : newBridgeProblem(level, state, bridgeStart, i);
    return { kind: 'bridge', x, y, start: bridgeStart, bridge: typeof b === 'string' ? null : b, removing: false, problem };
  }
  if (isTunnel(state.tracks[i])) {
    if (clearing) return { kind: 'tunnel', x, y, tunnel: analysis.tunnels.get(i) ?? null, removing: true, problem: null };
    if (tool !== 'raise' && tool !== 'lower') {
      return { kind: 'piece', x, y, piece: headingPiece(tool, hit.u, hit.v), removing: false, problem: 'A tunnel entrance is in the way.' };
    }
  }
  if (tool === 'tunnel') {
    const t = tunnelFrom(level, state.heights, i);
    return { kind: 'tunnel', x, y, tunnel: typeof t === 'string' ? null : t, removing: false, problem: tunnelProblem(level, state, i) };
  }
  if (tool === 'raise' || tool === 'lower') {
    if (cut !== null) return null;
    // The corner of the tile nearest the pointer; right-click does the opposite.
    const up = (tool === 'raise') !== (button === 2);
    return { kind: 'corner', cx: hit.x + (hit.u >= 0.5 ? 1 : 0), cy: hit.y + (hit.v >= 0.5 ? 1 : 0), dir: up ? 1 : -1 };
  }
  if (tool === 'remove' || button === 2) return state.tracks[i] ? { kind: 'tile', x: hit.x, y: hit.y } : null;
  const piece = headingPiece(tool, hit.u, hit.v);
  const removing = hasPiece(state.tracks[i], piece);
  return { kind: 'piece', x: hit.x, y: hit.y, piece, removing, problem: removing ? null : buildProblem(level, state, i, piece) };
}

/** Every bridge that can be built from head `start`: along its row and its column. */
function bridgesFrom(level: Level, state: State, start: number): Bridge[] {
  const sx = start % level.w, sy = Math.floor(start / level.w);
  const others = [
    ...Array.from({ length: level.w }, (_, x) => sy * level.w + x),
    ...Array.from({ length: level.h }, (_, y) => y * level.w + sx),
  ].filter((j) => j !== start);
  const out: Bridge[] = [];
  for (const j of others) {
    const b = bridgeShape(level, state.heights, start, j);
    if (typeof b !== 'string' && newBridgeProblem(level, state, start, j) === null) out.push(b);
  }
  return out;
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
  let view: Omit<Scene, 'hover' | 'bridgePick' | 'flash' | 'time' | 'trains' | 'signals' | 'ships' | 'aircraft'> | null = null;
  /** The trains and signals, run on from frame to frame. */
  const traffic = new Traffic();
  /** Aircraft crossing the sky once the level is solved. */
  const sky = new Sky();
  let tool: Tool = '-';
  let bridgeStart: number | null = null;
  /** The head tapped first and the bridges that can be built from it, kept for drawing. */
  let bridgePick: Scene['bridgePick'] = null;
  /** The last bridge tap on a touch screen, drawn for a moment as hover would show it with a mouse. */
  let flash: { hover: Hover; at: number } | null = null;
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

  /** How far zoom can go: until a sprite pixel is MAX_SCALE screen pixels wide. */
  const maxZoom = () => Math.max(1.5, MAX_SCALE / frame().fit);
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
      cut: props.cut,
      tool: props.tool,
      bridgeStart: props.bridgeStart,
      trees: props.trees,
      buildings: props.buildings,
      dashes: props.dashes,
    }),
    (v) => {
      const newLevel = view?.level !== v.level;
      if (newLevel || view?.analysis !== v.analysis) traffic.sync(v.level, v.analysis);
      if (newLevel) sky.reset(v.level);
      view = { level: v.level, state: v.state, analysis: v.analysis, cut: v.cut, trees: v.trees, buildings: v.buildings, dashes: v.dashes };
      tool = v.tool;
      bridgeStart = v.bridgeStart;
      bridgePick = v.bridgeStart === null ? null : { start: v.bridgeStart, ends: bridgesFrom(v.level, v.state, v.bridgeStart) };
      if (newLevel) {
        flash = null;
        resetCamera();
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
    return pickTile(view!.level, view!.state, w.x, w.y, view!.cut);
  };

  onSettled(() => {
    const ctx = canvas.getContext('2d')!;
    const start = performance.now();
    let last = start;
    let raf = 0;
    const loop = () => {
      raf = requestAnimationFrame(loop);
      const now = performance.now();
      // Don't jump far ahead after the tab was hidden.
      const dt = Math.min(0.1, (now - last) / 1000);
      traffic.step(dt);
      last = now;
      if (!view) return;
      sky.step(dt, view.analysis.won);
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
      // Pick again each frame: the ground under the pointer may have moved. With no
      // mouse, a finger held down with the bridge tool shows what letting go would do.
      const pointer =
        mouse && !gesture
          ? mouse
          : gesture?.kind === 'press' && gesture.touch && tool === 'bridge'
            ? { client: pointers.get(gesture.id) ?? gesture.start, button: 0 }
            : null;
      const hover = pointer ? tapAction(view.level, view.state, view.analysis, view.cut, pickAt(pointer.client), tool, pointer.button, bridgeStart) : null;
      const age = flash ? (now - flash.at) / 1000 : Infinity;
      if (age >= FLASH_TIME) flash = null;
      drawScene(ctx, {
        ...view,
        hover,
        bridgePick,
        flash: flash && !hover ? { hover: flash.hover, alpha: Math.min(1, 2 * (1 - age / FLASH_TIME)) } : null,
        time: (now - start) / 1000,
        trains: traffic.trainViews,
        signals: traffic.signals,
        ships: shipViews(view.level, (now - start) / 1000),
        aircraft: sky.views,
      });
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

  function tap(p: Pt, button: number, touch: boolean) {
    if (!view) return;
    const { level, state, analysis, cut } = view;
    const hit = pickAt(p);
    if ((tool === 'raise' || tool === 'lower') && cut !== null && hit.inside) {
      props.onProblem('Go back up to the surface to move land.');
      return;
    }
    // Right-click with a bridge head picked lets go of it.
    if (tool === 'bridge' && button === 2 && bridgeStart !== null) {
      props.onBridgeStart(null);
      return;
    }
    const act = tapAction(level, state, analysis, cut, hit, tool, button, bridgeStart);
    if (!act) {
      // Nothing to clear needs no words, but a refusal to build does.
      if (tool === 'remove' || button === 2) return;
      props.onProblem(hit.inside ? 'The land is cut away here: go back up to build on it.' : 'Can’t build beyond the edge of the map.');
      return;
    }
    if (act.kind === 'bridge') {
      const i = act.y * level.w + act.x;
      // With no hover to show it beforehand, show what the tap did, or why it couldn't.
      if (touch && (act.removing || act.problem || (act.start !== null && act.start !== i))) flash = { hover: act, at: performance.now() };
      if (act.removing) {
        const b = act.bridge;
        const tracks = state.tracks.slice();
        tracks[i] = 0;
        if (b) for (const end of [b.a, b.b]) tracks[end] = 0;
        props.onEdit({ tracks, heights: state.heights, bridges: b ? state.bridges.filter((d) => d.a !== b.a || d.b !== b.b) : state.bridges }, p);
      } else if (act.problem) props.onProblem(act.problem);
      else if (act.start === null) {
        props.onBridgeStart(i);
        if (!bridgesFrom(level, state, i).length) props.onProblem('No bridge can be built from here.');
      } else if (act.start === i) props.onBridgeStart(null);
      else props.onBridge(act.start, i, p);
      return;
    }
    if (act.kind === 'corner') {
      const r = terraform(level, state, act.cx, act.cy, act.dir);
      if (typeof r === 'string') props.onProblem(r);
      else props.onEdit(r, p);
      return;
    }
    if (act.kind !== 'tile' && act.problem) {
      props.onProblem(act.problem);
      return;
    }
    const tracks = state.tracks.slice();
    const i = act.y * level.w + act.x;
    if (act.kind === 'tunnel') {
      const t = act.tunnel;
      if (!t) tracks[i] = 0;
      else for (const end of [t.a, t.b]) tracks[end] = act.removing ? 0 : tunnelMask(t.dir);
    } else if (act.kind === 'tile') tracks[i] = 0;
    else tracks[i] ^= 1 << act.piece;
    props.onEdit({ tracks, heights: state.heights, bridges: state.bridges }, p);
  }

  const onPointerDown = (e: PointerEvent) => {
    if (!view || (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 2)) return;
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    const p = { x: e.clientX, y: e.clientY };
    pointers.set(e.pointerId, p);
    if (pointers.size === 1) {
      const touch = e.pointerType !== 'mouse';
      gesture = { kind: 'press', id: e.pointerId, start: p, button: e.button, slop: touch ? TAP_SLOP.touch : TAP_SLOP.mouse, touch };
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
    if (gesture?.kind === 'press' && gesture.id === e.pointerId && e.type === 'pointerup') tap(p, gesture.button, gesture.touch);
    if (pointers.size === 1) startPan([...pointers.keys()][0]);
    else if (pointers.size === 0) gesture = null;
  };

  return (
    <div class="board-frame">
      <canvas
        ref={canvas}
        class={['board', { removing: props.tool === 'remove', terraforming: (props.tool === 'raise' || props.tool === 'lower') && props.cut === null, zoomed: zoomed() }]}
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
          <FitIcon />
        </button>
      </Show>
    </div>
  );
}
