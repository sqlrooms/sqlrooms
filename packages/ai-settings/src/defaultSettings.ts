import {AiSettingsSliceConfig} from '@sqlrooms/ai-config';

export function createDefaultAiSettingsConfig(
  props?: Partial<AiSettingsSliceConfig>,
): AiSettingsSliceConfig {
  return {
    providers: {
      openai: {
        baseUrl: 'https://api.openai.com/v1',
        apiKey: '',
        models: [
          {
            modelName: 'gpt-6-luna',
          },
          {
            modelName: 'gpt-5.2',
          },
        ],
      },
      anthropic: {
        baseUrl: 'https://api.anthropic.com/v1',
        apiKey: '',
        models: [
          {
            modelName: 'claude-sonnet-5-6',
          },
          {
            modelName: 'claude-opus-5-6',
          },
          {
            modelName: 'claude-haiku-5-5',
          },
        ],
      },
    },
    customModels: [
      // {
      //   baseUrl: 'http://localhost:11434/v1',
      //   apiKey: '',
      //   modelName: 'qwen3',
      // },
    ],
    modelParameters: {
      maxSteps: 50,
      additionalInstruction: '',
    },
    ...props,
  };
}
