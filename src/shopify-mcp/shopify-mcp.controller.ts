import { Body, Controller, Get, Post, Res, UseGuards } from '@nestjs/common';
import { Response } from 'express';
import { ShopifyMcpService } from './shopify-mcp.service';
import { TenantGuard } from '../tenant/tenant.guard';
import { AllowApiKey } from '../tenant/allow-api-key.decorator';
import { McpSearchDto } from './dto/shopify-mcp.dto';
import { AGENT_PROFILE } from './ucp-profile';

@Controller()
export class ShopifyMcpController {
  constructor(private mcp: ShopifyMcpService) {}

  /**
   * Shopify fetches this on every search_catalog call, so it is deliberately
   * unauthenticated — it identifies the agent, it does not grant anything.
   */
  @Get('ucp/agent.json')
  agentProfile(@Res() res: Response) {
    res.setHeader('Content-Type', 'application/json');
    // Short, so a profile correction propagates in minutes rather than an
    // hour if the version parameter is ever omitted.
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.send(JSON.stringify(AGENT_PROFILE, null, 2));
  }

  @Post('shopify-mcp/search')
  @UseGuards(TenantGuard)
  @AllowApiKey()
  async search(@Body() dto: McpSearchDto) {
    const result = await this.mcp.search(dto.shop, dto.query, dto.limit ?? 10);
    const message = await this.mcp.describe(dto.query, result.products);
    return { ...result, message };
  }

  // Streams the products frame before the generated message, matching the
  // indexed search path so the widget can consume either identically.
  @Post('shopify-mcp/search/stream')
  @UseGuards(TenantGuard)
  @AllowApiKey()
  async searchStream(@Body() dto: McpSearchDto, @Res() res: Response) {
    res.setHeader('Content-Type', 'application/x-ndjson');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('X-Accel-Buffering', 'no');

    const write = (frame: unknown) => {
      res.write(JSON.stringify(frame) + '\n');
      res.flushHeaders?.();
    };

    try {
      const result = await this.mcp.search(dto.shop, dto.query, dto.limit ?? 10);
      write({ type: 'products', ...result });
      write({ type: 'message', message: await this.mcp.describe(dto.query, result.products) });
    } catch (err) {
      write({ type: 'error', success: false, error: err?.message ?? 'Search failed' });
    } finally {
      res.end();
    }
  }
}
