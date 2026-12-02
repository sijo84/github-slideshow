import { useEffect, useRef, useState, type JSX } from 'react';
import { Link, useParams } from 'react-router';
import { formatPlayMoney } from '@poker/engine';
import { api, ApiError } from '../api/client.js';
import { formatStart } from './Lobby.js';
import { usePageRise } from './usePageRise.js';
import { formatSigned, signClass } from './Wallet.js';
import './wallet.css';

/** Response of GET /api/games/:id/settlement (routes/games.ts). `from`/`to` are user ids. */
interface SettlementResponse {
  nets: { userId: string; name: string; net: number }[];
  transfers: { from: string; to: string; chips: number }[];
  text: string;
}
/** The part of GET /api/games/:id this page reads. */
interface GameInfo {
  id: string;
  name: string;
  startsAt: string;
}

type LoadState =
  | { kind: 'loading' }
  | { kind: 'error'; status: number; message: string }
  | { kind: 'ok'; game: GameInfo; settlement: SettlementResponse };

export const SETTLEMENT_NOTICE = 'Play money only. Settle any real-money arrangements among yourselves, outside this app.';
export const NOBODY_OWES = 'Nobody owes anything.';

/** A friendly message for the error statuses the money pages can get. */
export function moneyErrorText(status: number, message: string): string {
  if (status === 403) return "You don't have access to this game.";
  if (status === 404) return 'This game does not exist.';
  if (status === 409) return 'The results are not final yet. Come back when the game has ended.';
  return message;
}

export function moneyErrorTitle(status: number): string {
  if (status === 403) return 'No access';
  if (status === 404) return 'Game not found';
  if (status === 409) return 'Not final yet';
  return 'Something went wrong';
}

function transferLines(s: SettlementResponse): string[] {
  const names = new Map(s.nets.map((n) => [n.userId, n.name]));
  const nameOf = (id: string): string => names.get(id) ?? 'Unknown player';
  return s.transfers.map((t) => `${nameOf(t.from)} owes ${nameOf(t.to)} ${formatPlayMoney(t.chips)}`);
}

/** The clipboard text: game name, date, the nets, the transfers, the notice. */
export function summaryText(game: GameInfo, s: SettlementResponse): string {
  const lines = transferLines(s);
  return [
    `${game.name} (${formatStart(game.startsAt)})`,
    '',
    'Results in play money:',
    ...s.nets.map((n) => `${n.name}: ${formatSigned(n.net)}`),
    '',
    'Who owes whom:',
    ...(lines.length === 0 ? [NOBODY_OWES] : lines),
    '',
    SETTLEMENT_NOTICE,
  ].join('\n');
}

export function Settlement(): JSX.Element {
  const { gameId = '' } = useParams();
  const rise = usePageRise<HTMLDivElement>();
  const [state, setState] = useState<LoadState>({ kind: 'loading' });

  useEffect(() => {
    const ctrl = new AbortController();
    setState({ kind: 'loading' });
    Promise.all([
      api<SettlementResponse>(`/api/games/${gameId}/settlement`, { signal: ctrl.signal }),
      api<GameInfo>(`/api/games/${gameId}`, { signal: ctrl.signal }),
    ])
      .then(([settlement, game]) => setState({ kind: 'ok', game, settlement }))
      .catch((e: unknown) => {
        if (ctrl.signal.aborted) return;
        setState({
          kind: 'error',
          status: e instanceof ApiError ? e.status : 0,
          message: e instanceof Error ? e.message : 'Something went wrong',
        });
      });
    return () => ctrl.abort();
  }, [gameId]);

  return (
    <div className="page settlement-page stack" ref={rise}>
      {state.kind === 'loading' && (
        <>
          <h1>Settle up</h1>
          <p className="muted">Loading settlement…</p>
        </>
      )}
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
      {state.kind === 'ok' && <SettlementView game={state.game} settlement={state.settlement} />}
    </div>
  );
}

function SettlementView({ game, settlement }: { game: GameInfo; settlement: SettlementResponse }): JSX.Element {
  const lines = transferLines(settlement);
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle');
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (resetTimer.current !== null) clearTimeout(resetTimer.current);
    },
    [],
  );

  const onCopy = async (): Promise<void> => {
    try {
      if (typeof navigator === 'undefined' || !navigator.clipboard) throw new Error('No clipboard');
      await navigator.clipboard.writeText(summaryText(game, settlement));
      setCopy('copied');
      if (resetTimer.current !== null) clearTimeout(resetTimer.current);
      resetTimer.current = setTimeout(() => setCopy('idle'), 3000);
    } catch {
      setCopy('failed');
    }
  };

  return (
    <>
      <div className="row money-header">
        <h1>Settle up: {game.name}</h1>
        <span className="badge badge-gold">play money</span>
      </div>
      <p className="muted">
        <time dateTime={game.startsAt}>{formatStart(game.startsAt)}</time>
      </p>

      <section className="card" aria-labelledby="nets-heading">
        <h2 id="nets-heading">Results</h2>
        {settlement.nets.length === 0 ? (
          <p className="muted">Nobody played in this game.</p>
        ) : (
          <div className="table-wrap">
            <table className="table settlement-table" data-testid="settlement-nets">
              <thead>
                <tr>
                  <th scope="col">Player</th>
                  <th scope="col">Net (play money)</th>
                </tr>
              </thead>
              <tbody>
                {settlement.nets.map((n) => (
                  <tr key={n.userId}>
                    <td>{n.name}</td>
                    <td className={signClass(n.net)}>{formatSigned(n.net)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card stack-sm" aria-labelledby="transfers-heading">
        <h2 id="transfers-heading">Who owes whom</h2>
        {lines.length === 0 ? (
          <p data-testid="settlement-transfers">{NOBODY_OWES}</p>
        ) : (
          <ul className="money-list" data-testid="settlement-transfers">
            {lines.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        )}
        <div className="row">
          <button type="button" className="btn btn-primary" onClick={() => void onCopy()}>
            Copy summary
          </button>
          <span role="status" className="muted small">
            {copy === 'copied' ? 'Copied' : ''}
          </span>
        </div>
        {copy === 'failed' && (
          <div className="stack-sm">
            <p role="alert" className="alert">
              Could not copy automatically. Select the text below and copy it.
            </p>
            <textarea
              className="settlement-copy-fallback"
              readOnly
              aria-label="Settlement summary"
              value={summaryText(game, settlement)}
            />
          </div>
        )}
      </section>

      <p className="alert alert-info">{SETTLEMENT_NOTICE}</p>
      <p>
        <Link to={`/results/${game.id}`}>See the results</Link>
      </p>
    </>
  );
}
