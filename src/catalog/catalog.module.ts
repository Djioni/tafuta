import { Module } from '@nestjs/common';
import { CatalogController } from './catalog.controller';
import { CatalogService } from './catalog.service';
import { EmbeddingService } from './embedding.service';
import { TenantModule } from '../tenant/tenant.module';

@Module({
  imports: [TenantModule],
  controllers: [CatalogController],
  providers: [CatalogService, EmbeddingService],
  exports: [CatalogService, EmbeddingService],
})
export class CatalogModule {}
