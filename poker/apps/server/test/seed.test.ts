import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { DEMO_GAME_NAME, DEMO_PASSWORD, DEMO_USERS, SEED_SIGNUP_CHIPS, SeedRefusedError, seed } from '../src/db/seed.js';
import { testConfig, testDb } from '../src/test/helpers.js';
import { walletBalance } from '../src/wallet/ledger.js';

const run = promisify(execFile);
const SERVER_ROOT = path.resolve(import.meta.dirname, '..');
const TSX = path.resolve(SERVER_ROOT, '../../node_modules/.bin/tsx');

let db: Awaited<ReturnType<typeof testDb>>;
let pool: Pool;
let app: FastifyInstance;

const NOW = new Date('2030-03-14T09:30:00Z');

beforeAll(async () => {
  db = await testDb();
  pool = db.pool;
  app = await buildApp({ pool, config: testConfig({ authRateLimitMax: 1000 }) });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.cleanup();
});

const COUNTED_TABLES = [
  'users',
  'friendships',
  'games',
  'game_invites',
  'ledger_accounts',
  'ledger_entries',
  'notifications',
] as const;

async function snapshot(): Promise<{ counts: Record<string, number>; balances: Record<string, number>; rsvps: string }> {
  const counts: Record<string, number> = {};
  for (const t of COUNTED_TABLES) {
    const { rows } = await pool.query<{ n: number }>(`select count(*)::int as n from ${t}`);
    counts[t] = rows[0]?.n ?? -1;
  }
  const { rows } = await pool.query<{ account_id: string; total: number }>(
    'select account_id, sum(amount)::bigint as total from ledger_entries group by account_id order by account_id',
  );
  const balances = Object.fromEntries(rows.map((r) => [r.account_id, r.total]));
  const r = await pool.query<{ user_id: string; rsvp: string }>(
    'select user_id, rsvp from game_invites order by game_id, user_id',
  );
  return { counts, balances, rsvps: JSON.stringify(r.rows) };
}

async function userIds(): Promise<Record<string, string>> {
  const { rows } = await pool.query<{ id: string; email: string }>('select id, email from users where email = any($1)', [
    DEMO_USERS.map((u) => u.email),
  ]);
  return Object.fromEntries(rows.map((r) => [r.email, r.id]));
}

describe('seed', () => {
  it('refuses under NODE_ENV=production without force, and writes nothing', async () => {
    await expect(seed(pool, { env: { NODE_ENV: 'production' }, now: NOW })).rejects.toBeInstanceOf(SeedRefusedError);
    const { rows } = await pool.query<{ n: number }>('select count(*)::int as n from users');
    expect(rows[0]?.n).toBe(0);
  });

  it('the CLI refuses under NODE_ENV=production without --force before touching the database', async () => {
    const err = await run(TSX, ['src/db/seed.ts'], {
      cwd: SERVER_ROOT,
      // An unreachable database: the guard must fire before any connection is attempted.
      env: { ...process.env, NODE_ENV: 'production', DATABASE_URL: 'postgres://nobody:x@127.0.0.1:1/none' },
    }).then(
      () => null,
      (e: unknown) => e as { code?: number; stderr?: string },
    );
    expect(err).not.toBeNull();
    expect(err?.code).toBe(1);
    expect(err?.stderr).toContain('--force');
  });

  it('creates the demo users, grants, friendships, game and invites', async () => {
    const result = await seed(pool, { env: { NODE_ENV: 'test' }, now: NOW });
    expect(result.invitesCreated).toBe(3);
    expect(result.friendshipsCreated).toBe(6);

    const ids = await userIds();
    expect(Object.keys(ids).sort()).toEqual(DEMO_USERS.map((u) => u.email).sort());

    const names = await pool.query<{ display_name: string }>(
      'select display_name from users where email = any($1) order by display_name',
      [DEMO_USERS.map((u) => u.email)],
    );
    expect(names.rows.map((r) => r.display_name)).toEqual(['Ana', 'Ben', 'Cleo', 'Dan']);

    // Real login route with the demo password.
    for (const u of DEMO_USERS) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: { origin: app.deps.config.publicOrigin },
        payload: { email: u.email, password: DEMO_PASSWORD },
      });
      expect(res.statusCode, u.email).toBe(200);
      expect(res.json<{ displayName: string }>().displayName).toBe(u.displayName);
    }

    // Each wallet holds exactly the sign-up grant; the ledger balances.
    for (const u of DEMO_USERS) {
      expect(await walletBalance(pool, ids[u.email]!)).toBe(SEED_SIGNUP_CHIPS);
    }
    const signups = await pool.query<{ n: number }>(
      `select count(*)::int as n from ledger_entries where reason = 'signup' and amount > 0`,
    );
    expect(signups.rows[0]?.n).toBe(4);
    const sum = await pool.query<{ total: number }>('select coalesce(sum(amount), 0)::bigint as total from ledger_entries');
    expect(sum.rows[0]?.total).toBe(0);

    // Six accepted friendships, one row per pair.
    const fr = await pool.query<{ status: string }>(
      'select status from friendships where requester = any($1) and addressee = any($1)',
      [Object.values(ids)],
    );
    expect(fr.rows).toHaveLength(6);
    expect(fr.rows.every((r) => r.status === 'accepted')).toBe(true);

    // The game, seen through the real API as Ana.
    const games = await pool.query<{ id: string; starts_at: Date; status: string }>(
      'select id, starts_at, status from games where host = $1 and name = $2',
      [ids['ana@example.com'], DEMO_GAME_NAME],
    );
    expect(games.rows).toHaveLength(1);
    const game = games.rows[0]!;
    expect(game.status).toBe('scheduled');
    expect(game.starts_at.toISOString()).toBe('2030-03-15T20:00:00.000Z');

    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { origin: app.deps.config.publicOrigin },
      payload: { email: 'ana@example.com', password: DEMO_PASSWORD },
    });
    const sid = login.cookies.find((c) => c.name === 'sid')?.value;
    const view = await app.inject({
      method: 'GET',
      url: `/api/games/${game.id}`,
      headers: { cookie: `sid=${sid}`, origin: app.deps.config.publicOrigin },
    });
    expect(view.statusCode).toBe(200);
    const body = view.json<{
      settings: { kind: string };
      invites: { user: { displayName: string }; rsvp: string }[];
    }>();
    expect(body.settings.kind).toBe('cash');
    expect(body.invites.map((i) => [i.user.displayName, i.rsvp])).toEqual([
      ['Ben', 'yes'],
      ['Cleo', 'pending'],
      ['Dan', 'pending'],
    ]);
  });

  it('the demo password passes the real registration rules', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      headers: { origin: app.deps.config.publicOrigin },
      payload: { email: 'eve@example.com', password: DEMO_PASSWORD, displayName: 'Eve' },
    });
    expect(res.statusCode).toBe(201);
  });

  it('a second run changes nothing', async () => {
    const before = await snapshot();
    const result = await seed(pool, { env: { NODE_ENV: 'test' }, now: new Date('2030-06-01T00:00:00Z') });
    expect(result.friendshipsCreated).toBe(0);
    expect(result.friendshipsAccepted).toBe(0);
    expect(result.invitesCreated).toBe(0);
    expect(result.game.created).toBe(false);
    expect(Object.values(result.users).every((u) => !u.created && !u.granted)).toBe(true);
    const after = await snapshot();
    expect(after).toEqual(before);
    // Wallets are not negative anywhere.
    const neg = await pool.query(
      `select a.id from ledger_accounts a join ledger_entries e on e.account_id = a.id
        where a.kind = 'wallet' group by a.id having sum(e.amount) < 0`,
    );
    expect(neg.rowCount).toBe(0);
  });

  it('runs under NODE_ENV=production with force (and is still idempotent)', async () => {
    const before = await snapshot();
    await seed(pool, { env: { NODE_ENV: 'production' }, force: true, now: NOW });
    expect(await snapshot()).toEqual(before);
  });
});
