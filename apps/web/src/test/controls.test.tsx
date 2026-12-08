import { Badge, Button, Card, TextField } from "@trade-rush/ui";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

describe("Button", () => {
  it("runs its action when clicked", async () => {
    const onClick = vi.fn();
    render(
      <Button variant="primary" onClick={onClick}>
        Review order
      </Button>,
    );

    await userEvent.click(screen.getByRole("button", { name: "Review order" }));

    expect(onClick).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button")).not.toHaveAttribute("aria-busy");
  });

  it("keeps the focus while pending, and neither runs nor submits", async () => {
    const onSubmit = vi.fn();
    const form = (pending: boolean) => (
      <form onSubmit={onSubmit}>
        <Button variant="primary" type="submit" pending={pending} disabled={pending}>
          Send
        </Button>
      </form>
    );
    const { rerender } = render(form(false));
    screen.getByRole("button").focus();

    rerender(form(true));
    await userEvent.keyboard("{Enter}");
    await userEvent.click(screen.getByRole("button"));

    expect(screen.getByRole("button")).toHaveFocus();
    expect(screen.getByRole("button")).toBeEnabled();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("is busy and takes no clicks while pending", async () => {
    const onClick = vi.fn();
    render(
      <Button variant="primary" pending onClick={onClick}>
        Buy
      </Button>,
    );

    await userEvent.click(screen.getByRole("button", { name: "Buy" }));

    expect(screen.getByRole("button")).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("button")).toHaveAttribute("aria-busy", "true");
    expect(onClick).not.toHaveBeenCalled();
  });

  it("can be held: still reachable, read as unavailable, and taking no clicks", async () => {
    const onClick = vi.fn();
    render(
      <Button variant="secondary" aria-disabled onClick={onClick}>
        Cancel
      </Button>,
    );

    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.getByRole("button")).toBeEnabled();
    expect(screen.getByRole("button")).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("button")).not.toHaveAttribute("aria-busy");
    expect(onClick).not.toHaveBeenCalled();
  });

  it("stays disabled when asked to, without claiming to be busy", () => {
    render(
      <Button variant="secondary" disabled>
        Cancel
      </Button>,
    );

    expect(screen.getByRole("button")).toBeDisabled();
    expect(screen.getByRole("button")).not.toHaveAttribute("aria-busy");
  });
});

describe("Badge", () => {
  it("shows its words in either tone", () => {
    render(
      <>
        <Badge tone="neutral">Live</Badge>
        <Badge tone="warn">Reconnecting</Badge>
      </>,
    );

    expect(screen.getByText("Live")).toBeInTheDocument();
    expect(screen.getByText("Reconnecting")).toBeInTheDocument();
  });
});

describe("Card", () => {
  it("names its region after its title", () => {
    render(<Card title="Open orders">No open orders.</Card>);

    expect(screen.getByRole("region", { name: "Open orders" })).toHaveTextContent(
      "No open orders.",
    );
  });

  it("has no heading without a title", () => {
    render(<Card>Plain panel</Card>);

    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
    expect(screen.getByText("Plain panel")).toBeInTheDocument();
  });
});

describe("TextField", () => {
  it("is reached by its label and passes typing through", async () => {
    const onChange = vi.fn();
    render(<TextField label="Team name" onChange={onChange} />);

    await userEvent.type(screen.getByLabelText("Team name"), "ab");

    expect(onChange).toHaveBeenCalledTimes(2);
    expect(screen.getByLabelText("Team name")).not.toHaveAttribute("aria-invalid");
    expect(screen.getByLabelText("Team name")).not.toHaveAttribute("aria-describedby");
  });

  it("describes the input with its hint", () => {
    render(<TextField label="PIN" hint="6 digits" />);

    expect(screen.getByLabelText("PIN")).toHaveAccessibleDescription("6 digits");
  });

  it("announces an error, marks the input invalid and keeps the hint", () => {
    render(<TextField label="PIN" hint="6 digits" error="The PINs do not match." />);

    expect(screen.getByRole("alert")).toHaveTextContent("The PINs do not match.");
    expect(screen.getByLabelText("PIN")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText("PIN")).toHaveAccessibleDescription(
      "6 digits The PINs do not match.",
    );
  });

  it("keeps an id given by the caller", () => {
    render(<TextField label="Shares" id="shares" disabled />);

    expect(screen.getByLabelText("Shares")).toHaveAttribute("id", "shares");
    expect(screen.getByLabelText("Shares")).toBeDisabled();
  });
});
