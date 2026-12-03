-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "password" TEXT NOT NULL,
    "name" TEXT,
    "tenantId" TEXT,
    "role" TEXT NOT NULL DEFAULT 'user',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Tenant" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "apiKey" TEXT NOT NULL,
    "platform" TEXT,
    "plan" TEXT NOT NULL DEFAULT 'trial',
    "webhookUrl" TEXT,
    "baseProductUrl" TEXT,
    "shopDomain" TEXT,
    "shopAccessToken" TEXT,
    "shopScopes" TEXT,
    "shopRefreshToken" TEXT,
    "shopTokenExpiresAt" TIMESTAMP(3),
    "shopRefreshExpiresAt" TIMESTAMP(3),
    "installedAt" TIMESTAMP(3),
    "themeBlockActivatedAt" TIMESTAMP(3),
    "firstSearchAt" TIMESTAMP(3),
    "shopSubscriptionId" TEXT,
    "shopSubscriptionStatus" TEXT,
    "shopSubscriptionPlan" TEXT,
    "shopSubscriptionTest" BOOLEAN,
    "shopSubscriptionCurrentPeriodEnd" TIMESTAMP(3),
    "paidActiveAt" TIMESTAMP(3),
    "paidActivePlan" TEXT,
    "bgColor" TEXT DEFAULT '#000000',
    "settings" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Tenant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Product" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "category" TEXT,
    "brand" TEXT,
    "price" DOUBLE PRECISION NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "imageUrl" TEXT,
    "productUrl" TEXT,
    "attributes" JSONB,
    "tags" TEXT[],
    "inStock" BOOLEAN NOT NULL DEFAULT true,
    "pineconeId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Product_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CatalogJob" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "gcsPath" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "totalProducts" INTEGER NOT NULL DEFAULT 0,
    "processed" INTEGER NOT NULL DEFAULT 0,
    "errors" INTEGER NOT NULL DEFAULT 0,
    "errorLog" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "CatalogJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SearchUsage" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "exhaustedAt" TIMESTAMP(3),

    CONSTRAINT "SearchUsage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AiSearchReservation" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "AiSearchReservation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StorefrontRateLimit" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "windowStart" TIMESTAMP(3) NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "StorefrontRateLimit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DemoRequest" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT,
    "shopDomain" TEXT,
    "clientKey" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'demo',
    "tenantId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DemoRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX "Tenant_apiKey_key" ON "Tenant"("apiKey");

-- CreateIndex
CREATE UNIQUE INDEX "Tenant_shopDomain_key" ON "Tenant"("shopDomain");

-- CreateIndex
CREATE INDEX "Product_tenantId_idx" ON "Product"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "Product_tenantId_sku_key" ON "Product"("tenantId", "sku");

-- CreateIndex
CREATE INDEX "CatalogJob_tenantId_idx" ON "CatalogJob"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "SearchUsage_tenantId_period_key" ON "SearchUsage"("tenantId", "period");

-- CreateIndex
CREATE INDEX "AiSearchReservation_tenantId_period_status_expiresAt_idx" ON "AiSearchReservation"("tenantId", "period", "status", "expiresAt");

-- CreateIndex
CREATE INDEX "StorefrontRateLimit_windowStart_idx" ON "StorefrontRateLimit"("windowStart");

-- CreateIndex
CREATE UNIQUE INDEX "StorefrontRateLimit_tenantId_key_windowStart_key" ON "StorefrontRateLimit"("tenantId", "key", "windowStart");

-- CreateIndex
CREATE INDEX "DemoRequest_clientKey_createdAt_idx" ON "DemoRequest"("clientKey", "createdAt");

-- CreateIndex
CREATE INDEX "DemoRequest_email_idx" ON "DemoRequest"("email");

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Product" ADD CONSTRAINT "Product_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CatalogJob" ADD CONSTRAINT "CatalogJob_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SearchUsage" ADD CONSTRAINT "SearchUsage_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiSearchReservation" ADD CONSTRAINT "AiSearchReservation_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StorefrontRateLimit" ADD CONSTRAINT "StorefrontRateLimit_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

