/**
 * Hand replayer page (W13, PLAN I-12): route `/history/:handId`.
 *
 * Loads the hand (`GET /api/hands/:id`, redacted for me by the server) and the game's settings (for the table
 * size), then replays the hand on the same 3D table as `TablePage`: Cards, Chips, DealerButton and one SeatHud
 * per player, in a store of its own (`useReplay`). No action bar, chat, sit buttons or host panel.
 */
import { formatCard } from '@poker/engine';
import type { GameSettings } from '@poker/protocol';
import { useEffect, useMemo, useRef, useState, type JSX } from 'react';
import { Link, useParams } from 'react-router';
import { api, ApiError } from '../api/client.js';
import { Cards } from '../table/Cards.js';
import { Chips } from '../table/Chips.js';
import { DealerButton, SeatHud } from '../table/SeatHud.js';
import { TableStoreProvider, useTable } from '../table/storeContext.js';
import { Table3D } from '../table/Table3D.js';
import {
  REPLAY_SPEEDS,
  replayLog,
  useReplay,
  type ReplayApi,
  type ReplayHand,
  type ReplayLogItem,
  type ReplaySpeed,
} from '../replayer/useReplay.js';
import '../replayer/replay.css';
import { usePageRise } from './usePageRise.js';

type Load =
  | { kind: 'loading' }
  | { kind: 'error'; status: number; message: string }
  | { kind: 'ok'; hand: ReplayHand; settings: GameSettings | null };

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function formatDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : dateFormat.format(d);
}

function errorText(e: unknown): string {
  if (e instanceof Error) return e.message;
  return 'Something went wrong';
}

export function HandReplay(): JSX.Element {
  const { handId = '' } = useParams();
  const rise = usePageRise<HTMLDivElement>();
  const [load, setLoad] = useState<Load>({ kind: 'loading' });

  useEffect(() => {
    const ctrl = new AbortController();
    setLoad({ kind: 'loading' });
    (async () => {
      try {
        const { hand } = await api<{ hand: ReplayHand }>(`/api/hands/${handId}`, { signal: ctrl.signal });
        let settings: GameSettings | null = null;
        try {
          const game = await api<{ settings: GameSettings }>(`/api/games/${hand.gameId}`, { signal: ctrl.signal });
          settings = game.settings ?? null;
        } catch {
          // Without the settings the table is drawn for nine seats; the replay itself does not need them.
        }
        if (!ctrl.signal.aborted) setLoad({ kind: 'ok', hand, settings });
      } catch (e: unknown) {
        if (ctrl.signal.aborted) return;
        setLoad({ kind: 'error', status: e instanceof ApiError ? e.status : 0, message: errorText(e) });
      }
    })();
    return () => ctrl.abort();
  }, [handId]);

  return (
    <div className="page stack replay-page" ref={rise}>
      {load.kind === 'loading' && (
        <>
          <h1>Hand replay</h1>
          <p className="muted">Loading the hand…</p>
        </>
      )}
      {load.kind === 'error' && (
        <>
          <h1>Hand replay</h1>
          <p role="alert" className="alert">
            {load.status === 403
              ? "You can only replay hands you played or games you host."
              : load.status === 404
                ? 'This hand does not exist.'
                : load.message}
          </p>
          <p>
            <Link to="/history">Back to history</Link>
          </p>
        </>
      )}
      {load.kind === 'ok' && <Replayer hand={load.hand} settings={load.settings} />}
    </div>
  );
}

function Replayer({ hand, settings }: { hand: ReplayHand; settings: GameSettings | null }): JSX.Element {
  const replay = useReplay(hand, settings);
  const log = useMemo(() => replayLog(hand, settings), [hand, settings]);
  const seats = useMemo(() => [...new Set(hand.players.map((p) => p.seat))].sort((a, b) => a - b), [hand]);

  return (
    <TableStoreProvider store={replay.store}>
      <header className="replay-header">
        <div className="replay-title">
          <h1>Hand #{hand.handNumber}</h1>
          <span className="badge badge-gold">Play money</span>
        </div>
        <p className="muted small">
          {formatDate(hand.startedAt)} · <Link to="/history">Back to history</Link>
        </p>
      </header>

      <div className="replay-layout">
        <div className="replay-stage">
          <Table3D>
            <Cards />
            <Chips />
            <DealerButton />
            {seats.map((n) => (
              <SeatHud key={n} seat={n} />
            ))}
          </Table3D>
          <BoardText />
        </div>

        <div className="replay-side stack">
          <Controls replay={replay} />
          <ActionList items={log} index={replay.index} onSeek={replay.seek} />
        </div>
      </div>
    </TableStoreProvider>
  );
}

function Controls({ replay }: { replay: ReplayApi }): JSX.Element {
  const { index, total, playing, speed } = replay;
  return (
    <section className="card replay-controls" aria-label="Replay controls">
      <div className="replay-buttons">
        <button type="button" className="btn" onClick={replay.stepBack} disabled={index === 0}>
          Step back
        </button>
        <button
          type="button"
          className="btn btn-primary replay-play"
          onClick={playing ? replay.pause : replay.play}
          disabled={total === 0}
        >
          {playing ? 'Pause' : 'Play'}
        </button>
        <button type="button" className="btn" onClick={replay.stepForward} disabled={index >= total}>
          Step forward
        </button>
      </div>
      <div className="replay-position">
        <label htmlFor="replay-position" className="sr-only">
          Position
        </label>
        <input
          id="replay-position"
          type="range"
          min={0}
          max={total}
          step={1}
          value={index}
          onChange={(e) => replay.seek(Number(e.target.value))}
        />
        <span className="mono small" data-testid="replay-step" aria-live="polite">
          Step {index} of {total}
        </span>
      </div>
      <label className="field-inline replay-speed small">
        <span>Speed</span>
        <select value={String(speed)} onChange={(e) => replay.setSpeed(Number(e.target.value) as ReplaySpeed)}>
          {REPLAY_SPEEDS.map((x) => (
            <option key={x} value={String(x)}>
              {x}×
            </option>
          ))}
        </select>
      </label>
    </section>
  );
}

function ActionList({
  items,
  index,
  onSeek,
}: {
  items: ReplayLogItem[];
  index: number;
  onSeek(i: number): void;
}): JSX.Element {
  let current = -1;
  items.forEach((it, k) => {
    if (it.eventIndex < index) current = k;
  });
  const listRef = useRef<HTMLOListElement>(null);
  useEffect(() => {
    const list = listRef.current;
    const item = current >= 0 ? (list?.children[current] as HTMLElement | undefined) : undefined;
    if (!list || !item) return;
    const top = item.offsetTop - list.offsetTop;
    if (top < list.scrollTop || top + item.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = Math.max(0, top - list.clientHeight / 2);
    }
  }, [current]);

  return (
    <section className="card replay-actions-card" aria-labelledby="replay-actions-heading">
      <h2 id="replay-actions-heading">Actions</h2>
      {items.length === 0 ? (
        <p className="muted small">No actions recorded.</p>
      ) : (
        <ol className="replay-actions" data-testid="replay-actions" ref={listRef}>
          {items.map((it, k) => (
            <li
              key={it.eventIndex}
              className={`replay-action replay-action-${it.tone}`}
              aria-current={k === current ? 'step' : undefined}
            >
              <button type="button" className="replay-action-button" onClick={() => onSeek(it.eventIndex + 1)}>
                {it.text}
              </button>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function BoardText(): JSX.Element {
  const board = useTable((s) => s.board);
  return (
    <div className="sr-only" data-testid="board" aria-label="Board">
      {board.map((c, i) => {
        const text = formatCard(c);
        return (
          <span key={i} className="sr-only" data-card={text}>
            {text}
          </span>
        );
      })}
    </div>
  );
}
