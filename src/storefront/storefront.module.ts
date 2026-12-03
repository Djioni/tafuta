import { Module } from '@nestjs/common';
import { StorefrontController } from './storefront.controller';
import { SearchModule } from '../search/search.module';
import { ShopifyMcpModule } from '../shopify-mcp/shopify-mcp.module';
import { StorefrontRateLimitService } from './storefront-rate-limit.service';
import { StorefrontAuthService } from './storefront-auth.service';

@Module({
  imports: [SearchModule, ShopifyMcpModule],
  controllers: [StorefrontController],
  providers: [StorefrontRateLimitService, StorefrontAuthService],
})
export class StorefrontModule {}
