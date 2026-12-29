import {createOpenAICompatible} from '@ai-sdk/openai-compatible';
import type {LanguageModel} from 'ai';

/** Base URL used when neither the settings nor the caller provide one. */
export const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com/v1';

/**
 * OpenAI model used when a session has no model and the host sets no
 * `defaultModel`.
 */
export const DEFAULT_OPENAI_MODEL = 'gpt-6-luna';

/**
 * OpenAI models that reason by default, but accept function tools on
 * `/v1/chat/completions` only with `reasoning_effort: 'none'`. Models missing
 * here either default to `none` already (e.g. `gpt-5.2`) or reject `none`, and
 * so cannot call tools through Chat Completions at all (e.g. `gpt-6.2-sol`).
 */
const TOOLS_REQUIRE_NO_REASONING =
  /^gpt-(5\.5|5\.6(-(sol|terra|luna))?|6-luna)(-\d{4}-\d{2}-\d{2})?$/;

function isOpenAiApi(baseUrl: string) {
  try {
    return new URL(baseUrl).hostname === 'api.openai.com';
  } catch {
    return false;
  }
}

function disableReasoningForTools(
  body: Record<string, unknown>,
): Record<string, unknown> {
  const hasTools = Array.isArray(body.tools) && body.tools.length > 0;
  if (
    !hasTools ||
    body.reasoning_effort != null ||
    typeof body.model !== 'string' ||
    !TOOLS_REQUIRE_NO_REASONING.test(body.model)
  ) {
    return body;
  }
  return {...body, reasoning_effort: 'none'};
}

/** Options for {@link createOpenAiCompatibleChatModel}. */
export type OpenAiCompatibleChatModelOptions = {
  /** Provider name, also the key under which `providerOptions` are read. */
  provider: string;
  modelId: string;
  apiKey?: string;
  /** Defaults to {@link DEFAULT_OPENAI_BASE_URL} when omitted. */
  baseUrl?: string;
  headers?: Record<string, string>;
};

/**
 * Create a chat model for an OpenAI-compatible `/chat/completions` endpoint.
 *
 * Use it for nested agents too, so they talk to the provider the same way the
 * main chat does. On OpenAI's own API it sends `reasoning_effort: 'none'` with
 * tool requests to models that otherwise reject them. A `reasoningEffort` set
 * through `providerOptions` always wins.
 */
export function createOpenAiCompatibleChatModel({
  provider,
  modelId,
  apiKey,
  baseUrl,
  headers,
}: OpenAiCompatibleChatModelOptions): Exclude<LanguageModel, string> {
  const baseURL = baseUrl ?? DEFAULT_OPENAI_BASE_URL;
  return createOpenAICompatible({
    apiKey,
    name: provider,
    baseURL,
    headers,
    includeUsage: true,
    ...(isOpenAiApi(baseURL)
      ? {transformRequestBody: disableReasoningForTools}
      : {}),
  }).chatModel(modelId);
}
