import { createEffect, createMemo, createSignal, For, onSettled, Show } from 'solid-js';
import {
  analyze,
  BRIDGE_DEPTH_COST,
  BRIDGE_TILE_COST,
  BRIDGE_WATER_COST,
  bridgeMask,
  bridgeShape,
  COLORS,
  costOf,
  decodeSolution,
  FIELD_COST,
  FOUNDATION_COST,
  parseLevel,
  PIECE_COST,
  randomLevel,
  TERRAFORM_COST,
  TREE_COST,
  TUNNEL_COST,
  type Level,
  type Solution,
  type State,
} from './game/core.ts';
import { LEVELS } from './game/levels.ts';
import { Board, type Pt, type Tool } from './Board.tsx';
import { HEADINGS, type Heading } from './draw.ts';
import { loadBoard, saveBoard } from './save.ts';
import {
  BridgeIcon,
  CloseIcon,
  DashesIcon,
  DepthIcon,
  DynamiteIcon,
  HouseIcon,
  LandIcon,
  MenuIcon,
  NextIcon,
  PrevIcon,
  TrackIcon,
  TreeIcon,
  TunnelIcon,
  UndoIcon,
} from './Icons.tsx';

type GameRef = { kind: 'level'; index: number } | { kind: 'random'; seed: number };

interface Game {
  id: string;
  level: Level;
  budget: number;
  solution: Solution | null;
}

function loadGame(ref: GameRef): Game {
  if (ref.kind === 'random') {
    const { level, solution } = randomLevel(ref.seed);
    return { id: `random-${ref.seed}`, level, solution, budget: solution.cost };
  }
  const def = LEVELS[ref.index];
  const level = parseLevel(def);
  // Worked out ahead of time by `npm run solve-levels`.
  const solution = decodeSolution(level, def.solution);
  return { id: `level-${def.name}`, level, solution, budget: def.budget ?? solution?.cost ?? Infinity };
}

function parseHash(): GameRef {
  const m = location.hash.match(/^#\/(level|random)\/(\d+)$/);
  if (m?.[1] === 'random') return { kind: 'random', seed: Number(m[2]) };
  if (m?.[1] === 'level') {
    const index = Number(m[2]) - 1;
    if (index >= 0 && index < LEVELS.length) return { kind: 'level', index };
  }
  return { kind: 'level', index: 0 };
}

const hashFor = (ref: GameRef) => (ref.kind === 'random' ? `#/random/${ref.seed}` : `#/level/${ref.index + 1}`);
const newSeed = () => Math.floor(Math.random() * 1_000_000);
const money = (n: number) => `$${n.toLocaleString('en-US')}`;

const cutName = (cut: number | null) => (cut === null ? 'Surface' : `Land cut away down to height ${cut}`);

const COLOR_NAMES: Record<string, string> = { A: 'Red', B: 'Blue', C: 'Yellow', D: 'Purple', E: 'Green' };
const lineName = (color: string) => `${COLOR_NAMES[color] ?? color} line`;

interface Toast {
  id: number;
  kind: 'info' | 'ok' | 'bad';
  title?: string;
  text: string;
}

/** What a tap just cost (or, below zero, gave back), floating up from where it was made. */
interface PriceTag {
  id: number;
  at: Pt;
  amount: number;
  /** The tap took the cost over the budget. */
  over: boolean;
}
/** Milliseconds a price tag floats before it is gone; matches the price-float animation. */
const PRICE_TIME = 1400;

const PROGRESS_KEY = 'eltolat.progress';
const SCENERY_KEY = 'eltolat.scenery';
type Scenery = { trees: boolean; buildings: boolean; dashes: boolean };
function loadScenery(): Scenery {
  try {
    const v = JSON.parse(localStorage.getItem(SCENERY_KEY) ?? '{}');
    return { trees: v.trees !== false, buildings: v.buildings !== false, dashes: v.dashes !== false };
  } catch {
    return { trees: true, buildings: true, dashes: true };
  }
}
function loadProgress(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(PROGRESS_KEY) ?? '{}');
  } catch {
    return {};
  }
}

export function App() {
  const [ref, setRef] = createSignal<GameRef>(parseHash());
  const game = createMemo(() => loadGame(ref()));
  const fresh = (lvl: Level): State => ({ tracks: new Uint8Array(lvl.w * lvl.h), heights: lvl.heights.slice(), bridges: [] });
  /** The board and undo history kept from the last time this level was played, if any. */
  const saved = createMemo(() => loadBoard(game().id, game().level));
  // Both reset whenever the level changes: to the saved board, or a fresh one.
  // They read game() first so that they reset even when saved() doesn't change,
  // as when neither level has a board saved and it stays null.
  const [state, setState] = createSignal<State>(() => (game(), saved()?.state ?? fresh(game().level)));
  const [history, setHistory] = createSignal<State[]>(() => (game(), saved()?.history ?? []));
  /**
   * How far down the land is cut away, to show the tunnels at that height:
   * null for the whole surface. Each step deeper takes off one height step.
   */
  const [cutTo, setCutTo] = createSignal<number | null>(() => (game(), null));
  const top = () => Math.max(...state().heights);
  /** The cut in effect: none once the land no longer reaches above it. */
  const cut = () => {
    const c = cutTo();
    return c !== null && c < top() ? c : null;
  };
  /** Every view, surface first, then one per height step down to sea level. */
  const cuts = () => [null, ...Array.from({ length: top() }, (_, k) => top() - 1 - k)];
  const deeper = () => setCutTo(Math.max(0, (cut() ?? top()) - 1));
  const backUp = () => {
    const c = cut();
    setCutTo(c === null || c + 1 >= top() ? null : c + 1);
  };
  const [tool, setTool] = createSignal<Tool>('-');
  /** The bridge head tapped first, waiting for the other one. Let go of when the tool or the level changes. */
  const [bridgeStart, setBridgeStart] = createSignal<number | null>(() => (tool(), game(), null));
  const [progress, setProgress] = createSignal(loadProgress());
  const [scenery, setScenery] = createSignal(loadScenery());
  const toggleScenery = (key: keyof Scenery) =>
    setScenery((v) => {
      const next = { ...v, [key]: !v[key] };
      localStorage.setItem(SCENERY_KEY, JSON.stringify(next));
      return next;
    });
  const analysis = createMemo(() => analyze(game().level, state(), game().budget));
  const [menuOpen, setMenuOpen] = createSignal(false);
  const [toasts, setToasts] = createSignal<Toast[]>([]);
  /** The board the win popup was closed on: it stays closed until the track changes. */
  const [winClosed, setWinClosed] = createSignal<State | null>(null);

  let toastId = 0;
  const dismiss = (id: number) => setToasts((t) => t.filter((x) => x.id !== id));
  const notify = (t: Omit<Toast, 'id'>, ms = 3500) => {
    const id = ++toastId;
    setToasts((list) => [...list.slice(-2), { ...t, id }]);
    setTimeout(() => dismiss(id), ms);
  };

  const goTo = (r: GameRef) => {
    if (location.hash === hashFor(r)) setRef(r);
    else location.hash = hashFor(r);
  };
  const levelIndex = () => {
    const r = ref();
    return r.kind === 'level' ? r.index : -1;
  };
  const next = () => {
    const i = levelIndex();
    goTo(i >= 0 && i + 1 < LEVELS.length ? { kind: 'level', index: i + 1 } : { kind: 'random', seed: newSeed() });
  };
  const prev = () => {
    const i = levelIndex();
    goTo({ kind: 'level', index: i > 0 ? i - 1 : i === 0 ? 0 : LEVELS.length - 1 });
  };

  const [prices, setPrices] = createSignal<PriceTag[]>(() => (game(), []));
  let priceId = 0;
  /** Floats up what going from the current board to `next` costs, from client point `at`. */
  const showPrice = (next: State, at: Pt) => {
    const before = analysis().cost.total;
    const after = costOf(game().level, next).total;
    if (after === before) return;
    const id = ++priceId;
    setPrices((list) => [...list.slice(-7), { id, at, amount: after - before, over: after > before && after > game().budget }]);
    setTimeout(() => setPrices((list) => list.filter((t) => t.id !== id)), PRICE_TIME);
  };

  const remember = () => setHistory((h) => [...h.slice(-99), state()]);
  /** A new board; `at` is where on screen the tap that made it was, to show its price there. */
  const edit = (next: State, at?: Pt) => {
    if (at) showPrice(next, at);
    remember();
    setState(next);
  };
  const undo = () => {
    const h = history();
    if (!h.length) return;
    setState(h[h.length - 1]);
    setHistory(h.slice(0, -1));
  };
  const startOver = () => {
    const s = state(), lvl = game().level;
    if (!s.tracks.some((m) => m) && s.heights.every((v, i) => v === lvl.heights[i])) return;
    edit(fresh(lvl));
  };
  /** Builds the bridge between heads a and b, which the board has checked, tapped at client point `at`. */
  const buildBridge = (a: number, b: number, at: Pt) => {
    const s = state();
    const br = bridgeShape(game().level, s.heights, a, b);
    setBridgeStart(null);
    if (typeof br === 'string') return;
    const tracks = s.tracks.slice();
    tracks[br.a] = tracks[br.b] = bridgeMask(br.dir);
    edit({ tracks, heights: s.heights, bridges: [...s.bridges, { a: br.a, b: br.b }] }, at);
  };

  const showSolution = () => {
    const s = game().solution;
    if (!s) return;
    edit({ tracks: s.tracks.slice(), heights: game().level.heights.slice(), bridges: s.bridges.slice() });
  };

  // Keep the board and its undo history, so a reload (as when a phone drops the
  // tab in the background) carries on where it left off.
  createEffect(
    () => ({ g: game(), state: state(), history: history() }),
    ({ g, state, history }) => saveBoard(g.id, g.level, { state, history }),
  );

  // Record solved levels (best cost) in localStorage.
  createEffect(
    () => (analysis().won ? { id: game().id, cost: analysis().cost.total } : null),
    (win) => {
      if (!win) return;
      setProgress((p) => {
        if (p[win.id] !== undefined && p[win.id] <= win.cost) return p;
        const next = { ...p, [win.id]: win.cost };
        localStorage.setItem(PROGRESS_KEY, JSON.stringify(next));
        return next;
      });
    },
  );

  // A new level: say what it is, and its hint.
  createEffect(
    () => game(),
    (g) => {
      setToasts([]);
      setMenuOpen(false);
      notify({ kind: 'info', title: g.level.name, text: g.level.hint || 'Lay track from each small letter on the edge to the capital of the same colour.' }, g.level.hint ? 7000 : 3500);
    },
  );

  // Changes in the lines: newly running, newly joined to another line, connected but over budget.
  let seen: { id: string; running: Set<string>; conflict: Set<string>; over: boolean } | null = null;
  createEffect(
    () => ({ id: game().id, a: analysis(), budget: game().budget }),
    ({ id, a, budget }) => {
      const running = new Set(a.routes.filter((r) => r.connected && !r.conflict).map((r) => r.color));
      const conflict = new Set(a.routes.filter((r) => r.conflict).map((r) => r.color));
      const over = a.connected && !a.won;
      const prev = seen?.id === id ? seen : null;
      seen = { id, running, conflict, over };
      if (!prev) return;
      const joined = [...conflict].filter((c) => !prev.conflict.has(c));
      if (joined.length) {
        notify({ kind: 'bad', text: `${[...conflict].map(lineName).join(' and ')} joined: lines of different colours must not meet.` }, 5000);
      }
      if (!a.connected) {
        for (const c of running) if (!prev.running.has(c)) notify({ kind: 'ok', text: `🚂 ${lineName(c)} running` }, 2500);
      }
      if (over && !prev.over) notify({ kind: 'bad', text: `All connected, but ${money(a.cost.total - budget)} over budget.` }, 5000);
    },
  );

  onSettled(() => {
    const onHash = () => setRef(parseHash());
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLSelectElement) return;
      if (e.key === 'Escape') {
        setMenuOpen(false);
        setBridgeStart(null);
        return;
      }
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) {
        e.preventDefault();
        undo();
      } else if (k === 'arrowdown') {
        e.preventDefault();
        deeper();
      } else if (k === 'arrowup') {
        e.preventDefault();
        backUp();
      } else if (k === 'u') setTool('tunnel');
      else if (k === 'h') setTool('bridge');
      else if (k >= '1' && k <= '4') setTool(HEADINGS[Number(k) - 1]);
      else if ((HEADINGS as readonly string[]).includes(e.key)) setTool(e.key as Heading);
      else if (k === 'r' || k === 'e') setTool('remove');
      else if (k === 't') toggleScenery('trees');
      else if (k === 'b') toggleScenery('buildings');
      else if (k === 'l') toggleScenery('dashes');
      else if (k === '5' || k === 'pageup') setTool('raise');
      else if (k === '6' || k === 'pagedown') setTool('lower');
    };
    window.addEventListener('hashchange', onHash);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('hashchange', onHash);
      window.removeEventListener('keydown', onKey);
    };
  });

  const onSelect = (value: string) => {
    if (value === 'random') goTo({ kind: 'random', seed: newSeed() });
    else goTo({ kind: 'level', index: Number(value) });
  };

  const nextLabel = () => (levelIndex() >= 0 && levelIndex() + 1 < LEVELS.length ? 'Next level ▶' : 'Random map ▶');
  const showWin = () => analysis().won && winClosed() !== state();

  return (
    <div class="app">
      <Board
        level={game().level}
        state={state()}
        analysis={analysis()}
        cut={cut()}
        tool={tool()}
        bridgeStart={bridgeStart()}
        onBridgeStart={setBridgeStart}
        onBridge={buildBridge}
        trees={scenery().trees}
        buildings={scenery().buildings}
        dashes={scenery().dashes}
        onEdit={edit}
        onProblem={(text) => notify({ kind: 'bad', text }, 2500)}
      />

      <div class="hud top-left">
        <button class="round" onClick={() => setMenuOpen(true)} title="Menu" aria-label="Menu" aria-expanded={menuOpen() ? 'true' : 'false'}>
          <MenuIcon />
        </button>
        <button
          class={['round', 'scenery', { off: !scenery().trees }]}
          onClick={() => toggleScenery('trees')}
          title={scenery().trees ? 'Cut trees down to stumps (T)' : 'Show trees (T)'}
          aria-label="Show trees"
          aria-pressed={scenery().trees ? 'true' : 'false'}
        >
          <TreeIcon />
        </button>
        <button
          class={['round', 'scenery', { off: !scenery().buildings }]}
          onClick={() => toggleScenery('buildings')}
          title={scenery().buildings ? 'Lower houses to their foundations (B)' : 'Show houses (B)'}
          aria-label="Show houses"
          aria-pressed={scenery().buildings ? 'true' : 'false'}
        >
          <HouseIcon />
        </button>
        <button
          class={['round', 'scenery', { off: !scenery().dashes }]}
          onClick={() => toggleScenery('dashes')}
          title={scenery().dashes ? 'Hide the dashed lines that show which line uses the track (L)' : 'Show which line uses the track with dashed lines (L)'}
          aria-label="Show lines on the track"
          aria-pressed={scenery().dashes ? 'true' : 'false'}
        >
          <DashesIcon />
        </button>
      </div>
      <div class="hud top-right">
        <button class="round" onClick={undo} disabled={history().length === 0} title="Undo (Z)" aria-label="Undo">
          <UndoIcon />
        </button>
      </div>

      <div class="hud depth" role="group" aria-label="Depth">
        <button class="round" onClick={backUp} disabled={cut() === null} title="Put back a layer of earth (↑)" aria-label="Back up">
          <DepthIcon down={false} />
        </button>
        <div class="depth-meter" title={cutName(cut())} aria-live="polite" aria-label={cutName(cut())}>
          <For each={cuts()}>
            {(c) => (
              <button
                class={{ on: cut() === c, surface: c === null }}
                onClick={() => setCutTo(c)}
                title={cutName(c)}
                aria-label={cutName(c)}
                aria-pressed={cut() === c ? 'true' : 'false'}
              />
            )}
          </For>
        </div>
        <button class="round" onClick={deeper} disabled={cut() === 0 || top() === 0} title="Take off a layer of earth (↓)" aria-label="Go deeper">
          <DepthIcon down />
        </button>
      </div>

      <div class="hud headings" role="toolbar" aria-label="Track direction">
        <For each={HEADINGS}>
          {(h, i) => (
            <button
              class={{ active: tool() === h }}
              onClick={() => setTool(h)}
              title={`Lay ${h} track (${i() + 1})`}
              aria-label={`Lay ${h} track`}
              aria-pressed={tool() === h ? 'true' : 'false'}
            >
              <TrackIcon heading={h} />
            </button>
          )}
        </For>
        <button
          class={{ active: tool() === 'tunnel' }}
          onClick={() => setTool('tunnel')}
          title="Dig a tunnel: tap a slope that runs straight up into a hill (U)"
          aria-label="Dig a tunnel"
          aria-pressed={tool() === 'tunnel' ? 'true' : 'false'}
        >
          <TunnelIcon />
        </button>
        <button
          class={{ active: tool() === 'bridge' }}
          onClick={() => setTool('bridge')}
          title="Build a bridge: tap the tiles for its two ends (H)"
          aria-label="Build a bridge"
          aria-pressed={tool() === 'bridge' ? 'true' : 'false'}
        >
          <BridgeIcon />
        </button>
        <button
          class={['remove', { active: tool() === 'remove' }]}
          onClick={() => setTool('remove')}
          title="Clear a tile (R, or right-click)"
          aria-label="Clear a tile"
          aria-pressed={tool() === 'remove' ? 'true' : 'false'}
        >
          <DynamiteIcon />
        </button>
        <span class="sep" aria-hidden="true" />
        <button
          class={{ active: tool() === 'raise' }}
          disabled={cut() !== null}
          onClick={() => setTool('raise')}
          title="Raise land at a corner (5)"
          aria-label="Raise land"
          aria-pressed={tool() === 'raise' ? 'true' : 'false'}
        >
          <LandIcon raise />
        </button>
        <button
          class={{ active: tool() === 'lower' }}
          disabled={cut() !== null}
          onClick={() => setTool('lower')}
          title="Lower land at a corner (6)"
          aria-label="Lower land"
          aria-pressed={tool() === 'lower' ? 'true' : 'false'}
        >
          <LandIcon raise={false} />
        </button>
      </div>

      <div class="prices" aria-hidden="true">
        <For each={prices()}>
          {(t) => (
            <span class={['price', t.amount > 0 ? 'spent' : 'refund', { over: t.over }]} style={{ left: `${t.at.x}px`, top: `${t.at.y}px` }}>
              {t.amount > 0 ? '−' : '+'}
              {money(Math.abs(t.amount))}
            </span>
          )}
        </For>
      </div>

      <div class="toasts" aria-live="polite">
        <For each={toasts()}>
          {(t) => (
            <div class={['toast', t.kind]} onClick={() => dismiss(t.id)}>
              <Show when={t.title}>
                <strong>{t.title}</strong>
              </Show>
              <span>{t.text}</span>
            </div>
          )}
        </For>
      </div>

      <Show when={showWin()}>
        <div class="popup-layer">
          <div class="popup win" role="dialog" aria-label="Level solved">
            <button class="close" onClick={() => setWinClosed(state())} aria-label="Close">
              <CloseIcon />
            </button>
            <strong>All lines running!</strong>
            <span>
              Cost {money(analysis().cost.total)} of {money(game().budget)}.
              <Show when={analysis().cost.total < game().budget}> You beat the budget by {money(game().budget - analysis().cost.total)}.</Show>
            </span>
            <button class="primary" onClick={next}>
              {nextLabel()}
            </button>
          </div>
        </div>
      </Show>

      <div class={['menu-backdrop', { open: menuOpen() }]} onClick={() => setMenuOpen(false)} />
      <aside class={['menu', { open: menuOpen() }]} aria-hidden={menuOpen() ? 'false' : 'true'} inert={!menuOpen()}>
        <div class="menu-head">
          <h1>
            Eltolat <span>rail puzzle</span>
          </h1>
          <button class="round" onClick={() => setMenuOpen(false)} aria-label="Close menu">
            <CloseIcon />
          </button>
        </div>

        <div class="level-nav">
          <button onClick={prev} disabled={levelIndex() === 0} aria-label="Previous level">
            <PrevIcon />
          </button>
          <select value={levelIndex() >= 0 ? String(levelIndex()) : 'random'} onChange={(e) => onSelect(e.currentTarget.value)}>
            <For each={LEVELS}>
              {(def, i) => (
                <option value={String(i())}>
                  {i() + 1}. {def.name}
                  {progress()[`level-${def.name}`] !== undefined ? ' ✓' : ''}
                </option>
              )}
            </For>
            <option value="random">{levelIndex() >= 0 ? 'Random map…' : game().level.name}</option>
          </select>
          <button onClick={next} aria-label="Next level">
            <NextIcon />
          </button>
        </div>

        <section class="panel">
          <h2>{game().level.name}</h2>
          <Show when={game().level.hint}>
            <p class="hint">{game().level.hint}</p>
          </Show>
          <ul class="routes">
            <For each={analysis().routes} keyed={false}>
              {(r) => (
                <li class={{ ok: r().connected && !r().conflict, bad: r().conflict }}>
                  <span class="chip" style={{ background: COLORS[r().color] }}>
                    {r().color}
                  </span>
                  <span>{r().conflict ? 'Joined to another line!' : r().connected ? 'Running' : 'Not connected'}</span>
                </li>
              )}
            </For>
          </ul>

          <div class={['budget', { over: analysis().cost.total > game().budget }]}>
            <div class="budget-text">
              <span>Cost</span>
              <strong>
                {money(analysis().cost.total)} / {money(game().budget)}
              </strong>
            </div>
            <div class="bar">
              <div style={{ width: `${Math.min(100, (analysis().cost.total / game().budget) * 100)}%` }} />
            </div>
            <div class="breakdown">
              Track {money(analysis().cost.track)}
              <Show when={analysis().cost.clearing}> · clearing {money(analysis().cost.clearing)}</Show> · foundations {money(analysis().cost.foundations)} · land{' '}
              {money(analysis().cost.terraform)}
              <Show when={analysis().cost.tunnels}> · tunnels {money(analysis().cost.tunnels)}</Show>
              <Show when={analysis().cost.bridges}> · bridges {money(analysis().cost.bridges)}</Show>
            </div>
          </div>
        </section>

        <div class="tools">
          <button onClick={undo} disabled={history().length === 0} title="Undo (Z)">
            <UndoIcon /> Undo
          </button>
          <button
            onClick={() => {
              startOver();
              setMenuOpen(false);
            }}
          >
            Start over
          </button>
          <button
            onClick={() => {
              showSolution();
              setMenuOpen(false);
            }}
            disabled={!game().solution}
          >
            Show a solution
          </button>
        </div>

        <details class="help">
          <summary>How to play</summary>
          <ul>
            <li>
              Trains come onto the map at the blocks with a small letter and must leave by the block with the capital of the same colour. Lay track
              between them. The blocks never move: track must meet each one at its height.
            </li>
            <li>
              Pick a direction from the buttons, then <b>tap</b> a tile to lay track. Tap the same piece again to take it up. For <b>|</b> and{' '}
              <b>-</b>, tap the half of the tile the piece should go on. The dynamite clears a whole tile.
            </li>
            <li>
              The land follows OpenTTD's rules. Track climbs a slope straight up it; across a slope it sits on a foundation, and some pieces can't
              go on some slopes at all.
            </li>
            <li>
              The raise and lower buttons move the corner of a tile nearest your tap by one step, dragging the land around it along. Houses, rock
              and water can't move, and track only stays if it doesn't have to move.
            </li>
            <li>
              Tunnels work as in OpenTTD. With the tunnel tool, tap a slope that runs straight up into a hill: the tunnel goes straight in,
              level, and comes out at the first tile at the same height, which must slope the other way. It passes under anything but water. Tunnels at
              the same height can't cross; at different heights they can.
            </li>
            <li>
              Bridges work as in OpenTTD too. With the bridge tool (<b>H</b>), tap the tiles for both ends, in one row or column: after the first, the tiles where the other end can go are marked green. The
              longer and higher a bridge, the more it costs, and spans over water cost extra; trains cross every bridge at full speed. On flat land a head is a ramp up to the deck; on a
              slope rising away from the bridge it is level with it. Both heads must be at the same height and the deck must clear the land
              under it. Water, track and tunnel entrances can be under a bridge; bridges can't cross. Tap a head with the bridge tool or the
              dynamite to pull a bridge down.
            </li>
            <li>
              The arrow buttons on the right (or the ↓ and ↑ keys) take the land off a height step at a time to show the tunnels at that height,
              and put it back.
            </li>
            <li>Pinch or scroll to zoom the map; drag to move it.</li>
            <li>
              Houses, city buildings and bare rock can’t be built on or bridged; tunnels can run under them. The tree and house buttons (keys <b>T</b> and{' '}
              <b>B</b>) cut trees down to stumps and buildings down to their foundations, to see the track behind them. Tap
              again to bring them back.
            </li>
            <li>
              Track that trains run on has a dashed line down the middle in the colour of their line. The dashes button (key <b>L</b>) hides
              and shows them.
            </li>
            <li>Trains cannot turn more than 45° from one piece to the next. A red ✕ marks a joint no train can pass.</li>
            <li>Lines of different colours must never join. Straights can cross, and two diagonals can share opposite corners of a tile.</li>
            <li>
              Where two lines cross, signals go up by themselves. A train waits at a red signal until the other line’s train has
              passed.
            </li>
            <li>
              Each piece costs {money(PIECE_COST)}; clearing a tile of trees or cacti costs {money(TREE_COST)} extra, and a tile of farmland{' '}
              {money(FIELD_COST)}; a foundation costs {money(FOUNDATION_COST)}{' '}
              per tile, moving a corner of land {money(TERRAFORM_COST)} a step, and a tunnel {money(TUNNEL_COST)} for every tile of it, both
              entrances included. A bridge costs {money(BRIDGE_TILE_COST)} for each of its tiles, both ends
              included, plus {money(BRIDGE_DEPTH_COST)} for each step of height between the deck and the land under it on each tile between the
              ends; each tile over water costs {money(BRIDGE_WATER_COST)} more. Stay within budget. What each tap cost floats up from where you tapped it,
              in red if it took you over budget, and in green when it gave money back.
            </li>
          </ul>
        </details>

        <p class="credits">
          Graphics from <a href="https://github.com/OpenTTD/OpenGFX">OpenGFX</a>, the free graphics set for OpenTTD, by the{' '}
          <a href="opengfx/README.md">OpenGFX team</a>, under the <a href="opengfx/LICENSE">GPL-2.0</a>.
        </p>
      </aside>
    </div>
  );
}
