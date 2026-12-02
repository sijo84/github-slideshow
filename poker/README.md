# Private Texas Hold'em

A private web app for playing No-Limit Texas Hold'em with friends. A host schedules a cash game or a tournament, invites friends, and everyone plays at a semi-3D table in the browser. The server deals with a verifiable shuffle, keeps every hand for review, and works out who owes whom at the end.

What it is not:

- **No real money.** Chips are play money, shown as play dollars (1 chip = $1). You cannot buy chips, and you cannot cash them out.
- **One table per game.** No multi-table tournaments.
- **One server process.** It does not scale across machines. That is fine for a group of friends.
- No native mobile app, and no email or SMS. Invites and reminders are in-app notifications.

## Features

**Games and scheduling**
- Cash games and tournaments, 2 to 9 seats, No-Limit Hold'em only.
- Schedule a game for a future time, invite friends, and let them answer yes, maybe or no.
- RSVP'd players get an in-app reminder 10 minutes before the start and a notification when the table opens.
- Download the game as an `.ics` calendar file.
- Games are private: only the host and invited users can see or join them.

**The table**
- A semi-3D table (three.js) with each seat's avatar, name, stack, bet and cards.
- Every movement is an eased animation: dealing, bets, pot collection, pot awards, card flips, seat changes and panels.
- One seat at a time is highlighted with a countdown ring. A separate indicator shows when the time bank is in use.
- Turn timer and time bank. When both run out the server checks for you if it can, and folds otherwise.
- Your own win probability against random hands, computed live in your browser. Everyone's exact equity is shown only once all remaining players are all in with cards face up.
- Table chat: text only, 200 characters per message, 5 messages per 10 seconds.

**Fairness**
- Each deck comes from a server seed and the players' own seeds. The server commits to its seed before it sees yours.
- Your browser checks every card it receives during play, and writes "Cards verified" in the hand log.
- When the game ends, all seeds are published and "Verify whole game" checks every hand. See [Fairness](#fairness).

**History and replayer**
- Every hand is stored as an event log.
- Replay any hand of a game you were in, step by step, with play, pause, step and speed controls, on the same table.

**Host controls**
- Blind level schedule, min and max buy-in, ante type and size, turn timer, time bank and top-up, rebuys, starting stack, payouts, seat approval and auto-start.
- Start, pause, resume and end the game. Approve seat requests. Remove a player.
- Changes made during play take effect from the next hand.

**Wallet and settlement**
- Each user has a chip wallet backed by a double-entry ledger. Balances never go negative and the ledger always sums to zero.
- Buy-ins and cash-outs move chips between your wallet and the table.
- At the end, the settlement page lists who owes whom in play dollars, with at most one transfer fewer than the number of players.

**Friends, stats and notes**
- Send, accept, decline and remove friend requests.
- Stats per friend: hands played, VPIP, PFR, aggression factor, net chips, tournaments won.
- Private notes and a colour tag on any player. Only you can read your notes.

**Integrity**
- After each hand the server looks for chip dumping, soft play, and players on the same IP address or device. The host sees the flags with the evidence hands. See [Integrity checks](#integrity-checks).

## Setup

### Requirements

- Node.js 22 (`.nvmrc` says `22`; `package.json` requires `>=22.22.2`).
- PostgreSQL 16.

### 1. Database

Create a role `poker` (password `poker`) and three databases it owns: one for development, one for unit and integration tests, and one for end-to-end tests. As the Postgres superuser:

```bash
sudo -u postgres psql -c "create role poker login password 'poker' createdb"
sudo -u postgres createdb -O poker poker_dev
sudo -u postgres createdb -O poker poker_test
sudo -u postgres createdb -O poker poker_e2e
```

No extensions are needed. `gen_random_uuid()` is built into PostgreSQL 16.

The role must own the databases. Server tests create and drop their own schema in `poker_test`, and the e2e run empties schema `public` in `poker_e2e`.

### 2. Install and migrate

From the `poker/` folder:

```bash
npm ci
npm run db:migrate -w @poker/server
```

The server also runs any pending migrations every time it starts, so the second command is optional. Migrations are the plain SQL files in `apps/server/migrations/`, applied in name order and recorded in the table `schema_migrations`.

### 3. Run it

```bash
REGISTRATION=open npm run dev
```

- Web: http://localhost:5173
- API: http://localhost:3001 (the web dev server proxies `/api`, `/avatars` and `/socket.io` to it)

Open http://localhost:5173 in the browser. The API port is only for tools such as `curl localhost:3001/api/health`.

`REGISTRATION=open` lets anyone sign up without an invite code. Without it, registration needs an invite code (see [Configuration](#configuration)).

### 4. Demo data (optional)

```bash
npm run seed -w @poker/server
```

This creates the demo users ana, ben, cleo and dan, all with the password `pokerpoker1`, makes them friends and schedules one game. Running it twice does no harm.

### The first account in invite mode

With the default `REGISTRATION=invite`, every sign-up needs an unused invite code. Any signed-in user can make codes on the Profile page, under "Invite codes". To get the very first account, do one of these:

- start once with `REGISTRATION=open`, sign up, then restart without it; or
- run the demo seed; or
- insert a code by hand and use it on the sign-up form:
  ```bash
  psql postgres://poker:poker@localhost:5432/poker_dev -c "insert into invite_codes (code) values ('first-friend')"
  ```

Every new account gets $10,000 in play chips.

## Commands

Run from `poker/`.

| What | Command |
|---|---|
| Install | `npm ci` |
| Lint | `npm run lint` |
| Types | `npm run typecheck` |
| Unit and integration tests | `npm test` or `npx vitest run` (one file: `npx vitest run <path>`) |
| End-to-end tests | `npm run e2e` (one file: `npm run e2e -- e2e/table.spec.ts`) |
| Migrate | `npm run db:migrate -w @poker/server` |
| Dev (web and API) | `npm run dev` |
| Dev, API only | `npm run dev:server` |
| Dev, web only | `npm run dev:web` |
| Demo seed | `npm run seed -w @poker/server` |
| Build the web client | `npm run build` |
| Production start | `NODE_ENV=production npm start` |

The e2e run needs Playwright's Chromium. Install it once with `npx playwright install --with-deps chromium`.

## Configuration

The server reads these environment variables (`apps/server/src/config.ts`). All are optional.

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3001` | Port the server listens on. |
| `HOST` | `localhost` | Address the server binds to. Use `0.0.0.0` if the reverse proxy runs on another machine or container. |
| `DATABASE_URL` | `postgres://poker:poker@localhost:5432/poker_dev` | PostgreSQL connection string. |
| `REGISTRATION` | `invite` | `invite`: sign-up needs an unused invite code. `open`: anyone who can reach the site can sign up. |
| `PUBLIC_ORIGIN` | `http://localhost:5173` | The origin people open in the browser, scheme, host and port, no trailing slash. State-changing requests and socket connections from any other `Origin` are refused. |
| `SECURE_COOKIES` | `false` | `true` or `1` marks the session cookie `Secure`, so it is only sent over HTTPS. |
| `TRUST_PROXY` | `loopback` | Which proxies may set `X-Forwarded-For`, so the server sees each player's real IP. `true`, `false`, a hop count such as `1`, or an address list such as `loopback` or `10.0.0.0/8`. |
| `AVATAR_DIR` | `data/avatars` | Where uploaded avatars are stored. A relative path is resolved against `apps/server/`. |
| `RATE_LIMIT_MAX` | `300` | Requests per minute per IP across the API. |
| `AUTH_RATE_LIMIT_MAX` | `10` | Requests per minute per IP to sign-up and login. |
| `NODE_ENV` | (unset) | `production` makes the server also serve the built web client. `test` is set by the test runner. |

The socket layer has its own fixed limits: 10 table messages per second and 5 chat messages per 10 seconds per connection.

## Production

```bash
npm ci
npm run build
NODE_ENV=production \
  PUBLIC_ORIGIN=https://poker.example.com \
  SECURE_COOKIES=true \
  npm start
```

- `npm run build` builds the web client into `apps/web/dist`. The server runs from TypeScript through `tsx`, so it has no build step.
- With `NODE_ENV=production` the server serves `apps/web/dist` and returns `index.html` for every other GET outside `/api`, `/avatars` and `/socket.io`. Web and API share one origin and one port (`PORT`, default 3001).
- **Set `PUBLIC_ORIGIN`** to the exact address people use. Its default is the dev address, so without it every login and every socket connection is refused. To try production mode on your own machine, use `PUBLIC_ORIGIN=http://localhost:3001`.
- **Put HTTPS in front.** Run a reverse proxy such as Caddy or nginx that terminates TLS and forwards to `localhost:3001`, including WebSocket upgrades for `/socket.io`. Then set `SECURE_COOKIES=true`. `NODE_ENV=production` does not turn on secure cookies by itself.
- If the proxy is on the same machine, the default `TRUST_PROXY=loopback` is right. Otherwise set it to the proxy's address or a hop count, and set `HOST=0.0.0.0`. If it is wrong, every player appears to have the proxy's IP, and the shared-IP check flags everyone.
- **Run exactly one server process.** Tables, timers and the scheduler live in memory. Two processes on one database would deal two different games.
- Back up the PostgreSQL database and the avatar folder (`apps/server/data/avatars` by default).
- The server applies migrations at startup and shuts down cleanly on `SIGINT` and `SIGTERM`.

## Architecture

```
 Browser
 +----------------------------------------------------------+
 |  React 19 app (pages, host panel, replayer)              |
 |  three.js table (@react-three/fiber) + tween module      |
 |  equity web worker      card proofs checked in browser   |
 +----------------------------------------------------------+
            |  REST /api/*               |  Socket.IO /socket.io
            |  (cookie session)          |  (table events, chat, notify)
            v                            v
 +----------------------------------------------------------+
 |  Fastify 5 server (Node 22), one process                 |
 |   routes: auth, games, friends, history, wallet, ...     |
 |   TableManager: one in-memory table per running game     |
 |   engine: rules, pots, shuffle, evaluator, collusion     |
 |   scheduler: opens tables and sends reminders            |
 +----------------------------------------------------------+
            |
            v
 +----------------------------------------------------------+
 |  PostgreSQL 16: users, sessions, games, hands (event     |
 |  logs), hand seeds, ledger, chat, notes, flags           |
 +----------------------------------------------------------+
```

The server is the only authority. Browsers never receive the deck or another player's hidden cards, and every action is checked against the legal actions for that seat.

### Folders

- `packages/engine` — pure TypeScript, no I/O: cards, hand evaluator, NLHE hand state machine, side pots, blind schedules, shuffle and commitments (`rng.ts`), equity, settlement, player stats, collusion heuristics. Used by both server and browser.
- `packages/protocol` — zod schemas and types for every socket event and the game settings, shared by server and web.
- `apps/server` — Fastify app (`app.ts`), boot (`main.ts`), config, auth and sessions, REST routes (`routes/`), Socket.IO layer and table manager (`realtime/`), scheduler and tournament logic (`games/`), ledger (`wallet/`), avatar storage, and SQL migrations (`migrations/`).
- `apps/web` — React app: pages (`pages/`), the 3D table and its components (`table/`), tween and easing (`anim/`), replayer (`replayer/`), equity worker (`workers/`), API and socket clients (`api/`).
- `e2e` — Playwright specs that drive several browsers against a real server and the `poker_e2e` database.

## Fairness

### In plain words

Before each hand the server picks a secret random number, its seed. It does not show the seed. It shows a fingerprint of it instead (a hash). The fingerprint is published before anyone's own seed is collected, so the server is locked in. It cannot change its seed later without the fingerprint no longer matching.

Each player's browser then sends its own random seed. The deck is shuffled from the server's seed and all the players' seeds together. The server cannot know in advance what the players will send, and no player can know the server's seed.

At the start of the hand the server also publishes a fingerprint of every one of the 52 card positions. Whenever you see a card, your own or one on the board, your browser checks it against that position's fingerprint. If every check passes you see "Cards verified" in the hand log. A failure shows "Card verification failed".

The seeds stay secret until the game is over. If they were published after each hand, anyone could rebuild the whole deck, including the cards other players folded, while the game is still going. When the game ends, every seed is published. Open **History**, find the game, and press **Verify whole game**. Your browser rebuilds every deck and checks it against everything that was announced and dealt.

### Precisely

All hashes are SHA-256 and all values are lowercase hex. The code is in `packages/engine/src/rng.ts`. Cards are numbered `rank * 4 + suit`, with ranks `23456789TJQKA` (0 to 12) and suits `cdhs` (0 to 3), so `2c` = 0 and `As` = 51.

1. **Commitment.** For each hand the server draws `serverSeed` (32 bytes from the platform CSPRNG) and a separate `saltKey` (32 bytes). It publishes `commitment = sha256(utf8(serverSeed))` in a `hand:commitment` event, before it collects client seeds. The commitment for the next hand is also sent at the end of each hand.
2. **Client seeds.** Each seated browser answers with a fresh 16-byte `clientSeed`. The server waits up to 2 seconds. A player who does not answer is dealt in without a seed.
3. **Deck.** A stream of 32-bit numbers comes from `HMAC-SHA256(key = utf8(serverSeed), message = sortedClientSeeds.join('|') + ':' + handNumber + ':' + counter)`, with `counter` = 0, 1, 2, … Each 32-byte block gives eight big-endian uint32 values. Starting from the ordered deck `[0..51]`, a Fisher–Yates shuffle runs `i` from 51 down to 1 and swaps position `i` with `j = uniformInt(i + 1)`. `uniformInt(n)` uses rejection sampling: it discards any value `>= 2^32 - (2^32 mod n)` and returns `x mod n`, so there is no modulo bias.
4. **Per-card commitments.** For each deck position `p` (0 to 51): `salt_p = hex(HMAC-SHA256(key = utf8(saltKey), message = 'salt:' + p))` and `cardCommitments[p] = sha256(utf8(salt_p + ':' + p + ':' + deck[p]))`. All 52 are published in the `handStarted` event.
5. **Deal order.** With `n` players in deal order (first seat left of the button, button last), position `r * n + k` is the `r`-th hole card of the `k`-th player. Then come burn, flop, flop, flop, burn, turn, burn, river.
6. **Card proofs during play.** With each card you are shown, the server sends `cardProof { position, card, salt }`. Hole cards go only to their owner. Board cards and hands shown at showdown go to everyone. Folded cards and burns never get a proof. The browser (`apps/web/src/table/verify.ts`) checks that the hash matches `cardCommitments[position]`, that the position is the one the deal order gives for that card, and that it is the card it was actually shown. At hand end it logs "Cards verified" only if all proofs check out and both of your own hole cards were proven.
7. **Reveal.** Seeds are stored in the table `hand_seeds`. `GET /api/games/:id/fairness` returns `{ handId, handNumber, commitment, serverSeed, saltKey, clientSeeds }` for every hand, to the host and the game's players, and answers 409 until the game status is `finished`.
8. **Verify whole game** (`verifyGame` in `apps/web/src/table/verify.ts`, button on the History page). For each hand it checks that `sha256(serverSeed)` equals the commitment, rebuilds the deck from the seeds, checks that the commitment and hand number match the ones in the hand's `handStarted` event, recomputes all 52 card commitments from `saltKey` and compares them with the published ones, checks the client seeds against the hand record, and checks every dealt hole card, shown hand and board card against the rebuilt deck. Each hand shows "verified" or the first problem found.

### What this proves, and what it does not

- It proves that each deck was fixed before the hand began and was not changed during the hand, and that the cards you saw are the cards in that deck.
- It proves the server could not pick a deck after seeing the players' seeds.
- It is **not** a lab certification (such as GLI or iTech Labs). It is a cryptographically secure shuffle with a public commit-and-reveal log.
- **The server operator can still see every card.** The server holds the deck during the hand. Whoever runs the server, and anyone with access to its memory or database, could see hole cards. Only play with a host you trust.
- Players who do not send a seed (for example, because they lost connection) add nothing to that hand's shuffle.
- After the game ends, the published seeds let any player rebuild every deck, including folded cards.

## Integrity checks

After every hand (every 25 hands once a single analysis takes over 50 ms), and when the host presses "Run check now", the server analyses the game's hands (`packages/engine/src/collusion.ts`). When someone sits down, it also compares the seated players' latest sessions. The results appear only to the host, in the Host panel under "Integrity", with the evidence hands listed.

What is flagged:

- **Chip dumping** (player A to player B). A "strong fold" is when A folds on the turn or river to B's bet or raise while A's hand was actually better, in a pot of at least 10 big blinds. A pair is flagged after 3 strong folds, or after 2 strong folds plus at least 50 big blinds lost by A to B in pots only the two of them played after the flop.
- **Soft play** (a pair). Once two players have had at least 15 pots heads-up after the flop, they are flagged if they bet and raise against each other less than a quarter as often as each of them does against everyone else.
- **Shared IP.** Two players connected from the same IP address. Loopback addresses (`127.0.0.1`, `::1`) are ignored, so local development does not flag everyone.
- **Shared device.** Two players whose browsers sent the same device id. The browser makes this id and keeps it in local storage.

**Flags are hints for the host, never automatic bans.** The app never blocks, removes or punishes anyone because of a flag. The host decides what, if anything, to do.

Limits:

- It cannot detect ghosting (someone else advising a player), screen sharing, or any communication outside the app: phone calls, messages, sitting in the same room.
- A shared IP is normal among friends on the same Wi-Fi or in the same house. A shared device id is normal when people take turns on one computer.
- Every heuristic has innocent explanations: a bad fold, friendly play, a small sample. Thresholds are fixed in code and cannot be changed in the app.
- Collusion through many accounts is limited by invite codes (`REGISTRATION=invite`). With open registration, anyone could create accounts to collect sign-up chips and dump them to one player.

## Money disclaimer

- Everything in this app is play money. Chips are shown as dollars only for convenience: 1 chip = $1 play money.
- Chips come from two places only: $10,000 when you sign up, and grants from a game host. There is no way to buy chips and no way to cash them out.
- The settlement page only lists who owes whom in play dollars, for example "Ben owes Ana $1,250". It says: "Play money only. Settle any real-money arrangements among yourselves, outside this app."
- The app never takes, holds or sends real money. It has no payment features.
- Any real-money arrangement is strictly between the players, outside the app. It is their own responsibility, including under the law where they live.

## Testing

### Unit and integration tests (Vitest)

`vitest.config.ts` defines four projects:

- **engine** (`packages/engine/test`): evaluator, hand rules (blinds, heads-up, antes, min-raise, short all-ins, side pots, split pots, odd chips), random play simulation with chip conservation, shuffle and commitment known-answer tests, equity, settlement, stats, collusion heuristics.
- **protocol** (`packages/protocol/test`): the zod schemas.
- **server** (`apps/server/test`): migrations, auth and sessions, CSRF and headers, friends, games and scheduling, notifications, profile and avatars, notes, wallet and ledger (including a forced concurrency race), host controls, socket layer, table manager, full table integration with bots, tournaments, history and fairness, integrity, stats. It uses the `poker_test` database. Each test file creates and drops its own schema, so files run in parallel.
- **web** (`apps/web/test`, jsdom): pages, table components, store, tweens and easing, replayer, equity worker, card verification.

Run one file:

```bash
npx vitest run packages/engine/test/rng.test.ts
```

Run one project: `npx vitest run --project engine`.

### End-to-end tests (Playwright)

`e2e/*.spec.ts` run in Chromium, one worker, one at a time. Playwright starts the API with `DATABASE_URL` pointing at `poker_e2e`, `REGISTRATION=open` and high rate limits, after emptying that database. It also starts the web dev server. Ports 3001 and 5173 must be free.

- `smoke.spec.ts`: the login page loads.
- `social.spec.ts`: friends, scheduling, invites, RSVP, the calendar file and access control.
- `table.spec.ts`: three players play a hand; an all-in shows both equities; animations do not jump.
- `history.spec.ts`: a player replays a hand step by step and never sees folded cards.
- `tournament.spec.ts`: a tournament runs to the end, and results and settlement add up.

Run one file:

```bash
npm run e2e -- e2e/table.spec.ts
```

### CI

`.github/workflows/poker.yml` (at the repository root) runs on pushes and pull requests that touch `poker/`. It starts PostgreSQL 16, creates the role and databases, then runs `npm ci`, lint, typecheck, `npx vitest run`, installs Chromium and runs the e2e suite.

## Known limits

- One table per game. No multi-table tournaments.
- One server process. Live table state is kept in memory, so a server restart drops it, including any hand in progress. Finished hands are already stored. Avoid restarting during a game.
- No email or SMS. Invites, reminders and seat requests are in-app notifications only.
- Desktop browsers first. The table works at phone width (390 px), but there is no native app.
- The server operator can see all cards (see [Fairness](#fairness)).
- Integrity checks are heuristics with fixed thresholds and cannot see outside the app.

### Out of scope

Real-money payments, buying in-game currency, multi-table tournaments, native mobile apps, email and SMS, horizontal scaling, formal RNG lab certification.
