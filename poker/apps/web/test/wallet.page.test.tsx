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

import { Wallet } from '../src/pages/Wallet.js';

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/wallet']}>
      <Routes>
        <Route path="/wallet" element={<Wallet />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  mocks.api.mockReset();
});
afterEach(() => cleanup());

const BANNER = 'Play money: these dollars cannot be bought, sold or withdrawn.';

describe('Wallet page', () => {
  it('shows the balance, the banner and the ledger', async () => {
    mocks.api.mockResolvedValue({
      balance: 12500,
      entries: [
        { id: 3, amount: 2000, reason: 'cash-out', createdAt: '2026-12-01T22:00:00.000Z' },
        { id: 2, amount: -1500, reason: 'buy-in', createdAt: '2026-12-01T19:05:00.000Z' },
        { id: 1, amount: 10000, reason: 'signup', createdAt: '2026-11-30T10:00:00.000Z' },
        { id: 0, amount: 2000, reason: 'host grant', createdAt: '2026-11-30T09:00:00.000Z' },
      ],
    });
    renderPage();
    expect((await screen.findByTestId('wallet-balance')).textContent).toBe('$12,500');
    expect(screen.getByText(BANNER)).toBeTruthy();
    expect(mocks.api).toHaveBeenCalledWith('/api/wallet', expect.anything());

    const items = within(screen.getByTestId('wallet-ledger')).getAllByRole('listitem');
    expect(items).toHaveLength(4);
    expect(items[0]?.textContent).toContain('Cashed out from a game');
    expect(items[0]?.textContent).toContain('+$2,000');
    expect(items[1]?.textContent).toContain('Bought in to a game');
    expect(items[1]?.textContent).toContain('-$1,500');
    expect(items[2]?.textContent).toContain('Welcome chips');
    expect(items[3]?.textContent).toContain('Chips from the host');
    // Each entry carries its date.
    expect(items[0]?.querySelector('time')?.getAttribute('dateTime')).toBe('2026-12-01T22:00:00.000Z');
  });

  it('shows an empty ledger and a zero balance for a new wallet', async () => {
    mocks.api.mockResolvedValue({ balance: 0, entries: [] });
    renderPage();
    expect((await screen.findByTestId('wallet-balance')).textContent).toBe('$0');
    expect(screen.getByTestId('wallet-ledger').textContent).toBe('No wallet activity yet.');
    expect(screen.getByText(BANNER)).toBeTruthy();
  });

  it('shows an error when the wallet cannot be loaded, and keeps the banner', async () => {
    mocks.api.mockRejectedValue(new mocks.ApiError(500, 'Server is down'));
    renderPage();
    expect((await screen.findByRole('alert')).textContent).toBe('Server is down');
    expect(screen.getByText(BANNER)).toBeTruthy();
    expect(screen.queryByTestId('wallet-balance')).toBeNull();
  });

  it('has no purchase, deposit, withdraw or cash-out control', async () => {
    mocks.api.mockResolvedValue({ balance: 100, entries: [] });
    renderPage();
    await screen.findByTestId('wallet-balance');
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);
    for (const el of screen.queryAllByRole('link')) {
      expect(el.textContent ?? '').not.toMatch(/buy|purchase|deposit|withdraw|cash.?out/i);
    }
  });
});
