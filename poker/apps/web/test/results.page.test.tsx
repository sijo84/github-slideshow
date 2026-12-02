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
  useTween: <T,>(target: T) => target,
  easeOutCubic: (t: number) => 1 - (1 - t) ** 3,
  prefersReducedMotion: () => false,
}));

import { Results } from '../src/pages/Results.js';

const GAME_ID = '11111111-1111-4111-8111-111111111111';
const ANA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BEN = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CARA = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

function mockApi(kind: 'cash' | 'tournament', results: unknown | Error, nets?: unknown): void {
  mocks.api.mockImplementation((path: string) => {
    if (path === `/api/games/${GAME_ID}/results`) {
      return results instanceof Error ? Promise.reject(results) : Promise.resolve(results);
    }
    if (path === `/api/games/${GAME_ID}`) {
      return Promise.resolve({ id: GAME_ID, name: 'Sunday Turbo', startsAt: '2026-12-01T19:00:00.000Z', settings: { kind } });
    }
    if (path === `/api/games/${GAME_ID}/settlement` && nets !== undefined) {
      return Promise.resolve({ nets, transfers: [], text: '' });
    }
    return Promise.reject(new mocks.ApiError(409, 'Results are not final yet'));
  });
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={[`/results/${GAME_ID}`]}>
      <Routes>
        <Route path="/results/:gameId" element={<Results />} />
        <Route path="/settle/:gameId" element={<h1>Settle page</h1>} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  mocks.api.mockReset();
});
afterEach(() => cleanup());

describe('Results page', () => {
  it('lists tournament places in order with prizes in play dollars', async () => {
    // Deliberately out of order: the page orders by place.
    mockApi('tournament', {
      results: [
        { userId: CARA, name: 'Cara', place: 3, prize: 0 },
        { userId: ANA, name: 'Ana', place: 1, prize: 3000 },
        { userId: BEN, name: 'Ben', place: 2, prize: 1500 },
      ],
    });
    renderPage();
    const list = await screen.findByTestId('results-list');
    expect(screen.getByRole('heading', { name: 'Results' })).toBeTruthy();
    const items = within(list).getAllByRole('listitem');
    expect(items.map((i) => i.getAttribute('data-testid'))).toEqual(['result-1', 'result-2', 'result-3']);
    expect(screen.getByTestId('result-1').textContent).toContain('Ana');
    expect(screen.getByTestId('result-1').textContent).toContain('$3,000');
    expect(screen.getByTestId('result-2').textContent).toContain('Ben');
    expect(screen.getByTestId('result-2').textContent).toContain('$1,500');
    expect(screen.getByTestId('result-3').textContent).toContain('Cara');
    expect(screen.getByTestId('result-3').textContent).toContain('$0');
    expect(screen.getByRole('link', { name: 'Settle up' }).getAttribute('href')).toBe(`/settle/${GAME_ID}`);
    expect(screen.getAllByText('play money').length).toBeGreaterThan(0);
  });

  it('shows each player net for a cash game', async () => {
    mockApi(
      'cash',
      {
        results: [
          { userId: ANA, name: 'Ana', place: 1, prize: 0 },
          { userId: BEN, name: 'Ben', place: 2, prize: 0 },
        ],
      },
      [
        { userId: ANA, name: 'Ana', net: 800 },
        { userId: BEN, name: 'Ben', net: -800 },
      ],
    );
    renderPage();
    await screen.findByTestId('results-list');
    expect(screen.getByTestId('result-1').textContent).toContain('+$800');
    expect(screen.getByTestId('result-2').textContent).toContain('-$800');
  });

  it('shows an empty state when there are no results yet', async () => {
    mockApi('tournament', { results: [] });
    renderPage();
    expect((await screen.findByTestId('results-list')).textContent).toBe('No results yet.');
  });

  it.each([
    [403, "You don't have access to this game."],
    [404, 'This game does not exist.'],
  ])('shows a friendly message for %i', async (status, message) => {
    mockApi('tournament', new mocks.ApiError(status, 'raw'));
    renderPage();
    expect((await screen.findByRole('alert')).textContent).toBe(message);
    expect(screen.queryByTestId('results-list')).toBeNull();
  });
});
