import { Logger } from '@nestjs/common';
import { LifecycleService } from './lifecycle.service';

describe('LifecycleService', () => {
  let prisma: any;
  let service: LifecycleService;
  let log: jest.SpyInstance;

  beforeEach(() => {
    prisma = {
      tenant: { updateMany: jest.fn() },
      searchUsage: { updateMany: jest.fn() },
    };
    log = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    service = new LifecycleService(prisma);
  });

  afterEach(() => log.mockRestore());

  it('records and emits theme activation only on the first signal', async () => {
    prisma.tenant.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });

    await service.themeBlockActivated('t1', 'acme.myshopify.com');
    await service.themeBlockActivated('t1', 'acme.myshopify.com');

    expect(prisma.tenant.updateMany).toHaveBeenCalledWith({
      where: { id: 't1', themeBlockActivatedAt: null },
      data: { themeBlockActivatedAt: expect.any(Date) },
    });
    expect(log.mock.calls.filter(([line]) => String(line).includes('theme_block_activated'))).toHaveLength(1);
  });

  it('records and emits first search only once across replicas', async () => {
    prisma.tenant.updateMany.mockResolvedValue({ count: 1 });
    await service.firstSearch('t1', 'acme.myshopify.com');
    expect(prisma.tenant.updateMany).toHaveBeenCalledWith({
      where: { id: 't1', firstSearchAt: null },
      data: { firstSearchAt: expect.any(Date) },
    });
    expect(log).toHaveBeenCalledWith(expect.stringContaining('"event":"first_search"'));
  });

  it('marks trial exhaustion only after committed usage reaches the limit', async () => {
    prisma.searchUsage.updateMany.mockResolvedValue({ count: 1 });
    await service.trialExhausted('t1', 50);
    expect(prisma.searchUsage.updateMany).toHaveBeenCalledWith({
      where: { tenantId: 't1', period: 'trial', count: { gte: 50 }, exhaustedAt: null },
      data: { exhaustedAt: expect.any(Date) },
    });
    expect(log).toHaveBeenCalledWith(expect.stringContaining('"event":"trial_exhausted"'));
  });

  it('does not emit a milestone when another instance already stored it', async () => {
    prisma.tenant.updateMany.mockResolvedValue({ count: 0 });
    await service.firstSearch('t1', 'acme.myshopify.com');
    expect(log).not.toHaveBeenCalled();
  });

  it('emits paid active once for each newly active plan', async () => {
    prisma.tenant.updateMany.mockResolvedValue({ count: 1 });
    await service.paidActive('t1', 'acme.myshopify.com', 'growth');
    expect(prisma.tenant.updateMany).toHaveBeenCalledWith({
      where: {
        id: 't1',
        OR: [{ paidActiveAt: null }, { paidActivePlan: { not: 'growth' } }],
      },
      data: { paidActiveAt: expect.any(Date), paidActivePlan: 'growth' },
    });
    expect(log).toHaveBeenCalledWith(expect.stringContaining('"event":"paid_active"'));
  });
});
