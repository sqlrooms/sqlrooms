import {
  createOpenAiCompatibleChatModel,
  DEFAULT_OPENAI_MODEL,
} from '@sqlrooms/ai';
import type {RoomState} from './store-types';

/** Create the model a nested agent uses, matching the current chat session. */
export function createSessionChatModel(state: RoomState) {
  const session = state.ai.getCurrentSession();
  return createOpenAiCompatibleChatModel({
    provider: session?.modelProvider || 'openai',
    modelId: session?.model || DEFAULT_OPENAI_MODEL,
    apiKey: state.ai.getApiKeyFromSettings(),
    baseUrl: state.ai.getBaseUrlFromSettings() || undefined,
  });
}
