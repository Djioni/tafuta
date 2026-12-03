import { ServiceUnavailableException } from '@nestjs/common';
import { DemoAccessService } from './demo-access.service';

const STORE = 'https://demo-store.myshopify.com';
const PASSWORD = 'trailhead';

function config(overrides: Record<string, string | undefined> = {}) {
  const values: Record<string, string | undefined> = {
    DEMO_STORE_URL: STORE,
    DEMO_STORE_PASSWORD: PASSWORD,
    SHOPIFY_API_SECRET: 'shopify-secret',
    ...overrides,
  };
  return {
    get: jest.fn((key: string) => values[key]),
    getOrThrow: jest.fn((key: string) => {
      if (values[key] === undefined) throw new Error(`${key} missing`);
      return values[key];
    }),
  } as any;
}

describe('DemoAccessService', () => {
  let prisma: any;

  beforeEach(() => {
    prisma = {
      demoRequest: {
        count: jest.fn().mockResolvedValue(0),
        create: jest.fn().mockImplementation(async ({ data }: any) => ({ id: 'lead-1', ...data })),
      },
    };
  });

  it('stores the lead and returns the store URL and password', async () => {
    const service = new DemoAccessService(prisma, config());
    const access = await service.request(
      { email: ' Merchant@Example.com ', name: 'Sam', shop: 'Sam-Store.myshopify.com' },
      '203.0.113.7',
    );
    expect(access).toEqual({ storeUrl: STORE, password: PASSWORD });
    expect(prisma.demoRequest.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        email: 'merchant@example.com',
        name: 'Sam',
        shopDomain: 'sam-store.myshopify.com',
        clientKey: expect.stringMatching(/^[0-9a-f]{64}$/),
      }),
    });
  });

  it('never stores the raw client address', async () => {
    const service = new DemoAccessService(prisma, config());
    await service.request({ email: 'a@b.co' }, '203.0.113.7');
    const { clientKey } = prisma.demoRequest.create.mock.calls[0][0].data;
    expect(clientKey).not.toContain('203.0.113.7');
  });

  it('refuses a fourth request from the same connection within the hour', async () => {
    prisma.demoRequest.count.mockResolvedValue(3);
    const service = new DemoAccessService(prisma, config());
    await expect(service.request({ email: 'a@b.co' }, '203.0.113.7'))
      .rejects.toMatchObject({ status: 429 });
    expect(prisma.demoRequest.create).not.toHaveBeenCalled();
  });

  it('honours a configured per-client cap', async () => {
    prisma.demoRequest.count.mockResolvedValue(1);
    const service = new DemoAccessService(prisma, config({ DEMO_REQUESTS_PER_HOUR_PER_CLIENT: '1' }));
    await expect(service.request({ email: 'a@b.co' }, '203.0.113.7')).rejects.toMatchObject({ status: 429 });
  });

  it('answers a filled honeypot without a password and without storing a lead', async () => {
    const service = new DemoAccessService(prisma, config());
    const access = await service.request({ email: 'bot@spam.io', website: 'http://spam.io' }, '198.51.100.1');
    expect(access.password).toBe('');
    expect(prisma.demoRequest.create).not.toHaveBeenCalled();
    expect(prisma.demoRequest.count).not.toHaveBeenCalled();
  });

  it('fails loudly when the demo store is not configured', async () => {
    const service = new DemoAccessService(prisma, config({ DEMO_STORE_PASSWORD: undefined }));
    await expect(service.request({ email: 'a@b.co' }, '203.0.113.7'))
      .rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(prisma.demoRequest.create).not.toHaveBeenCalled();
  });
});
