import { HttpException } from '@nestjs/common';
import { StorefrontRateLimitService } from './storefront-rate-limit.service';

describe('StorefrontRateLimitService', () => {
  let prisma: any;
  let service: StorefrontRateLimitService;
  const configValues: Record<string, string> = {
    STOREFRONT_AI_PER_MINUTE_PER_CLIENT: '2',
    STOREFRONT_AI_PER_MINUTE_PER_SHOP: '3',
    STOREFRONT_RATE_LIMIT_SALT: 'rate-limit-secret',
  };

  beforeEach(() => {
    prisma = {
      storefrontRateLimit: { upsert: jest.fn() },
    };
    service = new StorefrontRateLimitService(prisma, {
      get: jest.fn((key: string) => configValues[key]),
      getOrThrow: jest.fn((key: string) => configValues[key]),
    } as any);
  });

  it('increments separate shop and anonymised client counters', async () => {
    prisma.storefrontRateLimit.upsert
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 1 });

    await service.assertAllowed('tenant-1', '203.0.113.4', new Date('2026-09-01T12:34:45Z'));

    expect(prisma.storefrontRateLimit.upsert).toHaveBeenCalledTimes(2);
    const calls = prisma.storefrontRateLimit.upsert.mock.calls;
    expect(calls[0][0].create.key).toBe('shop');
    expect(calls[1][0].create.key).toMatch(/^client:[a-f0-9]{64}$/);
    expect(JSON.stringify(calls)).not.toContain('203.0.113.4');
    expect(calls[0][0].create.windowStart).toEqual(new Date('2026-09-01T12:34:00Z'));
  });

  it.each([
    [[{ count: 4 }, { count: 1 }], 'shop'],
    [[{ count: 1 }, { count: 3 }], 'client'],
  ])('returns 429 when the %s allowance is crossed', async (rows) => {
    prisma.storefrontRateLimit.upsert
      .mockResolvedValueOnce(rows[0])
      .mockResolvedValueOnce(rows[1]);

    await expect(service.assertAllowed('tenant-1', '203.0.113.4'))
      .rejects.toMatchObject({ status: 429 });
  });

  it('uses safe defaults when numeric limits are absent', async () => {
    service = new StorefrontRateLimitService(prisma, {
      get: jest.fn((key: string) => key === 'STOREFRONT_RATE_LIMIT_SALT' ? 'secret' : undefined),
      getOrThrow: jest.fn(),
    } as any);
    prisma.storefrontRateLimit.upsert
      .mockResolvedValueOnce({ count: 120 })
      .mockResolvedValueOnce({ count: 10 });

    await expect(service.assertAllowed('tenant-1', '203.0.113.4')).resolves.toBeUndefined();
  });

  it('provides a retry hint without exposing counter details', async () => {
    prisma.storefrontRateLimit.upsert
      .mockResolvedValueOnce({ count: 99 })
      .mockResolvedValueOnce({ count: 1 });

    try {
      await service.assertAllowed('tenant-1', '203.0.113.4', new Date('2026-09-01T12:34:45Z'));
      throw new Error('expected rate limit');
    } catch (error) {
      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getResponse()).toEqual({
        statusCode: 429,
        error: 'Too Many Requests',
        message: 'Too many AI searches. Please retry shortly.',
        retryAfterSeconds: 15,
      });
    }
  });
});
