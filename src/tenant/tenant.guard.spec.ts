import { UnauthorizedException } from '@nestjs/common';
import { TenantGuard } from './tenant.guard';

const SECRET = 'shared-internal-secret';
const TENANT = { id: 'tenant-1', name: 'Test Store', apiKey: 'sk_live_key' };

function contextFor(request: Record<string, unknown>) {
  return {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => () => undefined,
    getClass: () => class {},
  } as any;
}

describe('TenantGuard', () => {
  let guard: TenantGuard;
  const tenantService = {
    findById: jest.fn(),
    findByApiKey: jest.fn(),
  };
  const config = { get: jest.fn() };
  // Routes opt in to the publishable key with @AllowApiKey(); the reflector is
  // what reports that, so tests drive it directly.
  const reflector = { getAllAndOverride: jest.fn() };

  beforeEach(() => {
    jest.clearAllMocks();
    config.get.mockReturnValue(SECRET);
    tenantService.findById.mockResolvedValue(TENANT);
    tenantService.findByApiKey.mockResolvedValue(TENANT);
    reflector.getAllAndOverride.mockReturnValue(true);
    guard = new TenantGuard(tenantService as any, config as any, reflector as any);
  });

  describe('x-tenant-id from the gateway', () => {
    it('accepts the header when the internal secret matches', async () => {
      const request: any = {
        headers: { 'x-tenant-id': 'tenant-1', 'x-internal-secret': SECRET },
      };

      await expect(guard.canActivate(contextFor(request))).resolves.toBe(true);
      expect(request.tenant).toEqual(TENANT);
      expect(tenantService.findById).toHaveBeenCalledWith('tenant-1');
    });

    it('rejects a spoofed header with no internal secret', async () => {
      const request: any = { headers: { 'x-tenant-id': 'someone-elses-tenant' } };

      await expect(guard.canActivate(contextFor(request))).rejects.toThrow(UnauthorizedException);
      expect(tenantService.findById).not.toHaveBeenCalled();
    });

    it('rejects a header carrying the wrong internal secret', async () => {
      const request: any = {
        headers: { 'x-tenant-id': 'someone-elses-tenant', 'x-internal-secret': 'guessed' },
      };

      await expect(guard.canActivate(contextFor(request))).rejects.toThrow(UnauthorizedException);
      expect(tenantService.findById).not.toHaveBeenCalled();
    });

    it('fails closed when INTERNAL_API_SECRET is not configured', async () => {
      config.get.mockReturnValue(undefined);
      const request: any = {
        headers: { 'x-tenant-id': 'tenant-1', 'x-internal-secret': SECRET },
      };

      await expect(guard.canActivate(contextFor(request))).rejects.toThrow(UnauthorizedException);
      expect(tenantService.findById).not.toHaveBeenCalled();
    });
  });

  describe('widget API key', () => {
    it('accepts the key from the x-api-key header', async () => {
      const request: any = { headers: { 'x-api-key': 'sk_live_key' }, query: {} };

      await expect(guard.canActivate(contextFor(request))).resolves.toBe(true);
      expect(request.tenant).toEqual(TENANT);
      expect(tenantService.findByApiKey).toHaveBeenCalledWith('sk_live_key');
    });

    // Widgets already embedded in the wild still pass the key this way.
    it('still accepts a valid API key from the query param', async () => {
      const request: any = { headers: {}, query: { key: 'sk_live_key' } };

      await expect(guard.canActivate(contextFor(request))).resolves.toBe(true);
      expect(request.tenant).toEqual(TENANT);
    });

    it('rejects an unknown API key', async () => {
      tenantService.findByApiKey.mockResolvedValue(null);
      const request: any = { headers: {}, query: { key: 'nope' } };

      await expect(guard.canActivate(contextFor(request))).rejects.toThrow(UnauthorizedException);
    });
  });

  // The publishable key ships in storefront JS, so it must not satisfy the
  // guard on catalog writes, tenant config or Shopify sync.
  it('rejects a publishable API key on a route that has not opted in', async () => {
    reflector.getAllAndOverride.mockReturnValue(undefined);
    const request: any = { headers: { 'x-api-key': 'sk_live_key' }, query: {} };

    await expect(guard.canActivate(contextFor(request))).rejects.toThrow(UnauthorizedException);
    expect(tenantService.findByApiKey).not.toHaveBeenCalled();
  });

  it('rejects a query-param API key on a route that has not opted in', async () => {
    reflector.getAllAndOverride.mockReturnValue(undefined);
    const request: any = { headers: {}, query: { key: 'sk_live_key' } };

    await expect(guard.canActivate(contextFor(request))).rejects.toThrow(UnauthorizedException);
    expect(tenantService.findByApiKey).not.toHaveBeenCalled();
  });

  it('rejects a request with neither credential', async () => {
    await expect(guard.canActivate(contextFor({ headers: {}, query: {} }))).rejects.toThrow(
      UnauthorizedException,
    );
  });
});
