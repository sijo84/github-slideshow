/**
 * W-E2E-3: a three-player tournament played to the end through the UI, then its results and settlement
 * (I-12 "W-E2E-3", W15 DOM facts; F3, F4, F18; AC17, AC18).
 * Setup goes through the REST API (e2e/helpers.ts); the table, results and settlement are driven through the UI.
 * Seat numbers are 0-based seat indexes: `seat-<n>` in the DOM, "Sit at seat <n+1>" on the button.
 */
import { expect, test, type Page } from '@playwright/test';
import {
  befriend,
  createGameWithSettings,
  createPlayers,
  goAllInIfMyTurn,
  openTable,
  pageWithTurn,
  parseMoney,
  parseSignedMoney,
  sitDownFixedStack,
  tournamentSettings,
  type Player,
} from './helpers';

const STARTING_STACK = 1500;
const PLAYERS = 3;
const PRIZE_POOL = STARTING_STACK * PLAYERS;
/** More hands than an all-in-every-hand game of three can plausibly last. */
const MAX_ACTIONS = 200;

async function gameOver(page: Page): Promise<boolean> {
  return (await page.getByTestId('table-status').filter({ hasText: 'Game over' }).count()) > 0;
}

/** Waits until a page has an enabled action bar (returns its index) or the game is over on `host` (returns -1). */
async function nextTurnOrEnd(pages: Page[], host: Page): Promise<number> {
  let result = -2;
  await expect
    .poll(
      async () => {
        if (await gameOver(host)) result = -1;
        else {
          const i = await pageWithTurn(pages);
          result = i >= 0 ? i : -2;
        }
        return result;
      },
      { timeout: 60_000, intervals: [100], message: 'nobody got a turn and the game did not end' },
    )
    .toBeGreaterThanOrEqual(-1);
  return result;
}

test('three players go all in every hand until the tournament ends; results and settlement add up', async ({ browser }) => {
  // Measured (CI-fix, 3–6 all-in actions depending on the cards): about 18 s locally; under CDP CPU throttling ×6
  // 23–42 s, ×10 41 s. Before the fix (the table canvas redrew the whole WebGL scene on every frame of every turn,
  // kept awake by the turn ring's pulse) the ×6 run did not finish in 1,200 s, hence the CI timeout.
  test.setTimeout(360_000);
  const stamp = Date.now() % 100_000;
  const [ana, ben, cleo] = await createPlayers(browser, [`Ana ${stamp}`, `Ben ${stamp}`, `Cleo ${stamp}`]);
  if (!ana || !ben || !cleo) throw new Error('createPlayers returned too few players');
  const players: Player[] = [ana, ben, cleo];
  const pages = players.map((p) => p.page);
  await befriend(ana, ben);
  await befriend(ana, cleo);
  const gameId = await createGameWithSettings(ana, {
    name: `Tourney ${stamp}`,
    invitees: [ben, cleo],
    settings: tournamentSettings(),
  });

  for (const p of players) await openTable(p.page, gameId);
  const seats = [0, 2, 4];
  for (let i = 0; i < players.length; i++) await sitDownFixedStack(players[i]!.page, seats[i]!, players[i]!.name);
  for (const page of pages) {
    for (let i = 0; i < players.length; i++) {
      await expect(page.getByTestId(`stack-${seats[i]}`)).toHaveText(/\$1,500/);
    }
  }

  await ana.page.getByRole('button', { name: 'Start game', exact: true }).click({ timeout: 30_000 });

  // Everyone goes all in (or calls / checks when that is all that is left) on every turn until "Game over".
  // A busted player's bar never enables again, so whoever has a turn is simply whoever is still in.
  let actions = 0;
  for (;;) {
    const i = await nextTurnOrEnd(pages, ana.page);
    if (i < 0) break;
    await goAllInIfMyTurn(pages[i]!);
    actions += 1;
    expect(actions, 'the tournament did not end').toBeLessThanOrEqual(MAX_ACTIONS);
  }
  expect(actions).toBeGreaterThan(0);
  for (const page of pages) await expect(page.getByTestId('table-status')).toHaveText(/Game over/, { timeout: 30_000 });

  // Results: one row per player, places 1..3 (a shared place when two bust in the same hand with equal start
  // stacks, checkpoint 9 notes), prizes summing to the prize pool.
  const gameOverBox = ana.page.getByRole('region', { name: 'Game over' });
  await gameOverBox.getByRole('link', { name: 'Results', exact: true }).click({ timeout: 30_000 });
  await expect(ana.page).toHaveURL(new RegExp(`/results/${gameId}$`));
  await expect(ana.page.getByRole('heading', { name: 'Results', exact: true })).toBeVisible();
  const list = ana.page.getByTestId('results-list');
  const rows = list.getByTestId(/^result-\d+$/);
  await expect(rows).toHaveCount(PLAYERS);
  await expect(list.getByTestId('result-1')).toHaveCount(1);
  const results: { place: number; name: string; prize: number }[] = [];
  for (const row of await rows.all()) {
    const place = Number((await row.getAttribute('data-testid'))!.slice('result-'.length));
    const text = (await row.textContent()) ?? '';
    const player = players.find((p) => text.includes(p.name));
    expect(player, `result row "${text}" names no player`).toBeDefined();
    results.push({ place, name: player!.name, prize: parseMoney(text.slice(text.indexOf(player!.name) + player!.name.length)) });
  }
  results.sort((a, b) => a.place - b.place);
  expect(new Set(results.map((r) => r.name)).size).toBe(PLAYERS);
  expect(results[0]!.place).toBe(1);
  for (let k = 1; k < results.length; k++) {
    // Competition ranking: a place is either its position or shared with the one before it.
    expect([k + 1, results[k - 1]!.place]).toContain(results[k]!.place);
    expect(results[k]!.prize).toBeLessThanOrEqual(results[k - 1]!.prize);
  }
  expect(results.reduce((s, r) => s + r.prize, 0)).toBe(PRIZE_POOL);
  if (results.map((r) => r.place).join() === '1,2,3') {
    expect(results.map((r) => r.prize)).toEqual([PRIZE_POOL * 0.65, PRIZE_POOL * 0.35, 0]);
  }

  // Settlement: net = prize − buy-in; the transfers make every net zero.
  await ana.page.getByRole('link', { name: 'Settle up', exact: true }).click({ timeout: 30_000 });
  await expect(ana.page).toHaveURL(new RegExp(`/settle/${gameId}$`));
  const netsBox = ana.page.getByTestId('settlement-nets');
  await expect(netsBox).toBeVisible();
  const nets = new Map<string, number>();
  for (const r of results) {
    const row = netsBox.locator('tr, li').filter({ hasText: r.name });
    await expect(row).toHaveCount(1);
    const text = (await row.textContent()) ?? '';
    const net = parseSignedMoney(text.slice(text.indexOf(r.name) + r.name.length));
    expect(net, `net of ${r.name}`).toBe(r.prize - STARTING_STACK);
    nets.set(r.name, net);
  }
  expect([...nets.values()].reduce((a, b) => a + b, 0)).toBe(0);

  const transfersBox = ana.page.getByTestId('settlement-transfers');
  await expect(transfersBox).toBeVisible();
  const items = transfersBox.locator('li');
  await expect(items.first()).toBeVisible();
  const lines = (await items.allTextContents()).map((t) => t.trim());
  // At most n − 1 transfers (AC17); someone always loses here (third place wins nothing).
  expect(lines.length).toBeGreaterThan(0);
  expect(lines.length).toBeLessThanOrEqual(PLAYERS - 1);
  const balance = new Map(nets);
  const names = players.map((p) => p.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const transferRe = new RegExp(`^(${names}) owes (${names}) \\$([\\d,]+)$`);
  for (const line of lines) {
    const m = transferRe.exec(line);
    expect(m, `transfer "${line}" does not read "<payer> owes <payee> $<amount>"`).not.toBeNull();
    const amount = Number(m![3]!.replace(/,/g, ''));
    expect(amount).toBeGreaterThan(0);
    balance.set(m![1]!, balance.get(m![1]!)! + amount);
    balance.set(m![2]!, balance.get(m![2]!)! - amount);
  }
  for (const [name, left] of balance) expect(left, `${name} is not settled`).toBe(0);
  await expect(ana.page.getByText('Play money only. Settle any real-money arrangements among yourselves, outside this app.')).toBeVisible();

  await Promise.all(players.map((p) => p.context.close()));
});
