import { Injectable, CanActivate, ExecutionContext, UnauthorizedException, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { createHash, timingSafeEqual } from 'node:crypto';
import { TenantService } from './tenant.service';
import { ALLOW_API_KEY } from './allow-api-key.decorator';

@Injectable()
export class TenantGuard implements CanActivate {
  private readonly logger = new Logger(TenantGuard.name);

  constructor(
    private tenantService: TenantService,
    private config: ConfigService,
    private reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();

    // 1. x-tenant-id is set by the gateway after it validates the JWT. It is
    //    still caller-supplied data, so it only means anything once the caller
    //    has proved it is the gateway with the shared internal secret.
    //    Without this check, anyone who can reach this service directly can
    //    read any tenant's catalog by guessing a tenant id.
    const tenantId = request.headers['x-tenant-id'] || request.user?.tenantId;
    if (tenantId) {
      if (!this.isTrustedInternalCaller(request)) {
        this.logger.warn('Rejected x-tenant-id from an untrusted caller');
        throw new UnauthorizedException('Invalid internal credentials');
      }
      request.tenant = await this.tenantService.findById(tenantId);
      return true;
    }

    // 2. Widget API key. Self-authenticating, but publishable: it ships in
    //    storefront JS, so it only satisfies routes explicitly marked
    //    @AllowApiKey() — read-only search. Without that gate a visitor could
    //    lift the key from the page source and overwrite the merchant's
    //    catalog through the endpoints this same guard protects.
    //    Prefer the header: query strings end up in proxy, CDN and server
    //    access logs, and in Referer headers. The query param stays supported
    //    for widgets already embedded in the wild.
    const apiKeyAllowed = this.reflector.getAllAndOverride<boolean>(ALLOW_API_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const apiKey = request.headers['x-api-key'] || request.query?.key;
    if (apiKey && apiKeyAllowed) {
      const tenant = await this.tenantService.findByApiKey(apiKey);
      if (!tenant) throw new UnauthorizedException('Invalid API key');
      request.tenant = tenant;
      return true;
    }

    if (apiKey && !apiKeyAllowed) {
      this.logger.warn('Rejected a publishable API key on a route that requires internal credentials');
      throw new UnauthorizedException('This endpoint requires internal credentials');
    }

    throw new UnauthorizedException('Missing tenantId or API key');
  }

  private isTrustedInternalCaller(request: { headers: Record<string, unknown> }): boolean {
    const expected = this.config.get<string>('INTERNAL_API_SECRET');

    // Fail closed. With no secret configured we cannot tell the gateway apart
    // from any other caller, so trusting the header would be worse than a 401.
    if (!expected) {
      this.logger.error('INTERNAL_API_SECRET is not set — refusing all x-tenant-id requests');
      return false;
    }

    const provided = request.headers['x-internal-secret'];
    if (typeof provided !== 'string' || provided.length === 0) return false;

    // Hash both sides first so the comparison stays constant-time even when the
    // lengths differ (timingSafeEqual throws on mismatched buffer lengths).
    return timingSafeEqual(sha256(provided), sha256(expected));
  }
}

function sha256(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}
