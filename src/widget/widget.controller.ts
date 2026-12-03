import { Controller, Get, Post, Body, Req, Res, UseGuards } from '@nestjs/common';
import { Response } from 'express';
import { ApiKeyGuard } from '../common/guards/api-key.guard';
import { generateWidgetJs } from './widget-template';
import { ConfigService } from '@nestjs/config';
import { SearchService } from '../search/search.service';
import { ShopifyMcpService } from '../shopify-mcp/shopify-mcp.service';
import { runWidgetSearch, streamWidgetSearch } from './widget-search';
import { UsageService } from '../billing/usage.service';
import { TenantGuard } from '../tenant/tenant.guard';
import { AllowApiKey } from '../tenant/allow-api-key.decorator';
import { WidgetSearchDto } from '../storefront/dto/storefront-search.dto';

@Controller()
export class WidgetController {
  constructor(
    private config: ConfigService,
    private searchService: SearchService,
    private mcp: ShopifyMcpService,
    private usage: UsageService,
  ) {}

  @Get('widget.js')
  @UseGuards(ApiKeyGuard)
  getWidget(@Req() req: any, @Res() res: Response) {
    const tenant = req.tenant;
    const js = generateWidgetJs({
      apiKey: tenant.apiKey,
      apiBaseUrl: this.config.getOrThrow('API_BASE_URL'),
      bgColor: tenant.bgColor || '#000000',
    });

    res.setHeader('Content-Type', 'application/javascript');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.send(js);
  }

  @Post('widget/search')
  @UseGuards(TenantGuard)
  @AllowApiKey()
  async widgetSearch(@Req() req: any, @Body() body: WidgetSearchDto) {
    const { envelope, describe } = await runWidgetSearch(
      this.searchService, this.mcp, this.usage, req.tenant, body.query, body.limit || 5,
      { ai: body.ai ?? true },
    );
    const message = await describe();
    return message === null ? envelope : { ...envelope, message };
  }

  // Streaming variant used by the embedded widget. The non-streaming route
  // above stays for any integration that cannot consume a stream.
  @Post('widget/search/stream')
  @UseGuards(TenantGuard)
  @AllowApiKey()
  async widgetSearchStream(
    @Req() req: any,
    @Body() body: WidgetSearchDto,
    @Res() res: Response,
  ) {
    await streamWidgetSearch(
      this.searchService, this.mcp, this.usage, res, req.tenant, body.query, body.limit || 5,
      { ai: body.ai ?? true },
    );
  }
}
