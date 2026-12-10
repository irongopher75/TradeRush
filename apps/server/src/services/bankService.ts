import type { RiskSnapshot } from "@trade-rush/shared";
import { LOAN_LIMIT, SHORT_LIMIT } from "../config/constants.js";
import type { Write } from "../db/repositories/saveWrite.js";
import { marginRatio, shortExposure, type PriceOf, type ShortPolicy } from "../domain/bank/margin.js";
import type { Order } from "../domain/engine/types.js";
import { availableTo, roundMoney, type Entity } from "../domain/entities/entity.js";
import type { EntityService } from "./entityService.js";
import type { WriteQueue } from "./writeQueue.js";

/**
 * The Bank: the margin trading switch (loans and short sales together) and each team's risk. Holds
 * no ledger of its own: cash and debt live in `EntityService`, like every other balance.
 */
export class BankService {
  private on = false;

  constructor(
    private deps: {
      entities: EntityService;
      writes: WriteQueue<Write>;
      priceOf: PriceOf;
      resting: () => Order[];
      isBot: (entityId: string) => boolean;
      inCall?: (entityId: string) => boolean;
    },
  ) {}

  get marginOn(): boolean {
    return this.on;
  }

  /** Memory only. */
  setMarginOn(on: boolean): void {
    this.on = on;
  }

  /** A bot never shorts. */
  shortPolicy(entityId: string): ShortPolicy {
    return { enabled: this.on && !this.deps.isBot(entityId), priceOf: this.deps.priceOf };
  }

  risk(entity: Entity, resting: Order[]): RiskSnapshot {
    const { priceOf } = this.deps;
    return {
      marginOn: this.on,
      ratio: marginRatio(entity, priceOf),
      loanLimit: LOAN_LIMIT,
      borrowable: Math.max(0, roundMoney(LOAN_LIMIT - entity.debt)),
      shortLimit: SHORT_LIMIT,
      shortAllowance: Math.max(0, roundMoney(SHORT_LIMIT - shortExposure(availableTo(entity, resting), priceOf))),
      inCall: this.deps.inCall?.(entity.id) ?? false,
    };
  }
}
