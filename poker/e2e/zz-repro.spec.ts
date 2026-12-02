// TEMPORARY repro loop for W9-fix item 1. Delete after use.
import { expect, test, type Page } from '@playwright/test';
import { befriend, createGameWithSettings, createPlayers, openTable, tournamentSettings, type Player } from './helpers';
import * as fs from 'node:fs';

const OUT = process.env.REPRO_OUT ?? '/tmp/repro';
const LOOPS = Number(process.env.REPRO_LOOPS ?? 20);

async function dump(page: Page, label: string): Promise<unknown> {
  return page.evaluate(async (label) => {
    const st = (await import(/* @vite-ignore */ '/src/table/useTableStore.ts')) as { tableStore: { getState(): Record<string, unknown> } };
    const tw = (await import(/* @vite-ignore */ '/src/anim/tween.ts')) as { activeTweenCount(): number; isTweening(id: string): boolean };
    const s = st.tableStore.getState();
    const w = window as unknown as { __animTrace?: { id: string; t: number; value: unknown; from?: unknown; to?: unknown }[] };
    const stackTrace = (w.__animTrace ?? []).filter((x) => x.id.startsWith('stack:'));
    const dom: Record<string, string | null> = {};
    for (const el of document.querySelectorAll('[data-testid^="stack-"]')) dom[el.getAttribute('data-testid')!] = el.textContent;
    const seatEls: Record<string, number> = {};
    for (const el of document.querySelectorAll('[data-testid^="seat-"]')) {
      const k = el.getAttribute('data-testid')!;
      seatEls[k] = (seatEls[k] ?? 0) + 1;
    }
    return {
      label,
      seats: s.seats,
      mySeat: s.mySeat,
      handId: s.handId,
      queue: (s.queue as unknown[]).length,
      playing: s.playing,
      activeTweens: tw.activeTweenCount(),
      tweening: [0, 1, 2, 3, 4, 5].map((n) => tw.isTweening('stack:' + n)),
      dom,
      seatEls,
      stackTrace: stackTrace.slice(-40),
      now: performance.now(),
      visibility: document.visibilityState,
    };
  }, label);
}

test('repro sit phase', async ({ browser }) => {
  test.setTimeout(LOOPS * 60_000);
  fs.mkdirSync(OUT, { recursive: true });
  const stamp = Date.now() % 100_000;
  const [ana, ben, cleo] = await createPlayers(browser, [`Ana ${stamp}`, `Ben ${stamp}`, `Cleo ${stamp}`]);
  const players: Player[] = [ana!, ben!, cleo!];
  const pages = players.map((p) => p.page);
  await befriend(ana!, ben!);
  await befriend(ana!, cleo!);
  const frames: string[][] = [[], [], []];
  pages.forEach((page, i) => {
    page.on('websocket', (ws) => {
      ws.on('framereceived', (f) => {
        const p = typeof f.payload === 'string' ? f.payload : f.payload.toString();
        if (p.includes('table:seats') || p.includes('table:view')) frames[i]!.push(`${Date.now()} ${p.slice(0, 1500)}`);
      });
      ws.on('framesent', (f) => {
        const p = typeof f.payload === 'string' ? f.payload : f.payload.toString();
        if (p.includes('table:sit')) frames[i]!.push(`${Date.now()} SENT ${p.slice(0, 300)}`);
      });
    });
    page.on('console', (m) => {
      if (m.type() === 'error' || m.type() === 'warning') frames[i]!.push(`${Date.now()} CONSOLE ${m.type()} ${m.text().slice(0, 500)}`);
    });
  });
  let failures = 0;
  for (let loop = 0; loop < LOOPS; loop++) {
    for (const f of frames) f.length = 0;
    const gameId = await createGameWithSettings(ana!, { name: `T ${stamp} ${loop}`, invitees: [ben!, cleo!], settings: tournamentSettings() });
    for (const p of players) await openTable(p.page, gameId);
    await Promise.all(pages.map((p) => p.evaluate(() => ((window as unknown as { __animTrace?: unknown[] }).__animTrace = []))));
    const seats = [0, 2, 4];
    let problem: string | null = null;
    for (let i = 0; i < 3 && !problem; i++) {
      const page = pages[i]!;
      const t0 = Date.now();
      try {
        await page.getByRole('button', { name: `Sit at seat ${seats[i]! + 1}`, exact: true }).click({ timeout: 10_000 });
        const dialog = page.getByRole('dialog', { name: 'Sit down' });
        await expect(dialog).toBeVisible({ timeout: 10_000 });
        await dialog.getByRole('button', { name: 'Sit down', exact: true }).click({ timeout: 10_000 });
        await expect(page.getByTestId(`seat-${seats[i]}`)).toHaveAttribute('data-me', 'true', { timeout: 10_000 });
      } catch (e) {
        problem = `sit ${i} failed after ${Date.now() - t0}ms: ${String(e).slice(0, 400)}`;
      }
    }
    if (!problem) {
      outer: for (let pi = 0; pi < 3; pi++) {
        for (let i = 0; i < 3; i++) {
          try {
            await expect(pages[pi]!.getByTestId(`stack-${seats[i]}`)).toHaveText(/\$1,500/, { timeout: 5_000 });
          } catch (e) {
            problem = `page ${pi} stack-${seats[i]}: ${String(e).slice(0, 300)}`;
            break outer;
          }
        }
      }
    }
    if (!problem) {
      try {
        await ana!.page.getByRole('button', { name: 'Start game', exact: true }).click({ timeout: 10_000 });
      } catch (e) {
        problem = `start click: ${String(e).slice(0, 400)}`;
      }
    }
    if (problem) {
      failures++;
      const dumps = [];
      for (let pi = 0; pi < 3; pi++) {
        dumps.push(await dump(pages[pi]!, `page ${pi}`).catch((e: unknown) => String(e)));
        await pages[pi]!.screenshot({ path: `${OUT}/loop${loop}-p${pi}.png` }).catch(() => {});
      }
      fs.writeFileSync(`${OUT}/loop${loop}.json`, JSON.stringify({ problem, dumps, frames }, null, 1));
      console.log(`LOOP ${loop} PROBLEM: ${problem}`);
    } else {
      console.log(`LOOP ${loop} ok`);
    }
  }
  console.log(`FAILURES ${failures}/${LOOPS}`);
});
