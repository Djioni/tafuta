import { NluService } from './nlu.service';

// The OpenAI SDK is instantiated in the constructor, so stub the module before
// the service is built. DeepSeek is driven through this same client.
const createCompletion = jest.fn();
jest.mock('openai', () => ({
  __esModule: true,
  default: class {
    chat = { completions: { create: (...args: unknown[]) => createCompletion(...args) } };
  },
}));

function reply(content: string | null) {
  return { choices: [{ message: { content } }] };
}

describe('NluService', () => {
  let service: NluService;
  const config = {
    getOrThrow: jest.fn(() => 'test-key'),
    get: jest.fn(() => undefined),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    service = new NluService(config as any);
  });

  it('parses intent and filters out of a valid JSON reply', async () => {
    createCompletion.mockResolvedValue(
      reply('{"searchQuery":"warm waterproof hiking jacket","filters":{"maxPrice":150}}'),
    );

    await expect(service.extractIntent('warm waterproof jacket under 150 euros')).resolves.toEqual({
      searchQuery: 'warm waterproof hiking jacket',
      filters: { maxPrice: 150 },
    });
  });

  it('defaults filters to an empty object when the model omits them', async () => {
    createCompletion.mockResolvedValue(reply('{"searchQuery":"red dress"}'));

    await expect(service.extractIntent('red dress')).resolves.toEqual({
      searchQuery: 'red dress',
      filters: {},
    });
  });

  // DeepSeek intermittently returns empty content, so one retry runs before
  // giving up. Retrieval only needs the query text, so the fallback is safe.
  it('retries once and uses the retry when the first reply is empty', async () => {
    createCompletion
      .mockResolvedValueOnce(reply(''))
      .mockResolvedValueOnce(reply('{"searchQuery":"running shoes","filters":{"maxPrice":80}}'));

    await expect(service.extractIntent('running shoes under 80')).resolves.toEqual({
      searchQuery: 'running shoes',
      filters: { maxPrice: 80 },
    });
    expect(createCompletion).toHaveBeenCalledTimes(2);
  });

  it('falls back to the raw query when both attempts return empty content', async () => {
    createCompletion.mockResolvedValue(reply(''));

    await expect(service.extractIntent('running shoes')).resolves.toEqual({
      searchQuery: 'running shoes',
      filters: {},
    });
    expect(createCompletion).toHaveBeenCalledTimes(2);
  });

  it('falls back to the raw query when the model returns malformed JSON', async () => {
    createCompletion.mockResolvedValue(reply('Sure! Here are the filters you asked for.'));

    await expect(service.extractIntent('running shoes')).resolves.toEqual({
      searchQuery: 'running shoes',
      filters: {},
    });
  });

  it('falls back to the raw query when the provider errors', async () => {
    createCompletion.mockRejectedValue(new Error('429 insufficient balance'));

    await expect(service.extractIntent('running shoes')).resolves.toEqual({
      searchQuery: 'running shoes',
      filters: {},
    });
  });

  it('sends the configured model with json response_format', async () => {
    createCompletion.mockResolvedValue(reply('{"searchQuery":"x","filters":{}}'));
    await service.extractIntent('x');

    expect(createCompletion).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'deepseek-v4-flash',
        response_format: { type: 'json_object' },
      }),
    );
  });

  it('forwards the pseudonymous user in the provider request body', async () => {
    createCompletion.mockResolvedValue(reply('{"searchQuery":"boots","filters":{}}'));
    await service.extractIntent('boots under 50', 'ss_pseudonym');
    expect(createCompletion).toHaveBeenCalledWith(expect.objectContaining({ user: 'ss_pseudonym' }));
  });

  it('omits the user field for trusted callers with no attribution', async () => {
    createCompletion.mockResolvedValue(reply('{"searchQuery":"boots","filters":{}}'));
    await service.extractIntent('boots under 50');
    expect(createCompletion.mock.calls[0][0]).not.toHaveProperty('user');
  });
});
