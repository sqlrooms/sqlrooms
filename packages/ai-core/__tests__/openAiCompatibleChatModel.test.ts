import {
  afterEach,
  beforeEach,
  describe,
  expect,
  jest,
  test,
} from '@jest/globals';
import {generateText, tool} from 'ai';
import {z} from 'zod';
import {
  createOpenAiCompatibleChatModel,
  DEFAULT_OPENAI_MODEL,
} from '../src/openAiCompatibleChatModel';

const tools = {echo: tool({inputSchema: z.object({text: z.string()})})};

describe('createOpenAiCompatibleChatModel', () => {
  const originalFetch = globalThis.fetch;
  let url: string;
  let body: Record<string, unknown>;

  beforeEach(() => {
    globalThis.fetch = jest.fn(async (input: unknown, init?: RequestInit) => {
      url = String(input);
      body = JSON.parse(String(init?.body));
      return new Response(
        JSON.stringify({
          id: 'completion-1',
          object: 'chat.completion',
          created: 0,
          model: 'test',
          choices: [
            {
              index: 0,
              message: {role: 'assistant', content: 'ok'},
              finish_reason: 'stop',
            },
          ],
        }),
        {headers: {'Content-Type': 'application/json'}},
      );
    }) as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  async function send(
    modelId: string,
    options: {
      baseUrl?: string;
      withTools?: boolean;
      reasoningEffort?: string;
    } = {},
  ) {
    const {baseUrl, withTools = true, reasoningEffort} = options;
    await generateText({
      model: createOpenAiCompatibleChatModel({
        provider: 'openai',
        modelId,
        apiKey: 'test',
        baseUrl,
      }),
      prompt: 'hi',
      maxRetries: 0,
      ...(withTools ? {tools} : {}),
      ...(reasoningEffort
        ? {providerOptions: {openai: {reasoningEffort}}}
        : {}),
    });
    return body;
  }

  test('falls back to the OpenAI API without a base URL', async () => {
    await send(DEFAULT_OPENAI_MODEL);
    expect(url).toBe('https://api.openai.com/v1/chat/completions');
  });

  test.each([
    DEFAULT_OPENAI_MODEL,
    'gpt-5.5',
    'gpt-5.5-2026-04-23',
    'gpt-5.6-sol',
  ])('disables reasoning for %s when tools are sent', async (modelId) => {
    expect((await send(modelId)).reasoning_effort).toBe('none');
  });

  test.each(['gpt-5.2', 'gpt-6.2-sol', 'gpt-5.5-pro'])(
    'leaves %s requests alone',
    async (modelId) => {
      expect(await send(modelId)).not.toHaveProperty('reasoning_effort');
    },
  );

  test('keeps the default reasoning without tools', async () => {
    expect(
      await send(DEFAULT_OPENAI_MODEL, {withTools: false}),
    ).not.toHaveProperty('reasoning_effort');
  });

  test('keeps an explicit reasoning effort', async () => {
    expect(
      (await send(DEFAULT_OPENAI_MODEL, {reasoningEffort: 'low'}))
        .reasoning_effort,
    ).toBe('low');
  });

  test('does not touch requests to other providers', async () => {
    expect(
      await send(DEFAULT_OPENAI_MODEL, {baseUrl: 'https://proxy.invalid/v1'}),
    ).not.toHaveProperty('reasoning_effort');
  });
});
