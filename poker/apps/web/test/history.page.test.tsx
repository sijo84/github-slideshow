import '@testing-library/jest-dom/vitest';
import {
  applyAction,
  cardCommitments,
  commit,
  deckFromSeeds,
  parseCards,
  startHand,
  type Card,
  type HandEvent,
  type PlayerAction,
  type SeatIndex,
} from '@poker/engine';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetForTests } from '../src/anim/tween.js';
import type { ReplayHand } from '../src/replayer/useReplay.js';

const mocks = vi.hoisted(() => {
  class ApiError extends Error {
    readonly status: number;
    constructor(status: number, message: string) {
      super(message);
      this.status = status;
    }
  }
  return { ApiError, api: vi.fn() };
});

vi.mock('../src/api/client.js', () => ({ api: mocks.api, ApiError: mocks.ApiError }));
// jsdom has no WebGL: render the canvas children as plain DOM, with each SeatHud drawn as its DOM part.
vi.mock('../src/table/Table3D.js', () => ({
  Table3D: ({ children }: { children?: ReactNode }) => <div data-testid="table-3d">{children}</div>,
}));
vi.mock('../src/table/Cards.js', () => ({ Cards: () => null }));
vi.mock('../src/table/Chips.js', () => ({ Chips: () => null }));
vi.mock('../src/table/SeatHud.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/table/SeatHud.js')>();
  return {
    ...actual,
    SeatHud: ({ seat }: { seat: SeatIndex }) => <actual.SeatHudView seat={seat} />,
    DealerButton: () => null,
  };
});

import { HandReplay } from '../src/pages/HandReplay.js';
import { History, PAGE_SIZE, formatNet, type HandSummary } from '../src/pages/History.js';
import { __resetNotesForTests } from '../src/table/NotesPopover.js';

const GAME = '11111111-1111-4111-8111-111111111111';
const GAME2 = '22222222-2222-4222-8222-222222222222';
const HAND = '33333333-3333-4333-8333-333333333333';
const PID = ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'];
const NAMES = ['Ana', 'Cleo', 'Ben'];
const ME: SeatIndex = 2;
const CLEO: SeatIndex = 1;

type Route = (path: string) => unknown;
let routes: Route = () => {
  throw new mocks.ApiError(404, 'Not found');
};

beforeEach(() => {
  mocks.api.mockReset();
  mocks.api.mockImplementation(async (path: string) => routes(path));
  __resetNotesForTests();
});

afterEach(() => {
  cleanup();
  __resetForTests();
});

// ---------------------------------------------------------------------------------------------------------
// History list

function summary(n: number, over: Partial<HandSummary> = {}): HandSummary {
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    gameId: GAME,
    gameName: 'Friday game',
    handNumber: n,
    startedAt: new Date(Date.UTC(2026, 10, 27, 20, 0, 0) + n * 60_000).toISOString(),
    endedAt: new Date(Date.UTC(2026, 10, 27, 20, 1, 0) + n * 60_000).toISOString(),
    potTotal: 120,
    myNet: 40,
    winners: [{ seat: 0, name: 'Ana', handName: 'Full house, Kings over Fours' }],
    board: [],
    ...over,
  };
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/history" element={<History />} />
        <Route path="/history/:handId" element={<HandReplay />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('History', () => {
  it('groups hands by game, links each hand to its replay, shows pot, my net and the winning hand', async () => {
    const hands = [
      summary(3, { myNet: -50, potTotal: 1250 }),
      summary(2, { myNet: 40 }),
      summary(7, { gameId: GAME2, gameName: 'Sunday tourney', myNet: null, winners: [{ seat: 1, name: 'Cleo', handName: null }] }),
    ];
    routes = (path) => {
      if (path.startsWith('/api/hands?')) return { hands };
      if (path === '/api/games') return { games: [] };
      throw new mocks.ApiError(404, 'Not found');
    };
    renderAt('/history');
    const list = await screen.findByTestId('history-list');
    const friday = within(list).getByRole('region', { name: 'Friday game' });
    const sunday = within(list).getByRole('region', { name: 'Sunday tourney' });

    const h3 = within(friday).getByRole('link', { name: /^Hand #3/ });
    expect(h3).toHaveAttribute('href', `/history/${hands[0]!.id}`);
    expect(h3).toHaveTextContent('Pot $1,250');
    expect(h3).toHaveTextContent('−$50');
    expect(within(h3).getByText('−$50')).toHaveClass('history-net-down');
    expect(h3).toHaveTextContent('Ana · Full house, Kings over Fours');
    const h2 = within(friday).getByRole('link', { name: /^Hand #2/ });
    expect(within(h2).getByText('+$40')).toHaveClass('history-net-up');

    const h7 = within(sunday).getByRole('link', { name: /^Hand #7/ });
    expect(h7).toHaveTextContent('Did not play');
    expect(h7).toHaveTextContent('Cleo · uncontested');
    expect(mocks.api).toHaveBeenCalledWith(`/api/hands?limit=${PAGE_SIZE}`, expect.anything());
    expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Verify whole game' })).not.toBeInTheDocument();
  });

  it('shows an empty state for a user with no hands', async () => {
    routes = (path) => (path === '/api/games' ? { games: [] } : { hands: [] });
    renderAt('/history');
    expect(await screen.findByText('No hands yet.')).toBeInTheDocument();
    expect(screen.queryByTestId('history-list')).not.toBeInTheDocument();
  });

  it('"Load more" pages with the before cursor', async () => {
    const first = Array.from({ length: PAGE_SIZE }, (_, i) => summary(200 - i));
    const last = first[first.length - 1]!;
    const second = [summary(5), summary(4)];
    routes = (path) => {
      if (path === `/api/hands?limit=${PAGE_SIZE}`) return { hands: first };
      if (path.startsWith('/api/hands?')) return { hands: second };
      return { games: [] };
    };
    renderAt('/history');
    const more = await screen.findByRole('button', { name: 'Load more' });
    await act(async () => {
      fireEvent.click(more);
    });
    expect(mocks.api).toHaveBeenCalledWith(`/api/hands?limit=${PAGE_SIZE}&before=${encodeURIComponent(last.startedAt)}`);
    expect(await screen.findByRole('link', { name: /^Hand #5/ })).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /^Hand #/ })).toHaveLength(PAGE_SIZE + 2);
    expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
  });

  it('verifies a finished game hand by hand', async () => {
    const serverSeed = 'a'.repeat(64);
    const saltKey = 'b'.repeat(64);
    const clientSeeds = ['0'.repeat(32)];
    const deck = deckFromSeeds(serverSeed, clientSeeds, 1);
    const hs: HandEvent = {
      type: 'handStarted',
      handId: HAND,
      handNumber: 1,
      buttonSeat: 0,
      stakes: { smallBlind: 5, bigBlind: 10, ante: 0, anteKind: 'none' },
      seats: [
        { seat: 0, playerId: PID[0]!, stack: 1000 },
        { seat: 2, playerId: PID[2]!, stack: 1000 },
      ],
      commitment: commit(serverSeed),
      cardCommitments: cardCommitments(deck, saltKey),
    };
    const good = { handId: HAND, handNumber: 1, events: [hs] };
    const bad = { handId: 'h2', handNumber: 2, events: [{ ...hs, handNumber: 2 }] };
    routes = (path) => {
      if (path.startsWith('/api/hands?')) return { hands: [summary(1, { gameId: GAME })] };
      if (path === '/api/games') return { games: [{ id: GAME, status: 'finished' }] };
      if (path === `/api/games/${GAME}/fairness`)
        return {
          hands: [
            { handId: HAND, handNumber: 1, commitment: commit(serverSeed), serverSeed, saltKey, clientSeeds },
            { handId: 'h2', handNumber: 2, commitment: commit(serverSeed), serverSeed, saltKey, clientSeeds },
          ],
        };
      if (path === `/api/hands/${HAND}`) return { hand: good };
      if (path === '/api/hands/h2') return { hand: bad };
      throw new mocks.ApiError(404, 'Not found');
    };
    renderAt('/history');
    const button = await screen.findByRole('button', { name: 'Verify whole game' });
    await act(async () => {
      fireEvent.click(button);
    });
    const result = await screen.findByTestId('verify-result');
    const items = within(result).getAllByRole('listitem');
    expect(items[0]).toHaveTextContent('✓ Hand #1: verified');
    expect(items[1]).toHaveTextContent(/✗ Hand #2: The card commitments do not match/);
  });

  it('a 409 from the fairness route says when seeds are revealed', async () => {
    routes = (path) => {
      if (path.startsWith('/api/hands?')) return { hands: [summary(1)] };
      if (path === '/api/games') return { games: [{ id: GAME, status: 'finished' }] };
      throw new mocks.ApiError(409, 'Seeds are revealed when the game ends');
    };
    renderAt('/history');
    const button = await screen.findByRole('button', { name: 'Verify whole game' });
    await act(async () => {
      fireEvent.click(button);
    });
    expect(await screen.findByText('Seeds are revealed when the game ends.')).toBeInTheDocument();
  });

  it('formatNet signs play dollars', () => {
    expect(formatNet(1250)).toBe('+$1,250');
    expect(formatNet(-5)).toBe('−$5');
    expect(formatNet(0)).toBe('$0');
  });
});

// ---------------------------------------------------------------------------------------------------------
// Replayer page

function deckWith(at: Record<number, string>): Card[] {
  const fixed = new Map<number, Card>(Object.entries(at).map(([p, c]) => [Number(p), parseCards(c)[0]!]));
  const used = new Set(fixed.values());
  const rest = Array.from({ length: 52 }, (_, i) => i).filter((c) => !used.has(c));
  return Array.from({ length: 52 }, (_, p) => fixed.get(p) ?? rest.shift()!);
}

/** A real hand as `GET /api/hands/:id` serves it to Ben (seat 2): Cleo folds preflop, Ana and Ben show down. */
function recordedHand(): ReplayHand {
  const deck = deckWith({ 0: '7s', 3: '2d', 1: 'As', 4: '4c', 2: 'Kh', 5: 'Kd', 7: 'Ks', 8: '4d', 9: '4h', 11: '9c', 13: '2s' });
  const actions: PlayerAction[] = [
    { seat: 0, kind: 'raise', amount: 30 },
    { seat: 1, kind: 'fold' },
    { seat: 2, kind: 'call' },
    { seat: 2, kind: 'check' },
    { seat: 0, kind: 'check' },
    { seat: 2, kind: 'check' },
    { seat: 0, kind: 'check' },
    { seat: 2, kind: 'check' },
    { seat: 0, kind: 'check' },
  ];
  let { state, events } = startHand({
    handId: HAND,
    handNumber: 4,
    maxSeats: 6,
    buttonSeat: 0,
    stakes: { smallBlind: 5, bigBlind: 10, ante: 0, anteKind: 'none' },
    seats: [0, 1, 2].map((seat) => ({ seat, playerId: PID[seat]!, stack: 1000 })),
    deck,
  });
  const all: HandEvent[] = [...events];
  for (const a of actions) {
    ({ state, events } = applyAction(state, a));
    all.push(...events);
  }
  all.push({ type: 'handEnded', stacks: state.players.map((p) => ({ seat: p.seat, stack: p.stack })), clientSeeds: [], nextCommitment: '' });
  const hole: Record<number, Card[]> = {};
  for (const p of state.players) hole[p.seat] = [...p.hole];
  return {
    handId: HAND,
    gameId: GAME,
    handNumber: 4,
    startedAt: '2026-11-30T20:00:00.000Z',
    endedAt: '2026-11-30T20:03:00.000Z',
    board: [...state.board],
    playerIds: { 0: PID[0]!, 1: PID[1]!, 2: PID[2]! },
    events: all.map((e) => (e.type === 'dealHole' && e.seat !== ME ? { ...e, cards: [] } : e)),
    // Leaky on purpose (every seat): the page must not show anything from it.
    hole,
    mySeat: ME,
    players: [0, 1, 2].map((seat) => ({ seat, userId: PID[seat]!, name: NAMES[seat]!, avatarUrl: `/api/avatars/${seat}` })),
  };
}

function replayRoutes(hand: ReplayHand): Route {
  return (path) => {
    if (path === `/api/hands/${HAND}`) return { hand };
    if (path === `/api/games/${GAME}`) return { settings: { maxSeats: 6, levels: [] } };
    if (path === '/api/notes') return { notes: [] };
    throw new mocks.ApiError(404, 'Not found');
  };
}

function cardsIn(el: HTMLElement | null): string[] {
  return el ? [...el.querySelectorAll('[data-card]')].map((x) => x.getAttribute('data-card') ?? '') : [];
}

describe('HandReplay', () => {
  it('has the controls, the step counter and the action list', async () => {
    const hand = recordedHand();
    const total = hand.events.length;
    routes = replayRoutes(hand);
    renderAt(`/history/${HAND}`);
    expect(await screen.findByRole('heading', { name: 'Hand #4' })).toBeInTheDocument();
    expect(screen.getByText('Play money')).toBeInTheDocument();

    const step = screen.getByTestId('replay-step');
    expect(step).toHaveTextContent(`Step 0 of ${total}`);
    expect(screen.getByRole('button', { name: 'Play' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Step back' })).toBeDisabled();
    const speed = screen.getByRole('combobox', { name: 'Speed' });
    expect([...(speed as HTMLSelectElement).options].map((o) => o.textContent)).toEqual(['0.5×', '1×', '2×', '4×']);
    const position = screen.getByRole('slider', { name: 'Position' });
    expect(position).toHaveAttribute('max', String(total));

    const actions = screen.getByTestId('replay-actions');
    expect(within(actions).queryAllByRole('listitem').filter((li) => li.getAttribute('aria-current') === 'step')).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Step forward' }));
    expect(step).toHaveTextContent(`Step 1 of ${total}`);
    const current = within(actions)
      .getAllByRole('listitem')
      .filter((li) => li.getAttribute('aria-current') === 'step');
    expect(current).toHaveLength(1);
    expect(current[0]).toHaveTextContent('Hand #4');

    fireEvent.change(position, { target: { value: String(total) } });
    expect(step).toHaveTextContent(`Step ${total} of ${total}`);
    expect(screen.getByRole('button', { name: 'Step forward' })).toBeDisabled();
    expect(cardsIn(screen.getByTestId('board'))).toEqual(['Ks', '4d', '4h', '9c', '2s']);

    fireEvent.click(within(actions).getByRole('button', { name: 'Cleo folds' }));
    const cleoFold = hand.events.findIndex((e) => e.type === 'action' && e.seat === CLEO);
    expect(step).toHaveTextContent(`Step ${cleoFold + 1} of ${total}`);
    expect(within(actions).getByRole('button', { name: 'Cleo folds' }).closest('li')).toHaveAttribute('aria-current', 'step');

    fireEvent.change(speed, { target: { value: '4' } });
    expect((speed as HTMLSelectElement).value).toBe('4');
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    expect(screen.getByRole('button', { name: 'Play' })).toBeInTheDocument();
  });

  it("never renders Cleo's cards (folded, unshown), even though `hole` holds them; back and forward give the same board", async () => {
    const hand = recordedHand();
    const total = hand.events.length;
    const leaked = ['7s', '2d'];
    routes = replayRoutes(hand);
    const { container } = renderAt(`/history/${HAND}`);
    await screen.findByTestId('replay-step');
    const forward = screen.getByRole('button', { name: 'Step forward' });
    let sawCleoCards = false;
    let sawMine = false;
    for (let n = 1; n <= total; n++) {
      fireEvent.click(forward);
      expect(screen.getByTestId('replay-step')).toHaveTextContent(`Step ${n} of ${total}`);
      const cleo = screen.queryByTestId(`hole-${CLEO}`);
      if (cleo) {
        sawCleoCards = true;
        expect(cleo).toHaveAttribute('data-face', 'down');
        expect(cardsIn(cleo)).toEqual([]);
      }
      const all = cardsIn(container);
      for (const c of leaked) expect(all).not.toContain(c);
      for (const c of leaked) expect(container.innerHTML).not.toContain(`"${c}"`);
      const mine = screen.queryByTestId('my-hole');
      if (mine && cardsIn(mine).length > 0) {
        sawMine = true;
        expect(cardsIn(mine)).toEqual(['As', '4c']);
      }
    }
    expect(sawCleoCards).toBe(true);
    expect(sawMine).toBe(true);
    expect(screen.getByTestId('seat-1')).toHaveTextContent('Folded');
    expect(screen.queryByTestId(`hole-${CLEO}`)).not.toBeInTheDocument();
    // Ana showed down: her cards are face up.
    expect(screen.getByTestId('hole-0')).toHaveAttribute('data-face', 'up');
    expect(cardsIn(screen.getByTestId('hole-0'))).toEqual(['Kh', 'Kd']);

    const board = cardsIn(screen.getByTestId('board'));
    expect(board).toHaveLength(5);
    fireEvent.click(screen.getByRole('button', { name: 'Step back' }));
    expect(screen.getByTestId('replay-step')).toHaveTextContent(`Step ${total - 1} of ${total}`);
    fireEvent.click(forward);
    expect(cardsIn(screen.getByTestId('board'))).toEqual(board);
  });

  it('shows the server error for a hand I cannot see', async () => {
    routes = () => {
      throw new mocks.ApiError(403, 'You did not play in this hand');
    };
    renderAt(`/history/${HAND}`);
    expect(await screen.findByRole('alert')).toHaveTextContent('You can only replay hands you played or games you host.');
  });

  it('still replays when the game settings cannot be loaded', async () => {
    const hand = recordedHand();
    routes = (path) => {
      if (path === `/api/hands/${HAND}`) return { hand };
      if (path === '/api/notes') return { notes: [] };
      throw new mocks.ApiError(403, 'No access');
    };
    renderAt(`/history/${HAND}`);
    await waitFor(() => expect(screen.getByTestId('replay-step')).toHaveTextContent(`Step 0 of ${hand.events.length}`));
    expect(screen.getAllByTestId(/^seat-\d$/)).toHaveLength(3);
  });
});
