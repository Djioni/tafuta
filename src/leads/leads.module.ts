import { Module } from '@nestjs/common';
import { LeadsController } from './leads.controller';
import { DemoAccessService } from './demo-access.service';
import { TrialCatalogService } from './trial-catalog.service';
import { CatalogModule } from '../catalog/catalog.module';
import { TenantModule } from '../tenant/tenant.module';

@Module({
  imports: [CatalogModule, TenantModule],
  controllers: [LeadsController],
  providers: [DemoAccessService, TrialCatalogService],
})
export class LeadsModule {}
