import { UsageService } from './usage.service';
import { periodFor, planFor, PLANS } from './plans';

describe('plans', () => {
  it('defaults an unknown or missing plan to the trial', () => {
    expect(planFor(undefined).id).toBe('trial');
    expect(planFor('nonsense').id).toBe('trial');
    expect(planFor('pro').id).toBe('pro');
  });

  // The trial allowance is for the lifetime of the install: a monthly reset
  // would hand every merchant 50 free AI searches again each month.
  it('meters the trial over one lifetime bucket', () => {
    expect(periodFor(PLANS.trial, new Date('2026-08-19'))).toBe('trial');
    expect(periodFor(PLANS.trial, new Date('2027-01-01'))).toBe('trial');
  });

  it('gives paid plans a bucket per calendar month, so allowances reset without a job', () => {
    expect(periodFor(PLANS.starter, new Date('2026-08-19T23:00:00Z'))).toBe('2026-08');
    expect(periodFor(PLANS.starter, new Date('2026-09-01T00:00:00Z'))).toBe('2026-09');
  });
});

describe('UsageService', () => {
  let prisma: any;
  let service: UsageService;
  let lifecycle: any;

  beforeEach(() => {
    prisma = {
      searchUsage: { findUnique: jest.fn().mockResolvedValue(null), upsert: jest.fn(), update: jest.fn() },
      aiSearchReservation: {
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        count: jest.fn().mockResolvedValue(0),
        create: jest.fn().mockResolvedValue({ id: 'reservation-1' }),
      },
      $transaction: jest.fn((work: (tx: unknown) => unknown) => work(prisma)),
    };
    lifecycle = { trialExhausted: jest.fn() };
    service = new UsageService(prisma, lifecycle);
  });

  it('reports a fresh trial as having its full allowance', async () => {
    const state = await service.stateFor('t1', 'trial');
    expect(state).toMatchObject({ used: 0, limit: 50, remaining: 50, exhausted: false, period: 'trial' });
  });

  it('marks the allowance exhausted once it is reached', async () => {
    prisma.searchUsage.findUnique.mockResolvedValue({ count: 50 });
    const state = await service.stateFor('t1', 'trial');
    expect(state).toMatchObject({ used: 50, remaining: 0, exhausted: true });
  });

  it('never treats enterprise as exhausted', async () => {
    prisma.searchUsage.findUnique.mockResolvedValue({ count: 999999 });
    const state = await service.stateFor('t1', 'enterprise');
    expect(state).toMatchObject({ limit: null, remaining: null, exhausted: false });
  });

  describe('AI usage reservations', () => {
    beforeEach(() => {
      prisma.searchUsage.upsert.mockResolvedValue({ count: 49 });
    });

    it('reserves the final available AI answer before model work begins', async () => {
      await expect(service.reserveAiSearch('t1', 'trial', new Date('2026-09-01T12:00:00Z')))
        .resolves.toMatchObject({ allowed: true, reservationId: 'reservation-1' });

      expect(prisma.aiSearchReservation.create).toHaveBeenCalledWith({ data: expect.objectContaining({
        tenantId: 't1', period: 'trial', status: 'pending',
      }) });
      expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
        isolationLevel: 'Serializable',
      });
    });

    it('denies admission when committed and pending work fill the allowance', async () => {
      prisma.aiSearchReservation.count.mockResolvedValue(1);

      const result = await service.reserveAiSearch('t1', 'trial');

      expect(result).toMatchObject({ allowed: false, reservationId: null });
      expect(prisma.aiSearchReservation.create).not.toHaveBeenCalled();
    });

    it('releases expired pending reservations before calculating capacity', async () => {
      await service.reserveAiSearch('t1', 'trial', new Date('2026-09-01T12:00:00Z'));

      expect(prisma.aiSearchReservation.updateMany).toHaveBeenCalledWith({
        where: { tenantId: 't1', period: 'trial', status: 'pending', expiresAt: { lte: new Date('2026-09-01T12:00:00Z') } },
        data: { status: 'released', completedAt: new Date('2026-09-01T12:00:00Z') },
      });
    });

    it('does not create reservations for an unlimited plan', async () => {
      const result = await service.reserveAiSearch('t1', 'enterprise');
      expect(result).toMatchObject({ allowed: true, reservationId: null });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('retries serializable transaction conflicts', async () => {
      prisma.$transaction
        .mockRejectedValueOnce(Object.assign(new Error('write conflict'), { code: 'P2034' }))
        .mockImplementation((work: (tx: unknown) => unknown) => work(prisma));

      await expect(service.reserveAiSearch('t1', 'trial')).resolves.toMatchObject({ allowed: true });
      expect(prisma.$transaction).toHaveBeenCalledTimes(2);
    });

    it('commits a pending reservation exactly once', async () => {
      prisma.aiSearchReservation.updateMany
        .mockResolvedValueOnce({ count: 1 })
        .mockResolvedValueOnce({ count: 0 });
      prisma.searchUsage.upsert.mockResolvedValue({ count: 50 });

      await expect(service.commitAiSearch('reservation-1', 't1', 'trial')).resolves.toBe(50);
      await expect(service.commitAiSearch('reservation-1', 't1', 'trial')).resolves.toBeNull();
      expect(prisma.searchUsage.upsert).toHaveBeenCalledTimes(1);
    });

    it('emits trial exhaustion only after the database transaction commits', async () => {
      const order: string[] = [];
      prisma.aiSearchReservation.updateMany.mockResolvedValue({ count: 1 });
      prisma.searchUsage.upsert.mockResolvedValue({ count: 50 });
      prisma.$transaction.mockImplementation(async (work: (tx: unknown) => unknown) => {
        order.push('transaction-start');
        const result = await work(prisma);
        order.push('transaction-committed');
        return result;
      });
      lifecycle.trialExhausted.mockImplementation(async () => { order.push('lifecycle'); });

      await service.commitAiSearch('reservation-1', 't1', 'trial');

      expect(order).toEqual(['transaction-start', 'transaction-committed', 'lifecycle']);
    });

    it('releases a pending reservation without incrementing usage', async () => {
      prisma.aiSearchReservation.updateMany.mockResolvedValue({ count: 1 });
      await expect(service.releaseAiSearch('reservation-1')).resolves.toBe(true);
      expect(prisma.searchUsage.upsert).not.toHaveBeenCalled();
    });
  });
});
