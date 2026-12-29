import type {StoreApi} from 'zustand/vanilla';
import {BaseRoomStoreState} from './RoomStoreCore';
import {
  hasCommandSliceState,
  RoomCommandDescriptor,
  RoomCommandInvocationOptions,
  RoomCommandListOptions,
  RoomCommandPortableSchema,
  RoomCommandResult,
} from './CommandSlice';

/** Defaults applied to command invocations created by the CLI adapter. */
export type CommandCliAdapterOptions = {
  defaultActor?: string;
  defaultTraceId?: string;
  defaultMetadata?: Record<string, unknown>;
};

/** Confirmation state enforced immediately before a command executes. */
export type CommandInvocationPolicyOptions = {
  /** True only after the invoking surface obtained explicit user confirmation. */
  confirmed?: boolean;
};

/** Invocation metadata plus an explicit confirmation decision. */
export type GuardedCommandInvocationOptions = Omit<
  RoomCommandInvocationOptions,
  'surface'
> &
  CommandInvocationPolicyOptions;

/** Portable command discovery and execution surface for CLI callers. */
export type CommandCliAdapter = {
  listCommands: (
    options?: Omit<RoomCommandListOptions, 'surface'>,
  ) => RoomCommandDescriptor[];
  executeCommand: (
    commandId: string,
    input?: unknown,
    invocation?: GuardedCommandInvocationOptions,
  ) => Promise<RoomCommandResult>;
};

/** MCP-shaped descriptor derived from a registered room command. */
export type CommandMcpToolDescriptor = {
  name: string;
  commandId: string;
  title: string;
  description?: string;
  inputSchema?: RoomCommandPortableSchema;
  annotations?: {
    readOnlyHint?: boolean;
    idempotentHint?: boolean;
    destructiveHint?: boolean;
    requiresConfirmation?: boolean;
  };
};

/** Selection and invocation defaults for the command MCP adapter. */
export type CommandMcpAdapterOptions = {
  toolNamePrefix?: string;
  includeInvisible?: boolean;
  includeDisabled?: boolean;
  includeInputSchema?: boolean;
  mapToolName?: (commandId: string) => string;
  defaultActor?: string;
  defaultTraceId?: string;
  defaultMetadata?: Record<string, unknown>;
};

/** Portable MCP tool catalog and guarded command invocation adapter. */
export type CommandMcpAdapter = {
  listTools: () => CommandMcpToolDescriptor[];
  resolveCommandId: (toolName: string) => string | undefined;
  callTool: (
    toolName: string,
    input?: unknown,
    invocation?: GuardedCommandInvocationOptions,
  ) => Promise<RoomCommandResult>;
};

const DEFAULT_MCP_TOOL_PREFIX = 'command.';

export function createCommandCliAdapter<RS extends BaseRoomStoreState>(
  store: StoreApi<RS>,
  options?: CommandCliAdapterOptions,
): CommandCliAdapter {
  return {
    listCommands: (listOptions) => {
      const state = store.getState();
      if (!hasCommandSliceState(state)) {
        return [];
      }
      return state.commands.listCommands({
        ...listOptions,
        surface: 'cli',
        actor: listOptions?.actor ?? options?.defaultActor,
        traceId: listOptions?.traceId ?? options?.defaultTraceId,
        metadata: listOptions?.metadata ?? options?.defaultMetadata,
      });
    },
    executeCommand: async (commandId, input, invocation) => {
      const state = store.getState();
      if (!hasCommandSliceState(state)) {
        return {
          success: false,
          commandId,
          code: 'command-registry-unavailable',
          error: 'Command registry is not available.',
        };
      }
      return await invokeCommandWithPolicy(
        store,
        commandId,
        input,
        {
          surface: 'cli',
          actor: invocation?.actor ?? options?.defaultActor,
          traceId: invocation?.traceId ?? options?.defaultTraceId,
          metadata: invocation?.metadata ?? options?.defaultMetadata,
          signal: invocation?.signal,
        },
        {confirmed: invocation?.confirmed},
      );
    },
  };
}

export function createCommandMcpAdapter<RS extends BaseRoomStoreState>(
  store: StoreApi<RS>,
  options?: CommandMcpAdapterOptions,
): CommandMcpAdapter {
  const toolNamePrefix = options?.toolNamePrefix ?? DEFAULT_MCP_TOOL_PREFIX;

  const toolNameFromCommandId =
    options?.mapToolName ??
    ((commandId: string) => `${toolNamePrefix}${sanitizeToolName(commandId)}`);

  const listDescriptors = () => {
    const state = store.getState();
    if (!hasCommandSliceState(state)) {
      return [] as RoomCommandDescriptor[];
    }
    return state.commands.listCommands({
      surface: 'mcp',
      includeInvisible: options?.includeInvisible ?? false,
      includeDisabled: options?.includeDisabled ?? false,
      includeInputSchema: options?.includeInputSchema ?? true,
      actor: options?.defaultActor,
      traceId: options?.defaultTraceId,
      metadata: options?.defaultMetadata,
    });
  };

  const listTools = (): CommandMcpToolDescriptor[] =>
    listDescriptors().map((descriptor) => ({
      name: toolNameFromCommandId(descriptor.id),
      commandId: descriptor.id,
      title: descriptor.name,
      description: descriptor.description,
      inputSchema: descriptor.inputSchema,
      annotations: {
        readOnlyHint: descriptor.readOnly,
        idempotentHint: descriptor.idempotent,
        destructiveHint: descriptor.riskLevel === 'high',
        requiresConfirmation: descriptor.requiresConfirmation,
      },
    }));

  const resolveCommandId = (toolName: string): string | undefined => {
    const tools = listTools();
    return tools.find((tool) => tool.name === toolName)?.commandId;
  };

  return {
    listTools,
    resolveCommandId,
    callTool: async (toolName, input, invocation) => {
      const commandId = resolveCommandId(toolName);
      if (!commandId) {
        return {
          success: false,
          commandId: toolName,
          code: 'command-tool-not-found',
          error: `Unknown command tool "${toolName}".`,
        };
      }

      const state = store.getState();
      if (!hasCommandSliceState(state)) {
        return {
          success: false,
          commandId,
          code: 'command-registry-unavailable',
          error: 'Command registry is not available.',
        };
      }

      return await invokeCommandWithPolicy(
        store,
        commandId,
        input,
        {
          surface: 'mcp',
          actor: invocation?.actor ?? options?.defaultActor,
          traceId: invocation?.traceId ?? options?.defaultTraceId,
          metadata: invocation?.metadata ?? options?.defaultMetadata,
          signal: invocation?.signal,
        },
        {confirmed: invocation?.confirmed},
      );
    },
  };
}

/**
 * Invoke a room command through the shared risk/confirmation guard.
 *
 * Invocation surfaces must use this entry point when they can be driven by an
 * agent or external client. It deliberately evaluates the current descriptor
 * immediately before execution so disabled and confirmation-gated commands
 * fail closed.
 */
export async function invokeCommandWithPolicy<RS extends BaseRoomStoreState>(
  store: StoreApi<RS>,
  commandId: string,
  input: unknown,
  invocation: RoomCommandInvocationOptions,
  policy?: CommandInvocationPolicyOptions,
): Promise<RoomCommandResult> {
  if (invocation.signal?.aborted) {
    return {
      success: false,
      commandId,
      code: 'command-cancelled',
      error: 'Command execution was cancelled.',
    };
  }
  const state = store.getState();
  if (!hasCommandSliceState(state)) {
    return {
      success: false,
      commandId,
      code: 'command-registry-unavailable',
      error: 'Command registry is not available.',
    };
  }

  if (!state.commands.getCommand(commandId)) {
    return {
      success: false,
      commandId,
      code: 'command-not-found',
      error: `Unknown command "${commandId}".`,
    };
  }

  const descriptor = state.commands
    .listCommands({
      ...invocation,
      includeInvisible: true,
      includeDisabled: true,
      includeInputSchema: false,
    })
    .find((command) => command.id === commandId);

  if (!descriptor?.enabled) {
    return {
      success: false,
      commandId,
      code: 'command-disabled',
      error: `Command "${commandId}" is currently disabled.`,
    };
  }

  if (
    !policy?.confirmed &&
    (descriptor.riskLevel === 'high' || descriptor.requiresConfirmation)
  ) {
    return {
      success: false,
      commandId,
      code: 'command-confirmation-required',
      error: `Command "${commandId}" requires explicit user confirmation before execution.`,
      data: {
        riskLevel: descriptor.riskLevel,
        requiresConfirmation: descriptor.requiresConfirmation,
      },
    };
  }

  if (invocation.signal?.aborted) {
    return {
      success: false,
      commandId,
      code: 'command-cancelled',
      error: 'Command execution was cancelled.',
    };
  }

  return await state.commands.invokeCommand(commandId, input, invocation);
}

function sanitizeToolName(commandId: string): string {
  return commandId.replace(/[^a-zA-Z0-9._-]/g, '_');
}
