import {createDefaultAiTools, streamSubAgent} from '@sqlrooms/ai';
import {createDashboardAgentToolWithDeckMaps} from '@sqlrooms/deck/mosaic';
import {
  createDashboardAgentTool,
  type CreateDashboardAgentToolOptions,
} from '@sqlrooms/mosaic/ai';
import type {StoreApi} from 'zustand';
import {CLI_WORKSPACE_CATALOG} from './cliWorkspaceCatalog';
import type {RoomState} from './store-types';
import {createDatabaseAiAdapter} from './createDatabaseAiAdapter';
import {createSessionChatModel} from './createSessionChatModel';

export function dashboardAgentTool(
  store: StoreApi<RoomState>,
  {
    deckMapsEnabled = false,
  }: {
    deckMapsEnabled?: boolean;
  } = {},
) {
  const options: CreateDashboardAgentToolOptions<RoomState> = {
    store,
    databaseAdapter: createDatabaseAiAdapter(store),
    getModel: ({state}) => createSessionChatModel(state),
    createDataTools: () =>
      createDefaultAiTools(store, {query: {}, tables: true, commands: false}),
    runSubAgent: ({agent, prompt, parentToolCallId, abortSignal}) =>
      streamSubAgent(agent, prompt, store, parentToolCallId, abortSignal),
  };

  return deckMapsEnabled
    ? createDashboardAgentToolWithDeckMaps({
        ...options,
        stripCatalogNames: [CLI_WORKSPACE_CATALOG],
      })
    : createDashboardAgentTool(options);
}
