import { useEffect, useState, type JSX } from 'react';
import { formatPlayMoney } from '@poker/engine';
import { api, ApiError } from '../api/client.js';
import { easeOutCubic, useTween } from '../anim/tween.js';
import { formatStart } from './Lobby.js';
import { usePageRise } from './usePageRise.js';
import './wallet.css';

/** Response of GET /api/wallet (routes/wallet.ts). */
export interface WalletEntry {
  id: number;
  amount: number;
  reason: string;
  createdAt: string;
}
interface WalletResponse {
  balance: number;
  entries: WalletEntry[];
}

type LoadState = { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'ok'; wallet: WalletResponse };

export const WALLET_BANNER = 'Play money: these dollars cannot be bought, sold or withdrawn.';

const REASONS: Record<string, string> = {
  signup: 'Welcome chips',
  'host grant': 'Chips from the host',
  'buy-in': 'Bought in to a game',
  'cash-out': 'Cashed out from a game',
  prize: 'Tournament prize',
};

/** A ledger reason in plain language. */
export function reasonText(reason: string): string {
  const known = REASONS[reason];
  if (known !== undefined) return known;
  const hand = /^hand (\d+)$/.exec(reason);
  if (hand) return `Hand #${hand[1] ?? ''}`;
  return reason === '' ? 'Other' : reason.charAt(0).toUpperCase() + reason.slice(1);
}

/** Signed play dollars: "+$1,250", "-$300", "$0". Integers only (formatPlayMoney throws otherwise). */
export function formatSigned(chips: number): string {
  return chips > 0 ? `+${formatPlayMoney(chips)}` : formatPlayMoney(chips);
}

export function signClass(chips: number): string {
  return chips > 0 ? 'money-amount money-pos' : chips < 0 ? 'money-amount money-neg' : 'money-amount';
}

export function Wallet(): JSX.Element {
  const rise = usePageRise<HTMLDivElement>();
  const [state, setState] = useState<LoadState>({ kind: 'loading' });

  useEffect(() => {
    const ctrl = new AbortController();
    api<WalletResponse>('/api/wallet', { signal: ctrl.signal })
      .then((wallet) => setState({ kind: 'ok', wallet }))
      .catch((e: unknown) => {
        if (ctrl.signal.aborted) return;
        setState({ kind: 'error', message: e instanceof ApiError || e instanceof Error ? e.message : 'Something went wrong' });
      });
    return () => ctrl.abort();
  }, []);

  const balance = state.kind === 'ok' ? state.wallet.balance : 0;
  // Counts up from 0 once the balance has loaded (the first render equals the target, 0).
  const shown = useTween(balance, { id: 'wallet:balance', durationMs: 700, ease: easeOutCubic });

  return (
    <div className="page wallet-page stack" ref={rise}>
      <div className="row money-header">
        <h1>Wallet</h1>
        <span className="badge badge-gold">play money</span>
      </div>
      <p className="alert alert-info">{WALLET_BANNER}</p>

      {state.kind === 'loading' && <p className="muted">Loading wallet…</p>}
      {state.kind === 'error' && (
        <p role="alert" className="alert">
          {state.message}
        </p>
      )}
      {state.kind === 'ok' && (
        <>
          <section className="card stack-sm" aria-labelledby="balance-heading">
            <h2 id="balance-heading">Balance</h2>
            <p className="wallet-balance" data-testid="wallet-balance" data-amount={state.wallet.balance}>
              {formatPlayMoney(Math.round(shown))}
            </p>
            <p className="muted small">Play money. You get chips at sign-up and from game hosts.</p>
          </section>

          <section className="card" aria-labelledby="ledger-heading">
            <h2 id="ledger-heading">Activity</h2>
            <div data-testid="wallet-ledger">
            {state.wallet.entries.length === 0 ? (
              <p className="muted">No wallet activity yet.</p>
            ) : (
              <ul className="money-list">
                {state.wallet.entries.map((e) => (
                  <li key={e.id}>
                    <span className="money-label">
                      <span>{reasonText(e.reason)}</span>{' '}
                      <time className="muted small" dateTime={e.createdAt}>
                        {formatStart(e.createdAt)}
                      </time>
                    </span>
                    <span className={signClass(e.amount)}>{formatSigned(e.amount)}</span>
                  </li>
                ))}
              </ul>
            )}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
