import { Module } from '@nestjs/common';
import { SearchController } from './search.controller';
import { SearchService } from './search.service';
import { NluService } from './nlu.service';
import { ResponseService } from './response.service';
import { TenantModule } from '../tenant/tenant.module';

@Module({
  imports: [TenantModule],
  controllers: [SearchController],
  providers: [SearchService, NluService, ResponseService],
  exports: [SearchService, NluService, ResponseService],
})
export class SearchModule {}
