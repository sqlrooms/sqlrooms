import {
  createOpenAiCompatibleChatModel,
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
  const selected = state.ai.getSelectedModel();
  const provider = currentSession?.modelProvider || selected.modelProvider;
  const modelId = currentSession?.model || selected.model;

  return createOpenAiCompatibleChatModel({
    provider,
    modelId,
    apiKey: state.ai.getApiKeyFromSettings(provider, modelId),
    baseUrl: state.ai.getBaseUrlFromSettings(provider, modelId) || undefined,
  });
}
