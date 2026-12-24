import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AiStatus } from "@trade-rush/shared";
import { apiClient, ApiError } from "../../lib/apiClient";
import { AiAdvisor } from "./AiAdvisor";

vi.mock("../../lib/apiClient", async (original) => ({
  ...(await original<typeof import("../../lib/apiClient")>()),
  apiClient: { aiStatus: vi.fn(), aiStart: vi.fn(), aiAsk: vi.fn() },
}));

const base: AiStatus = { mode: "dummy", phase: "not_started", round: 1, serverNow: Date.now(), tokenBudget: 30000, tokensLeft: 30000, messages: [] };
const api = vi.mocked(apiClient);

describe("AiAdvisor", () => {
  beforeEach(() => vi.resetAllMocks());

  it("says when the advisor is off", async () => {
    api.aiStatus.mockResolvedValue({ ...base, mode: "off", phase: "off" });
    render(<AiAdvisor token="t" />);
    expect(await screen.findByText("The AI advisor is switched off.")).toBeInTheDocument();
  });

  it("starts the window on a click, then shows the countdown and chat", async () => {
    api.aiStatus.mockResolvedValue(base);
    api.aiStart.mockResolvedValue({ ...base, phase: "active", endsAt: Date.now() + 20 * 60_000 });
    render(<AiAdvisor token="t" />);
    await userEvent.click(await screen.findByRole("button", { name: /start my 20 minutes/i }));
    expect(await screen.findByText(/time left/i)).toBeInTheDocument();
    expect(screen.getByRole("log", { name: "Advisor chat" })).toBeInTheDocument();
  });

  it("sends a question and shows the reply as plain text", async () => {
    const active = { ...base, phase: "active" as const, endsAt: Date.now() + 600_000 };
    api.aiStatus.mockResolvedValue(active);
    api.aiAsk.mockResolvedValue({
      reply: { id: "2", role: "assistant", content: "<b>Hold</b>", at: 2 },
      status: { ...active, tokensLeft: 29000, messages: [{ id: "1", role: "user", content: "what now", by: "Alpha", at: 1 }, { id: "2", role: "assistant", content: "<b>Hold</b>", at: 2 }] },
    });
    render(<AiAdvisor token="t" />);
    await userEvent.type(await screen.findByLabelText(/your question/i), "what now");
    await userEvent.click(screen.getByRole("button", { name: "Ask" }));
    expect(await screen.findByText("<b>Hold</b>")).toBeInTheDocument();
    expect(api.aiAsk).toHaveBeenCalledWith("t", "what now");
  });

  it("shows a refusal and keeps the question", async () => {
    const active = { ...base, phase: "active" as const, endsAt: Date.now() + 600_000 };
    api.aiStatus.mockResolvedValue(active);
    api.aiAsk.mockRejectedValue(new ApiError(429, "Wait 3 seconds before the next question."));
    render(<AiAdvisor token="t" />);
    const box = await screen.findByLabelText(/your question/i);
    await userEvent.type(box, "again");
    await userEvent.click(screen.getByRole("button", { name: "Ask" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Wait 3 seconds");
    await waitFor(() => expect(box).toHaveValue("again"));
  });

  it("shows why an ended window ended and offers no input", async () => {
    api.aiStatus.mockResolvedValue({ ...base, phase: "ended", endReason: "tokens", tokensLeft: 0 });
    render(<AiAdvisor token="t" />);
    expect(await screen.findByText(/token allowance/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/your question/i)).not.toBeInTheDocument();
  });
});
