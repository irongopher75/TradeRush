/*
  Warnings:

  - Added the required column `openingPrice` to the `Stock` table without a default value. This is not possible if the table is not empty.
  - Added the required column `profile` to the `Stock` table without a default value. This is not possible if the table is not empty.
  - Added the required column `risk` to the `Stock` table without a default value. This is not possible if the table is not empty.
  - Added the required column `sector` to the `Stock` table without a default value. This is not possible if the table is not empty.

*/
-- CreateEnum
CREATE TYPE "Risk" AS ENUM ('low', 'medium', 'high');

-- AlterTable
ALTER TABLE "Position" ADD COLUMN     "averageCost" DECIMAL(14,4) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "Stock" ADD COLUMN     "openingPrice" DECIMAL(14,2) NOT NULL,
ADD COLUMN     "profile" TEXT NOT NULL,
ADD COLUMN     "risk" "Risk" NOT NULL,
ADD COLUMN     "sector" TEXT NOT NULL;

-- AlterTable
ALTER TABLE "Trade" ADD COLUMN     "seq" SERIAL NOT NULL;

-- CreateTable
CREATE TABLE "MarketState" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "tradingOpen" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "MarketState_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Trade_stockId_seq_idx" ON "Trade"("stockId", "seq");

-- Same defense-in-depth as 20261205132936_enable_rls_defense_in_depth.
ALTER TABLE "MarketState" ENABLE ROW LEVEL SECURITY;
