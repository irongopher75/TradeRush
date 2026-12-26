import { randomUUID } from "node:crypto";
import type { ForcedFill, MarginCallNotice } from "@trade-rush/shared";
import {
  CALL_TARGET_RATIO,
  MARGIN_CHECK_MS,
  MARGIN_NOTICE_KEEP_MS,
  MAX_CALL_ROUNDS,
  MAX_CALL_STEPS,
} from "../config/constants.js";
import type { Write } from "../db/repositories/saveWrite.js";
import { exposure, isCalled, marginRatio, toPaise, type PriceOf } from "../domain/bank/margin.js";
import { affordableQuantity, nextCallStep } from "../domain/bank/marginCall.js";
import { OrderRejected } from "../domain/engine/rejection.js";
import type { Order, OrderSide } from "../domain/engine/types.js";
import { availableTo, roundMoney, type Entity } from "../domain/entities/entity.js";
import type { EntityService } from "./entityService.js";
import type { OrderService } from "./orderService.js";
import type { WriteQueue } from "./writeQueue.js";

/** A change in ratio smaller than this is not worth a portfolio update of its own. */
const RATIO_STEP = 0.01;

/** One team's call within one check: what has been done so far, and the stocks it cannot use now. */
interface Progress {
  id: string;
  ratioBefore: number;
  repaid: number;
  sold: Map<string, ForcedFill>;
  covered: Map<string, ForcedFill>;
  skipped: Set<string>;
  /** Called at the start of this check, not before it: told even if nothing could be done. */
  newlyCalled: boolean;
}

/**
 * The Bank's margin calls. A team whose collateral falls below the maintenance ratio is brought back
 * to the call target by ordinary orders through `OrderService` (sell longs, cover shorts) and by
 * repaying debt from free cash. Each step is applied to memory and queued as one write with nothing
 * awaited, so a check runs whole between any two other changes to the ledger. Which teams are in a
 * call is memory only: a restart forgets it, and the next check finds them again.
 */
export class MarginCallService {
  private calling = new Set<string>();
  private notices = new Map<string, MarginCallNotice[]>();
  private noticeListeners: ((entityId: string, notice: MarginCallNotice) => void)[] = [];
  private ratioListeners: ((entityId: string) => void)[] = [];
  /** By entity: the ratio last reported through `onRatioChange`. */
  private reported = new Map<string, number>();
  private running = false;
  private pending: NodeJS.Immediate | undefined;
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;
  private now: () => number;

  constructor(
    private deps: {
      orders: OrderService;
      entities: EntityService;
      writes: WriteQueue<Write>;
      priceOf: PriceOf;
      now?: () => number;
    },
  ) {
    this.now = deps.now ?? Date.now;
  }

  /** After trades: one check on the next turn, however many trades asked for it. Nothing once stopped. */
  schedule(): void {
    if (this.pending || this.stopped) return;
    this.pending = setImmediate(() => {
      this.pending = undefined;
      this.safely(() => this.check());
    });
  }

  /**
   * A check every `intervalMs`, then the ratio changes. Each check is synchronous, so two never
   * overlap. Returns stop, which also cancels a scheduled check: call it before the write queue drains.
   */
  start(intervalMs = MARGIN_CHECK_MS): () => void {
    this.timer = setInterval(() => {
      this.safely(() => this.check());
      this.safely(() => this.reportRatios());
    }, intervalMs);
    return () => {
      this.stopped = true;
      clearInterval(this.timer);
      if (this.pending) clearImmediate(this.pending);
      this.pending = undefined;
    };
  }

  /** A restart: no call, notice or reported ratio from the time undone. */
  reset(): void {
    this.calling.clear();
    this.notices.clear();
    this.reported.clear();
  }

  inCall(entityId: string): boolean {
    return this.calling.has(entityId);
  }

  /** This team's notices of the last MARGIN_NOTICE_KEEP_MS, oldest first. */
  recent(entityId: string): MarginCallNotice[] {
    const since = this.now() - MARGIN_NOTICE_KEEP_MS;
    return (this.notices.get(entityId) ?? []).filter((notice) => notice.at > since);
  }

  onNotice(listener: (entityId: string, notice: MarginCallNotice) => void): void {
    this.noticeListeners.push(listener);
  }

  /** On each timed check: a team with liabilities whose ratio moved RATIO_STEP or more since last reported. */
  onRatioChange(listener: (entityId: string) => void): void {
    this.ratioListeners.push(listener);
  }

  /**
   * One pass: at most MAX_CALL_ROUNDS rounds, a round running only if the one before traded (a forced
   * sale can call another team). One notice per team acted on, also one called with nothing it can
   * do yet. A check started while one runs (from a listener) does nothing: the running one covers it.
   */
  check(): MarginCallNotice[] {
    if (this.running) return [];
    this.running = true;
    try {
      const progress = new Map<string, Progress>();
      for (let round = 0; round < MAX_CALL_ROUNDS; round += 1) {
        if (!this.round(progress)) break;
      }
      return this.finish(progress);
    } finally {
      this.running = false;
    }
  }

  /** Every team called, or still short of the target since an earlier call. True if any forced order traded. */
  private round(progress: Map<string, Progress>): boolean {
    let traded = false;
    for (const entity of this.deps.entities.all()) {
      if (!this.due(entity)) continue;
      let call = progress.get(entity.id);
      if (!call) {
        call = this.begin(entity);
        progress.set(entity.id, call);
      }
      traded = this.act(entity.id, call) || traded;
    }
    return traded;
  }

  private due(entity: Entity): boolean {
    return isCalled(entity, this.deps.priceOf) || (this.calling.has(entity.id) && !this.atTarget(entity));
  }

  private atTarget(entity: Entity): boolean {
    const { assets, liabilities } = exposure(entity, this.deps.priceOf);
    return liabilities === 0 || toPaise(assets) >= CALL_TARGET_RATIO * toPaise(liabilities);
  }

  private begin(entity: Entity): Progress {
    const newlyCalled = !this.calling.has(entity.id);
    this.calling.add(entity.id);
    return {
      id: randomUUID(),
      ratioBefore: marginRatio(entity, this.deps.priceOf) ?? 0,
      repaid: 0,
      sold: new Map(),
      covered: new Map(),
      skipped: new Set(),
      newlyCalled,
    };
  }

  /** Steps one team's call as far as it goes now. True if a forced order traded. */
  private act(entityId: string, call: Progress): boolean {
    const { orders, entities, priceOf } = this.deps;
    let traded = false;
    for (let steps = 0; steps < MAX_CALL_STEPS; steps += 1) {
      const entity = entities.get(entityId);
      const freeCash = availableTo(entity, orders.resting()).cash;
      const step = nextCallStep({ entity, freeCash, priceOf, skipped: call.skipped });
      if (!step) break;
      if (step.kind === "repay") {
        this.repay(entity, step.amount, call);
        continue;
      }
      if (step.kind === "cover") {
        const asks = orders.reachable(step.stockId, "buy").filter((ask) => ask.entityId !== entityId);
        // Whole shares: if the need is under one share's price, one share, while free cash allows.
        const quantity =
          affordableQuantity(asks, step.budget, step.maxQuantity) || affordableQuantity(asks, freeCash, 1);
        const filled = quantity > 0 ? this.force(entityId, step.stockId, "buy", quantity) : null;
        if (!filled) call.skipped.add(step.stockId);
        else add(call.covered, filled);
        traded ||= filled !== null;
        continue;
      }
      const filled = this.sell(entityId, step.stockId, step.quantity);
      if (!filled) call.skipped.add(step.stockId);
      else add(call.sold, filled);
      traded ||= filled !== null;
    }
    return traded;
  }

  /** Cash and debt down together, in memory and as one write naming the call. */
  private repay(entity: Entity, amount: number, call: Progress): void {
    const updated = { ...entity, cash: roundMoney(entity.cash - amount), debt: roundMoney(entity.debt - amount) };
    this.deps.entities.commit([updated]);
    call.repaid = roundMoney(call.repaid + amount);
    this.push("repay", { entityId: entity.id, amount, call: call.id }, [updated]);
  }

  /**
   * Frees the team's shares in the stock by cancelling its own orders there, then sells at market.
   * Nothing is cancelled when the sale cannot happen now: the stock is halted or the market closed,
   * or nobody else bids within the price band.
   */
  private sell(entityId: string, stockId: string, quantity: number): ForcedFill | null {
    const { orders } = this.deps;
    try {
      orders.assertTradable(stockId);
    } catch (error) {
      if (error instanceof OrderRejected) return null;
      throw error;
    }
    if (!orders.reachable(stockId, "sell").some((bid) => bid.entityId !== entityId)) return null;
    for (const order of orders.openOrders(entityId)) {
      if (order.stockId === stockId) orders.cancel(stockId, order.id, entityId);
    }
    return this.force(entityId, stockId, "sell", quantity);
  }

  /** A market order like any other, through `OrderService`. Null when refused or nothing traded. */
  private force(entityId: string, stockId: string, side: OrderSide, quantity: number): ForcedFill | null {
    const order: Order = {
      id: randomUUID(),
      entityId,
      stockId,
      side,
      type: "market",
      quantity,
      filledQuantity: 0,
      status: "open",
      createdAt: this.now(),
    };
    let trades;
    try {
      ({ trades } = this.deps.orders.place(order));
    } catch (error) {
      if (error instanceof OrderRejected) return null;
      throw error;
    }
    if (trades.length === 0) return null;
    return {
      stockId,
      quantity: trades.reduce((sum, { trade }) => sum + trade.quantity, 0),
      amount: roundMoney(trades.reduce((sum, { trade }) => sum + trade.price * trade.quantity, 0)),
    };
  }

  /** One notice per team that was acted on, newly called, or has reached the target; each saved and sent. */
  private finish(progress: Map<string, Progress>): MarginCallNotice[] {
    const { entities, priceOf } = this.deps;
    // A team brought back to the target by prices alone since the last check.
    for (const entityId of this.calling) {
      if (progress.has(entityId)) continue;
      const entity = entities.get(entityId);
      if (this.atTarget(entity)) progress.set(entityId, { ...this.begin(entity), ratioBefore: marginRatio(entity, priceOf) ?? 0 });
    }
    const sent: MarginCallNotice[] = [];
    for (const [entityId, call] of progress) {
      const entity = entities.get(entityId);
      const finished = this.atTarget(entity);
      if (finished) this.calling.delete(entityId);
      const acted = call.repaid > 0 || call.sold.size > 0 || call.covered.size > 0;
      if (!acted && !call.newlyCalled && !finished) continue;
      const notice: MarginCallNotice = {
        id: call.id,
        at: this.now(),
        repaid: call.repaid,
        sold: [...call.sold.values()],
        covered: [...call.covered.values()],
        ratioBefore: call.ratioBefore,
        ratioAfter: marginRatio(entity, priceOf),
        finished,
      };
      this.push("margin_call", { entityId, ...notice }, [], notice);
      this.keep(entityId, notice);
      sent.push(notice);
      for (const listener of this.noticeListeners) this.safely(() => listener(entityId, notice));
    }
    return sent;
  }

  private keep(entityId: string, notice: MarginCallNotice): void {
    this.notices.set(entityId, [...this.recent(entityId), notice]);
  }

  private reportRatios(): void {
    const { entities, priceOf } = this.deps;
    for (const entity of entities.all()) {
      const ratio = marginRatio(entity, priceOf);
      const last = this.reported.get(entity.id);
      if (ratio === null) {
        if (last === undefined) continue;
        this.reported.delete(entity.id);
      } else {
        // The tolerance keeps a change of exactly RATIO_STEP from reading as a hair less.
        if (last !== undefined && Math.abs(ratio - last) < RATIO_STEP - 1e-9) continue;
        this.reported.set(entity.id, ratio);
      }
      for (const listener of this.ratioListeners) this.safely(() => listener(entity.id));
    }
  }

  /** Names no keys: a repayment moves no shares, and the orders name their own. */
  private push(type: "repay" | "margin_call", details: Record<string, unknown>, credits: Entity[], notice?: MarginCallNotice): void {
    const item = notice
      ? { id: notice.id, type, postedAt: notice.at, details }
      : { id: randomUUID(), type, postedAt: this.now(), details };
    this.deps.writes.push({ feed: { item, credits } });
  }

  /** A timer's or listener's failure is logged and never stops the checks or the server. */
  private safely(run: () => void): void {
    try {
      run();
    } catch (error) {
      console.error("Margin call check failed:", error);
    }
  }
}

function add(fills: Map<string, ForcedFill>, fill: ForcedFill): void {
  const before = fills.get(fill.stockId);
  fills.set(
    fill.stockId,
    before
      ? { stockId: fill.stockId, quantity: before.quantity + fill.quantity, amount: roundMoney(before.amount + fill.amount) }
      : fill,
  );
}
