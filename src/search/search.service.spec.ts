import { Test } from '@nestjs/testing';
import { SearchService } from './search.service';
import { NluService } from './nlu.service';
import { ResponseService } from './response.service';
import { PineconeService } from '../pinecone/pinecone.service';
import { PrismaService } from '../prisma/prisma.service';

describe('SearchService', () => {
  let service: SearchService;
  let nlu: { extractIntent: jest.Mock };
  let pinecone: { embedQuery: jest.Mock; query: jest.Mock };

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      providers: [
        SearchService,
        {
          provide: NluService,
          useValue: {
            extractIntent: jest.fn().mockResolvedValue({
              searchQuery: 'red dress',
              filters: { category: 'dresses' },
            }),
          },
        },
        {
          provide: PineconeService,
          useValue: {
            embedQuery: jest.fn().mockResolvedValue(new Array(1024).fill(0)),
            query: jest.fn().mockResolvedValue({
              matches: [
                {
                  id: 'tenant1_SKU001',
                  score: 0.95,
                  metadata: { sku: 'SKU001', name: 'Red Dress', price: 49.99 },
                },
              ],
            }),
          },
        },
        {
          provide: PrismaService,
          useValue: {
            product: {
              findMany: jest.fn().mockResolvedValue([
                { sku: 'SKU001', name: 'Red Dress', price: 49.99, currency: 'EUR', productUrl: 'https://shop.com/red-dress', imageUrl: null, inStock: true, attributes: null },
              ]),
            },
          },
        },
        {
          provide: ResponseService,
          useValue: {
            generate: jest.fn().mockResolvedValue('Here is a beautiful red dress under 50\u20ac!'),
          },
        },
      ],
    }).compile();

    service = module.get(SearchService);
    nlu = module.get(NluService);
    pinecone = module.get(PineconeService);
  });

  it('should return search results with AI message', async () => {
    const result = await service.search('tenant-1', 'red dress under 50');
    expect(result.success).toBe(true);
    expect(result.products).toHaveLength(1);
    expect(result.message).toContain('red dress');
  });

  describe('intent extraction is skipped when it cannot help', () => {
    it('calls the NLU when the query contains a number', async () => {
      await service.search('tenant-1', 'red dress under 50');
      expect(nlu.extractIntent).toHaveBeenCalledWith('red dress under 50', undefined);
    });

    it('calls the NLU when the query mentions stock', async () => {
      await service.search('tenant-1', 'a red dress in stock');
      expect(nlu.extractIntent).toHaveBeenCalled();
    });

    // Saves a ~900ms round trip on the common case.
    it('skips the NLU when the query has no price or stock signal', async () => {
      await service.search('tenant-1', 'something comfortable to wear running');
      expect(nlu.extractIntent).not.toHaveBeenCalled();
    });

    it('always embeds the raw query, not the NLU-rewritten one', async () => {
      await service.search('tenant-1', 'red dress under 50');
      expect(pinecone.embedQuery).toHaveBeenCalledWith('red dress under 50');
    });
  });
});

describe('SearchService suggestions come from the catalogue', () => {
  const make = (findMany: jest.Mock) =>
    new SearchService({} as any, {} as any, {} as any, { product: { findMany } } as any);

  it('suggests real product names matching what was typed, deduplicated', async () => {
    const findMany = jest.fn().mockResolvedValue([
      { name: 'Merino Beanie' }, { name: 'merino beanie' }, { name: 'Merino Base Layer' },
    ]);
    await expect(make(findMany).suggest('t1', ' merino ')).resolves.toEqual(['Merino Beanie', 'Merino Base Layer']);
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ tenantId: 't1' }),
    }));
  });

  it('never invents phrasing and skips queries too short to match', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    await expect(make(findMany).suggest('t1', 'x')).resolves.toEqual([]);
    expect(findMany).not.toHaveBeenCalled();
    await expect(make(findMany).suggest('t1', 'zzz')).resolves.toEqual([]);
  });

  it('narrowing suggestions are the matched products’ other categories', () => {
    const service = make(jest.fn());
    const env = service.envelope(
      [
        { category: 'Jackets' }, { category: 'Hats' }, { category: 'hats' }, { category: null }, { category: 'Gloves' },
      ] as any,
      { searchQuery: 'warm', filters: { category: 'Jackets' } },
      Date.now(),
      'warm',
    );
    expect(env.suggestions).toEqual(['Hats', 'Gloves']);
  });
});
