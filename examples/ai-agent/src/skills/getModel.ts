import {
  createOpenAiCompatibleChatModel,
  DEFAULT_OPENAI_MODEL,
  type AiSliceState,
} from '@sqlrooms/ai-core';
import type {StoreApi} from '@sqlrooms/room-store';
import type {LanguageModel} from 'ai';

/**
 * Resolve the current session's language model from the AI slice. Mirrors
 * the helper in `WeatherAgent.ts` so both call sites stay in sync.
 */
export function getModel(store: StoreApi<AiSliceState>): LanguageModel {
  const state = store.getState();
  const currentSession = state.ai.getCurrentSession();
  const provider = currentSession?.modelProvider || 'openai';
  const modelId = currentSession?.model || DEFAULT_OPENAI_MODEL;

  return createOpenAiCompatibleChatModel({
    provider,
    modelId,
    apiKey: state.ai.getApiKeyFromSettings(),
    baseUrl: state.ai.getBaseUrlFromSettings() || undefined,
  });
}
