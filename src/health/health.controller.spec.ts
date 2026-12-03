import { HealthController } from './health.controller';

describe('HealthController', () => {
  it('reports ok without touching any dependency', () => {
    const controller = new HealthController();
    const body = controller.check();
    expect(body.status).toBe('ok');
    expect(typeof body.uptime).toBe('number');
    expect(body.uptime).toBeGreaterThanOrEqual(0);
  });
});
