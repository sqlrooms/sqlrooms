/**
 * {@include ../README.md}
 * @packageDocumentation
 */

export {
  DocumentAsset,
  type DocumentAsset as DocumentAssetType,
} from './DocumentAsset';
export {
  MarkdownDocumentsSliceConfig,
  type MarkdownDocumentsSliceConfig as MarkdownDocumentsSliceConfigType,
  MarkdownDocumentState,
  type MarkdownDocumentState as MarkdownDocumentStateType,
} from './MarkdownDocumentsSliceConfig';
export {
  BlockDocumentBlock,
  BlockDocumentChartBlock,
  BlockDocumentChartImageBlock,
  BlockDocument,
  BlockDocumentContent,
  BlockDocumentMark,
  BlockDocumentNode,
  BlockDocumentsSliceConfig,
  BlockDocumentHeadingBlock,
  BlockDocumentImageBlock,
  BlockDocumentListBlock,
  BlockDocumentParagraphBlock,
  BlockDocumentStatefulBlockBlock,
  BlockDocumentTodoBlock,
  BlockDocumentUnsupportedBlock,
  blockDocumentBlockToNode,
  blockDocumentContentToBlocks,
  blockDocumentNodeId,
  blockDocumentNodeToBlock,
  createEmptyBlockDocumentContent,
  type BlockDocumentBlock as BlockDocumentBlockType,
  type BlockDocument as BlockDocumentType,
  type BlockDocumentContent as BlockDocumentContentType,
  type BlockDocumentMark as BlockDocumentMarkType,
  type BlockDocumentNode as BlockDocumentNodeType,
  type BlockDocumentsSliceConfig as BlockDocumentsSliceConfigType,
} from './BlockDocumentSliceConfig';
export {
  createBlockDocumentsSlice,
  createDefaultBlockDocumentsConfig,
  type BlockDocumentOwnedStatefulBlockCreateContext,
  type BlockDocumentOwnedStatefulBlockDeleteContext,
  type BlockDocumentOwnedStatefulBlockReference,
  type BlockDocumentMutationMetadata,
  type BlockDocumentMutationOrigin,
  type BlockDocumentStatefulBlockReference,
  type BlockDocumentSyncMetadata,
  type BlockDocumentsSliceState,
  type CreateBlockDocumentsSliceProps,
} from './BlockDocumentsSlice';
export {
  createBlockDocumentFeatureSlices,
  type BlockDocumentFeatureSlicesState,
} from './BlockDocumentFeatureSlices';
export {
  BlockDocumentChartRendererProvider,
  useBlockDocumentChartRenderBlockHeaderActions,
  useBlockDocumentChartGetBlockFrameClassName,
  useBlockDocumentChartSettings,
  useBlockDocumentChartRenderer,
  type BlockDocumentChartRenderer,
  type BlockDocumentChartRendererProps,
  type BlockDocumentChartRendererProviderProps,
  type BlockDocumentBlockFrameContext,
  type BlockDocumentBlockFrameClassNameGetter,
} from './BlockDocumentChartRendererContext';
export {
  type BlockDocumentBlockHeaderActionsRenderContext,
  type BlockDocumentBlockHeaderActionsRenderer,
  type BlockDocumentBlockHeaderActionsRenderer as BlockDocumentChartHeaderActionsRenderer,
  type BlockDocumentBlockHeaderActionsRenderer as BlockDocumentStatefulBlockHeaderActionsRenderer,
} from './BlockDocumentBlockHeaderActions';
export {
  BlockDocumentStatefulBlockRendererProvider,
  useBlockDocumentRenderBlockHeaderActions,
  useBlockDocumentStatefulBlockRenderer,
  useBlockDocumentStatefulBlockSettings,
  useBlockDocumentStatefulBlockTypes,
  type BlockDocumentStatefulBlockCreateNodeOptions,
  type BlockDocumentStatefulBlockRenderer,
  type BlockDocumentStatefulBlockRendererProps,
  type BlockDocumentStatefulBlockRendererProviderProps,
  type BlockDocumentStatefulBlockRenderers,
  type BlockDocumentStatefulBlockType,
} from './BlockDocumentStatefulBlockRendererContext';
export {
  blockContextItemId,
  defaultBlockTitle,
  parseBlockContextItemId,
  type BlockAiTarget,
} from './BlockAiTarget';
export {
  startBlockScopedChat,
  type StartBlockScopedChatActions,
  type StartBlockScopedChatArtifact,
  type StartBlockScopedChatOptions,
} from './startBlockScopedChat';
export {
  createDefaultMarkdownDocumentsConfig,
  createMarkdownDocumentsSlice,
  type CreateMarkdownDocumentsSliceProps,
  type DocumentAssetInput,
  type MarkdownDocumentsSliceState,
} from './MarkdownDocumentsSlice';
export {createMarkdownDocumentCommands} from './MarkdownDocumentCommands';
export {
  blockDocumentToMarkdown,
  type BlockDocumentDataUrlResolver,
} from './blockDocumentToMarkdown';
export {documentAssetToDataUrl} from './BlockDocumentEditor/node-views/nodeViewUtils';
export {blockDocumentNodeVersion} from './blockDocumentNodeVersion';
export {
  BLOCK_DOCUMENT_COMMAND_SUFFIXES,
  BLOCK_DOCUMENT_VERSION_CONFLICT_CODE,
  createBlockDocumentCommandIds,
  createBlockDocumentCommands,
  type BlockDocumentChartCommandOptions,
  type BlockDocumentStatefulBlockCommandContext,
  type BlockDocumentStatefulBlockCommandType,
  type BlockDocumentCommandSuffix,
  type BlockDocumentVersionConflict,
  type CreateBlockDocumentCommandsOptions,
} from './BlockDocumentCommands';
export {
  BLOCK_DOCUMENT_APPEND_BLOCKS_COMMAND_ID,
  BLOCK_DOCUMENT_AGENT_ACTOR,
  BLOCK_DOCUMENT_MOVE_BLOCK_COMMAND_ID,
  createBlockDocumentCommandAiAdapter,
  type CreateBlockDocumentCommandAiAdapterOptions,
} from './createBlockDocumentCommandAiAdapter';
export {
  BLOCK_DOCUMENT_AGENT_TOOL_NAME,
  KnownDocumentBlockTools,
  type BlockDocumentAiAdapter,
  type BlockDocumentAgentPlanStep,
  type BlockDocumentAgentResult,
  type BlockDocumentBlockSummary,
  type BlockDocumentMoveBlockAiAdapter,
  type ExtraBlockDocumentAiToolsFactory,
  type ExtraBlockDocumentAiToolsParams,
} from './BlockDocumentAi';
export {
  createAddBlockDocumentTextBlockTool,
  createBlockDocumentTextBlock,
  type CreateAddBlockDocumentTextBlockToolOptions,
} from './createAddBlockDocumentTextBlockTool';
export {
  createListBlockDocumentBlocksTool,
  type BlockDocumentBlockSummaryAugmenter,
  type CreateListBlockDocumentBlocksToolOptions,
} from './createListBlockDocumentBlocksTool';
export {
  createMoveBlockDocumentBlockTool,
  type CreateMoveBlockDocumentBlockToolOptions,
} from './createMoveBlockDocumentBlockTool';
export {BlockDocumentEditor} from './BlockDocumentEditor';
export {
  BlockDocumentEditorRoot,
  type BlockDocumentEditorRootProps,
} from './BlockDocumentEditor/BlockDocumentEditorRoot';
export {
  BlockDocumentEditorContent,
  type BlockDocumentEditorContentProps,
} from './BlockDocumentEditor/BlockDocumentEditorContent';
export {
  BlockDocumentToolbar,
  BlockDocumentToolbarFormatting,
  BlockDocumentToolbarInsertButton,
  BlockDocumentToolbarSeparator,
  type BlockDocumentToolbarInsertButtonProps,
  type BlockDocumentToolbarProps,
} from './BlockDocumentEditor/BlockDocumentToolbar';
export {
  createDefaultBlockDocumentInsertItems,
  type BlockDocumentInsertItem,
} from './BlockDocumentEditor/BlockDocumentInsertItems';
export {
  createDefaultBlockDocumentBlockId,
  normalizeBlockDocumentContent,
  useBlockDocumentEditorContext,
  type BlockDocumentEditorContextValue,
} from './BlockDocumentEditor/BlockDocumentEditorContext';
export {
  BlockDocumentArtifact,
  type BlockDocumentArtifactProps,
} from './BlockDocumentArtifact';
export {MarkdownDocumentEditor} from './MarkdownDocumentEditor';
export {
  MarkdownDocumentEditorRoot,
  type MarkdownDocumentEditorRootProps,
  type MarkdownDocumentEditorMode,
} from './MarkdownDocumentEditor/MarkdownDocumentEditorRoot';
export {
  MarkdownDocumentEditorToolbar,
  type MarkdownDocumentEditorToolbarProps,
} from './MarkdownDocumentEditor/MarkdownDocumentEditorToolbar';
export {
  MarkdownDocumentEditorContent,
  type MarkdownDocumentEditorContentProps,
} from './MarkdownDocumentEditor/MarkdownDocumentEditorContent';
export {MarkdownDocument} from './MarkdownDocument';
export {
  createMarkdownDocumentBlockDefinition,
  type CreateMarkdownDocumentBlockDefinitionOptions,
  type MarkdownDocumentBlockRenderProps,
} from './MarkdownDocumentBlock';
export {useStoreWithBlockDocuments} from './useStoreWithBlockDocuments';
export {useStoreWithMarkdownDocuments} from './useStoreWithMarkdownDocuments';
export {
  buildKnowledgeIndex,
  type BuildKnowledgeIndexProps,
  type DocumentLink,
  type DocumentTag,
  type KnowledgeIndex,
  type UnresolvedDocumentLink,
} from './knowledgeIndex';
export * from './block-settings';
export type {Editor} from '@tiptap/react';

export {
  formatBlockDocumentContext,
  type FormatBlockDocumentContextOptions,
} from './formatBlockDocumentContext';
export {
  BlockCaptionEditor,
  type BlockCaptionEditorProps,
} from './components/BlockCaptionEditor';
export {BlockHeader, type BlockHeaderProps} from './components/BlockHeader';
export {
  DataTableSelector,
  DataTableSelectorEmptyState,
  type DataTableSelectorProps,
} from './components/DataTableSelector';
