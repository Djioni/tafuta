import { Module } from '@nestjs/common';
import { ShopifyMcpController } from './shopify-mcp.controller';
import { ShopifyMcpService } from './shopify-mcp.service';
import { TenantModule } from '../tenant/tenant.module';
import { SearchModule } from '../search/search.module';
import { ShopifyOAuthModule } from '../shopify-oauth/shopify-oauth.module';
import { ProductUrlService } from './product-url.service';
import { CatalogVocabularyService } from './catalog-vocabulary.service';

@Module({
  // ShopifyOAuthModule for TokenService — the Admin API call that resolves
  // product handles needs a live, auto-refreshed offline token.
  imports: [TenantModule, SearchModule, ShopifyOAuthModule],
  controllers: [ShopifyMcpController],
  providers: [ShopifyMcpService, ProductUrlService, CatalogVocabularyService],
  exports: [ShopifyMcpService],
})
export class ShopifyMcpModule {}
