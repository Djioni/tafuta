import { Body, Controller, Post, Req, UseGuards } from '@nestjs/common';
import { ShopifyService } from './shopify.service';
import { TenantGuard } from '../tenant/tenant.guard';
import { ShopifySyncDto } from './dto/shopify.dto';

@Controller('shopify')
@UseGuards(TenantGuard)
export class ShopifyController {
  constructor(private shopify: ShopifyService) {}

  @Post('sync')
  sync(@Req() req: any, @Body() dto: ShopifySyncDto) {
    return this.shopify.startSync(req.tenant.id, dto.shop, dto.accessToken);
  }
}
