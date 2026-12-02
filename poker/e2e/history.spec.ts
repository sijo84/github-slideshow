/**
 * W-E2E-3: hand history and the replayer (I-12 "W13" and "W-E2E-3" DOM facts, I-11 table DOM facts; AC14, F18).
 * The spec plays its own hand (F18): three players, Cleo folds preflop, Ana and Ben check it down to the river.
 * Then Ben opens History, follows the hand's link and steps through the replay; Cleo's folded cards never show.
 * Setup goes through the REST API (e2e/helpers.ts); the table, history and replayer are driven through the UI.
 */
import { expect, test, type Page } from '@playwright/test';
import {
  actWhenMyTurn,
  befriend,
  boardCards,
  createCashGame,
  createPlayers,
  handLog,
  openTable,
  pageWithTurn,
  sitDown,
  type Player,
} from './helpers';

const VERIFIED = '✓ Cards verified';
const HAND_TIMEOUT = 45_000;

const players: Player[] = [];
const seats = { ana: 0, ben: 2, cleo: 4 };
let gameName = '';

/** Waits until one page has an enabled action bar (returns its index) or `done()` holds (returns -1). */
async function nextTurn(pages: Page[], done: () => Promise<boolean>): Promise<number> {
  let result = -2;
  await expect
    .poll(
      async () => {
        if (await done()) result = -1;
        else {
          const i = await pageWithTurn(pages);
          result = i >= 0 ? i : -2;
        }
        return result;
      },
      { timeout: HAND_TIMEOUT, intervals: [100, 200, 250], message: 'nobody got a turn and the hand did not end' },
    )
    .toBeGreaterThanOrEqual(-1);
  return result;
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  const stamp = Date.now() % 100_000;
  const created = await createPlayers(browser, [`Ana ${stamp}`, `Ben ${stamp}`, `Cleo ${stamp}`]);
  players.push(...created);
  const [ana, ben, cleo] = created;
  if (!ana || !ben || !cleo) throw new Error('createPlayers returned too few players');
  await befriend(ana, ben);
  await befriend(ana, cleo);
  gameName = `History ${stamp}`;
  const gameId = await createCashGame(ana, { name: gameName, invitees: [ben, cleo] });
  for (const p of created) await openTable(p.page, gameId);
  await sitDown(ana.page, seats.ana, 1000, ana.name);
  await sitDown(ben.page, seats.ben, 1000, ben.name);
  await sitDown(cleo.page, seats.cleo, 1000, cleo.name);
  await ana.page.getByRole('button', { name: 'Start game', exact: true }).click({ timeout: 30_000 });

  // Hand #1: Cleo folds at her first turn; Ana and Ben call / check to the river.
  const pages = created.map((p) => p.page);
  const verifiedEverywhere = async (): Promise<boolean> => {
    for (const page of pages) if ((await handLog(page).getByText(VERIFIED).count()) === 0) return false;
    return true;
  };
  let cleoFolded = false;
  let actions = 0;
  for (;;) {
    const i = await nextTurn(pages, verifiedEverywhere);
    if (i < 0) break;
    const actor = pages[i]!;
    if (actor === cleo.page) {
      expect(cleoFolded, 'Cleo got a second turn after folding').toBe(false);
      await actWhenMyTurn(actor, /^Fold$/);
      cleoFolded = true;
    } else {
      await actWhenMyTurn(actor, (await boardCards(actor).count()) === 0 ? [/^Call \$/, /^Check$/] : [/^Check$/, /^Call \$/]);
    }
    actions += 1;
    expect(actions, 'too many actions for one hand').toBeLessThanOrEqual(12);
  }
  expect(cleoFolded, 'Cleo never had a turn to fold').toBe(true);
  for (const page of pages) await expect(boardCards(page)).toHaveCount(5);
  // The table plays on (hand #2); Ana and Cleo are no longer needed.
  await ana.context.close();
  await cleo.context.close();
});

test.afterAll(async () => {
  await Promise.all(players.map((p) => p.context.close().catch(() => undefined)));
});

test('Ben replays the hand step by step and never sees Cleo’s folded cards', async () => {
  test.setTimeout(180_000);
  const ben = players[1]!;
  const page = ben.page;

  await page.goto('/history');
  const list = page.getByTestId('history-list');
  await expect(list).toBeVisible();
  await expect(list).toContainText(gameName);
  const handLink = list.getByRole('link', { name: /^Hand #1\b/ });
  await expect(handLink).toHaveCount(1);
  await handLink.click();
  await expect(page).toHaveURL(/\/history\/[0-9a-f-]{36}$/);

  const stepText = page.getByTestId('replay-step');
  await expect(stepText).toHaveText(/^Step 0 of \d+$/);
  const total = Number(/of (\d+)$/.exec((await stepText.textContent())!.trim())![1]);
  expect(total).toBeGreaterThan(10);

  const cleoHole = page.getByTestId(`hole-${seats.cleo}`);
  const forward = page.getByRole('button', { name: 'Step forward', exact: true });
  const back = page.getByRole('button', { name: 'Step back', exact: true });
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
  // The select sits inside its <label>, so its accessible name is "Speed" followed by the chosen speed ("Speed 1×").
  await expect(page.getByRole('combobox', { name: /^Speed\b/ })).toBeVisible();
  await expect(page.getByLabel('Position', { exact: true })).toBeVisible();
  // Ben is the viewer, so his own seat shows as `my-hole`; at step 0 nothing is dealt.
  await expect(cleoHole.locator('[data-card]')).toHaveCount(0);

  for (let i = 1; i <= total; i++) {
    await forward.click();
    await expect(stepText).toHaveText(`Step ${i} of ${total}`);
    // Cleo folded preflop: her cards are never shown to Ben, at any step.
    await expect(cleoHole.locator('[data-card]')).toHaveCount(0);
    if ((await cleoHole.count()) > 0) await expect(cleoHole).not.toHaveAttribute('data-face', 'up');
  }

  // The end: the board shows the five cards, Ben's own two cards are shown.
  await expect(boardCards(page)).toHaveCount(5);
  await expect(page.getByTestId('my-hole').locator('[data-card]')).toHaveCount(2);
  await expect(page.getByTestId('replay-actions').locator('[aria-current="step"]')).toHaveCount(1);
  const boardAtEnd = await boardCards(page).evaluateAll((els) => els.map((el) => el.getAttribute('data-card')));
  expect(boardAtEnd).toHaveLength(5);

  // One step back and forward again gives the same board.
  await back.click();
  await expect(stepText).toHaveText(`Step ${total - 1} of ${total}`);
  await expect(cleoHole.locator('[data-card]')).toHaveCount(0);
  await forward.click();
  await expect(stepText).toHaveText(`Step ${total} of ${total}`);
  await expect
    .poll(() => boardCards(page).evaluateAll((els) => els.map((el) => el.getAttribute('data-card'))))
    .toEqual(boardAtEnd);
  await expect(cleoHole.locator('[data-card]')).toHaveCount(0);
});
