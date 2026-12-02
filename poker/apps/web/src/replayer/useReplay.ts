/**
 * Hand replayer (W13, PLAN I-12).
 *
 * A recorded hand (`GET /api/hands/:id`, already redacted for the viewer by the server) is fed, event by event,
 * into its own table store from `createTableStore()`, so the very same table components can draw it.
 *
 * - `index` counts the events applied (0..total).
 * - Forward: the current step (if any) is finished at once, then the next event is applied with `animate: true`
 *   and the replay director plays it (its duration scaled by the speed).
 * - Back / seek: `reset()`, seed the seats again, re-apply events `0..target−1` with `animate: false`. The state
 *   is then exactly that of `target` events (no extra animation).
 * - Play: after each step has played, wait a short beat (scaled by the speed), then step forward; stops at the end.
 *
 * Nothing here reads `hand.hole`: the cards on display come only from the (redacted) events, exactly as in live play.
 */
import type { BlindLevel, Card, HandEvent, SeatIndex } from '@poker/engine';
import type { GameSettings, SeatView } from '@poker/protocol';
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type { StoreApi } from 'zustand';
import { linear, tween, type TweenHandle } from '../anim/tween.js';
import type { TableData, TableState } from '../table/types.js';
import { createTableStore } from '../table/useTableStore.js';

/** `GET /api/hands/:id` → `{ hand }` (apps/server/src/routes/history.ts `RedactedHand`). */
export interface ReplayHand {
  handId: string;
  gameId: string;
  handNumber: number;
  startedAt: string;
  endedAt: string;
  board: Card[];
  playerIds: Record<SeatIndex, string>;
  events: HandEvent[];
  /** Only the viewer's own seat. The replayer never reads it (the events carry everything it may show). */
  hole: Record<SeatIndex, Card[]>;
  mySeat: SeatIndex | null;
  players: { seat: SeatIndex; userId: string; name: string; avatarUrl: string }[];
}

export const REPLAY_SPEEDS = [0.5, 1, 2, 4] as const;
export type ReplaySpeed = (typeof REPLAY_SPEEDS)[number];

/** Pause between two events while playing, at 1× (ms). */
export const PLAY_GAP_MS = 420;

export interface ReplayApi {
  store: StoreApi<TableState>;
  index: number;
  total: number;
  playing: boolean;
  speed: ReplaySpeed;
  play(): void;
  pause(): void;
  stepForward(): void;
  stepBack(): void;
  seek(i: number): void;
  setSpeed(x: ReplaySpeed): void;
}

/** One entry of the action list: an event that writes at least one hand-log line. */
export interface ReplayLogItem {
  /** Index of the event in `hand.events`; the item is current while `index === eventIndex + 1` (or later). */
  eventIndex: number;
  text: string;
  tone: 'info' | 'good' | 'bad';
}

type HandStarted = Extract<HandEvent, { type: 'handStarted' }>;

function handStartedOf(hand: ReplayHand): HandStarted | undefined {
  return hand.events.find((e): e is HandStarted => e.type === 'handStarted');
}

function levelFor(hs: HandStarted | undefined, settings: GameSettings | null): BlindLevel | null {
  if (!hs) return settings?.levels[0] ?? null;
  const st = hs.stakes;
  const found = settings?.levels.find(
    (l) => l.smallBlind === st.smallBlind && l.bigBlind === st.bigBlind && l.ante === st.ante && l.anteKind === st.anteKind,
  );
  return found ?? { level: 1, durationMinutes: 0, ...st };
}

/**
 * The table data a replay starts from (before any event): the hand's seats with names and avatars from
 * `players`, stacks from `handStarted`, nobody holding cards. `mySeat` is the viewer's seat (null for a host
 * who did not play).
 */
export function replaySeed(hand: ReplayHand, settings: GameSettings | null): Partial<TableData> {
  const hs = handStartedOf(hand);
  const bySeat = new Map<SeatIndex, SeatView>();
  const player = (seat: SeatIndex) => hand.players.find((p) => p.seat === seat);
  const add = (seat: SeatIndex, playerId: string, stack: number): void => {
    const p = player(seat);
    bySeat.set(seat, {
      seat,
      playerId,
      name: p?.name || `Seat ${seat + 1}`,
      avatarUrl: p?.avatarUrl ?? null,
      stack,
      bet: 0,
      folded: false,
      allIn: false,
      sittingOut: false,
      connected: true,
      cardsVisible: null,
      hasCards: false,
    });
  };
  for (const s of hs?.seats ?? []) add(s.seat, s.playerId, s.stack);
  for (const p of hand.players) if (!bySeat.has(p.seat)) add(p.seat, p.userId, 0);
  const seats = [...bySeat.values()].sort((a, b) => a.seat - b.seat);
  return {
    gameId: hand.gameId,
    settings,
    status: 'running',
    level: levelFor(hs, settings),
    seats,
    mySeat: hand.mySeat,
  };
}

/** A store for replaying `hand` (no live card-proof verdicts: history carries no card proofs). */
export function createReplayStore(): StoreApi<TableState> {
  return createTableStore({ verifyCards: false });
}

/** Puts `store` in the state of exactly the first `count` events of `hand` (no animation). */
export function rebuild(store: StoreApi<TableState>, hand: ReplayHand, settings: GameSettings | null, count: number): void {
  const st = store.getState();
  st.reset();
  store.setState({ ...replaySeed(hand, settings), animate: false });
  const n = Math.max(0, Math.min(count, hand.events.length));
  for (let i = 0; i < n; i++) store.getState().applyEvent(hand.events[i]!);
  store.setState({ animate: true });
}

/** The action list: every event that writes a hand-log line, with that line (several lines are joined). */
export function replayLog(hand: ReplayHand, settings: GameSettings | null): ReplayLogItem[] {
  const store = createReplayStore();
  rebuild(store, hand, settings, 0);
  store.setState({ animate: false });
  const items: ReplayLogItem[] = [];
  let lastId = 0;
  hand.events.forEach((e, i) => {
    store.getState().applyEvent(e);
    const fresh = store.getState().handLog.filter((l) => l.id > lastId);
    if (fresh.length === 0) return;
    lastId = fresh[fresh.length - 1]!.id;
    const tone = fresh.find((l) => l.tone !== 'info')?.tone ?? 'info';
    items.push({ eventIndex: i, text: fresh.map((l) => l.text).join(' · '), tone });
  });
  return items;
}

interface Snapshot {
  index: number;
  playing: boolean;
  speed: ReplaySpeed;
}

export interface ReplayController {
  store: StoreApi<TableState>;
  total: number;
  getSnapshot(): Snapshot;
  subscribe(listener: () => void): () => void;
  /** Starts the replay director (plays queued steps); returns its stop function. */
  start(): () => void;
  play(): void;
  pause(): void;
  stepForward(): void;
  stepBack(): void;
  seek(i: number): void;
  setSpeed(x: ReplaySpeed): void;
}

let controllerSeq = 0;

/** The replayer without React: a store, the position in the event list, and a director that honours the speed. */
export function createReplayController(hand: ReplayHand, settings: GameSettings | null = null): ReplayController {
  const store = createReplayStore();
  const total = hand.events.length;
  const uid = ++controllerSeq;
  let snap: Snapshot = { index: 0, playing: false, speed: 1 };
  const listeners = new Set<() => void>();
  rebuild(store, hand, settings, 0);

  const emit = (patch: Partial<Snapshot>): void => {
    snap = { ...snap, ...patch };
    for (const l of [...listeners]) l();
  };

  // ---- director state (only while started)
  let running = false;
  let pumping = false;
  let waitingFor: number | null = null;
  let stepHandle: TweenHandle | null = null;
  let gapHandle: TweenHandle | null = null;
  let unsubscribeStore: (() => void) | null = null;

  const cancelGap = (): void => {
    gapHandle?.cancel();
    gapHandle = null;
  };

  /** Applies the next event (after finishing whatever is still playing). */
  const advance = (): void => {
    if (snap.index >= total) return;
    store.getState().flush();
    store.getState().applyEvent(hand.events[snap.index]!);
    emit({ index: snap.index + 1 });
  };

  const scheduleNext = (): void => {
    if (!running || !snap.playing || gapHandle !== null) return;
    if (snap.index >= total) {
      emit({ playing: false });
      return;
    }
    gapHandle = tween({
      id: `replay:${uid}:gap`,
      from: 0,
      to: 1,
      durationMs: PLAY_GAP_MS / snap.speed,
      ease: linear,
      onUpdate() {},
      onDone() {
        gapHandle = null;
        if (!running || !snap.playing) return;
        advance();
        pump();
      },
    });
  };

  const wait = (id: number, durationMs: number): void => {
    waitingFor = id;
    stepHandle = tween({
      id: `replay:${uid}:step:${id}`,
      from: 0,
      to: 1,
      durationMs,
      ease: linear,
      onUpdate() {},
      onDone() {
        if (waitingFor !== id) return;
        waitingFor = null;
        stepHandle = null;
        if (running) store.getState().consume(id);
        pump();
      },
    });
  };

  function pump(): void {
    if (!running || pumping) return;
    pumping = true;
    try {
      for (;;) {
        const s = store.getState();
        if (waitingFor !== null) {
          if (s.playing?.id === waitingFor) return;
          // Consumed or dropped elsewhere (flush, rebuild): stop waiting for it.
          stepHandle?.cancel();
          stepHandle = null;
          waitingFor = null;
        }
        if (s.playing) {
          wait(s.playing.id, s.playing.durationMs / snap.speed);
          return;
        }
        const head = s.queue[0];
        if (!head) {
          scheduleNext();
          return;
        }
        s.begin(head.id);
        const playing = store.getState().playing;
        if (playing?.id !== head.id) return;
        const ms = playing.durationMs / snap.speed;
        if (ms <= 0) {
          store.getState().consume(head.id);
          continue;
        }
        wait(head.id, ms);
        return;
      }
    } finally {
      pumping = false;
    }
  }

  const stopPlaying = (): void => {
    cancelGap();
    if (snap.playing) emit({ playing: false });
  };

  const goTo = (target: number): void => {
    cancelGap();
    const t = Math.max(0, Math.min(total, Math.round(target)));
    rebuild(store, hand, settings, t);
    emit({ index: t });
  };

  return {
    store,
    total,
    getSnapshot: () => snap,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    start() {
      running = true;
      unsubscribeStore = store.subscribe(() => pump());
      pump();
      return () => {
        running = false;
        unsubscribeStore?.();
        unsubscribeStore = null;
        waitingFor = null;
        stepHandle?.cancel();
        stepHandle = null;
        cancelGap();
      };
    },
    play() {
      if (snap.playing) return;
      if (snap.index >= total) goTo(0);
      emit({ playing: true });
      pump();
    },
    pause: stopPlaying,
    stepForward() {
      stopPlaying();
      advance();
    },
    stepBack() {
      stopPlaying();
      if (snap.index > 0) goTo(snap.index - 1);
    },
    seek(i) {
      stopPlaying();
      goTo(i);
    },
    setSpeed(x) {
      if (!REPLAY_SPEEDS.includes(x)) return;
      emit({ speed: x });
    },
  };
}

/** React binding of `createReplayController`: one controller (and store) per hand. */
export function useReplay(hand: ReplayHand, settings: GameSettings | null = null): ReplayApi {
  const ctrl = useMemo(() => createReplayController(hand, settings), [hand, settings]);
  useEffect(() => ctrl.start(), [ctrl]);
  const snap = useSyncExternalStore(ctrl.subscribe, ctrl.getSnapshot, ctrl.getSnapshot);
  return {
    store: ctrl.store,
    index: snap.index,
    total: ctrl.total,
    playing: snap.playing,
    speed: snap.speed,
    play: ctrl.play,
    pause: ctrl.pause,
    stepForward: ctrl.stepForward,
    stepBack: ctrl.stepBack,
    seek: ctrl.seek,
    setSpeed: ctrl.setSpeed,
  };
}
