import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { PineconeService } from './pinecone.service';

describe('PineconeService', () => {
  let service: PineconeService;

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      providers: [
        PineconeService,
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn(() => undefined),
            getOrThrow: jest.fn((key: string) => {
              const map: Record<string, string> = {
                PINECONE_API_KEY: 'test-key',
                PINECONE_INDEX: 'test-index',
              };
              return map[key];
            }),
          },
        },
      ],
    }).compile();

    service = module.get(PineconeService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('should build namespace from tenantId', () => {
    expect(service.getNamespace('abc-123')).toBe('tenant_abc-123');
  });

  describe('deleteNamespace', () => {
    const withDeleteAll = (deleteAll: jest.Mock) => {
      (service as any).index = { namespace: () => ({ deleteAll }) };
    };

    it('deletes every vector held for the tenant', async () => {
      const deleteAll = jest.fn().mockResolvedValue(undefined);
      withDeleteAll(deleteAll);

      await service.deleteNamespace('t1');

      expect(deleteAll).toHaveBeenCalled();
    });

    // Shopify tenants search through Storefront MCP and index nothing here, so
    // their namespace never exists and Pinecone answers 404. Rethrowing that
    // aborted shop/redact before any merchant row was erased.
    it('treats a namespace that never existed as already deleted', async () => {
      const notFound = Object.assign(
        new Error('A call to https://x.pinecone.io/vectors/delete returned HTTP status 404.'),
        { name: 'PineconeNotFoundError' },
      );
      withDeleteAll(jest.fn().mockRejectedValue(notFound));

      await expect(service.deleteNamespace('t1')).resolves.toBeUndefined();
    });

    // A real outage must still stop the redaction, so the vectors are not
    // stranded with no tenant row left to find them by.
    it('rethrows any other Pinecone failure', async () => {
      withDeleteAll(jest.fn().mockRejectedValue(new Error('pinecone down')));

      await expect(service.deleteNamespace('t1')).rejects.toThrow('pinecone down');
    });
  });
});
