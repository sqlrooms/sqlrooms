import {AiSettingsSliceConfig} from '@sqlrooms/ai-config';

// Constants for commonly used values
export const OLLAMA_DEFAULT_BASE_URL = 'http://localhost:11434/api';

// Default base URLs for each provider
export const PROVIDER_DEFAULT_BASE_URLS = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  google: 'https://generativelanguage.googleapis.com/v1beta',
  deepseek: 'https://api.deepseek.com/v1',
  ollama: OLLAMA_DEFAULT_BASE_URL,
} as const;

export const LLM_MODELS = [
  {
    name: 'openai',
    models: ['gpt-6-luna', 'gpt-5.2'],
  },
  {
    name: 'anthropic',
    models: ['claude-sonnet-5-6', 'claude-opus-5-6', 'claude-haiku-5-5'],
  },
  {
    name: 'google',
    models: [
      'gemini-2.0-pro-exp-02-05',
      'gemini-2.0-flash',
      'gemini-2.0-flash-lite',
      'gemini-1.5-pro',
      'gemini-1.5-flash',
    ],
  },
  {
    name: 'deepseek',
    models: ['deepseek-chat'],
  },
  {
    name: 'ollama',
    models: ['qwen3:32b', 'gpt-oss'],
  },
];

export const AI_SETTINGS = {
  providers: LLM_MODELS.reduce((acc: Record<string, any>, provider) => {
    acc[provider.name] = {
      baseUrl:
        PROVIDER_DEFAULT_BASE_URLS[
          provider.name as keyof typeof PROVIDER_DEFAULT_BASE_URLS
        ],
      apiKey: '',
      models: provider.models.map((model) => ({
        id: model,
        modelName: model,
      })),
    };
    return acc;
  }, {}),
} satisfies Pick<AiSettingsSliceConfig, 'providers'>;
