import {createOpenAiCompatibleChatModel} from '@sqlrooms/ai';
import type {RoomState} from './store-types';

/** Create the model a nested agent uses, matching the current chat session. */
export function createSessionChatModel(state: RoomState) {
  const session = state.ai.getCurrentSession();
  const selected = state.ai.getSelectedModel();
  const provider = session?.modelProvider || selected.modelProvider;
  const modelId = session?.model || selected.model;
  return createOpenAiCompatibleChatModel({
    provider,
    modelId,
    apiKey: state.ai.getApiKeyFromSettings(provider, modelId),
    baseUrl: state.ai.getBaseUrlFromSettings(provider, modelId) || undefined,
  });
}
