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
  let headers: Headers;
  let body: Record<string, unknown>;

  beforeEach(() => {
    globalThis.fetch = jest.fn(async (input: unknown, init?: RequestInit) => {
      url = String(input);
      headers = new Headers(init?.headers);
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
              message: {
                role: 'assistant',
                content: 'ok',
                // The AI SDK checks that a forced tool call was made.
                ...(body.tools
                  ? {
                      tool_calls: [
                        {
                          id: 'call-1',
                          type: 'function',
                          function: {name: 'echo', arguments: '{"text":"hi"}'},
                        },
                      ],
                    }
                  : {}),
              },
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
      toolChoice?: 'required' | {type: 'tool'; toolName: 'echo'};
    } = {},
  ) {
    const {baseUrl, withTools = true, reasoningEffort, toolChoice} = options;
    await generateText({
      model: createOpenAiCompatibleChatModel({
        provider: 'openai',
        modelId,
        apiKey: 'test',
        baseUrl,
      }),
      prompt: 'hi',
      maxRetries: 0,
      ...(withTools ? {tools, toolChoice} : {}),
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

  test.each([
    'https://api.anthropic.com',
    'https://api.anthropic.com/',
    'https://api.anthropic.com/v1',
  ])('calls Anthropic from the browser with base URL %s', async (baseUrl) => {
    await send('claude-sonnet-5-6', {baseUrl});
    expect(url).toBe('https://api.anthropic.com/v1/chat/completions');
    expect(headers.get('anthropic-dangerous-direct-browser-access')).toBe(
      'true',
    );
  });

  test.each([
    'required' as const,
    {type: 'tool' as const, toolName: 'echo' as const},
  ])(
    'replaces forced tool choice %j only for models that reject it',
    async (toolChoice) => {
      const baseUrl = 'https://api.anthropic.com/v1';
      expect(
        (await send('claude-sonnet-5-6', {baseUrl, toolChoice})).tool_choice,
      ).toBe('auto');
      expect(
        (await send('claude-haiku-5-5', {baseUrl, toolChoice})).tool_choice,
      ).not.toBe('auto');
      expect(
        (await send(DEFAULT_OPENAI_MODEL, {toolChoice})).tool_choice,
      ).not.toBe('auto');
    },
  );

  test('does not touch requests to other providers', async () => {
    expect(
      await send(DEFAULT_OPENAI_MODEL, {baseUrl: 'https://proxy.invalid'}),
    ).not.toHaveProperty('reasoning_effort');
    expect(url).toBe('https://proxy.invalid/chat/completions');
    expect(headers.has('anthropic-dangerous-direct-browser-access')).toBe(
      false,
    );
  });
});
