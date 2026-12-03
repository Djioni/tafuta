import { Global, Module } from '@nestjs/common';
import { UsageService } from './usage.service';
import { BillingService } from './billing.service';
import { BillingController } from './billing.controller';
import { TenantModule } from '../tenant/tenant.module';
import { ShopifyOAuthModule } from '../shopify-oauth/shopify-oauth.module';

@Global()
@Module({
  imports: [TenantModule, ShopifyOAuthModule],
  controllers: [BillingController],
  providers: [UsageService, BillingService],
  exports: [UsageService, BillingService],
})
export class BillingModule {}
