/**
 * The host panel (W14, PLAN I-12): rendered by TablePage inside the host slide-over.
 *
 * Reads the live table through `useTable` (status, level, nextLevelAt, seats, seatRequests, settings) and sends host
 * commands over the socket exactly as TablePage does (`host:command` with a `HostCommand`). Sections: Game, Seat
 * requests, Players, Settings, Grant chips, Integrity. The chip grant uses `POST /api/games/:id/grant`; integrity
 * flags come from `GET /api/games/:id/integrity` (and `POST …/integrity/run`).
 */
import { formatPlayMoney } from "@poker/engine";
import type { GameSettings, HostCommand, SeatView } from "@poker/protocol";
import {
  useCallback,
  useEffect,
  useId,
  useState,
  type FormEvent,
  type JSX,
  type ReactNode,
} from "react";
import { Link } from "react-router";
import { api } from "../api/client.js";
import { getSocket } from "../api/socket.js";
import { useMe } from "../api/useMe.js";
import { useTable } from "../table/storeContext.js";
import { SettingsForm, validateSettings } from "../ui/SettingsForm.js";
import "./hostPanel.css";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function emitHost(gameId: string, command: HostCommand): void {
  getSocket().emit("host:command", { gameId, command });
}

function errorText(e: unknown): string {
  if (e instanceof Error && e.message !== "") return e.message;
  return "Something went wrong";
}

/** 252_000 → "04:12" (whole seconds, rounded up, never negative). */
function countdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/** Only the keys whose value differs (deep, by JSON) between `base` and `next`. */
export function changedSettings(
  base: GameSettings,
  next: GameSettings,
): Partial<GameSettings> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(next) as (keyof GameSettings)[]) {
    if (JSON.stringify(base[key]) !== JSON.stringify(next[key]))
      out[key] = next[key];
  }
  return out as Partial<GameSettings>;
}

const STATUS_TEXT: Record<string, string> = {
  waiting: "Waiting for players",
  running: "Running",
  paused: "Paused",
  finished: "Game over",
};

/** The current time, refreshed every second while `on`. */
function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

// ---------------------------------------------------------------------------
// Inline confirmation
// ---------------------------------------------------------------------------

function ConfirmButton({
  label,
  question,
  confirmLabel,
  disabled,
  onConfirm,
}: {
  label: string;
  question: string;
  confirmLabel: string;
  disabled?: boolean;
  onConfirm(): void;
}): JSX.Element {
  const [asking, setAsking] = useState(false);
  const shown = asking && disabled !== true;
  if (!shown) {
    return (
      <button
        type="button"
        className="btn btn-danger btn-sm"
        disabled={disabled}
        onClick={() => setAsking(true)}
      >
        {label}
      </button>
    );
  }
  return (
    <div className="host-confirm" role="group" aria-label={question}>
      <span className="small">{question}</span>
      <div className="row">
        <button
          type="button"
          className="btn btn-danger btn-sm"
          onClick={() => {
            setAsking(false);
            onConfirm();
          }}
        >
          {confirmLabel}
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => setAsking(false)}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------

function Section({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}): JSX.Element {
  const id = useId();
  return (
    <section className="host-section stack-sm" aria-labelledby={id}>
      <h3 id={id}>{title}</h3>
      {children}
    </section>
  );
}

function GameSection({ gameId }: { gameId: string }): JSX.Element {
  const status = useTable((s) => s.status);
  const level = useTable((s) => s.level);
  const nextLevelAt = useTable((s) => s.nextLevelAt);
  const now = useNow(nextLevelAt !== null && status === "running");
  const finished = status === "finished";

  return (
    <Section title="Game">
      <p data-testid="host-status">
        Status: <strong>{STATUS_TEXT[status] ?? status}</strong>
      </p>
      {level !== null ? (
        <p data-testid="host-level">
          Level {level.level} · blinds {formatPlayMoney(level.smallBlind)}/
          {formatPlayMoney(level.bigBlind)}
          {level.ante > 0 ? ` · ante ${formatPlayMoney(level.ante)}` : ""}
        </p>
      ) : (
        <p className="muted small">No level yet.</p>
      )}
      {nextLevelAt !== null && !finished && (
        <p data-testid="host-next-level" className="mono">
          Next level in {countdown(nextLevelAt - now)}
        </p>
      )}
      <div className="row">
        {status === "paused" ? (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => emitHost(gameId, { kind: "resume" })}
          >
            Resume game
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-sm"
            disabled={status !== "running"}
            onClick={() => emitHost(gameId, { kind: "pause" })}
          >
            Pause game
          </button>
        )}
        <ConfirmButton
          label="End game"
          question="End the game for everyone?"
          confirmLabel="Yes, end game"
          disabled={finished}
          onConfirm={() => emitHost(gameId, { kind: "end" })}
        />
      </div>
      {status === "running" && (
        <p className="muted small">A pause starts after the current hand.</p>
      )}
    </Section>
  );
}

function SeatRequestsSection({ gameId }: { gameId: string }): JSX.Element {
  const requests = useTable((s) => s.seatRequests);
  const finished = useTable((s) => s.status === "finished");
  return (
    <Section title="Seat requests">
      {requests.length === 0 ? (
        <p className="muted small">No one is waiting for a seat.</p>
      ) : (
        <ul className="host-list" data-testid="host-seat-requests">
          {requests.map((r) => (
            <li key={r.playerId} className="host-item">
              <span className="host-name">{r.name}</span>
              <div className="row">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={finished}
                  onClick={() =>
                    emitHost(gameId, {
                      kind: "approveSeat",
                      playerId: r.playerId,
                      approve: true,
                    })
                  }
                >
                  Approve
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={finished}
                  onClick={() =>
                    emitHost(gameId, {
                      kind: "approveSeat",
                      playerId: r.playerId,
                      approve: false,
                    })
                  }
                >
                  Reject
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function PlayersSection({
  gameId,
  hostId,
}: {
  gameId: string;
  hostId: string | null;
}): JSX.Element {
  const seats = useTable((s) => s.seats);
  const finished = useTable((s) => s.status === "finished");
  const others = seats.filter((s) => s.playerId !== hostId);
  return (
    <Section title="Players">
      {others.length === 0 ? (
        <p className="muted small">No other players are seated.</p>
      ) : (
        <ul className="host-list" data-testid="host-players">
          {others.map((p) => (
            <li key={p.playerId} className="host-item">
              <span className="host-name">
                {p.name}{" "}
                <span className="muted small">
                  seat {p.seat + 1} · {formatPlayMoney(p.stack)}
                </span>
              </span>
              <ConfirmButton
                label="Remove"
                question={`Remove ${p.name} from the table?`}
                confirmLabel="Yes, remove"
                disabled={finished}
                onConfirm={() =>
                  emitHost(gameId, { kind: "kick", playerId: p.playerId })
                }
              />
            </li>
          ))}
        </ul>
      )}
      {others.length > 0 && !finished && (
        <p className="muted small">
          A removed player is folded at their next turn and cashed out after
          the hand.
        </p>
      )}
    </Section>
  );
}

function SettingsSection({ gameId }: { gameId: string }): JSX.Element {
  const settings = useTable((s) => s.settings);
  const status = useTable((s) => s.status);
  const [base, setBase] = useState<GameSettings | null>(settings);
  const [draft, setDraft] = useState<GameSettings | null>(settings);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [seen, setSeen] = useState<GameSettings | null>(settings);

  // New settings from the server replace the form (adjusting state during render, no effect needed).
  if (settings !== seen) {
    setSeen(settings);
    setBase(settings);
    setDraft(settings);
  }

  const finished = status === "finished";

  const save = (): void => {
    setError(null);
    setNotice(null);
    if (base === null || draft === null) return;
    const valid = validateSettings(draft);
    if (!valid.ok) {
      setError("Please fix the settings first");
      return;
    }
    const changes = changedSettings(base, valid.settings);
    if (Object.keys(changes).length === 0) {
      setNotice("Nothing changed.");
      return;
    }
    emitHost(gameId, { kind: "updateSettings", settings: changes });
    setBase(valid.settings);
    setNotice("Settings sent. They apply from the next hand.");
  };

  return (
    <Section title="Settings">
      <p className="alert alert-info small">
        Changes take effect from the next hand.
      </p>
      {draft === null ? (
        <p className="muted small">Loading settings…</p>
      ) : (
        <>
          <SettingsForm
            value={draft}
            onChange={setDraft}
            locked={{ kind: true, maxSeats: status !== "waiting" }}
          />
          {error && (
            <p role="alert" className="alert">
              {error}
            </p>
          )}
          {notice && (
            <p role="status" className="muted small">
              {notice}
            </p>
          )}
          <div className="row">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={finished}
              onClick={save}
            >
              Save settings
            </button>
          </div>
        </>
      )}
    </Section>
  );
}

function GrantSection({
  gameId,
  seats,
}: {
  gameId: string;
  seats: SeatView[];
}): JSX.Element {
  const uid = useId();
  const [playerId, setPlayerId] = useState("");
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const chosen =
    seats.find((s) => s.playerId === playerId) !== undefined ? playerId : "";
  const value = Number(amount);
  const validAmount =
    amount !== "" && Number.isInteger(value) && value >= 1 && value <= 1_000_000;

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (chosen === "") {
      setError("Choose a player.");
      return;
    }
    if (!validAmount) {
      setError("Enter a whole amount from 1 to 1,000,000.");
      return;
    }
    const name = seats.find((s) => s.playerId === chosen)?.name ?? "";
    setBusy(true);
    try {
      const res = await api<{ balance: number }>(`/api/games/${gameId}/grant`, {
        method: "POST",
        body: { userId: chosen, amount: value },
      });
      setNotice(
        `Granted ${formatPlayMoney(value)} to ${name}. Their wallet now holds ${formatPlayMoney(res.balance)}.`,
      );
      setAmount("");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section title="Grant chips">
      <form className="stack-sm" onSubmit={(e) => void submit(e)} noValidate>
        <div className="host-grant">
          <div className="field">
            <label htmlFor={`${uid}-player`}>Player</label>
            <select
              id={`${uid}-player`}
              value={chosen}
              onChange={(e) => setPlayerId(e.target.value)}
            >
              <option value="">Choose a player</option>
              {seats.map((s) => (
                <option key={s.playerId} value={s.playerId}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor={`${uid}-amount`}>Amount</label>
            <input
              id={`${uid}-amount`}
              type="number"
              inputMode="numeric"
              min={1}
              max={1_000_000}
              step={1}
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </div>
        </div>
        <p className="muted small">
          Play money goes to the player&apos;s wallet, not to their stack.
        </p>
        {error && (
          <p role="alert" className="alert">
            {error}
          </p>
        )}
        {notice && (
          <p role="status" className="alert alert-success small">
            {notice}
          </p>
        )}
        <div className="row">
          <button type="submit" className="btn btn-sm" disabled={busy}>
            Grant
          </button>
        </div>
      </form>
    </Section>
  );
}

// ---------------------------------------------------------------------------
// Integrity
// ---------------------------------------------------------------------------

/** The shape of one flag from `GET /api/games/:id/integrity` (apps/server/src/routes/integrity.ts). */
export interface IntegrityFlagView {
  kind: "chipDumping" | "softPlay" | "sharedIp" | "sharedDevice";
  players: [
    { id: string; displayName: string },
    { id: string; displayName: string },
  ];
  score: number;
  evidenceHandIds: string[];
  summary: string;
  stored: boolean;
}

const KIND_TEXT: Record<
  IntegrityFlagView["kind"],
  { title: string; explain: string }
> = {
  chipDumping: {
    title: "Possible chip dumping",
    explain:
      "One player seems to be passing chips to the other on purpose, for example by betting big and then folding to them.",
  },
  softPlay: {
    title: "Possible soft play",
    explain:
      "These two players seem to avoid betting against each other, even with strong hands.",
  },
  sharedIp: {
    title: "Same network",
    explain:
      "Both players last signed in from the same internet address. This is often innocent, such as one household or office.",
  },
  sharedDevice: {
    title: "Same device",
    explain:
      "Both players last signed in from the same device. Two people sharing a device could see each other's cards.",
  },
};

type IntegrityLoad =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ok"; flags: IntegrityFlagView[] };

function readFlags(res: unknown): IntegrityFlagView[] {
  if (res && typeof res === "object" && "flags" in res) {
    const flags = (res as { flags: unknown }).flags;
    if (Array.isArray(flags)) return flags as IntegrityFlagView[];
  }
  return [];
}

function IntegritySection({ gameId }: { gameId: string }): JSX.Element {
  const [load, setLoad] = useState<IntegrityLoad>({ kind: "loading" });
  const [running, setRunning] = useState(false);

  useEffect(() => {
    const ctrl = new AbortController();
    api<unknown>(`/api/games/${gameId}/integrity`, { signal: ctrl.signal })
      .then((res) => {
        if (!ctrl.signal.aborted) setLoad({ kind: "ok", flags: readFlags(res) });
      })
      .catch((e: unknown) => {
        if (!ctrl.signal.aborted)
          setLoad({ kind: "error", message: errorText(e) });
      });
    return () => ctrl.abort();
  }, [gameId]);

  const run = useCallback(async () => {
    setRunning(true);
    try {
      const res = await api<unknown>(`/api/games/${gameId}/integrity/run`, {
        method: "POST",
      });
      setLoad({ kind: "ok", flags: readFlags(res) });
    } catch (e) {
      setLoad({ kind: "error", message: errorText(e) });
    } finally {
      setRunning(false);
    }
  }, [gameId]);

  return (
    <Section title="Integrity">
      <p className="muted small">Flags are hints for the host, not proof.</p>
      {load.kind === "loading" && <p className="muted small">Loading flags…</p>}
      {load.kind === "error" && (
        <p role="alert" className="alert">
          {load.message}
        </p>
      )}
      {load.kind === "ok" &&
        (load.flags.length === 0 ? (
          <p className="muted small">Nothing looks unusual so far.</p>
        ) : (
          <ul className="host-list" data-testid="integrity-flags">
            {load.flags.map((f) => {
              const text = KIND_TEXT[f.kind] ?? {
                title: f.kind,
                explain: "",
              };
              return (
                <li
                  key={`${f.kind}:${f.players[0].id}:${f.players[1].id}`}
                  className="host-flag stack-sm"
                  data-kind={f.kind}
                >
                  <div className="row row-between">
                    <strong>{text.title}</strong>
                    <span className="badge badge-gold">
                      Score {Math.round(f.score * 100) / 100}
                    </span>
                  </div>
                  <span>
                    {f.players[0].displayName} and {f.players[1].displayName}
                  </span>
                  {text.explain !== "" && (
                    <span className="small">{text.explain}</span>
                  )}
                  {f.summary !== "" && (
                    <span className="muted small">{f.summary}</span>
                  )}
                  {f.evidenceHandIds.length > 0 && (
                    <div className="host-evidence">
                      <span className="small">Evidence hands:</span>
                      {f.evidenceHandIds.map((h, i) => (
                        <Link key={h} to={`/history/${h}`} className="small">
                          Hand {i + 1}
                        </Link>
                      ))}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        ))}
      <div className="row">
        <button
          type="button"
          className="btn btn-sm"
          disabled={running}
          onClick={() => void run()}
        >
          Run check now
        </button>
      </div>
    </Section>
  );
}

// ---------------------------------------------------------------------------
// The panel
// ---------------------------------------------------------------------------

export function HostPanel({ gameId }: { gameId: string }): JSX.Element {
  const { me } = useMe();
  const seats = useTable((s) => s.seats);
  return (
    <div className="host-panel-body stack" data-game-id={gameId}>
      <GameSection gameId={gameId} />
      <SeatRequestsSection gameId={gameId} />
      <PlayersSection gameId={gameId} hostId={me?.id ?? null} />
      <SettingsSection gameId={gameId} />
      <GrantSection gameId={gameId} seats={seats} />
      <IntegritySection gameId={gameId} />
    </div>
  );
}
