import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  class ApiError extends Error {
    readonly status: number;
    constructor(status: number, message: string) {
      super(message);
      this.status = status;
    }
  }
  return {
    ApiError,
    api: vi.fn(),
    tween: vi.fn(() => ({ cancel: () => {}, done: Promise.resolve() })),
  };
});

vi.mock('../src/api/client.js', () => ({ api: mocks.api, ApiError: mocks.ApiError }));
vi.mock('../src/anim/tween.js', () => ({
  tween: mocks.tween,
  easeOutCubic: (t: number) => 1 - (1 - t) ** 3,
  prefersReducedMotion: () => false,
}));

import { Stats, type StatsResponse } from '../src/pages/Stats.js';

const ANN_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function response(over: Partial<StatsResponse> = {}): StatsResponse {
  return {
    user: { id: ANN_ID, displayName: 'Ann Lee', avatarUrl: '/avatars/ann.png' },
    stats: { hands: 1234, vpip: 0.2549, pfr: 0.181, af: 2.345, wtsd: 0.3, wonAtShowdown: 0.5, netChips: 1250 },
    tournamentsPlayed: 4,
    tournamentsWon: 2,
    scope: 'shared',
    ...over,
  };
}

function renderStats(id = ANN_ID) {
  return render(
    <MemoryRouter initialEntries={[`/stats/${id}`]}>
      <Routes>
        <Route path="/stats/:userId" element={<Stats />} />
      </Routes>
    </MemoryRouter>,
  );
}

const value = (key: string): string =>
  screen.getByTestId(`stat-${key}`).querySelector('.stat-value')?.textContent ?? '';

beforeEach(() => {
  mocks.api.mockReset();
});
afterEach(() => cleanup());

describe('Stats page', () => {
  it('calls the stats route for the user in the URL', async () => {
    mocks.api.mockResolvedValue(response());
    renderStats();
    await screen.findByRole('heading', { name: 'Ann Lee' });
    expect(mocks.api).toHaveBeenCalledWith(`/api/stats/${ANN_ID}`, expect.objectContaining({ signal: expect.any(AbortSignal) }));
  });

  it('shows avatar, name and one formatted tile per stat', async () => {
    mocks.api.mockResolvedValue(response());
    const { container } = renderStats();
    expect(await screen.findByRole('heading', { level: 1, name: 'Ann Lee' })).toBeTruthy();
    expect(container.querySelector('img.stats-avatar')?.getAttribute('src')).toBe('/avatars/ann.png');

    for (const key of ['hands', 'vpip', 'pfr', 'af', 'wtsd', 'wonAtShowdown', 'netChips', 'tournamentsWon', 'tournamentsPlayed']) {
      expect(screen.getByTestId(`stat-${key}`)).toBeTruthy();
    }
    expect(value('hands')).toBe('1,234');
    expect(value('vpip')).toBe('25%');
    expect(value('pfr')).toBe('18%');
    expect(value('af')).toBe('2.3');
    expect(value('wtsd')).toBe('30%');
    expect(value('wonAtShowdown')).toBe('50%');
    expect(value('netChips')).toBe('+$1,250');
    expect(value('tournamentsWon')).toBe('2');
    expect(value('tournamentsPlayed')).toBe('4');

    expect(within(screen.getByTestId('stat-hands')).getByText('Hands played')).toBeTruthy();
    expect(within(screen.getByTestId('stat-vpip')).getByText('Voluntarily put chips in (VPIP)')).toBeTruthy();
    expect(screen.getByText('Stats from games you both played in.')).toBeTruthy();
  });

  it('shows a negative net in signed play dollars', async () => {
    mocks.api.mockResolvedValue(response({ stats: { ...response().stats, netChips: -300 } }));
    renderStats();
    await screen.findByTestId('stat-netChips');
    expect(value('netChips')).toBe('-$300');
    expect(screen.getByTestId('stat-netChips').querySelector('.stat-down')).toBeTruthy();
  });

  it('shows "–" for rates when there are no hands', async () => {
    mocks.api.mockResolvedValue(
      response({
        stats: { hands: 0, vpip: 0, pfr: 0, af: 0, wtsd: 0, wonAtShowdown: 0, netChips: 0 },
        tournamentsPlayed: 0,
        tournamentsWon: 0,
      }),
    );
    renderStats();
    await screen.findByTestId('stat-hands');
    expect(value('hands')).toBe('0');
    for (const key of ['vpip', 'pfr', 'af', 'wtsd', 'wonAtShowdown']) expect(value(key)).toBe('–');
    expect(value('netChips')).toBe('$0');
    expect(value('tournamentsWon')).toBe('0');
    expect(screen.getByRole('status').textContent).toContain('No hands played together yet.');
  });

  it('falls back to initials when there is no avatar', async () => {
    mocks.api.mockResolvedValue(response({ user: { id: ANN_ID, displayName: 'Ann Lee', avatarUrl: '' } }));
    const { container } = renderStats();
    await screen.findByRole('heading', { name: 'Ann Lee' });
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('.stats-avatar-initials')?.textContent).toBe('AL');
  });

  it('explains VPIP, PFR, AF and WTSD in keyboard-reachable disclosures', async () => {
    mocks.api.mockResolvedValue(response());
    renderStats();
    await screen.findByTestId('stat-vpip');
    for (const [key, abbr] of [
      ['vpip', 'VPIP'],
      ['pfr', 'PFR'],
      ['af', 'AF'],
      ['wtsd', 'WTSD'],
    ] as const) {
      const tile = screen.getByTestId(`stat-${key}`);
      const summary = within(tile).getByText(`What is ${abbr}?`);
      expect(summary.tagName).toBe('SUMMARY');
      expect(summary.closest('details')).toBeTruthy();
      // <summary> is natively focusable and toggles with Enter / Space.
      summary.focus();
      expect(document.activeElement).toBe(summary);
      const descId = summary.getAttribute('aria-describedby');
      expect(descId).toBeTruthy();
      const desc = document.getElementById(descId ?? '');
      expect(desc?.textContent?.length ?? 0).toBeGreaterThan(20);
      expect(tile.contains(desc)).toBe(true);
    }
    expect(screen.getByTestId('stat-vpip').textContent).toContain('Paying the blinds does not count');
  });

  it('links to the hand history (the route has no per-player filter)', async () => {
    mocks.api.mockResolvedValue(response());
    renderStats();
    const link = await screen.findByRole('link', { name: 'Hands we both played' });
    expect(link.getAttribute('href')).toBe('/history');
  });

  it('labels the link for your own stats', async () => {
    mocks.api.mockResolvedValue(response({ scope: 'all' }));
    renderStats();
    const link = await screen.findByRole('link', { name: 'Your hand history' });
    expect(link.getAttribute('href')).toBe('/history');
  });

  it('shows a friendly message on 403', async () => {
    mocks.api.mockRejectedValue(new mocks.ApiError(403, 'You can only see stats of your friends'));
    renderStats();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Stats are only shared between friends.');
    expect(within(alert).getByRole('link', { name: 'Friends' }).getAttribute('href')).toBe('/friends');
    expect(screen.queryByTestId('stat-hands')).toBeNull();
  });

  it('shows a friendly message on 404', async () => {
    mocks.api.mockRejectedValue(new mocks.ApiError(404, 'No user found'));
    renderStats();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('We could not find that player.');
    expect(screen.queryByTestId('stat-hands')).toBeNull();
  });

  it('shows other errors with their message', async () => {
    mocks.api.mockRejectedValue(new mocks.ApiError(500, 'Internal Server Error'));
    renderStats();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('Could not load stats: Internal Server Error');
  });
});
