import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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

import { Settlement } from '../src/pages/Settlement.js';

const GAME_ID = '11111111-1111-4111-8111-111111111111';
const ANA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BEN = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CARA = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const NOTICE = 'Play money only. Settle any real-money arrangements among yourselves, outside this app.';

const game = { id: GAME_ID, name: 'Friday Night', startsAt: '2026-12-01T19:00:00.000Z' };
const settlement = {
  nets: [
    { userId: ANA, name: 'Ana', net: 1750 },
    { userId: BEN, name: 'Ben', net: -1250 },
    { userId: CARA, name: 'Cara', net: -500 },
  ],
  transfers: [
    { from: BEN, to: ANA, chips: 1250 },
    { from: CARA, to: ANA, chips: 500 },
  ],
  text: 'unused',
};

function mockApi(settle: unknown | Error, g: unknown = game): void {
  mocks.api.mockImplementation((path: string) => {
    if (path === `/api/games/${GAME_ID}/settlement`) {
      return settle instanceof Error ? Promise.reject(settle) : Promise.resolve(settle);
    }
    if (path === `/api/games/${GAME_ID}`) return Promise.resolve(g);
    return Promise.reject(new mocks.ApiError(404, 'Not found'));
  });
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={[`/settle/${GAME_ID}`]}>
      <Routes>
        <Route path="/settle/:gameId" element={<Settlement />} />
      </Routes>
    </MemoryRouter>,
  );
}

/** "$1,250" -> 1250, "-$300" -> -300, "+$5" -> 5. */
function dollars(text: string): number {
  const m = /^([+-]?)\$([\d,]+)$/.exec(text.trim());
  if (!m) throw new Error(`Not a play-dollar amount: ${text}`);
  const n = Number((m[2] ?? '').replace(/,/g, ''));
  return m[1] === '-' ? -n : n;
}

beforeEach(() => {
  mocks.api.mockReset();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Settlement page', () => {
  it('renders the nets table and the transfers in play dollars', async () => {
    mockApi(settlement);
    renderPage();
    const nets = await screen.findByTestId('settlement-nets');
    const rows = within(nets).getAllByRole('row').slice(1);
    expect(rows.map((r) => r.textContent)).toEqual(['Ana+$1,750', 'Ben-$1,250', 'Cara-$500']);

    const items = within(screen.getByTestId('settlement-transfers')).getAllByRole('listitem');
    expect(items.map((i) => i.textContent)).toEqual(['Ben owes Ana $1,250', 'Cara owes Ana $500']);
    expect(screen.getByText(NOTICE)).toBeTruthy();
    expect(screen.getAllByText('play money').length).toBeGreaterThan(0);
    expect(mocks.api).toHaveBeenCalledWith(`/api/games/${GAME_ID}/settlement`, expect.anything());
  });

  it('shows transfers that settle every net exactly (sum to zero)', async () => {
    mockApi(settlement);
    renderPage();
    const nets = await screen.findByTestId('settlement-nets');
    const netOf = new Map<string, number>();
    for (const row of within(nets).getAllByRole('row').slice(1)) {
      const cells = within(row).getAllByRole('cell');
      netOf.set(cells[0]?.textContent ?? '', dollars(cells[1]?.textContent ?? ''));
    }
    const balance = new Map<string, number>();
    for (const item of within(screen.getByTestId('settlement-transfers')).getAllByRole('listitem')) {
      const m = /^(.+) owes (.+) (\$[\d,]+)$/.exec(item.textContent ?? '');
      expect(m).not.toBeNull();
      const [, payer = '', payee = '', amount = ''] = m ?? [];
      const chips = dollars(amount);
      expect(Number.isInteger(chips)).toBe(true);
      expect(chips).toBeGreaterThan(0);
      balance.set(payer, (balance.get(payer) ?? 0) - chips);
      balance.set(payee, (balance.get(payee) ?? 0) + chips);
    }
    // Paying the transfers brings every player back to zero: received − paid = net.
    for (const [name, net] of netOf) expect(balance.get(name) ?? 0).toBe(net);
    expect([...netOf.values()].reduce((a, b) => a + b, 0)).toBe(0);
    expect([...balance.values()].reduce((a, b) => a + b, 0)).toBe(0);
  });

  it('copies a summary with the game, every transfer line and the notice', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    mockApi(settlement);
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Copy summary' }));
    await screen.findByText('Copied');
    expect(writeText).toHaveBeenCalledTimes(1);
    const text = (writeText.mock.calls[0] as unknown as [string])[0];
    expect(text).toContain('Friday Night');
    expect(text).toContain('Ben owes Ana $1,250');
    expect(text).toContain('Cara owes Ana $500');
    expect(text).toContain('Ana: +$1,750');
    expect(text).toContain('Ben: -$1,250');
    expect(text).toContain(NOTICE);
  });

  it('offers the text to copy by hand when the clipboard fails', async () => {
    const writeText = vi.fn(() => Promise.reject(new Error('denied')));
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    mockApi(settlement);
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Copy summary' }));
    const box = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Settlement summary' });
    expect(box.value).toContain('Ben owes Ana $1,250');
    expect(screen.queryByText('Copied')).toBeNull();
  });

  it('says nobody owes anything when there are no transfers', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    mockApi({
      nets: [
        { userId: ANA, name: 'Ana', net: 0 },
        { userId: BEN, name: 'Ben', net: 0 },
      ],
      transfers: [],
      text: '',
    });
    renderPage();
    expect((await screen.findByTestId('settlement-transfers')).textContent).toBe('Nobody owes anything.');
    expect(screen.getByText(NOTICE)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Copy summary' }));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    const text = (writeText.mock.calls[0] as unknown as [string])[0];
    expect(text).toContain('Nobody owes anything.');
    expect(text).toContain(NOTICE);
  });

  it.each([
    [403, "You don't have access to this game."],
    [404, 'This game does not exist.'],
    [409, 'The results are not final yet. Come back when the game has ended.'],
  ])('shows a friendly message for %i', async (status, message) => {
    mockApi(new mocks.ApiError(status, 'raw server error'));
    renderPage();
    expect((await screen.findByRole('alert')).textContent).toBe(message);
    expect(screen.queryByTestId('settlement-nets')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Copy summary' })).toBeNull();
  });

  it('has no purchase, deposit, withdraw or cash-out control', async () => {
    mockApi(settlement);
    renderPage();
    await screen.findByTestId('settlement-nets');
    for (const el of [...screen.queryAllByRole('button'), ...screen.queryAllByRole('link')]) {
      expect(el.textContent ?? '').not.toMatch(/buy|purchase|deposit|withdraw|cash.?out|pay now/i);
    }
  });
});
