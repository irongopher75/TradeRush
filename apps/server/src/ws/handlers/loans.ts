import type { BankAck, BankResult, LoanPayload } from "@trade-rush/shared";
import { OrderRejected } from "../../domain/engine/rejection.js";
import type { BankService } from "../../services/bankService.js";
import type { GroupService } from "../../services/groupService.js";
import type { OrderService } from "../../services/orderService.js";
import type { SuspensionService } from "../../services/suspensionService.js";
import { entityRoom } from "../rooms.js";
import type { MarketServer, MarketSocket } from "../types.js";

// Never "try again": a loan may have been made whose answer was lost.
const LOAN_FAILED = "Your request could not be completed. Check your Bank card before trying again.";

// Payloads come from the network, so their declared types are not guaranteed. The bank checks the values.
function isLoanPayload(value: unknown): value is LoanPayload {
  if (typeof value !== "object" || value === null) return false;
  const { requestId, amount } = value as Record<string, unknown>;
  return typeof requestId === "string" && typeof amount === "number";
}

/** A participant's borrow and repay. Registered for participants only. */
export function registerLoanHandlers(
  io: MarketServer,
  socket: MarketSocket,
  deps: {
    bank: BankService;
    orders: OrderService;
    groups: Pick<GroupService, "actingLedger">;
    suspensions?: Pick<SuspensionService, "assertActive">;
  },
): void {
  const { entityId } = socket.data;
  if (!entityId || socket.data.role === "admin") return;
  const owner: string = entityId;

  /**
   * Runs the request and answers it, then sends the team its portfolio. Only an OrderRejected
   * message reaches the client; anything else is internal, so it is logged and LOAN_FAILED is sent.
   */
  function handle(payload: unknown, ack: BankAck, run: (ledger: string, payload: LoanPayload) => { amount: number }): void {
    const reply = (result: BankResult) => {
      if (typeof ack === "function") ack(result);
    };
    try {
      if (!isLoanPayload(payload)) throw new OrderRejected("Malformed request.");
      deps.suspensions?.assertActive(owner);
      // Resolved at each request: a merge or split may have moved this team since it connected.
      const ledger = deps.groups.actingLedger(owner);
      const { amount } = run(ledger, payload);
      reply({ ok: true, amount });
      io.to(entityRoom(ledger)).emit("portfolio:update", deps.orders.portfolio(ledger));
    } catch (error) {
      if (error instanceof OrderRejected) return reply({ ok: false, error: error.message });
      console.error("Loan request failed:", error);
      reply({ ok: false, error: LOAN_FAILED });
    }
  }

  socket.on("loan:borrow", (payload, ack) => handle(payload, ack, (ledger, loan) => deps.bank.borrow(ledger, loan)));
  socket.on("loan:repay", (payload, ack) => handle(payload, ack, (ledger, loan) => deps.bank.repay(ledger, loan)));
}
