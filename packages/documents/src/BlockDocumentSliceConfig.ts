import {z} from 'zod';
import {DocumentAsset} from './DocumentAsset';

export type BlockDocumentMark = {
  type: string;
  attrs?: Record<string, unknown>;
  [key: string]: unknown;
};

export type BlockDocumentNode = {
  type: string;
  attrs?: Record<string, unknown>;
  content?: BlockDocumentNode[];
  marks?: BlockDocumentMark[];
  text?: string;
  [key: string]: unknown;
};

export const BlockDocumentMark: z.ZodType<BlockDocumentMark> = z.looseObject({
  type: z.string(),
  attrs: z.record(z.string(), z.unknown()).optional(),
});

export const BlockDocumentNode: z.ZodType<BlockDocumentNode> = z.lazy(() =>
  z.looseObject({
    type: z.string(),
    attrs: z.record(z.string(), z.unknown()).optional(),
    content: z.array(BlockDocumentNode).optional(),
    marks: z.array(BlockDocumentMark).optional(),
    text: z.string().optional(),
  }),
);

export const BlockDocumentContent = z.looseObject({
  type: z.literal('doc'),
  content: z.array(BlockDocumentNode).default([]),
});
export type BlockDocumentContent = z.infer<typeof BlockDocumentContent>;

export const BlockDocument = z.object({
  id: z.string(),
  content: BlockDocumentContent.default({type: 'doc', content: []}),
  assets: z.record(z.string(), DocumentAsset).default({}),
  updatedAt: z.number().default(0),
});
export type BlockDocument = z.infer<typeof BlockDocument>;

export const BlockDocumentsSliceConfig = z.object({
  artifacts: z
    .record(z.string(), BlockDocument)
    .default({})
    .superRefine((artifacts, ctx) => {
      for (const [key, artifact] of Object.entries(artifacts)) {
        if (key !== artifact.id) {
          ctx.addIssue({
            code: 'custom',
            path: [key, 'id'],
            message: `Block document key "${key}" does not match document id "${artifact.id}"`,
          });
        }
      }
    }),
});
export type BlockDocumentsSliceConfig = z.infer<
  typeof BlockDocumentsSliceConfig
>;

type TextContent = Array<{
  type: 'text';
  text: string;
}>;

const BlockDocumentTextBlockBase = {
  id: z.string(),
  intent: z.string().optional(),
};

const RichTextContent = z.preprocess((val) => {
  if (typeof val === 'string') {
    return val ? [{type: 'text', text: val}] : [];
  }
  return val;
}, z.array(BlockDocumentNode).describe('Array of text nodes with optional formatting marks. Plain strings are auto-converted. Example: [{type: "text", text: "Bold text", marks: [{type: "bold"}]}, {type: "text", text: " and regular"}]'));

export const BlockDocumentHeadingBlock = z.object({
  ...BlockDocumentTextBlockBase,
  type: z.literal('heading'),
  level: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  text: RichTextContent,
});

/**
 * A heading block in a block document with level 1, 2, or 3.
 * Content is an array of BlockDocumentNodes supporting rich text with marks like bold, italic, etc.
 */
export type BlockDocumentHeadingBlock = z.infer<
  typeof BlockDocumentHeadingBlock
>;

export const BlockDocumentParagraphBlock = z.object({
  ...BlockDocumentTextBlockBase,
  type: z.literal('paragraph'),
  text: RichTextContent,
});

/**
 * A paragraph block in a block document containing rich text.
 * Content is an array of BlockDocumentNodes supporting marks like bold, italic, code, etc.
 */
export type BlockDocumentParagraphBlock = z.infer<
  typeof BlockDocumentParagraphBlock
>;

export const BlockDocumentListBlock = z.object({
  ...BlockDocumentTextBlockBase,
  type: z.literal('list'),
  ordered: z.boolean().optional(),
  items: z.array(RichTextContent),
});

/**
 * A bullet or ordered list block containing an array of rich text items.
 * Each item is an array of BlockDocumentNodes (text nodes with optional marks like bold, italic, etc.).
 */
export type BlockDocumentListBlock = z.infer<typeof BlockDocumentListBlock>;

export const BlockDocumentTodoBlock = z
  .object({
    ...BlockDocumentTextBlockBase,
    type: z.literal('todo'),
    checked: z.boolean().optional(),
    text: RichTextContent.optional(),
    items: z
      .array(z.object({checked: z.boolean(), text: RichTextContent}))
      .min(1)
      .optional()
      .describe(
        'All tasks, for a list of several. Use instead of checked and text.',
      ),
  })
  .superRefine((block, ctx) => {
    const hasSingle = block.checked !== undefined || block.text !== undefined;
    const valid = block.items
      ? !hasSingle
      : block.checked !== undefined && block.text !== undefined;
    if (!valid) {
      ctx.addIssue({
        code: 'custom',
        message: 'A todo block needs either checked and text, or items.',
      });
    }
  });

/**
 * A task list. One task uses `checked` and `text`; several use `items`. Reading
 * a document always returns one form or the other, never both. Text is an array
 * of BlockDocumentNodes supporting marks like bold, italic, etc.
 */
export type BlockDocumentTodoBlock = z.infer<typeof BlockDocumentTodoBlock>;

export const BlockDocumentImageBlock = z.object({
  ...BlockDocumentTextBlockBase,
  type: z.literal('image'),
  assetId: z.string(),
  caption: z.string().optional(),
});

/**
 * An image block referencing a document asset by ID with optional caption.
 */
export type BlockDocumentImageBlock = z.infer<typeof BlockDocumentImageBlock>;

export const BlockDocumentChartImageBlock = z.object({
  ...BlockDocumentTextBlockBase,
  type: z.literal('chartImage'),
  assetId: z.string(),
  caption: z.string().optional(),
});

/**
 * A chart image block referencing a rendered chart asset by ID with optional caption.
 */
export type BlockDocumentChartImageBlock = z.infer<
  typeof BlockDocumentChartImageBlock
>;

export const BlockDocumentChartBlock = z.object({
  ...BlockDocumentTextBlockBase,
  type: z.literal('chart'),
  /**
   * Table the chart renders from. Optional because a chart config can carry
   * its own SQL (e.g. the desktop's `{vegaLiteSpec, sqlQuery}`); omit it rather
   * than storing an empty string that every reader has to interpret.
   */
  tableName: z.string().optional(),
  config: z.unknown(),
  selectionGroupId: z.string().optional(),
  caption: z.string().optional(),
});

/**
 * A live chart block with table binding, chart configuration, and optional selection group for interactivity.
 */
export type BlockDocumentChartBlock = z.infer<typeof BlockDocumentChartBlock>;

export const BlockDocumentStatefulBlockBlock = z.object({
  ...BlockDocumentTextBlockBase,
  type: z.literal('statefulBlock'),
  blockType: z.string(),
  blockInstanceId: z.string(),
  ownership: z.enum(['owned', 'shared', 'external']).optional(),
  /** User-facing label shown for the block in the document flow. */
  caption: z.string().optional(),
  /**
   * Table identity this block reads from, for block types that bind to a single
   * table (currently `data-table`). Resolved via `db.findTable`, same as the
   * `chart` block's `tableName`. Other block types leave this unset and keep
   * their data binding inside their own backing state.
   */
  tableName: z.string().optional(),
  height: z.number().optional(),
});

/**
 * A stateful block embedding another block type (e.g., dashboard, data-table) by instance ID with ownership semantics.
 */
export type BlockDocumentStatefulBlockBlock = z.infer<
  typeof BlockDocumentStatefulBlockBlock
>;

export const BlockDocumentUnsupportedBlock = z.object({
  ...BlockDocumentTextBlockBase,
  type: z.literal('unsupported'),
  nodeType: z.string(),
  node: BlockDocumentNode,
});

/**
 * Text content that no other block type can hold without losing part of it,
 * such as a code block, table, blockquote or nested list. `nodeType` is the
 * Tiptap node type and `node` the complete content. Commands can read, move and
 * remove these blocks, but not create or update them.
 */
export type BlockDocumentUnsupportedBlock = z.infer<
  typeof BlockDocumentUnsupportedBlock
>;

/** Blocks that commands can create and update. */
export const BlockDocumentEditableBlock = z.discriminatedUnion('type', [
  BlockDocumentHeadingBlock,
  BlockDocumentParagraphBlock,
  BlockDocumentListBlock,
  BlockDocumentTodoBlock,
  BlockDocumentImageBlock,
  BlockDocumentChartImageBlock,
  BlockDocumentChartBlock,
  BlockDocumentStatefulBlockBlock,
]);
export type BlockDocumentEditableBlock = z.infer<
  typeof BlockDocumentEditableBlock
>;

export const BlockDocumentBlock = z.discriminatedUnion('type', [
  ...BlockDocumentEditableBlock.options,
  BlockDocumentUnsupportedBlock,
]);

/**
 * Union of all block types that can appear in a block document.
 */
export type BlockDocumentBlock = z.infer<typeof BlockDocumentBlock>;

/** Returns the document-local id attribute for a block document node, if present. */
export function blockDocumentNodeId(node: BlockDocumentNode): string {
  const id = node.attrs?.id;
  return typeof id === 'string' ? id : '';
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function optionalNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : undefined;
}

export function createEmptyBlockDocumentContent(): BlockDocumentContent {
  return {type: 'doc', content: []};
}

export function blockDocumentBlockToNode(
  block: BlockDocumentBlock,
): BlockDocumentNode {
  const baseAttrs = {
    id: block.id,
    ...(block.intent !== undefined ? {intent: block.intent} : {}),
  };

  switch (block.type) {
    case 'heading':
      return {
        type: 'heading',
        attrs: {...baseAttrs, level: block.level},
        content: block.text.length > 0 ? block.text : undefined,
      };
    case 'paragraph':
      return {
        type: 'paragraph',
        attrs: baseAttrs,
        content: block.text.length > 0 ? block.text : undefined,
      };
    case 'list':
      return {
        type: block.ordered ? 'orderedList' : 'bulletList',
        attrs: baseAttrs,
        content: block.items.map((item) => ({
          type: 'listItem',
          content: [
            {
              type: 'paragraph',
              content: item.length > 0 ? item : undefined,
            },
          ],
        })),
      };
    case 'todo':
      return {
        type: 'taskList',
        attrs: baseAttrs,
        content: (
          block.items ?? [
            {checked: block.checked ?? false, text: block.text ?? []},
          ]
        ).map(({checked, text}) => ({
          type: 'taskItem',
          attrs: {checked},
          content: [
            {type: 'paragraph', content: text.length > 0 ? text : undefined},
          ],
        })),
      };
    case 'unsupported':
      return {...block.node, attrs: {...block.node.attrs, ...baseAttrs}};
    case 'image':
      return {
        type: 'blockDocumentImage',
        attrs: {
          ...baseAttrs,
          assetId: block.assetId,
          ...(block.caption !== undefined ? {caption: block.caption} : {}),
        },
      };
    case 'chartImage':
      return {
        type: 'blockDocumentChartImage',
        attrs: {
          ...baseAttrs,
          assetId: block.assetId,
          ...(block.caption !== undefined ? {caption: block.caption} : {}),
        },
      };
    case 'chart':
      return {
        type: 'blockDocumentChart',
        attrs: {
          ...baseAttrs,
          ...(block.tableName !== undefined
            ? {tableName: block.tableName}
            : {}),
          config: block.config,
          ...(block.selectionGroupId !== undefined
            ? {selectionGroupId: block.selectionGroupId}
            : {}),
          ...(block.caption !== undefined ? {caption: block.caption} : {}),
        },
      };
    case 'statefulBlock':
      return {
        type: 'blockDocumentStatefulBlock',
        attrs: {
          ...baseAttrs,
          blockType: block.blockType,
          blockInstanceId: block.blockInstanceId,
          ...(block.ownership !== undefined
            ? {ownership: block.ownership}
            : {}),
          ...(block.caption !== undefined ? {caption: block.caption} : {}),
          ...(block.tableName !== undefined
            ? {tableName: block.tableName}
            : {}),
          ...(block.height !== undefined ? {height: block.height} : {}),
        },
      };
  }
}

/** List DTOs only retain inline content. The editor defaults paragraph IDs to null. */
function hasFlatItems(node: BlockDocumentNode): boolean {
  return (node.content ?? []).every(
    ({content = []}) =>
      content.length === 1 &&
      content[0]?.type === 'paragraph' &&
      Object.values(content[0].attrs ?? {}).every((value) => value == null),
  );
}

/**
 * Reads a top-level node as a block. Converting the result back with
 * `blockDocumentBlockToNode` keeps all of its content: text nodes that no block
 * type can represent are returned as an `unsupported` block. Returns undefined
 * for nodes without an ID and for malformed image, chart and stateful blocks.
 */
export function blockDocumentNodeToBlock(
  node: BlockDocumentNode,
): BlockDocumentBlock | undefined {
  const id = blockDocumentNodeId(node);
  if (!id) return undefined;
  const intent = optionalString(node.attrs?.intent);
  const unsupported: BlockDocumentUnsupportedBlock = {
    id,
    intent,
    type: 'unsupported',
    nodeType: node.type,
    node,
  };

  switch (node.type) {
    case 'heading': {
      const level = node.attrs?.level;
      if (typeof level === 'number' && level > 3) return unsupported;
      return BlockDocumentHeadingBlock.parse({
        id,
        intent,
        type: 'heading',
        level: level === 1 || level === 2 || level === 3 ? level : 1,
        text: node.content ?? [],
      });
    }
    case 'paragraph':
      return {id, intent, type: 'paragraph', text: node.content ?? []};
    case 'bulletList':
    case 'orderedList':
      if (
        !hasFlatItems(node) ||
        (node.attrs?.start ?? 1) !== 1 ||
        node.attrs?.type != null
      ) {
        return unsupported;
      }
      return {
        id,
        intent,
        type: 'list',
        ordered: node.type === 'orderedList' ? true : undefined,
        items:
          node.content?.map((item) => item.content?.[0]?.content ?? []) ?? [],
      };
    case 'taskList': {
      if (!hasFlatItems(node)) return unsupported;
      const items = (node.content ?? []).map((item) => ({
        checked: Boolean(item.attrs?.checked),
        text: item.content?.[0]?.content ?? [],
      }));
      return items.length > 1
        ? {id, intent, type: 'todo', items}
        : {
            id,
            intent,
            type: 'todo',
            ...(items[0] ?? {checked: false, text: []}),
          };
    }
    case 'blockDocumentImage': {
      const result = BlockDocumentImageBlock.safeParse({
        id,
        intent,
        type: 'image',
        assetId: node.attrs?.assetId,
        caption: optionalString(node.attrs?.caption),
      });
      return result.success ? result.data : undefined;
    }
    case 'blockDocumentChartImage': {
      const result = BlockDocumentChartImageBlock.safeParse({
        id,
        intent,
        type: 'chartImage',
        assetId: node.attrs?.assetId,
        caption: optionalString(node.attrs?.caption),
      });
      return result.success ? result.data : undefined;
    }
    case 'blockDocumentChart': {
      const result = BlockDocumentChartBlock.safeParse({
        id,
        intent,
        type: 'chart',
        // The chart node attribute defaults to null; `tableName` is optional,
        // not nullable. Pass through the same normalization as other attrs so a
        // table-less chart block is not dropped as invalid on read-back.
        tableName: optionalString(node.attrs?.tableName),
        config: node.attrs?.config,
        selectionGroupId: optionalString(node.attrs?.selectionGroupId),
        caption: optionalString(node.attrs?.caption),
      });
      return result.success ? result.data : undefined;
    }
    case 'blockDocumentStatefulBlock': {
      const result = BlockDocumentStatefulBlockBlock.safeParse({
        id,
        intent,
        type: 'statefulBlock',
        blockType: node.attrs?.blockType,
        blockInstanceId: node.attrs?.blockInstanceId,
        ownership: node.attrs?.ownership,
        caption: optionalString(node.attrs?.caption),
        tableName: optionalString(node.attrs?.tableName),
        height: optionalNumber(node.attrs?.height),
      });
      return result.success ? result.data : undefined;
    }
    default:
      return unsupported;
  }
}

export function blockDocumentContentToBlocks(
  content: BlockDocumentContent,
): BlockDocumentBlock[] {
  return content.content
    .map((node) => blockDocumentNodeToBlock(node))
    .filter((block): block is BlockDocumentBlock => Boolean(block));
}
