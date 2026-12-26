import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JOIN_CODE_REFUSED, REGISTRATION_PAUSED_MESSAGE, SUSPENDED_MESSAGE, type NameStatus, type Session } from "@trade-rush/shared";
import { ApiError, apiClient } from "../../lib/apiClient";
import { logoutNotice, sessionStore } from "../../store/sessionStore";
import { LoginView } from "./LoginView";

const FREE: NameStatus = { taken: false, registrationOpen: true };
const TAKEN: NameStatus = { taken: true, registrationOpen: true };
const NAME_TAKEN = "This name is taken. Enter its PIN to log in, or choose another name.";
const MAYBE_CREATED =
  "Your first try may have created this team. Press Log in to use the same PIN.";
const UNREACHABLE = "Cannot reach the server. Check your connection.";
const session: Session = { token: "t1", teamName: "Bulls", role: "participant" };

const nameStatus = vi.spyOn(apiClient, "nameStatus");
const register = vi.spyOn(apiClient, "register");
const login = vi.spyOn(apiClient, "login");
const organizerLogin = vi.spyOn(apiClient, "organizerLogin");
const adminSession: Session = { token: "t2", teamName: "Asha", role: "admin" };

const scrollIntoView = vi.fn();
Element.prototype.scrollIntoView = scrollIntoView;

beforeEach(() => {
  scrollIntoView.mockReset();
  sessionStore.set(() => null);
  logoutNotice.set(() => null);
  nameStatus.mockReset().mockResolvedValue(FREE);
  register.mockReset().mockResolvedValue(session);
  login.mockReset().mockResolvedValue(session);
  organizerLogin.mockReset().mockResolvedValue(adminSession);
});
afterEach(() => vi.useRealTimers());

const field = (label: string) => screen.getByLabelText(label);
const button = (name: string) => screen.getByRole("button", { name });
const enter = (label: string, text: string) => userEvent.type(field(label), text);
const press = (name: string) => userEvent.click(button(name));

/** Types a name and waits for its check to be answered. */
async function checkedName(name: string) {
  await enter("Team name", name);
  await vi.waitFor(() =>
    expect(screen.queryByRole("button", { name: "Checking name" })).not.toBeInTheDocument(),
  );
}

async function fillNewTeam(name = "Bulls", pin = "123456", again = pin) {
  render(<LoginView />);
  await checkedName(name);
  await enter("PIN", pin);
  await enter("PIN again", again);
  await enter("Join code", "k7mp-4qtx");
}

describe("LoginView", () => {
  it("shows a newcomer the game before asking for anything", () => {
    render(<LoginView />);

    expect(
      screen.getByRole("heading", { level: 1, name: "Nothing moves until someone trades." }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { level: 2 }).map((each) => each.textContent)).toEqual([
      "Each session adds something new to trade with.",
      "Borrow ₹60,000 and a 44% fall brings a margin call.",
      "Highest net value at the closing bell wins.",
      "Register a team",
    ]);
    expect(screen.getByRole("img", { name: /^Example order book for Nexora/ })).toBeInTheDocument();
  });

  it("has a way straight to each part of the page", () => {
    const { container } = render(<LoginView />);
    const links = within(screen.getByRole("navigation")).getAllByRole("link");
    expect(links.map((link) => link.textContent)).toEqual([
      "The day",
      "Borrowing",
      "Rules",
      "Register or log in",
    ]);
    for (const link of links) {
      expect(container.querySelector(link.getAttribute("href")!)).toBeInTheDocument();
    }
  });

  it("names the opening account after the team being typed, unless that team exists", async () => {
    render(<LoginView />);
    const account = (owner: string) =>
      screen.getByRole("table", { name: `${owner} opens with ₹1,00,000` });
    expect(account("Your team")).toBeInTheDocument();
    await checkedName("Bulls");
    expect(account("Bulls")).toBeInTheDocument();

    nameStatus.mockResolvedValue(TAKEN);
    await checkedName(" II");
    expect(account("A new team")).toBeInTheDocument();
  });

  it("goes straight to the form for a link to it, and to say why a session ended", () => {
    render(<LoginView />);
    expect(scrollIntoView).not.toHaveBeenCalled();
    cleanup();

    window.location.hash = "#register";
    render(<LoginView />);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    window.location.hash = "";
    cleanup();

    logoutNotice.set(() => SUSPENDED_MESSAGE);
    render(<LoginView />);
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
  });

  it("opens on an empty form that says what happens and what a name may hold", () => {
    render(<LoginView />);

    expect(screen.getByText(/^Pick a name and a 6-digit PIN/)).toBeInTheDocument();
    expect(field("Team name")).toHaveAccessibleDescription(
      "2 to 24 characters: letters, numbers, spaces and . - _ ' &",
    );
    for (const pin of [field("PIN"), field("PIN again")]) {
      expect(pin).toHaveAttribute("type", "password");
      expect(pin).toHaveAttribute("inputmode", "numeric");
      expect(pin).toHaveAttribute("maxlength", "6");
      expect(pin).not.toHaveAttribute("placeholder");
    }
    expect(button("Create team")).toBeEnabled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps only digits in a PIN", async () => {
    render(<LoginView />);
    await enter("PIN", "1a2-3");
    expect(field("PIN")).toHaveValue("123");
  });

  it("checks the name once, 400ms after typing stops", async () => {
    vi.useFakeTimers();
    render(<LoginView />);
    const type = (value: string) => fireEvent.change(field("Team name"), { target: { value } });

    type("Bu");
    await act(() => vi.advanceTimersByTimeAsync(399));
    type(" Bulls ");
    expect(button("Checking name")).toHaveAttribute("aria-disabled", "true");
    await act(() => vi.advanceTimersByTimeAsync(399));
    expect(nameStatus).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(1));

    expect(nameStatus.mock.calls).toEqual([["Bulls"]]);
    expect(button("Create team")).toBeEnabled();
  });

  it("offers to create a free name and to log in to a taken one", async () => {
    nameStatus.mockImplementation(async (name) => (name === "Bears" ? TAKEN : FREE));
    render(<LoginView />);

    await checkedName("Bulls");
    expect(button("Create team")).toBeEnabled();
    expect(field("PIN again")).toBeInTheDocument();

    await userEvent.clear(field("Team name"));
    await checkedName("Bears");
    expect(button("Log in")).toBeEnabled();
    expect(screen.queryByLabelText("PIN again")).not.toBeInTheDocument();
    expect(field("Team name")).toHaveAccessibleDescription(NAME_TAKEN);
  });

  it("ignores a late reply for an old name", async () => {
    let answerOld!: (status: NameStatus) => void;
    nameStatus.mockReturnValueOnce(new Promise((resolve) => (answerOld = resolve)));
    render(<LoginView />);
    await enter("Team name", "Bear");
    await vi.waitFor(() => expect(nameStatus).toHaveBeenCalledWith("Bear"));

    await checkedName("s");
    await act(async () => answerOld(TAKEN));

    expect(button("Create team")).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Log in" })).not.toBeInTheDocument();
  });

  it("asks for a longer name and a full PIN before sending anything", async () => {
    render(<LoginView />);
    await enter("Team name", "B");
    await enter("PIN", "123");
    await press("Create team");

    expect(field("Team name")).toHaveAccessibleDescription(/Use at least 2 characters\./);
    expect(field("PIN")).toHaveAccessibleDescription(/Enter 6 digits\./);
    expect(register).not.toHaveBeenCalled();
    expect(login).not.toHaveBeenCalled();
  });

  it("refuses PINs that differ, calling nothing", async () => {
    await fillNewTeam("Bulls", "123456", "123457");
    await press("Create team");

    expect(screen.getByRole("alert")).toHaveTextContent("The PINs do not match.");
    expect(register).not.toHaveBeenCalled();
    expect(login).not.toHaveBeenCalled();

    await enter("PIN again", "{Backspace}6");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("creates the team and stores the session", async () => {
    await fillNewTeam(" Bulls ");
    await press("Create team");

    expect(register).toHaveBeenCalledWith({ teamName: "Bulls", pin: "123456", joinCode: "K7MP4QTX" });
    expect(sessionStore.get()).toEqual(session);
  });

  it("asks a new team for its join code, and a team logging in for none", async () => {
    nameStatus.mockImplementation(async (name) => (name === "Bears" ? TAKEN : FREE));
    render(<LoginView />);
    await checkedName("Bulls");
    expect(field("Join code")).toHaveAccessibleDescription("From the card you were given. It works once.");
    await enter("PIN", "123456");
    await enter("PIN again", "123456");
    await enter("Join code", "K7MP");
    await press("Create team");

    expect(field("Join code")).toHaveAccessibleDescription(/Enter the 8 letters and numbers on your card\./);
    expect(register).not.toHaveBeenCalled();

    await userEvent.clear(field("Team name"));
    await checkedName("Bears");
    expect(screen.queryByLabelText("Join code")).not.toBeInTheDocument();
  });

  it("puts the server's refusal of a join code on its field, keeping the form open", async () => {
    register.mockRejectedValue(new ApiError(403, JOIN_CODE_REFUSED));
    await fillNewTeam();
    await press("Create team");

    expect(field("Join code")).toHaveAttribute("aria-invalid", "true");
    expect(field("Join code")).toHaveAccessibleDescription(new RegExp(JOIN_CODE_REFUSED));
    expect(field("Join code")).toHaveFocus();
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(button("Create team")).toBeEnabled();
  });

  it("logs in and stores the session", async () => {
    nameStatus.mockResolvedValue(TAKEN);
    render(<LoginView />);
    await checkedName("Bulls");
    await enter("PIN", "123456");
    await press("Log in");

    expect(login).toHaveBeenCalledWith({ teamName: "Bulls", pin: "123456" });
    expect(register).not.toHaveBeenCalled();
    expect(sessionStore.get()).toEqual(session);
  });

  it("announces a wrong PIN", async () => {
    nameStatus.mockResolvedValue(TAKEN);
    login.mockRejectedValue(new ApiError(401, "Wrong team name or PIN."));
    render(<LoginView />);
    await checkedName("Bulls");
    await enter("PIN", "000000");
    await press("Log in");

    expect(screen.getByRole("alert")).toHaveTextContent("Wrong team name or PIN.");
    expect(field("Team name")).toHaveAccessibleDescription(NAME_TAKEN);
    expect(button("Log in")).toBeEnabled();
    expect(sessionStore.get()).toBeNull();
  });

  it("is busy while sending and sends once", async () => {
    register.mockReturnValue(new Promise(() => {}));
    await fillNewTeam();
    await press("Create team");
    await press("Create team");
    await enter("Team name", "x{Enter}");

    expect(button("Create team")).toHaveAttribute("aria-busy", "true");
    expect(button("Create team")).toHaveAttribute("aria-disabled", "true");
    expect(field("Team name")).toHaveValue("Bulls");
    expect(register).toHaveBeenCalledTimes(1);
  });

  it("says registration is closed for a free name", async () => {
    nameStatus.mockResolvedValue({ taken: false, registrationOpen: false });
    render(<LoginView />);
    await checkedName("Bulls");

    expect(screen.getByRole("alert")).toHaveTextContent("Registration is closed.");
    expect(button("Create team")).toBeDisabled();
  });

  it("says registration is paused, in the organizer's words, for a free name", async () => {
    nameStatus.mockResolvedValue({ taken: false, registrationOpen: false, registrationPaused: true });
    render(<LoginView />);
    await checkedName("Bulls");

    expect(screen.getByRole("alert")).toHaveTextContent(REGISTRATION_PAUSED_MESSAGE);
    expect(button("Create team")).toBeDisabled();
  });

  it("closes the form if registration closed after the name check", async () => {
    register.mockRejectedValue(new ApiError(403, "Registration is closed."));
    await fillNewTeam();
    nameStatus.mockResolvedValue({ taken: false, registrationOpen: false });
    await press("Create team");

    await vi.waitFor(() => expect(button("Create team")).toBeDisabled());
    await vi.waitFor(() => expect(nameStatus).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("alert")).toHaveTextContent("Registration is closed.");
  });

  it("shows the server's reason when it cannot take registrations", async () => {
    register.mockRejectedValue(new ApiError(503, "The market is not set up yet."));
    await fillNewTeam();
    await press("Create team");

    expect(screen.getByRole("alert")).toHaveTextContent("The market is not set up yet.");
  });

  it("says when the name cannot be checked and checks again on request", async () => {
    nameStatus.mockRejectedValueOnce(new ApiError(0, UNREACHABLE));
    render(<LoginView />);
    await checkedName("Bulls");

    expect(screen.getByRole("alert")).toHaveTextContent(UNREACHABLE);
    expect(button("Create team")).toBeDisabled();

    await press("Try again");
    await vi.waitFor(() => expect(button("Create team")).toBeEnabled());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("puts the server's refusal of a name on the name field", async () => {
    const refusal = "Use a name of 2 to 24 characters and a 6-digit PIN.";
    nameStatus.mockRejectedValue(new ApiError(400, refusal));
    render(<LoginView />);
    await checkedName("Bulls!");

    expect(screen.getByRole("alert")).toHaveTextContent(refusal);
    expect(field("Team name")).toHaveAttribute("aria-invalid", "true");
    expect(button("Create team")).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
  });

  it("switches to log in when the name was taken a moment ago", async () => {
    register.mockRejectedValue(new ApiError(409, NAME_TAKEN));
    await fillNewTeam();
    await press("Create team");

    expect(screen.getByRole("alert")).toHaveTextContent(NAME_TAKEN);
    expect(screen.getAllByText(NAME_TAKEN)).toHaveLength(1);
    expect(button("Log in")).toBeEnabled();
  });

  it.each([
    ["the name is taken", new ApiError(409, NAME_TAKEN)],
    ["registration is closed", new ApiError(403, "Registration is closed.")],
    ["the join code is used", new ApiError(403, JOIN_CODE_REFUSED)],
  ])("leads to log in when a retry after no answer says %s", async (_, refusal) => {
    register.mockRejectedValueOnce(new ApiError(0, UNREACHABLE)).mockRejectedValueOnce(refusal);
    await fillNewTeam();
    await press("Create team");
    expect(screen.getByRole("alert")).toHaveTextContent(UNREACHABLE);

    nameStatus.mockResolvedValue(TAKEN);
    await press("Create team");
    await vi.waitFor(() => expect(button("Log in")).toBeEnabled());
    expect(screen.getByRole("alert")).toHaveTextContent(MAYBE_CREATED);
    expect(screen.queryByText(NAME_TAKEN)).not.toBeInTheDocument();

    await press("Log in");
    expect(login).toHaveBeenCalledWith({ teamName: "Bulls", pin: "123456" });
    expect(sessionStore.get()).toEqual(session);
  });

  it("sends nothing when Enter is pressed while the name is being checked", async () => {
    nameStatus.mockReturnValue(new Promise(() => {}));
    render(<LoginView />);
    await enter("Team name", "Bulls");
    await enter("PIN", "123456");
    await enter("PIN again", "123456{Enter}");

    expect(register).not.toHaveBeenCalled();
    expect(login).not.toHaveBeenCalled();
  });

  it("announces that a taken name has turned the form into Log in", async () => {
    nameStatus.mockResolvedValue(TAKEN);
    render(<LoginView />);
    const status = screen.getByRole("status");
    expect(status).toBeEmptyDOMElement();

    await checkedName("Bulls");

    expect(screen.getByRole("status")).toBe(status);
    expect(status).toHaveTextContent("That name is taken, so this form now logs in.");
  });

  it("moves to the PIN when PIN again goes away from under the focus", async () => {
    let answer!: (status: NameStatus) => void;
    nameStatus.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    render(<LoginView />);
    await enter("Team name", "Bulls");
    await userEvent.click(field("PIN again"));
    await vi.waitFor(() => expect(nameStatus).toHaveBeenCalled());

    await act(async () => answer(TAKEN));

    expect(field("PIN")).toHaveFocus();
  });

  it("moves to the name when Try again goes away", async () => {
    nameStatus.mockRejectedValueOnce(new ApiError(0, UNREACHABLE));
    render(<LoginView />);
    await checkedName("Bulls");

    await press("Try again");

    expect(field("Team name")).toHaveFocus();
  });

  it("moves to the name when registration closes under the focused button", async () => {
    register.mockRejectedValue(new ApiError(403, "Registration is closed."));
    await fillNewTeam();
    nameStatus.mockResolvedValue({ taken: false, registrationOpen: false });

    await press("Create team");

    expect(field("Team name")).toHaveFocus();
  });

  describe("organizer login", () => {
    const PASSPHRASE = "correct horse battery";

    async function openOrganizer() {
      render(<LoginView />);
      await press("Organizer login");
    }
    async function fillOrganizer(name = "Asha", passphrase = PASSPHRASE) {
      await openOrganizer();
      await enter("Organizer name", name);
      await enter("Passphrase", passphrase);
    }

    it("swaps the same form for name and passphrase, with focus on the name", async () => {
      await openOrganizer();

      expect(screen.getByRole("heading", { level: 2, name: "Organizer login" })).toBeInTheDocument();
      expect(screen.queryByRole("table")).not.toBeInTheDocument();
      expect(field("Organizer name")).toHaveFocus();
      expect(field("Passphrase")).toHaveAttribute("type", "password");
      expect(field("Passphrase")).toHaveAccessibleDescription("12 to 128 characters.");
      expect(screen.queryByLabelText("Team name")).not.toBeInTheDocument();
      expect(button("Log in as organizer")).toBeEnabled();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(nameStatus).not.toHaveBeenCalled();
    });

    it("returns to team login with the focus on the way in", async () => {
      await openOrganizer();
      await press("Back to team login");

      expect(field("Team name")).toBeInTheDocument();
      expect(button("Organizer login")).toHaveFocus();
    });

    it("asks for a name and a long enough passphrase before sending anything", async () => {
      await fillOrganizer("A", "short");
      await press("Log in as organizer");

      expect(field("Organizer name")).toHaveAccessibleDescription(/Use at least 2 characters\./);
      expect(field("Passphrase")).toHaveAccessibleDescription(/Use at least 12 characters\./);
      expect(organizerLogin).not.toHaveBeenCalled();
    });

    it("logs in with the trimmed name and stores an admin session", async () => {
      await fillOrganizer(" Asha ");
      await press("Log in as organizer");

      expect(organizerLogin).toHaveBeenCalledWith("Asha", PASSPHRASE);
      expect(sessionStore.get()).toEqual(adminSession);
    });

    it("submits with Enter", async () => {
      await fillOrganizer();
      await userEvent.type(field("Passphrase"), "{Enter}");

      expect(organizerLogin).toHaveBeenCalledTimes(1);
    });

    it("is busy while sending and sends once", async () => {
      organizerLogin.mockReturnValue(new Promise(() => {}));
      await fillOrganizer();
      await press("Log in as organizer");
      await press("Log in as organizer");
      await enter("Organizer name", "x{Enter}");

      expect(button("Log in as organizer")).toHaveAttribute("aria-busy", "true");
      expect(field("Organizer name")).toHaveValue("Asha");
      expect(organizerLogin).toHaveBeenCalledTimes(1);
    });

    it("announces a wrong passphrase, clears it and returns to it", async () => {
      organizerLogin.mockRejectedValue(new ApiError(401, "Wrong name or passphrase."));
      await fillOrganizer();
      await press("Log in as organizer");

      expect(screen.getByRole("alert")).toHaveTextContent("Wrong name or passphrase.");
      expect(field("Passphrase")).toHaveValue("");
      expect(field("Passphrase")).toHaveFocus();
      expect(field("Organizer name")).toHaveValue("Asha");
      expect(sessionStore.get()).toBeNull();

      await enter("Passphrase", "x");
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });

    it.each([
      ["the server cannot be reached", new ApiError(0, UNREACHABLE)],
      [
        "the server limits attempts",
        new ApiError(429, "Too many attempts. Wait a minute and try again."),
      ],
    ])("shows the reason when %s and keeps what was typed", async (_, failure) => {
      organizerLogin.mockRejectedValue(failure);
      await fillOrganizer();
      await press("Log in as organizer");

      expect(screen.getByRole("alert")).toHaveTextContent(failure.message);
      expect(field("Passphrase")).toHaveValue(PASSPHRASE);
      expect(button("Log in as organizer")).toBeEnabled();
    });
  });

  it("says why the last session ended when the organizer suspended the team, until the next attempt", async () => {
    logoutNotice.set(() => SUSPENDED_MESSAGE);
    render(<LoginView />);

    expect(screen.getByRole("alert")).toHaveTextContent(SUSPENDED_MESSAGE);

    await checkedName("Bulls");
    await enter("PIN", "123456");
    await enter("PIN again", "123456");
    await press("Create team");
    expect(logoutNotice.get()).toBeNull();
  });

  it("shows a suspended team's refused login in words", async () => {
    nameStatus.mockResolvedValue(TAKEN);
    login.mockRejectedValue(new ApiError(403, SUSPENDED_MESSAGE));
    render(<LoginView />);
    await checkedName("Bulls");
    await enter("PIN", "123456");
    await press("Log in");

    expect(await screen.findByRole("alert")).toHaveTextContent(SUSPENDED_MESSAGE);
  });
});
