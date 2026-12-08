import { Controller, Post, Get, Body, Query, Req, Res, UseGuards } from '@nestjs/common';
import { Response } from 'express';
import { SearchService } from './search.service';
import { TenantGuard } from '../tenant/tenant.guard';
import { AllowApiKey } from '../tenant/allow-api-key.decorator';
import { SearchDto, SuggestDto } from './dto/search.dto';
import { streamSearch } from './stream-search';

@Controller('search')
@UseGuards(TenantGuard)
export class SearchController {
  constructor(private searchService: SearchService) {}

  @Post()
  @AllowApiKey()
  search(@Req() req: any, @Body() dto: SearchDto) {
    return this.searchService.search(req.tenant.id, dto.query, dto.filters, dto.limit);
  }

  // Newline-delimited JSON: the products frame is flushed as soon as they are
  // ranked, then the message frame follows ~1s later. Same work, but the
  // customer sees results without waiting on the copywriting call.
  @Post('stream')
  @AllowApiKey()
  async searchStream(@Req() req: any, @Body() dto: SearchDto, @Res() res: Response) {
    await streamSearch(this.searchService, res, req.tenant.id, dto.query, dto.filters, dto.limit);
  }

  @Get('suggest')
  @AllowApiKey()
  async suggest(@Req() req: any, @Query() dto: SuggestDto) {
    return { suggestions: await this.searchService.suggest(req.tenant.id, dto.q) };
  }
}
