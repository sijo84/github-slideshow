import { useEffect, useState, type JSX } from 'react';
import { Link, useParams } from 'react-router';
import { formatPlayMoney } from '@poker/engine';
import type { ResultEntry } from '@poker/protocol';
import { api, ApiError } from '../api/client.js';
import { usePageRise } from './usePageRise.js';
import { moneyErrorText, moneyErrorTitle } from './Settlement.js';
import { formatSigned, signClass } from './Wallet.js';
import './wallet.css';

/** The part of GET /api/games/:id this page reads. */
interface GameInfo {
  id: string;
  name: string;
  settings: { kind: 'cash' | 'tournament' };
}
interface SettlementNets {
  nets: { userId: string; net: number }[];
}

interface Row extends ResultEntry {
  /** Cash games: the player's net from the settlement route, or null if it could not be loaded. */
  net: number | null;
}

type LoadState =
  | { kind: 'loading' }
  | { kind: 'error'; status: number; message: string }
  | { kind: 'ok'; game: GameInfo; rows: Row[] };

function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

export function Results(): JSX.Element {
  const { gameId = '' } = useParams();
  const rise = usePageRise<HTMLDivElement>();
  const [state, setState] = useState<LoadState>({ kind: 'loading' });

  useEffect(() => {
    const ctrl = new AbortController();
    const { signal } = ctrl;
    setState({ kind: 'loading' });
    (async () => {
      const [res, game] = await Promise.all([
        api<{ results: ResultEntry[] }>(`/api/games/${gameId}/results`, { signal }),
        api<GameInfo>(`/api/games/${gameId}`, { signal }),
      ]);
      const nets = new Map<string, number>();
      // The results route has no net for cash games (prize is always 0); read it from the settlement.
      if (game.settings.kind === 'cash' && res.results.length > 0) {
        try {
          const s = await api<SettlementNets>(`/api/games/${gameId}/settlement`, { signal });
          for (const n of s.nets) nets.set(n.userId, n.net);
        } catch {
          // Not final yet or unavailable: the rows show "–" for the net.
        }
      }
      const rows = [...res.results]
        .sort((a, b) => a.place - b.place)
        .map((r) => ({ ...r, net: nets.get(r.userId) ?? null }));
      if (!signal.aborted) setState({ kind: 'ok', game, rows });
    })().catch((e: unknown) => {
      if (signal.aborted) return;
      setState({
        kind: 'error',
        status: e instanceof ApiError ? e.status : 0,
        message: e instanceof Error ? e.message : 'Something went wrong',
      });
    });
    return () => ctrl.abort();
  }, [gameId]);

  return (
    <div className="page results-page stack" ref={rise}>
      {state.kind !== 'error' && (
        <div className="row money-header">
          <h1>Results</h1>
          <span className="badge badge-gold">play money</span>
        </div>
      )}
      {state.kind === 'loading' && <p className="muted">Loading results…</p>}
      {state.kind === 'error' && (
        <>
          <h1>{moneyErrorTitle(state.status)}</h1>
          <p role="alert" className="alert">
            {moneyErrorText(state.status, state.message)}
          </p>
          <p>
            <Link to={gameId ? `/games/${gameId}` : '/'}>Back to the game</Link>
          </p>
        </>
      )}
      {state.kind === 'ok' && (
        <>
          <p className="muted">
            {state.game.name} · {state.game.settings.kind === 'tournament' ? 'Tournament' : 'Cash game'}
          </p>
          <section className="card" aria-label="Final standings">
            {state.rows.length === 0 ? (
              <p className="muted" data-testid="results-list">
                No results yet.
              </p>
            ) : (
              <ol className="money-list" data-testid="results-list">
                {state.rows.map((r) => (
                  <li key={r.userId} data-testid={`result-${r.place}`}>
                    <span className="result-main">
                      <span className="result-place">{ordinal(r.place)}</span>
                      <span className="money-label">{r.name}</span>
                    </span>
                    {state.game.settings.kind === 'tournament' ? (
                      <span className="money-amount">
                        <span className="muted small">Prize </span>
                        {formatPlayMoney(r.prize)}
                      </span>
                    ) : r.net === null ? (
                      <span className="money-amount muted">–</span>
                    ) : (
                      <span className={signClass(r.net)}>{formatSigned(r.net)}</span>
                    )}
                  </li>
                ))}
              </ol>
            )}
          </section>
          <p>
            <Link className="btn btn-primary" to={`/settle/${state.game.id}`}>
              Settle up
            </Link>
          </p>
        </>
      )}
    </div>
  );
}
