import { useEffect, useId, useState, type JSX } from 'react';
import { Link, useParams } from 'react-router';
import { formatPlayMoney } from '@poker/engine';
import { api, ApiError } from '../api/client.js';
import { usePageRise } from './usePageRise.js';
import './stats.css';

/** Response of GET /api/stats/:userId (apps/server/src/routes/stats.ts). */
export interface PlayerStats {
  hands: number;
  vpip: number;
  pfr: number;
  af: number;
  wtsd: number;
  wonAtShowdown: number;
  netChips: number;
}
export interface StatsResponse {
  user: { id: string; displayName: string; avatarUrl: string };
  stats: PlayerStats;
  tournamentsPlayed: number;
  tournamentsWon: number;
  scope: 'all' | 'shared';
}

type LoadState =
  | { kind: 'loading' }
  | { kind: 'ready'; data: StatsResponse }
  | { kind: 'error'; status: number | null; message: string };

const NO_VALUE = '–';

const count = (n: number): string => n.toLocaleString('en-US');

/** Whole-number percentage of a 0..1 fraction, or "–" when no hands stand behind it. */
export function formatPercent(fraction: number, hasHands: boolean): string {
  if (!hasHands || !Number.isFinite(fraction)) return NO_VALUE;
  return `${Math.round(fraction * 100)}%`;
}

/** Aggression factor to one decimal, or "–" when there are no hands. */
export function formatFactor(af: number, hasHands: boolean): string {
  if (!hasHands || !Number.isFinite(af)) return NO_VALUE;
  return af.toFixed(1);
}

/** Signed play dollars: "+$1,250", "-$300", "$0". */
export function formatSignedMoney(chips: number): string {
  const n = Math.round(chips);
  return n > 0 ? `+${formatPlayMoney(n)}` : formatPlayMoney(n);
}

interface Tile {
  key: string;
  label: string;
  value: string;
  tone?: 'up' | 'down';
  /** Plain-language explanation, reachable by keyboard and screen reader. */
  explain?: { summary: string; text: string };
}

function tilesFor(data: StatsResponse): Tile[] {
  const s = data.stats;
  const has = s.hands > 0;
  const net = Math.round(s.netChips);
  return [
    { key: 'hands', label: 'Hands played', value: count(s.hands) },
    {
      key: 'vpip',
      label: 'Voluntarily put chips in (VPIP)',
      value: formatPercent(s.vpip, has),
      explain: {
        summary: 'What is VPIP?',
        text: 'How often they chose to put chips in before the flop by calling or raising. Paying the blinds does not count. Higher means they play more hands.',
      },
    },
    {
      key: 'pfr',
      label: 'Raised before the flop (PFR)',
      value: formatPercent(s.pfr, has),
      explain: {
        summary: 'What is PFR?',
        text: 'How often they raised before the flop. A PFR close to VPIP means they usually raise rather than just call.',
      },
    },
    {
      key: 'af',
      label: 'Aggression factor (AF)',
      value: formatFactor(s.af, has),
      explain: {
        summary: 'What is AF?',
        text: 'After the flop: bets and raises divided by calls. Above 1 means they bet and raise more often than they call; below 1 means they mostly call.',
      },
    },
    {
      key: 'wtsd',
      label: 'Went to showdown (WTSD)',
      value: formatPercent(s.wtsd, has),
      explain: {
        summary: 'What is WTSD?',
        text: 'Of the hands where they saw the flop, how often they stayed in until the cards were shown. High means they rarely fold once they see a flop.',
      },
    },
    { key: 'wonAtShowdown', label: 'Won at showdown', value: formatPercent(s.wonAtShowdown, has) },
    {
      key: 'netChips',
      label: 'Net winnings',
      value: formatSignedMoney(net),
      ...(net > 0 ? { tone: 'up' as const } : net < 0 ? { tone: 'down' as const } : {}),
    },
    { key: 'tournamentsWon', label: 'Tournaments won', value: count(data.tournamentsWon) },
    { key: 'tournamentsPlayed', label: 'Tournaments played', value: count(data.tournamentsPlayed) },
  ];
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const letters = parts.slice(0, 2).map((p) => p.charAt(0).toUpperCase());
  return letters.join('') || '?';
}

function StatTile({ tile }: { tile: Tile }): JSX.Element {
  const uid = useId();
  const explainId = `${uid}-explain`;
  return (
    <li className="card stat-tile" data-testid={`stat-${tile.key}`}>
      <span className="stat-label muted small">{tile.label}</span>
      <span className={`stat-value mono${tile.tone ? ` stat-${tile.tone}` : ''}`}>{tile.value}</span>
      {tile.explain && (
        <details className="stat-explain">
          <summary aria-describedby={explainId}>{tile.explain.summary}</summary>
          <p id={explainId} className="small">
            {tile.explain.text}
          </p>
        </details>
      )}
    </li>
  );
}

export function Stats(): JSX.Element {
  const { userId = '' } = useParams();
  const rise = usePageRise<HTMLDivElement>();
  const [state, setState] = useState<LoadState>({ kind: 'loading' });

  useEffect(() => {
    const ctrl = new AbortController();
    setState({ kind: 'loading' });
    api<StatsResponse>(`/api/stats/${encodeURIComponent(userId)}`, { signal: ctrl.signal })
      .then((data) => {
        if (!ctrl.signal.aborted) setState({ kind: 'ready', data });
      })
      .catch((e: unknown) => {
        if (ctrl.signal.aborted) return;
        const status = e instanceof ApiError ? e.status : null;
        const message = e instanceof Error ? e.message : 'Something went wrong';
        setState({ kind: 'error', status, message });
      });
    return () => ctrl.abort();
  }, [userId]);

  if (state.kind !== 'ready') {
    return (
      <div className="page stats stack" ref={rise}>
        <h1>Stats</h1>
        {state.kind === 'loading' && <p className="muted">Loading…</p>}
        {state.kind === 'error' && <StatsError status={state.status} message={state.message} />}
      </div>
    );
  }

  const { data } = state;
  const shared = data.scope === 'shared';
  return (
    <div className="page stats stack" ref={rise}>
      <header className="stats-header">
        {data.user.avatarUrl ? (
          <img className="stats-avatar" src={data.user.avatarUrl} alt="" width={72} height={72} />
        ) : (
          <span className="stats-avatar stats-avatar-initials" aria-hidden="true">
            {initials(data.user.displayName)}
          </span>
        )}
        <div className="stats-title">
          <h1>{data.user.displayName}</h1>
          <p className="muted small">
            {shared ? 'Stats from games you both played in.' : 'Your stats from every game you played.'}
          </p>
        </div>
      </header>

      {data.stats.hands === 0 && (
        <p className="alert alert-info" role="status">
          {shared ? 'No hands played together yet.' : 'No hands played yet.'} Rates show “–” until there are hands
          to count.
        </p>
      )}

      <ul className="stats-grid" aria-label="Statistics">
        {tilesFor(data).map((t) => (
          <StatTile key={t.key} tile={t} />
        ))}
      </ul>

      <p>
        <Link to="/history">{shared ? 'Hands we both played' : 'Your hand history'}</Link>
      </p>
    </div>
  );
}

function StatsError({ status, message }: { status: number | null; message: string }): JSX.Element {
  if (status === 403) {
    return (
      <div className="alert alert-info" role="alert">
        <p>Stats are only shared between friends.</p>
        <p className="small">
          Send a friend request from the <Link to="/friends">Friends</Link> page. Once it is accepted you can see each
          other's stats.
        </p>
      </div>
    );
  }
  if (status === 404 || status === 400) {
    return (
      <div className="alert alert-info" role="alert">
        <p>We could not find that player.</p>
        <p className="small">
          The link may be out of date. Pick someone from your <Link to="/friends">Friends</Link> list.
        </p>
      </div>
    );
  }
  return (
    <p className="alert" role="alert">
      Could not load stats: {message}
    </p>
  );
}
