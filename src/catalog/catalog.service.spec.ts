import { Test } from '@nestjs/testing';
import { CatalogService } from './catalog.service';
import { PrismaService } from '../prisma/prisma.service';
import { EmbeddingService } from './embedding.service';
import { PineconeService } from '../pinecone/pinecone.service';

describe('CatalogService', () => {
  let service: CatalogService;

  const mockPrisma = {
    product: { findMany: jest.fn(), count: jest.fn(), findUnique: jest.fn(), delete: jest.fn() },
    catalogJob: { create: jest.fn(), findFirst: jest.fn(), findUnique: jest.fn(), update: jest.fn() },
  };

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      providers: [
        CatalogService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: EmbeddingService, useValue: { processJob: jest.fn() } },
        { provide: PineconeService, useValue: { deleteByIds: jest.fn() } },
      ],
    }).compile();

    service = module.get(CatalogService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('should list products for a tenant', async () => {
    const products = [{ id: '1', name: 'Shirt' }];
    mockPrisma.product.findMany.mockResolvedValue(products);
    mockPrisma.product.count.mockResolvedValue(1);

    const result = await service.listProducts('tenant-1', 1, 20);
    expect(result.products).toEqual(products);
    expect(result.total).toBe(1);
  });
});
