import {createArtifactAiSlice} from '@sqlrooms/artifacts/ai';
import {createAiSlice, getChatRequestErrorMessage} from '@sqlrooms/ai';
import {createNodeDuckDbConnector} from '@sqlrooms/duckdb-node';
import {
  RUN_EVIDENCE_SCHEMA_VERSION,
  RunEvidenceSchema,
  evaluateBehavioralChecks,
  summarizeBehavioralCheckResults,
  type BehavioralCheck,
  type JsonObject,
  type ObservedError,
  type ObservedMutation,
  type RunEvidence,
  type ScenarioDefinition,
} from '@sqlrooms/evals';
import {
  wrapLanguageModel,
  type LanguageModel,
  type LanguageModelMiddleware,
  type UIMessage,
} from 'ai';
import type {StoreApi} from 'zustand';
import {createStore} from 'zustand/vanilla';
import {createCliAiInstructions} from '../createCliAiInstructions';
import {createCliAiTools} from '../createCliAiTools';
import {createCliHeadlessArtifactTypes} from '../createCliDocumentArtifactDefinition';
import {artifactChatAssociationMiddleware} from '../artifactChatAssociation';
import {formatRunContextInstructions} from '../context/formatRunContextInstructions';
import {getRunContext} from '../context/getRunContext';
import {
  resolveCliCapabilityProfile,
  type CliCapabilityProfile,
} from '../profiles';
import {createCliDomainSlice} from '../createCliDomainSlice';
import {fixtureWorkspaceMode, seedDocument} from './workspaceFixture';
import type {RoomState} from '../store-types';
import {createCliEvalDuckDbOptions} from './fixture';
import {snapshotCliEvalState} from './snapshot';

const DEFAULT_TIMEOUT_MS = 20_000;

class CliEvalTimeoutError extends Error {
  override name = 'CliEvalTimeoutError';
}

function getLanguageModelIdentity(model: LanguageModel): {
  provider: string;
  modelId: string;
} {
  return typeof model === 'string'
    ? {provider: 'gateway', modelId: model}
    : {provider: model.provider, modelId: model.modelId};
}

export type CliEvalTargetOptions = {
  model: LanguageModel;
  modelProvider?: string;
  modelId?: string;
  repository?: RunEvidence['repository'];
  timeoutMs?: number;
  sensitiveValues?: readonly string[];
  now?: () => Date;
  modelSettings?: JsonObject;
  configuredRevision?: string;
  upstreamProvider?: string;
  maxSteps?: number;
};

export type CliEvalRunOptions = {
  scenario: ScenarioDefinition;
  checks?: readonly BehavioralCheck[];
  repetition?: number;
};

export type CliEvalTarget = {
  readonly profile: CliCapabilityProfile;
  readonly store: StoreApi<RoomState>;
  initialize(): Promise<void>;
  run(options: CliEvalRunOptions): Promise<RunEvidence>;
  dispose(): Promise<void>;
};

function textFromMessages(messages: readonly UIMessage[]): string {
  const lastAssistant = [...messages]
    .reverse()
    .find((message) => message.role === 'assistant');
  return (lastAssistant?.parts ?? [])
    .filter(
      (part): part is Extract<typeof part, {type: 'text'}> =>
        part.type === 'text',
    )
    .map((part) => part.text)
    .join('\n');
}

function errorsFromMessages(
  messages: readonly UIMessage[],
  sensitiveValues: readonly string[],
): ObservedError[] {
  const errors = new Set<string>();
  for (const message of messages) {
    const metadataError = getChatRequestErrorMessage(message)?.error;
    if (metadataError) errors.add(metadataError);
    for (const part of message.parts ?? []) {
      if (!part || typeof part !== 'object') continue;
      const record = part as {type?: unknown; data?: unknown};
      if (
        record.type === 'data-sqlrooms-chat-error' &&
        record.data &&
        typeof record.data === 'object'
      ) {
        const error = (record.data as {error?: unknown}).error;
        if (typeof error === 'string') errors.add(error);
      }
    }
  }
  return [...errors].map((error) =>
    observedError(new Error(error), sensitiveValues),
  );
}

function usageFromMessages(
  messages: readonly UIMessage[],
  recordedUsage: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
  },
): RunEvidence['usage'] {
  let inputTokens = 0;
  let outputTokens = 0;
  let totalTokens = 0;
  for (const message of messages) {
    const usage = (
      message.metadata as
        | {
            tokenUsage?: {
              inputTokens?: number;
              outputTokens?: number;
              totalTokens?: number;
            };
          }
        | undefined
    )?.tokenUsage;
    const messageInputTokens = usage?.inputTokens ?? 0;
    const messageOutputTokens = usage?.outputTokens ?? 0;
    inputTokens += messageInputTokens;
    outputTokens += messageOutputTokens;
    totalTokens +=
      usage?.totalTokens ?? messageInputTokens + messageOutputTokens;
  }
  const nestedInputTokens = Math.max(
    0,
    recordedUsage.inputTokens - inputTokens,
  );
  const nestedOutputTokens = Math.max(
    0,
    recordedUsage.outputTokens - outputTokens,
  );
  const nestedTotalTokens = Math.max(
    0,
    recordedUsage.totalTokens - totalTokens,
  );
  inputTokens += nestedInputTokens;
  outputTokens += nestedOutputTokens;
  totalTokens += nestedTotalTokens;
  if (inputTokens === 0 && outputTokens === 0 && totalTokens === 0) {
    return undefined;
  }
  return {inputTokens, outputTokens, totalTokens, grader: {totalTokens: 0}};
}

function createModelUsageRecorder(model: LanguageModel): {
  model: LanguageModel;
  reset(): void;
  snapshot(): {inputTokens: number; outputTokens: number; totalTokens: number};
  /** Resolves once every in-flight provider call has settled. */
  whenIdle(): Promise<void>;
} {
  // The AI SDK may finish an aborted run before the provider call settles, so
  // provider calls are tracked here to let cancellation wait for them.
  const inFlight = new Set<Promise<unknown>>();
  const track = <T>(pending: PromiseLike<T>): Promise<T> => {
    const call = Promise.resolve(pending);
    inFlight.add(call);
    const untrack = () => inFlight.delete(call);
    call.then(untrack, untrack);
    return call;
  };
  let inputTokens = 0;
  let outputTokens = 0;
  let totalTokens = 0;
  const tokenCount = (value: unknown): number => {
    if (typeof value === 'number') return value;
    if (value && typeof value === 'object') {
      const total = (value as {total?: unknown}).total;
      if (typeof total === 'number') return total;
    }
    return 0;
  };
  const record = (usage: unknown) => {
    if (!usage || typeof usage !== 'object') return;
    const value = usage as Record<string, unknown>;
    const recordedInputTokens = tokenCount(value.inputTokens);
    const recordedOutputTokens = tokenCount(value.outputTokens);
    inputTokens += recordedInputTokens;
    outputTokens += recordedOutputTokens;
    totalTokens +=
      typeof value.totalTokens === 'number'
        ? value.totalTokens
        : recordedInputTokens + recordedOutputTokens;
  };
  const middleware: LanguageModelMiddleware = {
    specificationVersion: 'v3',
    wrapGenerate: async ({doGenerate}) => {
      const result = await track(doGenerate());
      record(result.usage);
      return result;
    },
    wrapStream: async ({doStream}) => {
      const result = await track(doStream());
      return {
        ...result,
        stream: result.stream.pipeThrough(
          new TransformStream({
            transform(part, controller) {
              if (part.type === 'finish') record(part.usage);
              controller.enqueue(part);
            },
          }),
        ),
      };
    },
  };
  let recordedModel: LanguageModel;
  if (typeof model === 'string') {
    recordedModel = model;
  } else if (model.specificationVersion === 'v3') {
    recordedModel = wrapLanguageModel({model, middleware});
  } else {
    const v2Model = model;
    recordedModel = new Proxy(v2Model, {
      get(target, property) {
        if (property === 'doGenerate') {
          return async (options: Parameters<typeof v2Model.doGenerate>[0]) => {
            const result = await track(v2Model.doGenerate(options));
            record(result.usage);
            return result;
          };
        }
        if (property === 'doStream') {
          return async (options: Parameters<typeof v2Model.doStream>[0]) => {
            const result = await track(v2Model.doStream(options));
            return {
              ...result,
              stream: result.stream.pipeThrough(
                new TransformStream({
                  transform(part, controller) {
                    if (part.type === 'finish') record(part.usage);
                    controller.enqueue(part);
                  },
                }),
              ),
            };
          };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  }
  return {
    model: recordedModel,
    reset() {
      inputTokens = 0;
      outputTokens = 0;
      totalTokens = 0;
    },
    snapshot() {
      return {inputTokens, outputTokens, totalTokens};
    },
    async whenIdle() {
      while (inFlight.size > 0) await Promise.allSettled([...inFlight]);
    },
  };
}

function redact(value: string, sensitiveValues: readonly string[]): string {
  return sensitiveValues.reduce(
    (result, secret) =>
      secret ? result.split(secret).join('[REDACTED]') : result,
    value,
  );
}

function redactEvidenceValue(
  value: unknown,
  sensitiveValues: readonly string[],
): unknown {
  if (typeof value === 'string') return redact(value, sensitiveValues);
  if (Array.isArray(value)) {
    return value.map((item) => redactEvidenceValue(item, sensitiveValues));
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        redact(key, sensitiveValues),
        redactEvidenceValue(item, sensitiveValues),
      ]),
    );
  }
  return value;
}

function redactRunEvidence(
  evidence: RunEvidence,
  sensitiveValues: readonly string[],
): RunEvidence {
  return redactEvidenceValue(evidence, sensitiveValues) as RunEvidence;
}

function observedError(
  error: unknown,
  sensitiveValues: readonly string[],
): ObservedError {
  const source = error instanceof Error ? error : new Error(String(error));
  return {
    name: source.name,
    message: redact(source.message, sensitiveValues),
    metadata: source.stack
      ? {stack: redact(source.stack, sensitiveValues)}
      : {},
  };
}

function waitForSession(
  store: StoreApi<RoomState>,
  sessionId: string,
  timeoutMs: number,
): {completion: Promise<void>; cancel(): void} {
  let settled = false;
  let unsubscribe = () => {};
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let resolveCompletion = () => {};
  const cleanup = () => {
    if (timeout !== undefined) clearTimeout(timeout);
    unsubscribe();
  };
  const completion = new Promise<void>((resolve, reject) => {
    resolveCompletion = resolve;
    let sawRunning = false;
    timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(
        new CliEvalTimeoutError(
          `CLI eval session timed out after ${timeoutMs}ms.`,
        ),
      );
    }, timeoutMs);
    const inspect = () => {
      const session = store
        .getState()
        .ai.config.sessions.find((candidate) => candidate.id === sessionId);
      sawRunning ||= Boolean(session?.isRunning);
      if (session && sawRunning && !session.isRunning) {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      }
    };
    unsubscribe = store.subscribe(inspect);
    inspect();
  });
  return {
    completion,
    cancel() {
      if (settled) return;
      settled = true;
      cleanup();
      resolveCompletion();
    },
  };
}

async function cancelSessionAndWait(
  store: StoreApi<RoomState>,
  sessionId: string,
  whenModelIdle: () => Promise<void>,
): Promise<void> {
  const ai = store.getState().ai;
  const chat = ai.getSessionChat(sessionId);
  const abortController = ai.getAbortController(sessionId);
  ai.cancelAnalysis(sessionId);
  try {
    await chat?.stop();
  } catch {
    // Cancellation errors are represented by the original eval failure.
  }
  const deadline = Date.now() + DEFAULT_TIMEOUT_MS;
  while (
    abortController &&
    store.getState().ai.getAbortController(sessionId) === abortController
  ) {
    if (Date.now() >= deadline) {
      throw new Error(`CLI eval session ${sessionId} failed to stop.`);
    }
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  // The session can finish before the aborted provider call settles.
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      whenModelIdle(),
      new Promise<never>((_, reject) => {
        deadlineTimer = setTimeout(
          () =>
            reject(
              new Error(
                `CLI eval session ${sessionId} model call failed to stop.`,
              ),
            ),
          Math.max(0, deadline - Date.now()),
        );
      }),
    ]);
  } finally {
    clearTimeout(deadlineTimer);
  }
}

async function resetCliEvalWorkspace(
  store: StoreApi<RoomState>,
  whenModelIdle: () => Promise<void>,
): Promise<void> {
  const sessionIds = store
    .getState()
    .ai.config.sessions.map((session) => session.id);
  for (const sessionId of sessionIds) {
    const session = store
      .getState()
      .ai.config.sessions.find((candidate) => candidate.id === sessionId);
    if (session?.isRunning) {
      await cancelSessionAndWait(store, sessionId, whenModelIdle);
    }
    store.getState().artifactAi.removeAllLinksForSession(sessionId);
    store.getState().ai.deleteSession(sessionId);
  }

  const artifactIds = Object.keys(
    store.getState().artifacts.config.artifactsById,
  );
  for (const artifactId of artifactIds) {
    store.getState().artifactAi.removeAllLinksForArtifact(artifactId);
    store.getState().artifacts.deleteArtifact(artifactId);
  }

  for (const artifactId of Object.keys(
    store.getState().blockDocuments.config.artifacts,
  )) {
    store.getState().blockDocuments.removeBlockDocument(artifactId);
  }
  for (const mapId of Object.keys(store.getState().deckMaps.config.mapsById)) {
    store.getState().deckMaps.removeMap(mapId);
  }
  store.getState().artifactAi.setConfig({sessionArtifactLinks: []});

  const roomConfig = store.getState().room.config;
  store.getState().room.setConfig({...roomConfig, dataSources: []});
  await store.getState().db.destroy();
  await store.getState().db.initialize();
  await store.getState().db.refreshTableSchemas();
}

function eventsFromMessages(
  messages: readonly UIMessage[],
  startedAt: Date,
  agentProgress: Record<
    string,
    Array<{
      toolCallId: string;
      toolName: string;
      input?: unknown;
      output?: unknown;
      errorText?: string;
      state: string;
      agentToolCalls?: unknown[];
      startedAt?: number;
      completedAt?: number;
    }>
  > = {},
): RunEvidence['events'] {
  let sequence = 0;
  const events: RunEvidence['events'] = [];
  const pushAgentCalls = (
    calls: (typeof agentProgress)[string],
    parentToolCallId: string,
  ) => {
    for (const call of calls) {
      events.push({
        sequence: sequence++,
        timestamp: new Date(
          call.startedAt ?? startedAt.getTime() + sequence,
        ).toISOString(),
        type: call.agentToolCalls ? 'nested-agent' : 'tool',
        name: call.toolName,
        data: JSON.parse(
          JSON.stringify({
            toolCallId: call.toolCallId,
            parentToolCallId,
            state: call.state,
            input: call.input ?? null,
            output: call.output ?? null,
            errorText: call.errorText ?? null,
            durationMs:
              call.startedAt !== undefined && call.completedAt !== undefined
                ? Math.max(0, call.completedAt - call.startedAt)
                : null,
          }),
        ) as JsonObject,
      });
      if (call.agentToolCalls) {
        pushAgentCalls(
          call.agentToolCalls as (typeof agentProgress)[string],
          call.toolCallId,
        );
      }
    }
  };
  for (const message of messages) {
    for (const part of message.parts ?? []) {
      const timestamp = new Date(startedAt.getTime() + sequence).toISOString();
      if (part.type === 'text' && part.text) {
        events.push({
          sequence: sequence++,
          timestamp,
          type: 'model',
          data: {role: message.role, text: part.text},
        });
        continue;
      }
      if (part.type.startsWith('tool-')) {
        const name = part.type.slice('tool-'.length);
        const toolCallId = (part as {toolCallId?: unknown}).toolCallId;
        events.push({
          sequence: sequence++,
          timestamp,
          type: name === 'block_document_agent' ? 'nested-agent' : 'tool',
          name,
          data: JSON.parse(JSON.stringify(part)) as JsonObject,
        });
        if (typeof toolCallId === 'string' && agentProgress[toolCallId]) {
          pushAgentCalls(agentProgress[toolCallId], toolCallId);
        }
      }
    }
  }
  return events;
}

function createHeadlessStore(
  profile: CliCapabilityProfile,
  model: LanguageModel,
  timeoutMs: number,
  maxSteps?: number,
): {
  store: StoreApi<RoomState>;
  connector: ReturnType<typeof createNodeDuckDbConnector>;
} {
  const modelIdentity = getLanguageModelIdentity(model);
  const connector = createNodeDuckDbConnector(createCliEvalDuckDbOptions());
  const artifactTypes = createCliHeadlessArtifactTypes(profile);
  const roomStore = createStore<RoomState>()((set, get, store) => {
    const typedStore = store as StoreApi<RoomState>;
    const tools = createCliAiTools({
      store: typedStore,
      profile,
      nestedAgentModel: model,
    });
    const state = {
      ...createCliDomainSlice({
        profile,
        artifactTypes,
        shell: {
          connector,
          config: {title: 'SQLRooms Eval', dataSources: []},
          createCommandProps: {
            middleware: [artifactChatAssociationMiddleware as any],
          },
        },
      })(set, get, store),
      ...createArtifactAiSlice<RoomState>({autoSync: false})(set, get, store),
      ...createAiSlice({
        tools,
        defaultProvider: modelIdentity.provider,
        defaultModel: modelIdentity.modelId,
        getCustomModel: () => model,
        getInstructions: () => createCliAiInstructions(typedStore, profile),
        getRunContext: (sessionId) =>
          getRunContext(typedStore, sessionId, {profile}),
        formatRunContextInstructions: ({runContext}) =>
          formatRunContextInstructions(runContext, typedStore),
        maxSteps,
        timeouts: {runMs: timeoutMs},
      })(set, get, store),
    };
    return state as unknown as RoomState;
  });
  return {store: roomStore, connector};
}

/** Target type of in-process CLI runs, for `appliesTo` on behavioral checks. */
export const CLI_IN_PROCESS_TARGET = 'cli-in-process';

/** Creates an isolated, in-process CLI eval target using production wiring. */
export function createCliEvalTarget(
  options: CliEvalTargetOptions,
): CliEvalTarget {
  const profile = resolveCliCapabilityProfile({
    profileName: 'document-charts-maps',
  });
  const modelIdentity = getLanguageModelIdentity(options.model);
  const usageRecorder = createModelUsageRecorder(options.model);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const {store, connector} = createHeadlessStore(
    profile,
    usageRecorder.model,
    timeoutMs,
    options.maxSteps,
  );
  const now = options.now ?? (() => new Date());
  let initialized = false;
  let disposed = false;
  let runInProgress = false;

  return {
    profile,
    store,
    async initialize() {
      if (disposed)
        throw new Error('Cannot initialize a disposed CLI eval target.');
      if (initialized) return;
      await store.getState().room.initialize();
      await store.getState().db.refreshTableSchemas();
      initialized = true;
    },
    async run({scenario, checks = [], repetition = 0}) {
      if (runInProgress) {
        throw new Error('CLI eval target already has a run in progress.');
      }
      runInProgress = true;
      try {
        if (!scenario.compatibleProfiles.includes(profile.name)) {
          throw new Error(
            `Scenario ${scenario.id} does not support profile ${profile.name}.`,
          );
        }
        await this.initialize();
        await resetCliEvalWorkspace(store, usageRecorder.whenIdle);
        usageRecorder.reset();
        const startedAt = now();
        const initialState = snapshotCliEvalState(store.getState());
        let fixtureState = initialState;
        const errors: ObservedError[] = [];
        let sessionId = '';
        try {
          const workspaceMode = fixtureWorkspaceMode(scenario);
          const documentId =
            workspaceMode === 'empty'
              ? undefined
              : seedDocument(store, scenario, repetition, workspaceMode);
          fixtureState = snapshotCliEvalState(store.getState());
          if (documentId) {
            sessionId =
              store
                .getState()
                .artifactAi.createArtifactScopedSession(
                  scenario.title,
                  options.modelProvider ?? modelIdentity.provider,
                  options.modelId ?? modelIdentity.modelId,
                ) ?? '';
          } else {
            store
              .getState()
              .ai.createSession(
                scenario.title,
                options.modelProvider ?? modelIdentity.provider,
                options.modelId ?? modelIdentity.modelId,
              );
            sessionId = store.getState().ai.getCurrentSession()?.id ?? '';
          }
          if (!sessionId)
            throw new Error('Failed to create an eval AI session.');
          if (documentId) {
            store
              .getState()
              .artifactAi.addSessionArtifactLink(sessionId, documentId);
          }
          for (const turn of scenario.turns) {
            store.getState().ai.setPrompt(sessionId, turn.input);
            const sessionWait = waitForSession(store, sessionId, timeoutMs);
            try {
              await store.getState().ai.startAnalysis(sessionId);
            } catch (error) {
              sessionWait.cancel();
              await sessionWait.completion.catch(() => {});
              throw error;
            }
            await sessionWait.completion;
            const currentArtifactId =
              store.getState().artifacts.config.currentArtifactId;
            if (
              currentArtifactId &&
              store.getState().artifacts.config.artifactsById[currentArtifactId]
            ) {
              store
                .getState()
                .artifactAi.addSessionArtifactLink(
                  sessionId,
                  currentArtifactId,
                );
            }
          }
        } catch (error) {
          if (error instanceof CliEvalTimeoutError && sessionId) {
            await cancelSessionAndWait(
              store,
              sessionId,
              usageRecorder.whenIdle,
            );
          }
          errors.push(observedError(error, options.sensitiveValues ?? []));
        }

        const endedAt = now();
        const session = store
          .getState()
          .ai.config.sessions.find((candidate) => candidate.id === sessionId);
        const messages = (session?.uiMessages ?? []) as UIMessage[];
        errors.push(
          ...errorsFromMessages(messages, options.sensitiveValues ?? []),
        );
        const finalAnswer = textFromMessages(messages);
        const finalState = snapshotCliEvalState(store.getState());
        const mutations: ObservedMutation[] =
          JSON.stringify(fixtureState) === JSON.stringify(finalState)
            ? []
            : [{kind: 'workspace-state', data: {finalState}}];
        // Built before grading, mutation included, so trajectory checks see
        // the run's events; error events are appended after.
        const events = eventsFromMessages(
          messages,
          startedAt,
          (session?.agentProgress ?? {}) as Parameters<
            typeof eventsFromMessages
          >[2],
        );
        if (mutations.length > 0) {
          events.push({
            sequence: events.length,
            timestamp: endedAt.toISOString(),
            type: 'mutation',
            name: 'workspace-state',
            data: {kind: mutations[0]!.kind},
          });
        }
        const checkResults = await evaluateBehavioralChecks(checks, {
          scenario,
          target: CLI_IN_PROCESS_TARGET,
          events: [...events],
          workspace: finalState,
          database: {tables: finalState.tables},
          finalAnswer,
          errors,
          mutations,
          metadata: {initialState: fixtureState},
        });
        const summary = summarizeBehavioralCheckResults(checkResults);
        const status =
          errors.length > 0 ? 'error' : summary.pass ? 'passed' : 'failed';
        for (const error of errors) {
          events.push({
            sequence: events.length,
            timestamp: endedAt.toISOString(),
            type: 'error',
            ...(error.name ? {name: error.name} : {}),
            data: {message: error.message, ...(error.metadata ?? {})},
          });
        }
        const evidence = RunEvidenceSchema.parse({
          schemaVersion: RUN_EVIDENCE_SCHEMA_VERSION,
          runId: `${scenario.id}-${repetition}-${startedAt.getTime()}`,
          scenario: {id: scenario.id, version: scenario.version, repetition},
          target: {
            type: CLI_IN_PROCESS_TARGET,
            profileName: profile.name,
            profileVersion: profile.version,
          },
          repository: options.repository,
          model: {
            provider: options.modelProvider ?? modelIdentity.provider,
            modelId: options.modelId ?? modelIdentity.modelId,
            ...(options.configuredRevision
              ? {configuredRevision: options.configuredRevision}
              : {}),
            ...(options.upstreamProvider
              ? {upstreamProvider: options.upstreamProvider}
              : {}),
            settings: options.modelSettings ?? {},
          },
          timing: {
            startedAt: startedAt.toISOString(),
            endedAt: endedAt.toISOString(),
            latencyMs: Math.max(0, endedAt.getTime() - startedAt.getTime()),
          },
          status,
          promptTurns: scenario.turns,
          finalAnswer,
          events,
          usage: usageFromMessages(messages, usageRecorder.snapshot()),
          finalState,
          checkResults,
          metadata: {initialState, fixtureState},
        });
        return redactRunEvidence(evidence, options.sensitiveValues ?? []);
      } finally {
        runInProgress = false;
      }
    },
    async dispose() {
      if (disposed) return;
      disposed = true;
      if (initialized) await store.getState().room.destroy();
      else await connector.destroy();
    },
  };
}
