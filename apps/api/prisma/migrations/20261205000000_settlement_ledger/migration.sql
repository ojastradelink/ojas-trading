-- CreateEnum
CREATE TYPE "ChainStatus" AS ENUM ('OPEN', 'REVISED', 'SETTLED');

-- CreateEnum
CREATE TYPE "ChainRevisionReason" AS ENUM ('DIRECT_BILLING', 'BILLING_CHANGED', 'CONTRACT_AMENDED', 'CANCELLED', 'OTHER');

-- CreateEnum
CREATE TYPE "SettlementKind" AS ENUM ('DEPOSIT', 'DEPOSIT_REFUND', 'PRICE_DIFFERENCE', 'MISC');

-- CreateEnum
CREATE TYPE "SettlementStatus" AS ENUM ('PENDING', 'PARTIAL', 'SETTLED', 'DISPUTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "AllocationKind" AS ENUM ('PAYMENT', 'DEPOSIT_APPLIED', 'OFFSET', 'ADJUSTED_IN_GOODS_PAYMENT');

-- CreateTable
CREATE TABLE "trade_chains" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "chainNo" TEXT NOT NULL,
    "productId" TEXT,
    "status" "ChainStatus" NOT NULL DEFAULT 'OPEN',
    "notes" TEXT,
    "createdById" TEXT,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "trade_chains_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "chain_links" (
    "id" TEXT NOT NULL,
    "chainId" TEXT NOT NULL,
    "dealId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chain_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "chain_revisions" (
    "id" TEXT NOT NULL,
    "chainId" TEXT NOT NULL,
    "revisionNo" INTEGER NOT NULL,
    "effectiveDate" TIMESTAMP(3) NOT NULL,
    "reason" "ChainRevisionReason" NOT NULL,
    "reasonNote" TEXT,
    "removedPartyIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chain_revisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "billing_legs" (
    "id" TEXT NOT NULL,
    "revisionId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "sellerPartyId" TEXT NOT NULL,
    "buyerPartyId" TEXT NOT NULL,
    "quantity" DECIMAL(18,3) NOT NULL,
    "rate" DECIMAL(18,4) NOT NULL,

    CONSTRAINT "billing_legs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "settlement_entries" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "entryNo" TEXT NOT NULL,
    "chainId" TEXT,
    "dealId" TEXT,
    "revisionId" TEXT,
    "kind" "SettlementKind" NOT NULL,
    "debtorPartyId" TEXT NOT NULL,
    "creditorPartyId" TEXT NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "quantity" DECIMAL(18,3),
    "rateDiff" DECIMAL(18,4),
    "description" TEXT,
    "dueDate" TIMESTAMP(3),
    "dependsOnEntryId" TEXT,
    "sourceEntryId" TEXT,
    "status" "SettlementStatus" NOT NULL DEFAULT 'PENDING',
    "disputed" BOOLEAN NOT NULL DEFAULT false,
    "cancelReason" TEXT,
    "cancelledById" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "documentRef" TEXT,
    "notes" TEXT,
    "createdById" TEXT,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "settlement_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "settlement_allocations" (
    "id" TEXT NOT NULL,
    "entryId" TEXT NOT NULL,
    "kind" "AllocationKind" NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "reference" TEXT,
    "mode" TEXT,
    "counterEntryId" TEXT,
    "groupId" TEXT,
    "notes" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voidedAt" TIMESTAMP(3),
    "voidedById" TEXT,
    "voidReason" TEXT,

    CONSTRAINT "settlement_allocations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "trade_chains_companyId_status_idx" ON "trade_chains"("companyId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "trade_chains_companyId_chainNo_key" ON "trade_chains"("companyId", "chainNo");

-- CreateIndex
CREATE UNIQUE INDEX "chain_links_dealId_key" ON "chain_links"("dealId");

-- CreateIndex
CREATE UNIQUE INDEX "chain_links_chainId_position_key" ON "chain_links"("chainId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "chain_revisions_chainId_revisionNo_key" ON "chain_revisions"("chainId", "revisionNo");

-- CreateIndex
CREATE INDEX "settlement_entries_companyId_status_idx" ON "settlement_entries"("companyId", "status");

-- CreateIndex
CREATE INDEX "settlement_entries_companyId_debtorPartyId_idx" ON "settlement_entries"("companyId", "debtorPartyId");

-- CreateIndex
CREATE INDEX "settlement_entries_companyId_creditorPartyId_idx" ON "settlement_entries"("companyId", "creditorPartyId");

-- CreateIndex
CREATE INDEX "settlement_entries_chainId_idx" ON "settlement_entries"("chainId");

-- CreateIndex
CREATE INDEX "settlement_entries_dealId_idx" ON "settlement_entries"("dealId");

-- CreateIndex
CREATE UNIQUE INDEX "settlement_entries_companyId_entryNo_key" ON "settlement_entries"("companyId", "entryNo");

-- CreateIndex
CREATE INDEX "settlement_allocations_entryId_idx" ON "settlement_allocations"("entryId");

-- CreateIndex
CREATE INDEX "settlement_allocations_counterEntryId_idx" ON "settlement_allocations"("counterEntryId");

-- AddForeignKey
ALTER TABLE "trade_chains" ADD CONSTRAINT "trade_chains_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trade_chains" ADD CONSTRAINT "trade_chains_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chain_links" ADD CONSTRAINT "chain_links_chainId_fkey" FOREIGN KEY ("chainId") REFERENCES "trade_chains"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chain_links" ADD CONSTRAINT "chain_links_dealId_fkey" FOREIGN KEY ("dealId") REFERENCES "deals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chain_revisions" ADD CONSTRAINT "chain_revisions_chainId_fkey" FOREIGN KEY ("chainId") REFERENCES "trade_chains"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing_legs" ADD CONSTRAINT "billing_legs_revisionId_fkey" FOREIGN KEY ("revisionId") REFERENCES "chain_revisions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing_legs" ADD CONSTRAINT "billing_legs_sellerPartyId_fkey" FOREIGN KEY ("sellerPartyId") REFERENCES "parties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing_legs" ADD CONSTRAINT "billing_legs_buyerPartyId_fkey" FOREIGN KEY ("buyerPartyId") REFERENCES "parties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "settlement_entries" ADD CONSTRAINT "settlement_entries_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "settlement_entries" ADD CONSTRAINT "settlement_entries_chainId_fkey" FOREIGN KEY ("chainId") REFERENCES "trade_chains"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "settlement_entries" ADD CONSTRAINT "settlement_entries_dealId_fkey" FOREIGN KEY ("dealId") REFERENCES "deals"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "settlement_entries" ADD CONSTRAINT "settlement_entries_revisionId_fkey" FOREIGN KEY ("revisionId") REFERENCES "chain_revisions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "settlement_entries" ADD CONSTRAINT "settlement_entries_debtorPartyId_fkey" FOREIGN KEY ("debtorPartyId") REFERENCES "parties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "settlement_entries" ADD CONSTRAINT "settlement_entries_creditorPartyId_fkey" FOREIGN KEY ("creditorPartyId") REFERENCES "parties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "settlement_entries" ADD CONSTRAINT "settlement_entries_dependsOnEntryId_fkey" FOREIGN KEY ("dependsOnEntryId") REFERENCES "settlement_entries"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "settlement_entries" ADD CONSTRAINT "settlement_entries_sourceEntryId_fkey" FOREIGN KEY ("sourceEntryId") REFERENCES "settlement_entries"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "settlement_allocations" ADD CONSTRAINT "settlement_allocations_entryId_fkey" FOREIGN KEY ("entryId") REFERENCES "settlement_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "settlement_allocations" ADD CONSTRAINT "settlement_allocations_counterEntryId_fkey" FOREIGN KEY ("counterEntryId") REFERENCES "settlement_entries"("id") ON DELETE SET NULL ON UPDATE CASCADE;

