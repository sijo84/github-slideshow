/**
 * Hand history (W13, PLAN I-12): route `/history`.
 *
 * `GET /api/hands` (newest first, `before` cursor for "Load more"), grouped by game. Each hand links to its
 * replay. Finished games get "Verify whole game": the revealed seeds (`GET /api/games/:id/fairness`) are checked
 * against every hand record with `verifyGame`.
 */
import { formatPlayMoney } from '@poker/engine';
import { useCallback, useEffect, useMemo, useState, type JSX } from 'react';
import { Link } from 'react-router';
import { api, ApiError } from '../api/client.js';
import { verifyGame, type FairnessResponse, type HandVerification, type VerifiableHand } from '../table/verify.js';
import { usePageRise } from './usePageRise.js';
import './history.css';

/** `GET /api/hands` item (apps/server/src/routes/history.ts `HandSummary`). */
export interface HandSummary {
  id: string;
  gameId: string;
  gameName: string;
  handNumber: number;
  startedAt: string;
  endedAt: string;
  potTotal: number;
  myNet: number | null;
  winners: { seat: number; name: string; handName: string | null }[];
  board: number[];
}

type GameStatus = 'scheduled' | 'open' | 'running' | 'paused' | 'finished' | 'cancelled';

export const PAGE_SIZE = 50;

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function formatDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : dateFormat.format(d);
}

function errorText(e: unknown): string {
  if (e instanceof Error) return e.message;
  return 'Something went wrong';
}

/** +$120 / −$50 / $0 in play dollars. */
export function formatNet(net: number): string {
  if (net > 0) return `+${formatPlayMoney(net)}`;
  if (net < 0) return `−${formatPlayMoney(-net)}`;
  return formatPlayMoney(0);
}

function winnersText(h: HandSummary): string {
  if (h.winners.length === 0) return 'No winner recorded';
  const names = h.winners.map((w) => w.name || `Seat ${w.seat + 1}`).join(', ');
  const hands = [...new Set(h.winners.map((w) => w.handName).filter((x): x is string => !!x))];
  return hands.length > 0 ? `${names} · ${hands.join(', ')}` : `${names} · uncontested`;
}

interface GameGroup {
  gameId: string;
  gameName: string;
  hands: HandSummary[];
}

function groupByGame(hands: HandSummary[]): GameGroup[] {
  const groups = new Map<string, GameGroup>();
  for (const h of hands) {
    let g = groups.get(h.gameId);
    if (!g) {
      g = { gameId: h.gameId, gameName: h.gameName, hands: [] };
      groups.set(h.gameId, g);
    }
    g.hands.push(h);
  }
  return [...groups.values()];
}

export function History(): JSX.Element {
  const rise = usePageRise<HTMLDivElement>();
  const [hands, setHands] = useState<HandSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [statuses, setStatuses] = useState<Record<string, GameStatus>>({});

  useEffect(() => {
    const ctrl = new AbortController();
    api<{ hands: HandSummary[] }>(`/api/hands?limit=${PAGE_SIZE}`, { signal: ctrl.signal })
      .then((r) => {
        setHands(r.hands);
        setMore(r.hands.length === PAGE_SIZE);
      })
      .catch((e: unknown) => {
        if (!ctrl.signal.aborted) setError(errorText(e));
      });
    api<{ games: { id: string; status: GameStatus }[] }>('/api/games', { signal: ctrl.signal })
      .then((r) => setStatuses(Object.fromEntries(r.games.map((g) => [g.id, g.status]))))
      .catch(() => {
        // Without statuses the verify buttons are simply not offered.
      });
    return () => ctrl.abort();
  }, []);

  const loadMore = useCallback(async () => {
    const last = hands?.[hands.length - 1];
    if (!last) return;
    setLoadingMore(true);
    try {
      const r = await api<{ hands: HandSummary[] }>(
        `/api/hands?limit=${PAGE_SIZE}&before=${encodeURIComponent(last.startedAt)}`,
      );
      setHands((prev) => {
        const known = new Set((prev ?? []).map((h) => h.id));
        return [...(prev ?? []), ...r.hands.filter((h) => !known.has(h.id))];
      });
      setMore(r.hands.length === PAGE_SIZE);
    } catch (e: unknown) {
      setError(errorText(e));
    } finally {
      setLoadingMore(false);
    }
  }, [hands]);

  const groups = useMemo(() => groupByGame(hands ?? []), [hands]);

  return (
    <div className="page stack history-page" ref={rise}>
      <h1>History</h1>
      {error && (
        <p role="alert" className="alert">
          {error}
        </p>
      )}
      {hands === null && !error && <p className="muted">Loading your hands…</p>}
      {hands !== null && hands.length === 0 && (
        <div className="card history-empty">
          <p>No hands yet.</p>
          <p className="muted small">Hands you play show up here once they end, ready to replay.</p>
        </div>
      )}
      {hands !== null && hands.length > 0 && (
        <div className="stack" data-testid="history-list">
          {groups.map((g) => (
            <GameSection key={g.gameId} group={g} finished={statuses[g.gameId] === 'finished'} />
          ))}
        </div>
      )}
      {more && (
        <div className="row">
          <button type="button" className="btn" onClick={() => void loadMore()} disabled={loadingMore}>
            {loadingMore ? 'Loading…' : 'Load more'}
          </button>
        </div>
      )}
    </div>
  );
}

function GameSection({ group, finished }: { group: GameGroup; finished: boolean }): JSX.Element {
  const headingId = `history-game-${group.gameId}`;
  const first = group.hands[0];
  return (
    <section className="card history-game" aria-labelledby={headingId}>
      <div className="history-game-head">
        <h2 id={headingId}>{group.gameName}</h2>
        {first && <span className="muted small">{formatDate(first.startedAt)}</span>}
      </div>
      <ul className="history-hands">
        {group.hands.map((h) => (
          <li key={h.id}>
            <Link className="history-hand" to={`/history/${h.id}`}>
              <span className="history-hand-number">Hand #{h.handNumber}</span>
              <span className="history-hand-pot mono">Pot {formatPlayMoney(h.potTotal)}</span>
              {h.myNet === null ? (
                <span className="history-hand-net muted">Did not play</span>
              ) : (
                <span
                  className={`history-hand-net mono ${h.myNet > 0 ? 'history-net-up' : h.myNet < 0 ? 'history-net-down' : ''}`}
                >
                  {formatNet(h.myNet)}
                </span>
              )}
              <span className="history-hand-winner">{winnersText(h)}</span>
            </Link>
          </li>
        ))}
      </ul>
      {finished && <VerifyGame gameId={group.gameId} />}
    </section>
  );
}

type VerifyState =
  | { kind: 'idle' }
  | { kind: 'running' }
  | { kind: 'error'; message: string }
  | { kind: 'done'; results: HandVerification[] };

function VerifyGame({ gameId }: { gameId: string }): JSX.Element {
  const [state, setState] = useState<VerifyState>({ kind: 'idle' });

  const run = async (): Promise<void> => {
    setState({ kind: 'running' });
    try {
      const fairness = await api<FairnessResponse>(`/api/games/${gameId}/fairness`);
      const hands = await Promise.all(
        fairness.hands.map((f) => api<{ hand: VerifiableHand }>(`/api/hands/${f.handId}`).then((r) => r.hand)),
      );
      setState({ kind: 'done', results: verifyGame(fairness, hands) });
    } catch (e: unknown) {
      if (e instanceof ApiError && e.status === 409) {
        setState({ kind: 'error', message: 'Seeds are revealed when the game ends.' });
      } else {
        setState({ kind: 'error', message: errorText(e) });
      }
    }
  };

  return (
    <div className="history-verify stack-sm">
      <div className="row">
        <button type="button" className="btn btn-sm" onClick={() => void run()} disabled={state.kind === 'running'}>
          {state.kind === 'running' ? 'Verifying…' : 'Verify whole game'}
        </button>
      </div>
      {state.kind === 'error' && (
        <p className="alert alert-info small" role="status">
          {state.message}
        </p>
      )}
      {state.kind === 'done' && (
        <ul className="history-verify-list" data-testid="verify-result" aria-label="Verification results">
          {state.results.length === 0 && <li className="muted small">No hands to verify.</li>}
          {state.results.map((r) => (
            <li key={r.handNumber} className={r.ok ? 'history-verify-ok' : 'history-verify-bad'}>
              <span aria-hidden="true">{r.ok ? '✓' : '✗'}</span>{' '}
              <span>
                Hand #{r.handNumber}: {r.ok ? 'verified' : (r.problem ?? 'failed')}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
