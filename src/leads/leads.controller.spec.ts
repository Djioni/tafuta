import { LeadsController } from './leads.controller';

describe('LeadsController', () => {
  it('passes the forwarded client address, not the proxy, to the service', async () => {
    const demoAccess = { request: jest.fn().mockResolvedValue({ storeUrl: 'u', password: 'p' }) };
    const controller = new LeadsController(demoAccess as any, {} as any);
    const res = { setHeader: jest.fn() } as any;
    const req = { headers: { 'x-forwarded-for': '203.0.113.7, 10.0.0.1' }, ip: '10.0.0.1', socket: {} } as any;

    const out = await controller.demoRequest({ email: 'a@b.co' }, req, res);

    expect(out).toEqual({ storeUrl: 'u', password: 'p' });
    expect(demoAccess.request).toHaveBeenCalledWith({ email: 'a@b.co' }, '203.0.113.7');
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
  });

  it('falls back to req.ip when nothing is forwarded', async () => {
    const demoAccess = { request: jest.fn().mockResolvedValue({}) };
    const controller = new LeadsController(demoAccess as any, {} as any);
    await controller.demoRequest({ email: 'a@b.co' }, { headers: {}, ip: '192.0.2.9', socket: {} } as any, { setHeader: jest.fn() } as any);
    expect(demoAccess.request).toHaveBeenCalledWith(expect.anything(), '192.0.2.9');
  });
});
