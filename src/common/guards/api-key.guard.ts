import { Injectable, CanActivate, ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { TenantService } from '../../tenant/tenant.service';

@Injectable()
export class ApiKeyGuard implements CanActivate {
  constructor(private tenantService: TenantService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const apiKey = request.query.key;
    if (!apiKey) throw new UnauthorizedException('API key required');

    const tenant = await this.tenantService.findByApiKey(apiKey);
    if (!tenant) throw new UnauthorizedException('Invalid API key');

    request.tenant = tenant;
    return true;
  }
}
