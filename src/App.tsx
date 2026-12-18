import { createEffect, createMemo, createSignal, For, onSettled, Show } from 'solid-js';
import {
  analyze,
  COLORS,
  FOUNDATION_COST,
  parseLevel,
  PIECE_COST,
  randomLevel,
  solve,
  TERRAFORM_COST,
  TREE_COST,
  type Level,
  type Solution,
  type State,
} from './game/core.ts';
import { LEVELS } from './game/levels.ts';
import { Board, type Tool } from './Board.tsx';
import { HEADINGS, type Heading } from './draw.ts';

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
  const solution = solve(level);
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

// Edge midpoints of a tile diamond in the 32x20 icon: game N, E, S and W edges.
const ICON_MID = { n: [23, 6.5], e: [23, 13.5], s: [9, 13.5], w: [9, 6.5] } as const;
type Edge = keyof typeof ICON_MID;
/** The rail pieces each heading can lay, as icon lines. */
const ICON_LINES: Record<Heading, (readonly [Edge, Edge])[]> = {
  '-': [['w', 'n'], ['s', 'e']],
  '\\': [['w', 'e']],
  '|': [['n', 'e'], ['w', 's']],
  '/': [['n', 's']],
};

/** A tile with its top corner pulled up or pushed down. */
function TerraformIcon(props: { up: boolean }) {
  const top = props.up ? 0 : 9;
  return (
    <svg class="heading-icon" viewBox="0 0 32 20" aria-hidden="true">
      <path d={`M16 ${top} L30 10 L16 17 L2 10 Z`} class="tile" />
      <path d={props.up ? 'M16 1 L16 12 M12 5 L16 1 L20 5' : 'M16 1 L16 12 M12 8 L16 12 L20 8'} class="arrow" />
    </svg>
  );
}

function HeadingIcon(props: { heading: Heading }) {
  return (
    <svg class="heading-icon" viewBox="0 0 32 20" aria-hidden="true">
      <path d="M16 3 L30 10 L16 17 L2 10 Z" class="tile" />
      <For each={ICON_LINES[props.heading]}>
        {(l) => <line x1={ICON_MID[l[0]][0]} y1={ICON_MID[l[0]][1]} x2={ICON_MID[l[1]][0]} y2={ICON_MID[l[1]][1]} />}
      </For>
    </svg>
  );
}

const COLOR_NAMES: Record<string, string> = { A: 'Red', B: 'Blue', C: 'Yellow', D: 'Purple', E: 'Green' };
const lineName = (color: string) => `${COLOR_NAMES[color] ?? color} line`;

interface Toast {
  id: number;
  kind: 'info' | 'ok' | 'bad';
  title?: string;
  text: string;
}

const PROGRESS_KEY = 'eltolat.progress';
const SCENERY_KEY = 'eltolat.scenery';
function loadScenery(): { trees: boolean; buildings: boolean } {
  try {
    const v = JSON.parse(localStorage.getItem(SCENERY_KEY) ?? '{}');
    return { trees: v.trees !== false, buildings: v.buildings !== false };
  } catch {
    return { trees: true, buildings: true };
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
  // Both reset whenever the level changes.
  const fresh = (lvl: Level): State => ({ tracks: new Uint8Array(lvl.w * lvl.h), heights: lvl.heights.slice() });
  const [state, setState] = createSignal<State>(() => fresh(game().level));
  const [history, setHistory] = createSignal<State[]>(() => (game(), []));
  const [tool, setTool] = createSignal<Tool>('-');
  const [progress, setProgress] = createSignal(loadProgress());
  const [scenery, setScenery] = createSignal(loadScenery());
  const toggleScenery = (key: 'trees' | 'buildings') =>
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

  const remember = () => setHistory((h) => [...h.slice(-99), state()]);
  const edit = (next: State) => {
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
  const showSolution = () => {
    const s = game().solution;
    if (!s) return;
    edit({ tracks: s.tracks.slice(), heights: game().level.heights.slice() });
  };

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
        return;
      }
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) {
        e.preventDefault();
        undo();
      } else if (k >= '1' && k <= '4') setTool(HEADINGS[Number(k) - 1]);
      else if ((HEADINGS as readonly string[]).includes(e.key)) setTool(e.key as Heading);
      else if (k === 'r' || k === 'e') setTool('remove');
      else if (k === 't') toggleScenery('trees');
      else if (k === 'b') toggleScenery('buildings');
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
        tool={tool()}
        trees={scenery().trees}
        buildings={scenery().buildings}
        onEdit={edit}
        onProblem={(text) => notify({ kind: 'bad', text }, 2500)}
      />

      <div class="hud top-left">
        <button class="round" onClick={() => setMenuOpen(true)} title="Menu" aria-label="Menu" aria-expanded={menuOpen() ? 'true' : 'false'}>
          ☰
        </button>
        <button
          class={['round', 'scenery', { off: !scenery().trees }]}
          onClick={() => toggleScenery('trees')}
          title={scenery().trees ? 'Cut trees down to stumps (T)' : 'Show trees (T)'}
          aria-label="Show trees"
          aria-pressed={scenery().trees ? 'true' : 'false'}
        >
          🌳
        </button>
        <button
          class={['round', 'scenery', { off: !scenery().buildings }]}
          onClick={() => toggleScenery('buildings')}
          title={scenery().buildings ? 'Lower houses to their walls (B)' : 'Show houses (B)'}
          aria-label="Show houses"
          aria-pressed={scenery().buildings ? 'true' : 'false'}
        >
          🏠
        </button>
      </div>
      <div class="hud top-right">
        <button class="round" onClick={undo} disabled={history().length === 0} title="Undo (Z)" aria-label="Undo">
          ↶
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
              <HeadingIcon heading={h} />
            </button>
          )}
        </For>
        <button
          class={['remove', { active: tool() === 'remove' }]}
          onClick={() => setTool('remove')}
          title="Clear a tile (R, or right-click)"
          aria-label="Clear a tile"
          aria-pressed={tool() === 'remove' ? 'true' : 'false'}
        >
          🧹
        </button>
        <span class="sep" aria-hidden="true" />
        <button
          class={{ active: tool() === 'raise' }}
          onClick={() => setTool('raise')}
          title="Raise land at a corner (5)"
          aria-label="Raise land"
          aria-pressed={tool() === 'raise' ? 'true' : 'false'}
        >
          <TerraformIcon up />
        </button>
        <button
          class={{ active: tool() === 'lower' }}
          onClick={() => setTool('lower')}
          title="Lower land at a corner (6)"
          aria-label="Lower land"
          aria-pressed={tool() === 'lower' ? 'true' : 'false'}
        >
          <TerraformIcon up={false} />
        </button>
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
              ✕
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
            ✕
          </button>
        </div>

        <div class="level-nav">
          <button onClick={prev} disabled={levelIndex() === 0} aria-label="Previous level">
            ◀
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
            ▶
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
              Track {money(analysis().cost.track + analysis().cost.trees)} · foundations {money(analysis().cost.foundations)} · land{' '}
              {money(analysis().cost.terraform)}
            </div>
          </div>
        </section>

        <div class="tools">
          <button onClick={undo} disabled={history().length === 0} title="Undo (Z)">
            ↶ Undo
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
              Trains come onto the map at the arrows with a small letter and must leave by the arrow with the capital of the same colour. Lay track
              between them.
            </li>
            <li>
              Pick a direction from the buttons, then <b>tap</b> a tile to lay track. Tap the same piece again to take it up. For <b>|</b> and{' '}
              <b>-</b>, tap the half of the tile the piece should go on. 🧹 clears a whole tile.
            </li>
            <li>
              The land follows OpenTTD's rules. Track climbs a slope straight up it; across a slope it sits on a foundation, and some pieces can't
              go on some slopes at all.
            </li>
            <li>
              The raise and lower buttons move the corner of a tile nearest your tap by one step, dragging the land around it along. Houses and
              water can't move, and track only stays if it doesn't have to move.
            </li>
            <li>Pinch or scroll to zoom the map; drag to move it.</li>
            <li>
              🌳 and 🏠 (keys <b>T</b> and <b>B</b>) cut trees down to stumps and houses down to low walls, to see the track behind them. Tap
              again to bring them back.
            </li>
            <li>Trains cannot turn more than 45° from one piece to the next. A red ✕ marks a joint no train can pass.</li>
            <li>Lines of different colours must never join. Straights can cross, and two diagonals can share opposite corners of a tile.</li>
            <li>
              Each piece costs {money(PIECE_COST)}; building in woods costs {money(TREE_COST)} extra per tile, a foundation {money(FOUNDATION_COST)}{' '}
              per tile, and moving a corner of land {money(TERRAFORM_COST)} a step. Stay within budget.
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
