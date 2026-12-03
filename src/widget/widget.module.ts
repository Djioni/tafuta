import { Module } from '@nestjs/common';
import { WidgetController } from './widget.controller';
import { TenantModule } from '../tenant/tenant.module';
import { SearchModule } from '../search/search.module';
import { ShopifyMcpModule } from '../shopify-mcp/shopify-mcp.module';

@Module({
  imports: [TenantModule, SearchModule, ShopifyMcpModule],
  controllers: [WidgetController],
})
export class WidgetModule {}
