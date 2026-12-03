import { ResponseService } from './response.service';

const createCompletion = jest.fn();
jest.mock('openai', () => ({
  __esModule: true,
  default: class {
    chat = { completions: { create: (...args: unknown[]) => createCompletion(...args) } };
  },
}));

const products = [{ name: 'Trail Boot', price: 90, currency: 'EUR' }];

describe('ResponseService generation provenance', () => {
  let service: ResponseService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new ResponseService({
      getOrThrow: jest.fn(() => 'test-key'),
      get: jest.fn(() => undefined),
    } as any);
  });

  it('marks a delivered model answer as AI generated', async () => {
    createCompletion.mockResolvedValue({ choices: [{ message: { content: 'The Trail Boot fits.' } }] });
    await expect(service.generateDetailed('boots', products)).resolves.toEqual({
      message: 'The Trail Boot fits.', aiGenerated: true,
    });
  });

  it('marks an empty result message as deterministic', async () => {
    await expect(service.generateDetailed('boots', [])).resolves.toMatchObject({ aiGenerated: false });
    expect(createCompletion).not.toHaveBeenCalled();
  });

  it('marks empty provider output and provider errors as deterministic fallbacks', async () => {
    createCompletion.mockResolvedValue({ choices: [{ message: { content: '' } }] });
    await expect(service.generateDetailed('boots', products)).resolves.toMatchObject({ aiGenerated: false });

    createCompletion.mockRejectedValue(new Error('provider unavailable'));
    await expect(service.generateDetailed('boots', products)).resolves.toMatchObject({ aiGenerated: false });
  });

  it('keeps the existing string API for non-metered callers', async () => {
    createCompletion.mockResolvedValue({ choices: [{ message: { content: 'A useful answer.' } }] });
    await expect(service.generate('boots', products)).resolves.toBe('A useful answer.');
  });

  it('forwards the pseudonymous user for answers and search-term rewrites', async () => {
    createCompletion.mockResolvedValue({ choices: [{ message: { content: 'The Trail Boot fits.' } }] });
    await service.generateDetailed('boots', products, 'ss_pseudonym');
    expect(createCompletion).toHaveBeenCalledWith(expect.objectContaining({ user: 'ss_pseudonym' }));

    createCompletion.mockResolvedValue({ choices: [{ message: { content: 'fleece, beanie' } }] });
    await service.suggestSearchTerms('something warm', 6, null, 'ss_pseudonym');
    expect(createCompletion).toHaveBeenLastCalledWith(expect.objectContaining({ user: 'ss_pseudonym' }));
  });

  it('omits the user field for trusted callers with no attribution', async () => {
    createCompletion.mockResolvedValue({ choices: [{ message: { content: 'The Trail Boot fits.' } }] });
    await service.generateDetailed('boots', products);
    expect(createCompletion.mock.calls[0][0]).not.toHaveProperty('user');
  });
});
