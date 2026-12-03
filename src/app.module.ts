import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from './prisma/prisma.module';
import { BillingModule } from './billing/billing.module';
import { PineconeModule } from './pinecone/pinecone.module';
import { TenantModule } from './tenant/tenant.module';
import { CatalogModule } from './catalog/catalog.module';
import { SearchModule } from './search/search.module';
import { WidgetModule } from './widget/widget.module';
import { ShopifyModule } from './shopify/shopify.module';
import { ShopifyMcpModule } from './shopify-mcp/shopify-mcp.module';
import { ShopifyOAuthModule } from './shopify-oauth/shopify-oauth.module';
import { ShopifyWebhooksModule } from './shopify-webhooks/shopify-webhooks.module';
import { StorefrontModule } from './storefront/storefront.module';
import { ObservabilityModule } from './observability/observability.module';
import { LeadsModule } from './leads/leads.module';
import { HealthModule } from './health/health.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    PrismaModule,
    ObservabilityModule,
    BillingModule,
    PineconeModule,
    TenantModule,
    CatalogModule,
    SearchModule,
    WidgetModule,
    ShopifyModule,
    ShopifyMcpModule,
    ShopifyOAuthModule,
    ShopifyWebhooksModule,
    StorefrontModule,
    LeadsModule,
    HealthModule,
  ],
})
export class AppModule {}
