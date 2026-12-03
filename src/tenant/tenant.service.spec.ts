import { Test } from '@nestjs/testing';
import { TenantService } from './tenant.service';
import { PrismaService } from '../prisma/prisma.service';

describe('TenantService', () => {
  let service: TenantService;
  const mockPrisma = {
    tenant: {
      findUnique: jest.fn(),
      update: jest.fn(),
    },
  };

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      providers: [
        TenantService,
        { provide: PrismaService, useValue: mockPrisma },
      ],
    }).compile();

    service = module.get(TenantService);
  });

  it('should find tenant by API key', async () => {
    const tenant = { id: '1', apiKey: 'key-123', name: 'Test' };
    mockPrisma.tenant.findUnique.mockResolvedValue(tenant);

    const result = await service.findByApiKey('key-123');
    expect(result).toEqual(tenant);
    expect(mockPrisma.tenant.findUnique).toHaveBeenCalledWith({
      where: { apiKey: 'key-123' },
    });
  });
});
