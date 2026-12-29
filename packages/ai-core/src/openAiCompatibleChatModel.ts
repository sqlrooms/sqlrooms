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

const ANTHROPIC_HOST = 'api.anthropic.com';

function parseUrl(url: string) {
  try {
    return new URL(url);
  } catch {
    return undefined;
  }
}

/**
 * Settings and config files saved from earlier defaults have the Anthropic URL
 * without `/v1`, where the API answers 404.
 */
function normalizeBaseUrl(baseUrl: string) {
  const url = parseUrl(baseUrl);
  return url?.hostname === ANTHROPIC_HOST && url.pathname === '/'
    ? `${url.origin}/v1`
    : baseUrl;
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

/**
 * Claude models that answer 400 to a forced tool call.
 * @see https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools#forcing-tool-use
 */
const REJECTS_FORCED_TOOL_CHOICE =
  /^claude-((fable|mythos)-5-[12]|(opus|sonnet)-5-[56])$/;

/**
 * Tool-call repair forces a call, but also asks for it in the prompt, so `auto`
 * is enough on models that reject forced calls.
 */
function avoidForcedToolChoice(
  body: Record<string, unknown>,
): Record<string, unknown> {
  const isForced =
    body.tool_choice === 'required' || typeof body.tool_choice === 'object';
  return isForced &&
    typeof body.model === 'string' &&
    REJECTS_FORCED_TOOL_CHOICE.test(body.model)
    ? {...body, tool_choice: 'auto'}
    : body;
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
 * through `providerOptions` always wins. On Anthropic's API it sends the header
 * that allows calls from a browser, adds `/v1` to a bare base URL, and
 * replaces a forced tool choice, with `auto` for Claude models that
 * reject it.
 */
export function createOpenAiCompatibleChatModel({
  provider,
  modelId,
  apiKey,
  baseUrl,
  headers,
}: OpenAiCompatibleChatModelOptions): Exclude<LanguageModel, string> {
  const baseURL = normalizeBaseUrl(baseUrl ?? DEFAULT_OPENAI_BASE_URL);
  const host = parseUrl(baseURL)?.hostname;
  return createOpenAICompatible({
    apiKey,
    name: provider,
    baseURL,
    headers,
    includeUsage: true,
    ...(host === 'api.openai.com'
      ? {transformRequestBody: disableReasoningForTools}
      : {}),
    ...(host === ANTHROPIC_HOST
      ? {
          headers: {
            'anthropic-dangerous-direct-browser-access': 'true',
            ...headers,
          },
          transformRequestBody: avoidForcedToolChoice,
        }
      : {}),
  }).chatModel(modelId);
}
