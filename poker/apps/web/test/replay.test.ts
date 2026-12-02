import {
  applyAction,
  formatCard,
  parseCards,
  startHand,
  type Card,
  type HandConfig,
  type HandEvent,
  type PlayerAction,
  type SeatIndex,
} from '@poker/engine';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { StoreApi } from 'zustand';
import { __resetForTests, __setRafForTests } from '../src/anim/tween.js';
import {
  createReplayController,
  PLAY_GAP_MS,
  replayLog,
  replaySeed,
  useReplay,
  type ReplayController,
  type ReplayHand,
} from '../src/replayer/useReplay.js';
import { STEP_MS, type TableState } from '../src/table/types.js';
import { createTableStore } from '../src/table/useTableStore.js';

// ---------------------------------------------------------------------------------------------------------
// Fixture: a real engine hand, served like `GET /api/hands/:id` serves it to seat 2 (Ben).

const GAME = '00000000-0000-4000-8000-0000000000aa';
const HAND = '00000000-0000-4000-8000-000000000101';
const PID = ['00000000-0000-4000-8000-000000000000', '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'];
const NAMES = ['Ana', 'Cleo', 'Ben'];
const ME: SeatIndex = 2;
const CLEO: SeatIndex = 1;

/** 52-card deck with the given cards at the given positions, the rest in order. */
function deckWith(at: Record<number, string>): Card[] {
  const fixed = new Map<number, Card>(Object.entries(at).map(([p, c]) => [Number(p), parseCards(c)[0]!]));
  const used = new Set(fixed.values());
  const rest = Array.from({ length: 52 }, (_, i) => i).filter((c) => !used.has(c));
  return Array.from({ length: 52 }, (_, p) => fixed.get(p) ?? rest.shift()!);
}

// Button 0: deal order seat 1, seat 2, seat 0 → hole positions seat1 0/3, seat2 1/4, seat0 2/5; board 7 8 9 11 13.
const CLEO_HOLE = ['7s', '2d'];
const DECK = deckWith({ 0: '7s', 3: '2d', 1: 'As', 4: '4c', 2: 'Kh', 5: 'Kd', 7: 'Ks', 8: '4d', 9: '4h', 11: '9c', 13: '2s' });

const ACTIONS: PlayerAction[] = [
  { seat: 0, kind: 'raise', amount: 30 },
  { seat: 1, kind: 'fold' },
  { seat: 2, kind: 'call' },
  { seat: 2, kind: 'check' },
  { seat: 0, kind: 'bet', amount: 50 },
  { seat: 2, kind: 'call' },
  { seat: 2, kind: 'check' },
  { seat: 0, kind: 'check' },
  { seat: 2, kind: 'check' },
  { seat: 0, kind: 'check' },
];

function recordedHand(): ReplayHand {
  const cfg: HandConfig = {
    handId: HAND,
    handNumber: 1,
    maxSeats: 6,
    buttonSeat: 0,
    stakes: { smallBlind: 5, bigBlind: 10, ante: 0, anteKind: 'none' },
    seats: [0, 1, 2].map((seat) => ({ seat, playerId: PID[seat]!, stack: 1000 })),
    deck: DECK,
  };
  let { state, events } = startHand(cfg);
  const all: HandEvent[] = [...events];
  for (const a of ACTIONS) {
    ({ state, events } = applyAction(state, a));
    all.push(...events);
  }
  all.push({ type: 'handEnded', stacks: state.players.map((p) => ({ seat: p.seat, stack: p.stack })), clientSeeds: [], nextCommitment: '' });
  // Server redaction for seat 2: other seats' dealHole carry no cards, card proofs are dropped.
  const redacted = all
    .filter((e) => e.type !== 'cardProof')
    .map((e) => (e.type === 'dealHole' && e.seat !== ME ? { ...e, cards: [] } : e));
  const hole: Record<number, Card[]> = {};
  for (const p of state.players) hole[p.seat] = [...p.hole];
  return {
    handId: HAND,
    gameId: GAME,
    handNumber: 1,
    startedAt: '2026-11-30T20:00:00.000Z',
    endedAt: '2026-11-30T20:03:00.000Z',
    board: [...state.board],
    playerIds: { 0: PID[0]!, 1: PID[1]!, 2: PID[2]! },
    events: redacted,
    // A leaky `hole` (every seat): the replayer must never read it.
    hole,
    mySeat: ME,
    players: [0, 1, 2].map((seat) => ({ seat, userId: PID[seat]!, name: NAMES[seat]!, avatarUrl: `/api/avatars/${seat}` })),
  };
}

/** Store data that must match (the transient queue/animate flags and the log line ids are left out). */
function data(store: StoreApi<TableState>) {
  const s = store.getState();
  return {
    gameId: s.gameId,
    settings: s.settings,
    status: s.status,
    level: s.level,
    handId: s.handId,
    handNumber: s.handNumber,
    buttonSeat: s.buttonSeat,
    seats: s.seats,
    board: s.board,
    pots: s.pots,
    toAct: s.toAct,
    legal: s.legal,
    deadline: s.deadline,
    timeBank: s.timeBank,
    mySeat: s.mySeat,
    myHole: s.myHole,
    myEquity: s.myEquity,
    allInEquity: s.allInEquity,
    verified: s.verified,
    handLog: s.handLog.map((l) => ({ text: l.text, tone: l.tone })),
    cards: s.cards,
    chips: s.chips,
  };
}

/** Reference: the first `n` events applied with `animate: false` on a fresh store. */
function reference(hand: ReplayHand, n: number): StoreApi<TableState> {
  const store = createTableStore({ verifyCards: false });
  store.setState({ ...replaySeed(hand, null), animate: false });
  for (const e of hand.events.slice(0, n)) store.getState().applyEvent(e);
  return store;
}

function settled(c: ReplayController): StoreApi<TableState> {
  c.store.getState().flush();
  return c.store;
}

// ---------------------------------------------------------------------------------------------------------
// Fake animation clock

let time = 1000;
let nextHandle = 1;
const pending = new Map<number, (t: number) => void>();

function frames(n: number, ms = 1): void {
  act(() => {
    for (let i = 0; i < n; i++) {
      time += ms;
      const cbs = [...pending.values()];
      pending.clear();
      for (const cb of cbs) cb(time);
    }
  });
}

beforeEach(() => {
  time = 1000;
  pending.clear();
  __setRafForTests(
    (cb) => {
      const h = nextHandle++;
      pending.set(h, cb);
      return h;
    },
    (h) => {
      pending.delete(h);
    },
    () => time,
  );
});

afterEach(() => {
  cleanup();
  __resetForTests();
});

// ---------------------------------------------------------------------------------------------------------

describe('replay = applying N events (AC14)', () => {
  const hand = recordedHand();
  const total = hand.events.length;

  it('the fixture is a full hand: Cleo folds preflop, Ana and Ben go to showdown', () => {
    expect(total).toBeGreaterThan(20);
    expect(hand.events.some((e) => e.type === 'action' && e.seat === CLEO && e.kind === 'fold')).toBe(true);
    expect(hand.events.filter((e) => e.type === 'showCards').map((e) => (e.type === 'showCards' ? e.seat : -1)).sort()).toEqual([0, 2]);
  });

  it('stepping forward N times gives the state of N events, for every N', () => {
    for (let n = 0; n <= total; n++) {
      const c = createReplayController(hand);
      for (let i = 0; i < n; i++) c.stepForward();
      expect(c.getSnapshot().index).toBe(n);
      expect(data(settled(c))).toEqual(data(reference(hand, n)));
    }
  });

  it('forward N+k then back k gives the state of N events', () => {
    for (const [n, k] of [
      [0, 1],
      [3, 2],
      [7, 5],
      [12, 1],
      [total - 4, 4],
      [total - 1, 1],
      [10, total - 10],
    ] as const) {
      const c = createReplayController(hand);
      for (let i = 0; i < n + k; i++) c.stepForward();
      for (let i = 0; i < k; i++) c.stepBack();
      expect(c.getSnapshot().index).toBe(n);
      // Back leaves nothing queued: the state is exactly that of N events without a flush.
      expect(c.store.getState().queue).toEqual([]);
      expect(c.store.getState().playing).toBeNull();
      expect(data(c.store)).toEqual(data(reference(hand, n)));
    }
  });

  it('seek(N) gives the state of N events, from anywhere', () => {
    const c = createReplayController(hand);
    for (const n of [total, 0, 5, 17, 3, total - 1, total]) {
      c.seek(n);
      expect(c.getSnapshot().index).toBe(n);
      expect(data(c.store)).toEqual(data(reference(hand, n)));
    }
    c.seek(total + 10);
    expect(c.getSnapshot().index).toBe(total);
    c.seek(-3);
    expect(c.getSnapshot().index).toBe(0);
  });

  it('with the director playing every step, forward N times ends in the state of N events', () => {
    const c = createReplayController(hand);
    const stop = c.start();
    for (let n = 1; n <= total; n++) {
      c.stepForward();
      frames(30, 50); // 1.5 s: longer than any step
      expect(c.store.getState().queue).toEqual([]);
      expect(c.store.getState().playing).toBeNull();
      expect(data(c.store)).toEqual(data(reference(hand, n)));
    }
    stop();
  });

  it('a step played by the director lasts its duration divided by the speed', () => {
    for (const speed of [0.5, 1, 2, 4] as const) {
      const c = createReplayController(hand);
      const stop = c.start();
      c.setSpeed(speed);
      c.stepForward(); // handStarted → newHand
      expect(c.store.getState().playing?.kind).toBe('newHand');
      const expected = STEP_MS.newHand / speed;
      frames(Math.floor(expected) - 2);
      expect(c.store.getState().playing?.kind).toBe('newHand');
      frames(4);
      expect(c.store.getState().playing).toBeNull();
      expect(c.store.getState().handNumber).toBe(1);
      stop();
    }
  });

  it('play runs to the end and stops; play again restarts from the beginning', () => {
    const c = createReplayController(hand);
    const stop = c.start();
    c.setSpeed(4);
    c.play();
    expect(c.getSnapshot().playing).toBe(true);
    frames(2000, 10);
    expect(c.getSnapshot().index).toBe(total);
    expect(c.getSnapshot().playing).toBe(false);
    expect(data(c.store)).toEqual(data(reference(hand, total)));

    c.play();
    expect(c.getSnapshot().index).toBe(0);
    frames(Math.ceil(PLAY_GAP_MS / 4) + 2);
    expect(c.getSnapshot().index).toBe(1);
    c.pause();
    frames(500, 10);
    expect(c.getSnapshot().index).toBe(1);
    expect(c.getSnapshot().playing).toBe(false);
    stop();
  });

  it('a manual step pauses playback', () => {
    const c = createReplayController(hand);
    const stop = c.start();
    c.play();
    c.stepForward();
    expect(c.getSnapshot().playing).toBe(false);
    stop();
  });

  it('useReplay exposes the controller state and re-renders on change', () => {
    const { result } = renderHook(() => useReplay(hand));
    expect(result.current.index).toBe(0);
    expect(result.current.total).toBe(total);
    expect(result.current.speed).toBe(1);
    act(() => result.current.stepForward());
    expect(result.current.index).toBe(1);
    act(() => result.current.setSpeed(2));
    expect(result.current.speed).toBe(2);
    act(() => result.current.seek(9));
    expect(result.current.index).toBe(9);
    act(() => result.current.stepBack());
    expect(result.current.index).toBe(8);
    expect(data(result.current.store)).toEqual(data(reference(hand, 8)));
  });
});

describe('what the viewer sees', () => {
  const hand = recordedHand();
  const total = hand.events.length;
  const cleoCards = parseCards(CLEO_HOLE.join(''));

  it('seats come from handStarted and players; mySeat is the viewer', () => {
    const c = createReplayController(hand);
    const s = c.store.getState();
    expect(s.mySeat).toBe(ME);
    expect(s.seats.map((v) => [v.seat, v.name, v.stack, v.avatarUrl])).toEqual([
      [0, 'Ana', 1000, '/api/avatars/0'],
      [1, 'Cleo', 1000, '/api/avatars/1'],
      [2, 'Ben', 1000, '/api/avatars/2'],
    ]);
    expect(s.cards).toEqual([]);
  });

  it("never holds another seat's unshown hole cards, at any step (and never reads `hole`)", () => {
    const c = createReplayController(hand);
    const shown = new Set<SeatIndex>();
    for (let n = 0; n <= total; n++) {
      c.seek(n);
      const e = hand.events[n - 1];
      if (e?.type === 'showCards') shown.add(e.seat);
      const s = c.store.getState();
      for (const card of s.cards) {
        const m = /^card:[^:]+:(\d+):[01]$/.exec(card.id);
        if (!m) continue; // board card
        const seat = Number(m[1]);
        if (seat === ME || shown.has(seat)) continue;
        expect(card.card).toBeNull();
        expect(card.faceUp).toBe(false);
      }
      for (const v of s.seats) {
        if (v.seat !== ME && !shown.has(v.seat)) expect(v.cardsVisible).toBeNull();
      }
      const cleo = s.cards.filter((x) => x.id.startsWith(`card:${HAND}:${CLEO}:`));
      expect(cleo.every((x) => x.card === null)).toBe(true);
      const everything = JSON.stringify(data(c.store));
      for (const card of cleoCards) {
        // Cleo's cards are not on the board in this hand, so they must not appear anywhere.
        expect(s.board).not.toContain(card);
        expect(everything).not.toContain(formatCard(card));
      }
    }
    expect(shown).toEqual(new Set([0, 2]));
  });

  it('my own cards and the shown cards are there', () => {
    const c = createReplayController(hand);
    c.seek(total);
    const s = c.store.getState();
    expect(s.myHole.map(formatCard)).toEqual(['As', '4c']);
    expect(s.seats.find((v) => v.seat === 0)?.cardsVisible?.map(formatCard)).toEqual(['Kh', 'Kd']);
    expect(s.seats.find((v) => v.seat === CLEO)?.folded).toBe(true);
    expect(s.board.map(formatCard)).toEqual(['Ks', '4d', '4h', '9c', '2s']);
  });

  it('the action list: one item per event with a log line, no card verdict line', () => {
    const items = replayLog(hand, null);
    expect(items[0]).toEqual({ eventIndex: 0, text: 'Hand #1', tone: 'info' });
    expect(items.some((i) => i.text === 'Cleo folds')).toBe(true);
    expect(items.some((i) => i.text.startsWith('You are dealt As 4c'))).toBe(true);
    expect(items.some((i) => /verif/i.test(i.text))).toBe(false);
    const idx = items.map((i) => i.eventIndex);
    expect(idx).toEqual([...idx].sort((a, b) => a - b));
    expect(new Set(idx).size).toBe(idx.length);
    expect(JSON.stringify(items)).not.toContain('7s');
    expect(JSON.stringify(items)).not.toContain('2d');
  });

  it('equity events from the record show as all-in equity', () => {
    const withEquity: ReplayHand = {
      ...hand,
      events: [
        ...hand.events.slice(0, 3),
        { type: 'equity', street: 'flop', equities: [{ seat: 0, win: 0.7, tie: 0.05 }, { seat: 2, win: 0.25, tie: 0.05 }] },
      ],
    };
    const c = createReplayController(withEquity);
    c.seek(4);
    expect(c.store.getState().allInEquity).toEqual({ 0: { win: 0.7, tie: 0.05 }, 2: { win: 0.25, tie: 0.05 } });
  });
});
