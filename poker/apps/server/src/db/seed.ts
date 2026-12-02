/*
 * Demo seed: users ana/ben/cleo/dan (password `pokerpoker1`), accepted friendships between all four,
 * and one scheduled cash game hosted by Ana (Ben, Cleo, Dan invited; Ben RSVP yes).
 *
 *   npm run seed -w @poker/server            (refuses under NODE_ENV=production)
 *   npm run seed -w @poker/server -- --force (production, on purpose)
 *
 * Idempotent: users are keyed by email, the sign-up grant by an existing 'signup' ledger entry on the
 * wallet, friendships by the user pair (either direction), the game by host + name, invites by
 * (game, user). A second run creates nothing and changes nothing; existing rows are never overwritten
 * (an existing user keeps their password, a changed RSVP or start time is left alone).
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import argon2 from 'argon2';
import type { Pool, PoolClient } from 'pg';
import { GameSettingsSchema, type GameSettingsInput } from '@poker/protocol';
import { notify } from '../notify.js';
import { areFriends } from '../routes/friends.js';
import { ensureAccount, grant } from '../wallet/ledger.js';

/** Same as SIGNUP_CHIPS / the 'signup' reason in routes/auth.ts (not exported there). */
export const SEED_SIGNUP_CHIPS = 10_000;
const SIGNUP_REASON = 'signup';

export const DEMO_PASSWORD = 'pokerpoker1';
export const DEMO_USERS = [
  { key: 'ana', email: 'ana@example.com', displayName: 'Ana' },
  { key: 'ben', email: 'ben@example.com', displayName: 'Ben' },
  { key: 'cleo', email: 'cleo@example.com', displayName: 'Cleo' },
  { key: 'dan', email: 'dan@example.com', displayName: 'Dan' },
] as const;
export type DemoKey = (typeof DEMO_USERS)[number]['key'];

export const DEMO_GAME_NAME = "Ana's demo cash game";

/** The web client's default cash-game settings (SettingsForm), validated by the app's schema. */
const DEMO_SETTINGS: GameSettingsInput = {
  kind: 'cash',
  maxSeats: 9,
  levels: [{ level: 1, smallBlind: 1, bigBlind: 2, ante: 0, anteKind: 'none', durationMinutes: 60 }],
  minBuyIn: 40,
  maxBuyIn: 200,
  startingStack: 200,
  turnSeconds: 20,
  timeBankSeconds: 60,
  timeBankTopUpSeconds: 10,
  rebuys: { allowed: true, untilLevel: 0 },
  payouts: [100],
  seatApproval: false,
  autoStart: true,
  showAllInEquity: true,
};

// Serialises concurrent seed runs against the same schema.
const LOCK_SQL = `select pg_advisory_lock(hashtext('poker:seed:' || current_schema()))`;
const UNLOCK_SQL = `select pg_advisory_unlock(hashtext('poker:seed:' || current_schema()))`;

export class SeedRefusedError extends Error {
  constructor() {
    super('Refusing to seed demo accounts (known password) with NODE_ENV=production; pass --force to do it anyway.');
    this.name = 'SeedRefusedError';
  }
}

export interface SeedOptions {
  /** Defaults to process.env; only NODE_ENV is read. */
  env?: NodeJS.ProcessEnv;
  /** Allow running under NODE_ENV=production. */
  force?: boolean;
  /** "Now" for the game start (the next UTC day at 20:00). Defaults to the current time. */
  now?: Date;
}

export interface SeedResult {
  users: Record<DemoKey, { id: string; created: boolean; granted: boolean }>;
  friendshipsCreated: number;
  friendshipsAccepted: number;
  game: { id: string; created: boolean; startsAt: Date };
  invitesCreated: number;
}

/** The next UTC calendar day after `now`, at 20:00 UTC. */
export function demoGameStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 20, 0, 0, 0));
}

export function assertSeedAllowed(env: NodeJS.ProcessEnv, force: boolean): void {
  if (env.NODE_ENV === 'production' && !force) throw new SeedRefusedError();
}

async function ensureUser(
  pool: Pool,
  u: (typeof DEMO_USERS)[number],
  passwordHash: () => Promise<string>,
): Promise<{ id: string; created: boolean; granted: boolean }> {
  const existing = await pool.query<{ id: string }>('select id from users where email = $1', [u.email]);
  let id = existing.rows[0]?.id;
  let created = false;
  if (id === undefined) {
    const ins = await pool.query<{ id: string }>(
      `insert into users (email, password_hash, display_name) values ($1, $2, $3)
       on conflict (email) do nothing returning id`,
      [u.email, await passwordHash(), u.displayName],
    );
    id = ins.rows[0]?.id;
    created = id !== undefined;
    if (id === undefined) {
      const again = await pool.query<{ id: string }>('select id from users where email = $1', [u.email]);
      id = again.rows[0]?.id;
    }
    if (id === undefined) throw new Error(`could not create user ${u.email}`);
  }

  // The sign-up grant, exactly once per wallet (also repairs a run that died between insert and grant).
  const wallet = await ensureAccount(pool, 'wallet', id);
  const had = await pool.query('select 1 from ledger_entries where account_id = $1 and reason = $2 limit 1', [
    wallet,
    SIGNUP_REASON,
  ]);
  let granted = false;
  if (!had.rowCount) {
    await grant(pool, id, SEED_SIGNUP_CHIPS, SIGNUP_REASON);
    granted = true;
  }
  return { id, created, granted };
}

/** Accepted friendship between a and b; returns what it did. Mirrors the accept flow of routes/friends.ts. */
async function ensureFriendship(client: PoolClient, a: string, b: string): Promise<'created' | 'accepted' | 'none'> {
  await client.query('begin');
  try {
    const { rows } = await client.query<{ requester: string; status: string }>(
      `select requester, status from friendships
        where (requester = $1 and addressee = $2) or (requester = $2 and addressee = $1)
        for update`,
      [a, b],
    );
    let result: 'created' | 'accepted' | 'none' = 'none';
    if (rows.length === 0) {
      await client.query(
        `insert into friendships (requester, addressee, status) values ($1, $2, 'accepted') on conflict do nothing`,
        [a, b],
      );
      result = 'created';
    } else if (!rows.some((r) => r.status === 'accepted')) {
      await client.query(
        `update friendships set status = 'accepted'
          where ((requester = $1 and addressee = $2) or (requester = $2 and addressee = $1)) and status = 'pending'`,
        [a, b],
      );
      result = 'accepted';
    }
    await client.query('commit');
    return result;
  } catch (err) {
    await client.query('rollback').catch(() => undefined);
    throw err;
  }
}

export async function seed(pool: Pool, opts: SeedOptions = {}): Promise<SeedResult> {
  assertSeedAllowed(opts.env ?? process.env, opts.force ?? false);
  const now = opts.now ?? new Date();

  const lock = await pool.connect();
  try {
    await lock.query(LOCK_SQL);
    try {
      let hash: Promise<string> | undefined;
      const passwordHash = (): Promise<string> => (hash ??= argon2.hash(DEMO_PASSWORD, { type: argon2.argon2id }));

      const users = {} as SeedResult['users'];
      for (const u of DEMO_USERS) users[u.key] = await ensureUser(pool, u, passwordHash);

      let friendshipsCreated = 0;
      let friendshipsAccepted = 0;
      for (let i = 0; i < DEMO_USERS.length; i++) {
        for (let j = i + 1; j < DEMO_USERS.length; j++) {
          const a = users[DEMO_USERS[i]!.key].id;
          const b = users[DEMO_USERS[j]!.key].id;
          const r = await ensureFriendship(lock, a, b);
          if (r === 'created') friendshipsCreated++;
          if (r === 'accepted') friendshipsAccepted++;
        }
      }

      const host = users.ana.id;
      const found = await pool.query<{ id: string; starts_at: Date }>(
        'select id, starts_at from games where host = $1 and name = $2 order by created_at limit 1',
        [host, DEMO_GAME_NAME],
      );
      let game = found.rows[0] ? { id: found.rows[0].id, created: false, startsAt: found.rows[0].starts_at } : undefined;
      if (!game) {
        const settings = GameSettingsSchema.parse(DEMO_SETTINGS);
        const startsAt = demoGameStart(now);
        const ins = await pool.query<{ id: string }>(
          `insert into games (host, name, settings, starts_at, status) values ($1, $2, $3, $4, 'scheduled') returning id`,
          [host, DEMO_GAME_NAME, JSON.stringify(settings), startsAt],
        );
        const id = ins.rows[0]?.id;
        if (id === undefined) throw new Error('insert into games returned no row');
        game = { id, created: true, startsAt };
      }

      // Invites as POST /games/:id/invites does them: friends only, new invitees get an 'invite' notification.
      let invitesCreated = 0;
      const invitees: { key: DemoKey; rsvp: 'pending' | 'yes' }[] = [
        { key: 'ben', rsvp: 'yes' },
        { key: 'cleo', rsvp: 'pending' },
        { key: 'dan', rsvp: 'pending' },
      ];
      for (const inv of invitees) {
        const userId = users[inv.key].id;
        if (!(await areFriends(pool, host, userId))) throw new Error(`${inv.key} is not a friend of the host`);
        const ins = await pool.query(
          `insert into game_invites (game_id, user_id, rsvp) values ($1, $2, $3) on conflict do nothing`,
          [game.id, userId, inv.rsvp],
        );
        if (ins.rowCount) {
          invitesCreated++;
          await notify(pool, userId, 'invite', `Ana invited you to ${DEMO_GAME_NAME}`, `/games/${game.id}`);
        }
      }

      return { users, friendshipsCreated, friendshipsAccepted, game, invitesCreated };
    } finally {
      await lock.query(UNLOCK_SQL).catch(() => undefined);
    }
  } finally {
    lock.release();
  }
}

export function formatSummary(r: SeedResult): string {
  const lines = ['Demo seed (development only; refuses NODE_ENV=production without --force):'];
  for (const u of DEMO_USERS) {
    const s = r.users[u.key];
    const what = [s.created ? 'created' : 'exists', s.granted ? `+${SEED_SIGNUP_CHIPS} sign-up chips` : null]
      .filter(Boolean)
      .join(', ');
    lines.push(`  ${u.email} / ${DEMO_PASSWORD}  (${what})`);
  }
  lines.push(`  friendships: ${r.friendshipsCreated} created, ${r.friendshipsAccepted} accepted`);
  lines.push(
    `  game "${DEMO_GAME_NAME}" ${r.game.created ? 'created' : 'exists'}, starts ${r.game.startsAt.toISOString()}; ` +
      `${r.invitesCreated} invites created`,
  );
  return lines.join('\n');
}

async function main(): Promise<void> {
  const force = process.argv.slice(2).includes('--force');
  // Before touching the database at all.
  assertSeedAllowed(process.env, force);
  const { loadConfig } = await import('../config.js');
  const { makePool } = await import('./pool.js');
  const { migrate } = await import('./migrate.js');
  const config = loadConfig();
  const pool = makePool(config.databaseUrl);
  try {
    await migrate(pool); // the server migrates at boot, so a fresh database works here too
    const result = await seed(pool, { force });
    console.log(formatSummary(result));
  } finally {
    await pool.end();
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(path.resolve(entry)).href) {
  main().catch((err: unknown) => {
    console.error(err instanceof SeedRefusedError ? err.message : err);
    process.exit(1);
  });
}
