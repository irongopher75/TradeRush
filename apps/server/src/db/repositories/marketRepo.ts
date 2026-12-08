import { prisma } from "../client.js";

const MARKET_STATE_ID = 1;

/** A missing row means the market has never been opened. */
export async function readTradingOpen(): Promise<boolean> {
  const row = await prisma.marketState.findUnique({ where: { id: MARKET_STATE_ID } });
  return row?.tradingOpen ?? false;
}

/** One-way on purpose: closing again would reopen registration on a live market. */
export async function openTrading(): Promise<void> {
  await prisma.marketState.upsert({
    where: { id: MARKET_STATE_ID },
    create: { id: MARKET_STATE_ID, tradingOpen: true },
    update: { tradingOpen: true },
  });
}
