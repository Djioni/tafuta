import { Controller, Get, Put, Body, Req, UseGuards } from '@nestjs/common';
import { TenantService } from './tenant.service';
import { TenantGuard } from './tenant.guard';
import { UpdateTenantDto } from './dto/update-tenant.dto';

@Controller('tenant')
@UseGuards(TenantGuard)
export class TenantController {
  constructor(private tenantService: TenantService) {}

  @Get('config')
  getConfig(@Req() req: any) {
    return this.tenantService.getConfig(req.tenant.id);
  }

  @Put('config')
  updateConfig(@Req() req: any, @Body() dto: UpdateTenantDto) {
    return this.tenantService.updateConfig(req.tenant.id, dto);
  }
}
