import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router";
import type { StoreApi } from "zustand";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SeatView } from "@poker/protocol";
import { HostPanel } from "../src/pages/HostPanel.js";
import {
  createBareTableStore,
  TableStoreProvider,
} from "../src/table/storeContext.js";
import type { TableState } from "../src/table/types.js";
import { defaultSettings } from "../src/ui/SettingsForm.js";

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
    emit: vi.fn(),
  };
});

vi.mock("../src/api/client.js", () => ({
  api: mocks.api,
  ApiError: mocks.ApiError,
}));
vi.mock("../src/api/socket.js", () => ({
  getSocket: () => ({ emit: mocks.emit }),
}));
vi.mock("../src/api/useMe.js", () => ({
  useMe: () => ({
    me: {
      id: HOST,
      email: "ana@example.com",
      displayName: "Ana",
      avatarUrl: "",
    },
    loading: false,
    refresh: async () => {},
    setMe: () => {},
  }),
}));

const GAME = "11111111-1111-4111-8111-111111111111";
const HOST = "22222222-2222-4222-8222-222222222222";
const BEN = "33333333-3333-4333-8333-333333333333";
const CY = "44444444-4444-4444-8444-444444444444";
const DEE = "55555555-5555-4555-8555-555555555555";
const HAND1 = "66666666-6666-4666-8666-666666666666";
const HAND2 = "77777777-7777-4777-8777-777777777777";

function seat(n: number, playerId: string, name: string): SeatView {
  return {
    seat: n,
    playerId,
    name,
    avatarUrl: null,
    stack: 1000,
    bet: 0,
    folded: false,
    allIn: false,
    sittingOut: false,
    connected: true,
    cardsVisible: null,
    hasCards: false,
  };
}

const FLAGS = {
  flags: [
    {
      kind: "chipDumping",
      players: [
        { id: BEN, displayName: "Ben" },
        { id: CY, displayName: "Cy" },
      ],
      score: 0.9,
      evidenceHandIds: [HAND1, HAND2],
      summary: "Ben folded strong hands to Cy",
      stored: true,
    },
    {
      kind: "sharedIp",
      players: [
        { id: BEN, displayName: "Ben" },
        { id: CY, displayName: "Cy" },
      ],
      score: 0.5,
      evidenceHandIds: [],
      summary: "",
      stored: false,
    },
  ],
};

function makeStore(overrides?: Partial<TableState>): StoreApi<TableState> {
  return createBareTableStore({
    gameId: GAME,
    status: "running",
    settings: defaultSettings("cash"),
    level: {
      level: 1,
      smallBlind: 1,
      bigBlind: 2,
      ante: 0,
      anteKind: "none",
      durationMinutes: 60,
    },
    nextLevelAt: null,
    seats: [seat(0, HOST, "Ana"), seat(1, BEN, "Ben"), seat(2, CY, "Cy")],
    seatRequests: [{ playerId: DEE, name: "Dee" }],
    ...overrides,
  });
}

function renderPanel(store: StoreApi<TableState>): void {
  render(
    <MemoryRouter>
      <TableStoreProvider store={store}>
        <HostPanel gameId={GAME} />
      </TableStoreProvider>
    </MemoryRouter>,
  );
}

function section(name: string): HTMLElement {
  return screen.getByRole("region", { name });
}

function lastCommand(): unknown {
  const call = mocks.emit.mock.calls.at(-1);
  expect(call?.[0]).toBe("host:command");
  return (call?.[1] as { command: unknown }).command;
}

beforeEach(() => {
  mocks.emit.mockReset();
  mocks.api.mockReset();
  mocks.api.mockImplementation((path: string) => {
    if (path.endsWith("/integrity") || path.endsWith("/integrity/run"))
      return Promise.resolve(FLAGS);
    return Promise.resolve({});
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("HostPanel", () => {
  it("renders every section with its heading", async () => {
    renderPanel(makeStore());
    for (const name of [
      "Game",
      "Seat requests",
      "Players",
      "Settings",
      "Grant chips",
      "Integrity",
    ]) {
      expect(screen.getByRole("heading", { name })).toBeInTheDocument();
    }
    expect(
      screen.queryByRole("button", { name: "Close" }),
    ).not.toBeInTheDocument();
    await screen.findByTestId("integrity-flags");
  });

  it("pauses a running game and resumes a paused one", async () => {
    const store = makeStore();
    renderPanel(store);
    fireEvent.click(screen.getByRole("button", { name: "Pause game" }));
    expect(mocks.emit).toHaveBeenCalledWith("host:command", {
      gameId: GAME,
      command: { kind: "pause" },
    });
    act(() => store.setState({ status: "paused" }));
    expect(
      screen.queryByRole("button", { name: "Pause game" }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Resume game" }));
    expect(lastCommand()).toEqual({ kind: "resume" });
    await screen.findByTestId("integrity-flags");
  });

  it("shows the level and the time to the next level", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const now = Date.now();
    renderPanel(
      makeStore({
        level: {
          level: 3,
          smallBlind: 75,
          bigBlind: 150,
          ante: 0,
          anteKind: "none",
          durationMinutes: 15,
        },
        nextLevelAt: now + 252_000,
      }),
    );
    expect(screen.getByTestId("host-level")).toHaveTextContent(
      "Level 3 · blinds $75/$150",
    );
    expect(screen.getByTestId("host-next-level")).toHaveTextContent(
      "Next level in 04:12",
    );
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.getByTestId("host-next-level")).toHaveTextContent(
      "Next level in 04:10",
    );
    await screen.findByTestId("integrity-flags");
  });

  it("ends the game only after the inline confirmation", async () => {
    renderPanel(makeStore());
    const game = section("Game");
    fireEvent.click(within(game).getByRole("button", { name: "End game" }));
    expect(mocks.emit).not.toHaveBeenCalled();
    expect(within(game).getByText("End the game for everyone?")).toBeVisible();
    fireEvent.click(within(game).getByRole("button", { name: "Cancel" }));
    expect(mocks.emit).not.toHaveBeenCalled();
    fireEvent.click(within(game).getByRole("button", { name: "End game" }));
    fireEvent.click(
      within(game).getByRole("button", { name: "Yes, end game" }),
    );
    expect(lastCommand()).toEqual({ kind: "end" });
    await screen.findByTestId("integrity-flags");
  });

  it("approves and rejects seat requests", async () => {
    renderPanel(makeStore());
    const requests = section("Seat requests");
    expect(within(requests).getByText("Dee")).toBeInTheDocument();
    fireEvent.click(within(requests).getByRole("button", { name: "Approve" }));
    expect(lastCommand()).toEqual({
      kind: "approveSeat",
      playerId: DEE,
      approve: true,
    });
    fireEvent.click(within(requests).getByRole("button", { name: "Reject" }));
    expect(lastCommand()).toEqual({
      kind: "approveSeat",
      playerId: DEE,
      approve: false,
    });
    await screen.findByTestId("integrity-flags");
  });

  it("lists seated players other than the host and removes one after confirming", async () => {
    renderPanel(makeStore());
    const players = section("Players");
    const items = within(players).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(within(players).queryByText(/^Ana/)).not.toBeInTheDocument();
    const benRow = items.find((li) => li.textContent?.includes("Ben"));
    if (!benRow) throw new Error("Ben row missing");
    fireEvent.click(within(benRow).getByRole("button", { name: "Remove" }));
    expect(mocks.emit).not.toHaveBeenCalled();
    expect(
      within(benRow).getByText("Remove Ben from the table?"),
    ).toBeVisible();
    fireEvent.click(within(benRow).getByRole("button", { name: "Yes, remove" }));
    expect(lastCommand()).toEqual({ kind: "kick", playerId: BEN });
    await screen.findByTestId("integrity-flags");
  });

  it("sends only the changed settings as updateSettings and notes the next hand", async () => {
    renderPanel(makeStore());
    const settings = section("Settings");
    expect(
      within(settings).getByText("Changes take effect from the next hand."),
    ).toBeInTheDocument();

    fireEvent.click(
      within(settings).getByRole("button", { name: "Save settings" }),
    );
    expect(mocks.emit).not.toHaveBeenCalled();
    expect(within(settings).getByRole("status")).toHaveTextContent(
      "Nothing changed.",
    );

    fireEvent.change(within(settings).getByLabelText("Turn time (seconds)"), {
      target: { value: "30" },
    });
    fireEvent.click(
      within(settings).getByRole("button", { name: "Save settings" }),
    );
    expect(lastCommand()).toEqual({
      kind: "updateSettings",
      settings: { turnSeconds: 30 },
    });
    expect(within(settings).getByRole("status")).toHaveTextContent(
      "next hand",
    );

    // A second edit is diffed against what was already sent.
    fireEvent.click(
      within(settings).getByLabelText("Host approves each seat"),
    );
    fireEvent.click(
      within(settings).getByRole("button", { name: "Save settings" }),
    );
    expect(lastCommand()).toEqual({
      kind: "updateSettings",
      settings: { seatApproval: true },
    });
    await screen.findByTestId("integrity-flags");
  });

  it("grants chips with the right body and shows the new balance", async () => {
    renderPanel(makeStore());
    const grant = section("Grant chips");
    fireEvent.change(within(grant).getByLabelText("Player"), {
      target: { value: BEN },
    });
    fireEvent.change(within(grant).getByLabelText("Amount"), {
      target: { value: "500" },
    });
    mocks.api.mockResolvedValueOnce({ balance: 2500 });
    fireEvent.click(within(grant).getByRole("button", { name: "Grant" }));
    await waitFor(() =>
      expect(mocks.api).toHaveBeenCalledWith(`/api/games/${GAME}/grant`, {
        method: "POST",
        body: { userId: BEN, amount: 500 },
      }),
    );
    expect(await within(grant).findByRole("status")).toHaveTextContent(
      "Granted $500 to Ben. Their wallet now holds $2,500.",
    );
  });

  it("shows the server error when a grant fails", async () => {
    renderPanel(makeStore());
    await screen.findByTestId("integrity-flags");
    const grant = section("Grant chips");
    fireEvent.change(within(grant).getByLabelText("Player"), {
      target: { value: CY },
    });
    fireEvent.change(within(grant).getByLabelText("Amount"), {
      target: { value: "100" },
    });
    mocks.api.mockRejectedValueOnce(
      new mocks.ApiError(400, "That player is not in this game"),
    );
    fireEvent.click(within(grant).getByRole("button", { name: "Grant" }));
    expect(await within(grant).findByRole("alert")).toHaveTextContent(
      "That player is not in this game",
    );
  });

  it("rejects a grant without a player or with a bad amount, without calling the server", async () => {
    renderPanel(makeStore());
    await screen.findByTestId("integrity-flags");
    const grant = section("Grant chips");
    fireEvent.click(within(grant).getByRole("button", { name: "Grant" }));
    expect(within(grant).getByRole("alert")).toHaveTextContent(
      "Choose a player.",
    );
    fireEvent.change(within(grant).getByLabelText("Player"), {
      target: { value: BEN },
    });
    fireEvent.change(within(grant).getByLabelText("Amount"), {
      target: { value: "0" },
    });
    fireEvent.click(within(grant).getByRole("button", { name: "Grant" }));
    expect(within(grant).getByRole("alert")).toHaveTextContent(
      "whole amount",
    );
    expect(mocks.api).not.toHaveBeenCalledWith(
      `/api/games/${GAME}/grant`,
      expect.anything(),
    );
  });

  it("lists integrity flags with explanations and evidence links, and runs a check", async () => {
    renderPanel(makeStore());
    const list = await screen.findByTestId("integrity-flags");
    expect(mocks.api).toHaveBeenCalledWith(
      `/api/games/${GAME}/integrity`,
      expect.objectContaining({ signal: expect.any(AbortSignal) as unknown }),
    );
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    const dump = items[0];
    if (!dump) throw new Error("missing flag");
    expect(dump).toHaveTextContent("Possible chip dumping");
    expect(dump).toHaveTextContent("Ben and Cy");
    expect(dump).toHaveTextContent("passing chips");
    expect(within(dump).getByRole("link", { name: "Hand 1" })).toHaveAttribute(
      "href",
      `/history/${HAND1}`,
    );
    expect(within(dump).getByRole("link", { name: "Hand 2" })).toHaveAttribute(
      "href",
      `/history/${HAND2}`,
    );
    const ip = items[1];
    if (!ip) throw new Error("missing flag");
    expect(ip).toHaveTextContent("Same network");
    expect(within(ip).queryByRole("link")).not.toBeInTheDocument();
    expect(
      screen.getByText("Flags are hints for the host, not proof."),
    ).toBeInTheDocument();

    mocks.api.mockResolvedValueOnce({ flags: [] });
    fireEvent.click(screen.getByRole("button", { name: "Run check now" }));
    await waitFor(() =>
      expect(mocks.api).toHaveBeenCalledWith(
        `/api/games/${GAME}/integrity/run`,
        { method: "POST" },
      ),
    );
    expect(
      await screen.findByText("Nothing looks unusual so far."),
    ).toBeInTheDocument();
  });

  it("shows an integrity load error", async () => {
    mocks.api.mockRejectedValueOnce(
      new mocks.ApiError(403, "Only the host can see integrity flags"),
    );
    renderPanel(makeStore());
    expect(
      await within(section("Integrity")).findByRole("alert"),
    ).toHaveTextContent("Only the host can see integrity flags");
  });

  it("disables pause in a game that is not running yet", async () => {
    renderPanel(makeStore({ status: "waiting", level: null }));
    expect(screen.getByRole("button", { name: "Pause game" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "End game" })).toBeEnabled();
    expect(screen.getByText("No level yet.")).toBeInTheDocument();
    await screen.findByTestId("integrity-flags");
  });

  it("disables what cannot apply to a finished game", async () => {
    renderPanel(makeStore({ status: "finished" }));
    expect(screen.getByRole("button", { name: "Pause game" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "End game" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Reject" })).toBeDisabled();
    for (const b of screen.getAllByRole("button", { name: "Remove" }))
      expect(b).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Save settings" }),
    ).toBeDisabled();
    expect(screen.getByTestId("host-status")).toHaveTextContent("Game over");
    // The flags stay readable after the game.
    expect(await screen.findByTestId("integrity-flags")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Run check now" })).toBeEnabled();
  });

  it("refreshes the settings form when the table pushes new settings", async () => {
    const store = makeStore();
    renderPanel(store);
    const settings = section("Settings");
    act(() =>
      store.setState({
        settings: { ...defaultSettings("cash"), turnSeconds: 45 },
      }),
    );
    expect(
      within(settings).getByLabelText("Turn time (seconds)"),
    ).toHaveValue(45);
    await screen.findByTestId("integrity-flags");
  });
});
