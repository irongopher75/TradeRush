import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { apiClient } from "./lib/apiClient";
import { createMarketSocket } from "./lib/socketClient";
import { marketStore, patchMarket } from "./store/marketStore";
import { sessionStore } from "./store/sessionStore";
import { AppRouter } from "./router";

vi.mock("./lib/socketClient", () => ({ createMarketSocket: vi.fn() }));

const socket = { on: vi.fn(), off: vi.fn(), connect: vi.fn(), disconnect: vi.fn() };

beforeEach(() => {
  vi.mocked(createMarketSocket).mockReturnValue(socket as never);
  vi.spyOn(apiClient, "companies").mockResolvedValue([]);
  vi.mocked(createMarketSocket).mockClear();
  sessionStore.set(() => null);
});

describe("AppRouter", () => {
  it("shows the login page without a session, and opens no connection", () => {
    render(<AppRouter />);

    expect(screen.getByLabelText("Team name")).toBeInTheDocument();
    expect(createMarketSocket).not.toHaveBeenCalled();
  });

  it("connects with the session's token, and leaves it all on log out", async () => {
    sessionStore.set(() => ({ token: "t1", teamName: "Bulls", role: "participant" }));
    render(<AppRouter />);

    expect(screen.getByRole("heading", { name: "Bulls" })).toBeInTheDocument();
    expect(createMarketSocket).toHaveBeenCalledWith("t1");

    patchMarket({ tradingOpen: true });
    await userEvent.click(screen.getByRole("button", { name: "Log out" }));

    expect(screen.getByLabelText("Team name")).toBeInTheDocument();
    expect(socket.disconnect).toHaveBeenCalled();
    expect(marketStore.get().tradingOpen).toBeNull();
    expect(sessionStore.get()).toBeNull();
  });

  it("shows the organizer console, connected with the organizer's token, for an organizer", async () => {
    sessionStore.set(() => ({ token: "t2", teamName: "Ops", role: "admin" }));
    render(<AppRouter />);

    expect(await screen.findByRole("heading", { name: "Organizer console" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Ops" })).not.toBeInTheDocument();
    await vi.waitFor(() => expect(createMarketSocket).toHaveBeenCalledWith("t2"));
  });
});
