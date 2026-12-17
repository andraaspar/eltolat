import { createEffect, createMemo, createSignal, For, onSettled, Show } from 'solid-js';
import { analyze, COLORS, parseLevel, PIECE_COST, randomLevel, solve, TREE_COST, type Level, type Solution, type Tracks } from './game/core.ts';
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

const PROGRESS_KEY = 'eltolat.progress';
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
  const [tracks, setTracks] = createSignal<Tracks>(() => new Uint8Array(game().level.w * game().level.h));
  const [history, setHistory] = createSignal<Tracks[]>(() => (game(), []));
  const [tool, setTool] = createSignal<Tool>('-');
  const [progress, setProgress] = createSignal(loadProgress());
  const analysis = createMemo(() => analyze(game().level, tracks(), game().budget));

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

  const remember = () => setHistory((h) => [...h.slice(-99), tracks()]);
  const undo = () => {
    const h = history();
    if (!h.length) return;
    setTracks(h[h.length - 1]);
    setHistory(h.slice(0, -1));
  };
  const clear = () => {
    if (!tracks().some((m) => m)) return;
    remember();
    setTracks(new Uint8Array(tracks().length));
  };
  const showSolution = () => {
    const s = game().solution;
    if (!s) return;
    remember();
    setTracks(s.tracks.slice());
  };

  // Record solved levels (best cost) in localStorage.
  createEffect(
    () => (analysis().won ? { id: game().id, cost: analysis().cost } : null),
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

  onSettled(() => {
    const onHash = () => setRef(parseHash());
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLSelectElement) return;
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) {
        e.preventDefault();
        undo();
      } else if (k >= '1' && k <= '4') setTool(HEADINGS[Number(k) - 1]);
      else if ((HEADINGS as readonly string[]).includes(e.key)) setTool(e.key as Heading);
      else if (k === 'r' || k === 'e') setTool('remove');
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

  return (
    <div class="app">
      <header>
        <h1>
          Eltolat <span>rail puzzle</span>
        </h1>
      </header>
      <main>
        <div class="board-wrap">
          <Board
            level={game().level}
            tracks={tracks()}
            analysis={analysis()}
            tool={tool()}
            onEdit={(t) => {
              remember();
              setTracks(t);
            }}
          />
          <div class="headings" role="toolbar" aria-label="Track direction">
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
          </div>
        </div>

        <aside>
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
                    <span>
                      {r().conflict ? 'Joined to another line!' : r().connected ? 'Running' : 'Not connected'}
                    </span>
                  </li>
                )}
              </For>
            </ul>

            <div class={['budget', { over: analysis().cost > game().budget }]}>
              <div class="budget-text">
                <span>Track cost</span>
                <strong>
                  {money(analysis().cost)} / {money(game().budget)}
                </strong>
              </div>
              <div class="bar">
                <div style={{ width: `${Math.min(100, (analysis().cost / game().budget) * 100)}%` }} />
              </div>
            </div>

            <Show when={analysis().won}>
              <div class="win">
                <strong>All lines running!</strong>
                <Show when={analysis().cost < game().budget}>
                  <span>You beat the budget by {money(game().budget - analysis().cost)}.</span>
                </Show>
                <button class="primary" onClick={next}>
                  {levelIndex() >= 0 && levelIndex() + 1 < LEVELS.length ? 'Next level ▶' : 'Random map ▶'}
                </button>
              </div>
            </Show>
            <Show when={analysis().connected && !analysis().won}>
              <div class="warn">All connected, but {money(analysis().cost - game().budget)} over budget.</div>
            </Show>
          </section>

          <div class="tools">
            <button onClick={undo} disabled={history().length === 0} title="Undo (Z)">
              ↶ Undo
            </button>
            <button onClick={clear}>Clear</button>
            <button onClick={showSolution} disabled={!game().solution}>
              Show a solution
            </button>
          </div>

          <details class="help" open={levelIndex() === 0}>
            <summary>How to play</summary>
            <ul>
              <li>Connect each station to the other station of the same colour.</li>
              <li>
                Pick a direction under the map, then <b>tap</b> a tile to lay track. Tap the same piece again to take it up. For{' '}
                <b>|</b> and <b>-</b>, tap the half of the tile the piece should go on. 🧹 clears a whole tile.
              </li>
              <li>Pinch or scroll to zoom the map; drag to move it.</li>
              <li>Trains enter and leave a station along its platform, from either end.</li>
              <li>Trains cannot turn more than 45° from one piece to the next. A red ✕ marks a joint no train can pass.</li>
              <li>Lines of different colours must never join. Straights can cross, and two diagonals can share opposite corners of a tile.</li>
              <li>
                Each piece costs {money(PIECE_COST)}; building in woods costs {money(TREE_COST)} extra per tile. Stay within budget.
              </li>
            </ul>
          </details>

          <p class="credits">
            Graphics from <a href="https://github.com/OpenTTD/OpenGFX">OpenGFX</a>, the free graphics set for OpenTTD, by the{' '}
            <a href="opengfx/README.md">OpenGFX team</a>, under the <a href="opengfx/LICENSE">GPL-2.0</a>.
          </p>
        </aside>
      </main>
    </div>
  );
}
