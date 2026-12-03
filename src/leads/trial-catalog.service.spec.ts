import { BadRequestException, NotFoundException } from '@nestjs/common';
import { TrialCatalogService } from './trial-catalog.service';

function config(overrides: Record<string, string | undefined> = {}) {
  const values: Record<string, string | undefined> = { SHOPIFY_API_SECRET: 'shopify-secret', ...overrides };
  return {
    get: jest.fn((key: string) => values[key]),
    getOrThrow: jest.fn((key: string) => { if (values[key] === undefined) throw new Error(`${key} missing`); return values[key]; }),
  } as any;
}

function csv(text: string) {
  return { buffer: Buffer.from(text), originalname: 'catalogue.csv', mimetype: 'text/csv', size: text.length } as any;
}

const GOOD = 'sku,name,description,price,currency,imageUrl,inStock\nA1,Green Puffer,Warm quilted puffer,119.99,EUR,https://x/a.jpg,true\nB2,Grey Hoodie,Soft hoodie,69.99,EUR,,true\n';

describe('TrialCatalogService', () => {
  let prisma: any;
  let catalog: any;
  let service: TrialCatalogService;

  beforeEach(() => {
    prisma = {
      demoRequest: {
        count: jest.fn().mockResolvedValue(0),
        create: jest.fn().mockImplementation(async ({ data }: any) => ({ id: 'lead-1', ...data })),
      },
      tenant: {
        create: jest.fn().mockImplementation(async ({ data }: any) => ({ id: 'tenant-1', apiKey: data.apiKey })),
      },
      catalogJob: { findFirst: jest.fn() },
    };
    catalog = { uploadCatalog: jest.fn().mockResolvedValue({ jobId: 'job-1', status: 'pending' }) };
    service = new TrialCatalogService(prisma, config(), catalog);
  });

  it('creates a trial tenant, records the lead and starts indexing', async () => {
    const out = await service.create({ email: 'Owner@Shop.com', store: 'My Shop' }, csv(GOOD), '203.0.113.7');

    expect(prisma.tenant.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ name: 'My Shop', platform: 'csv', plan: 'trial', apiKey: expect.stringMatching(/^sk_[0-9a-f]{48}$/) }),
    }));
    expect(prisma.demoRequest.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ email: 'owner@shop.com', source: 'csv', tenantId: 'tenant-1', clientKey: expect.stringMatching(/^[0-9a-f]{64}$/) }),
    });
    expect(catalog.uploadCatalog).toHaveBeenCalledWith('tenant-1', expect.objectContaining({ originalname: 'catalogue.csv' }));
    expect(out).toEqual({ tenantId: 'tenant-1', apiKey: expect.stringMatching(/^sk_/), jobId: 'job-1', totalRows: 2, aiSearches: 50 });
  });

  it('names the tenant after the email domain when no store name is given', async () => {
    await service.create({ email: 'owner@fellwood.co' }, csv(GOOD), '203.0.113.7');
    expect(prisma.tenant.create.mock.calls[0][0].data.name).toBe('fellwood.co');
  });

  it.each([
    ['no file', undefined, /Attach a CSV/],
    ['header only', csv('sku,name,price\n'), /no products/],
    ['missing required column', csv('sku,name\nA1,Thing\n'), /Missing column: price/],
    ['non-numeric price', csv('sku,name,price\nA1,Thing,cheap\n'), /Line 2 \(A1\) has a price/],
    ['row without sku', csv('sku,name,price\n,Thing,9\n'), /Line 2 has no sku/],
    ['duplicate sku', csv('sku,name,price\nA1,Thing,9\nA1,Other,8\n'), /repeats sku "A1"/],
  ])('rejects %s before creating anything', async (_label, file, message) => {
    await expect(service.create({ email: 'a@b.co' }, file, '203.0.113.7')).rejects.toThrow(message);
    expect(prisma.tenant.create).not.toHaveBeenCalled();
    expect(prisma.demoRequest.create).not.toHaveBeenCalled();
    expect(catalog.uploadCatalog).not.toHaveBeenCalled();
  });

  it('caps the trial at the configured row count', async () => {
    const big = 'sku,name,price\n' + Array.from({ length: 4 }, (_, i) => `S${i},Item ${i},1\n`).join('');
    service = new TrialCatalogService(prisma, config({ TRIAL_CATALOG_MAX_ROWS: '3' }), catalog);
    await expect(service.create({ email: 'a@b.co' }, csv(big), '203.0.113.7')).rejects.toThrow(/up to 3 products; this file has 4/);
    expect(prisma.tenant.create).not.toHaveBeenCalled();
  });

  it('refuses a fourth catalogue from one connection within the hour, counting only csv leads', async () => {
    prisma.demoRequest.count.mockResolvedValue(3);
    await expect(service.create({ email: 'a@b.co' }, csv(GOOD), '203.0.113.7')).rejects.toMatchObject({ status: 429 });
    expect(prisma.demoRequest.count).toHaveBeenCalledWith({ where: expect.objectContaining({ source: 'csv' }) });
    expect(prisma.tenant.create).not.toHaveBeenCalled();
  });

  it('answers a filled honeypot with an empty key and creates nothing', async () => {
    const out = await service.create({ email: 'bot@spam.io', website: 'x' }, csv(GOOD), '198.51.100.1');
    expect(out.apiKey).toBe('');
    expect(prisma.tenant.create).not.toHaveBeenCalled();
    expect(prisma.demoRequest.count).not.toHaveBeenCalled();
  });

  it('exposes job progress only for the owning tenant', async () => {
    prisma.catalogJob.findFirst.mockResolvedValueOnce({ status: 'processing', totalProducts: 2, processed: 1, errors: 0, errorLog: null });
    await expect(service.status('tenant-1', 'job-1')).resolves.toMatchObject({ status: 'processing', processed: 1 });
    expect(prisma.catalogJob.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'job-1', tenantId: 'tenant-1' } }));
    prisma.catalogJob.findFirst.mockResolvedValueOnce(null);
    await expect(service.status('tenant-2', 'job-1')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('is a BadRequest, not a crash, for a file that is not CSV at all', async () => {
    const bin = { buffer: Buffer.from('"unterminated\n,,,"'), originalname: 'x.csv', mimetype: 'text/csv' } as any;
    await expect(service.create({ email: 'a@b.co' }, bin, '203.0.113.7')).rejects.toBeInstanceOf(BadRequestException);
  });
});
