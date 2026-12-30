/**
 * @jest-environment jsdom
 */
import {
  createArtifactsSlice,
  defineArtifactTypes,
  type ArtifactsSliceState,
} from '@sqlrooms/artifacts';
import {
  createBaseRoomSlice,
  createCommandSlice,
  type BaseRoomStoreState,
  type CommandSliceState,
} from '@sqlrooms/room-store';
import {Editor} from '@tiptap/core';
import {createStore} from 'zustand';
import {
  BLOCK_DOCUMENT_VERSION_CONFLICT_CODE,
  createBlockDocumentCommands,
} from '../src/BlockDocumentCommands';
import {normalizeBlockDocumentContent} from '../src/BlockDocumentEditor/BlockDocumentEditorContext';
import {createBlockDocumentExtensions} from '../src/BlockDocumentEditor/extensions/createBlockDocumentExtensions';
import {blockDocumentNodeVersion} from '../src/blockDocumentNodeVersion';
import {
  BlockDocumentsSliceConfig,
  type BlockDocumentContent,
  type BlockDocumentNode,
} from '../src/BlockDocumentSliceConfig';
import {
  createBlockDocumentsSlice,
  type BlockDocumentsSliceState,
} from '../src/BlockDocumentsSlice';

type TestRoomState = BaseRoomStoreState &
  ArtifactsSliceState &
  BlockDocumentsSliceState &
  CommandSliceState<any>;

const histogram = {chartType: 'histogram', settings: {field: 'revenue'}};
const chart = (id: string, caption: string, config: unknown = histogram) => ({
  id,
  type: 'chart' as const,
  tableName: 'sales',
  config,
  caption,
});
const paragraph = (id: string, text: string) => ({
  id,
  type: 'paragraph' as const,
  text: [{type: 'text', text}],
});

/** A document with a note and two charts, changed by an agent and a person. */
async function setup({
  requireBlockVersions,
  beforeExecute,
}: {
  requireBlockVersions?: boolean;
  /** Runs between the asynchronous input validation and the command. */
  beforeExecute?: () => void;
} = {}) {
  const store = createStore<TestRoomState>()((...args) => ({
    ...createBaseRoomSlice({captureException: () => {}})(...args),
    ...createCommandSlice<TestRoomState>()(...args),
    ...createArtifactsSlice({
      artifactTypes: defineArtifactTypes({
        'block-document': {label: 'Document', defaultTitle: 'Document'},
      }),
    })(...args),
    ...createBlockDocumentsSlice<TestRoomState>()(...args),
  }));
  const {artifacts, blockDocuments, commands} = store.getState();
  commands.registerCommands(
    'test',
    createBlockDocumentCommands<TestRoomState>({requireBlockVersions}).map(
      (command) => ({
        ...command,
        validateInput: async () => {
          await Promise.resolve();
          if (!command.metadata?.readOnly) beforeExecute?.();
        },
      }),
    ),
  );
  const artifactId = artifacts.createArtifact({
    id: 'document',
    type: 'block-document',
  });
  blockDocuments.ensureBlockDocument(artifactId);
  blockDocuments.appendBlocks(artifactId, [
    paragraph('note', 'Note'),
    chart('a', 'A'),
    chart('b', 'B'),
  ]);

  const content = () => blockDocuments.getBlockDocument(artifactId)!.content;
  const invoke = (suffix: string, input: object = {}) =>
    commands.invokeCommand(`block-document.${suffix}`, {artifactId, ...input});
  return {
    artifactId,
    content,
    invoke,
    /** Reads a block's version the way an agent does. */
    async read(blockId: string): Promise<string> {
      const {data} = await invoke('inspect-block', {blockId});
      return (data as any).block.version;
    },
    ids: () => content().content.map((node) => node.attrs?.id),
    caption: (blockId: string) =>
      content().content.find((node) => node.attrs?.id === blockId)?.attrs
        ?.caption,
    /** Changes a stored block's caption, as the chart settings do. */
    setCaption(blockId: string, caption: string) {
      blockDocuments.setContent(artifactId, {
        type: 'doc',
        content: content().content.map((node) =>
          node.attrs?.id === blockId
            ? {...node, attrs: {...node.attrs, caption}}
            : node,
        ),
      });
    },
    setContent: (nodes: BlockDocumentNode[]) =>
      blockDocuments.setContent(artifactId, {type: 'doc', content: nodes}),
    /** Makes a change in the real editor, which saves the whole document. */
    editAsPerson(change: (editor: Editor) => void) {
      const editor = new Editor({
        extensions: createBlockDocumentExtensions(),
        content: content(),
        onUpdate: ({editor}) =>
          blockDocuments.setContent(
            artifactId,
            normalizeBlockDocumentContent(
              editor.getJSON() as BlockDocumentContent,
            ),
            {origin: 'editor'},
          ),
      });
      change(editor);
      editor.destroy();
    },
  };
}

const changes = (expectedVersion: string | undefined) =>
  [
    [
      'update-block',
      {blockId: 'a', expectedVersion, block: chart('a', 'Agent')},
    ],
    ['move-block', {blockId: 'a', expectedVersion, toIndex: 0}],
    ['remove-block', {blockId: 'a', expectedVersion}],
  ] as const;

describe('block versions in commands', () => {
  it.each([
    ['create', {blocks: [paragraph('', 'New')]}],
    ['append-blocks', {blocks: [paragraph('', 'New')]}],
    ['insert-blocks', {index: 0, blocks: [paragraph('', 'New')]}],
    ['create-chart-block', {blockId: '', config: histogram}],
    ['create-stateful-block', {blockId: '', blockType: 'dashboard'}],
  ] as const)('rejects empty IDs before %s writes', async (suffix, input) => {
    const {invoke, content} = await setup();
    const before = content();
    expect(await invoke(suffix, input)).toMatchObject({
      success: false,
      error: expect.stringMatching(/Block ID cannot be empty|blockId/),
    });
    expect(content()).toBe(before);
  });

  it('preserves the input shape of unversioned callers in mutation results', async () => {
    const {invoke, read} = await setup();
    const list = {
      id: 'list',
      type: 'list',
      ordered: false,
      items: [paragraph('item', 'One').text],
    };
    const result = await invoke('append-blocks', {blocks: [list]});
    expect(result.data).toMatchObject({
      block: {...list, version: await read('list')},
    });
  });

  it('rejects removal when another stored block has the same ID', async () => {
    const {invoke, read, setContent, content} = await setup();
    const expectedVersion = await read('a');
    const a = content().content[1]!;
    setContent([
      ...content().content,
      {...a, attrs: {...a.attrs, caption: 'Other'}},
    ]);
    const before = content();
    expect(
      await invoke('remove-block', {blockId: 'a', expectedVersion}),
    ).toMatchObject({
      code: BLOCK_DOCUMENT_VERSION_CONFLICT_CODE,
    });
    expect(content()).toBe(before);
  });

  it.each(['node', 'nested', 'mark'])(
    'protects unknown %s attributes on stored content',
    async (where) => {
      const {invoke, read, setContent, content} = await setup();
      const attrs = (place: string, value: string) =>
        where === place ? {custom: value} : {};
      const quote = (value: string) => ({
        type: 'blockquote',
        attrs: {id: 'quote', ...attrs('node', value)},
        content: [
          {
            type: 'paragraph',
            attrs: attrs('nested', value),
            content: [
              {
                type: 'text',
                text: 'Link',
                marks: [
                  {
                    type: 'link',
                    attrs: {
                      href: 'https://example.org',
                      ...attrs('mark', value),
                    },
                  },
                ],
              },
            ],
          },
        ],
      });
      setContent([quote('before')]);
      const expectedVersion = await read('quote');
      setContent([quote('after')]);
      const before = content();
      expect(
        await invoke('remove-block', {blockId: 'quote', expectedVersion}),
      ).toMatchObject({
        code: BLOCK_DOCUMENT_VERSION_CONFLICT_CODE,
      });
      expect(content()).toBe(before);
    },
  );

  it('protects stored content that the editor ignores on text nodes', async () => {
    const {invoke, read, content, editAsPerson} = await setup();
    const blockId = 'nested';
    const block = (text: string) => ({
      id: blockId,
      type: 'paragraph',
      text: [{type: 'text', text: 'Visible', content: [{type: 'text', text}]}],
    });
    await invoke('append-blocks', {blocks: [block('before')]});
    const expectedVersion = await read(blockId);
    expect(
      await invoke('update-block', {
        blockId,
        expectedVersion,
        block: block('after'),
      }),
    ).toMatchObject({success: true});

    const before = content();
    expect(
      await invoke('remove-block', {blockId, expectedVersion}),
    ).toMatchObject({
      code: BLOCK_DOCUMENT_VERSION_CONFLICT_CODE,
      data: {reason: 'changed'},
    });
    expect(content()).toBe(before);

    const updated = await read(blockId);
    editAsPerson((editor) => editor.commands.insertContentAt(1, 'My '));
    expect(await read(blockId)).not.toBe(updated);
  });

  it('returns a version with each block that is read', async () => {
    const {invoke, read} = await setup();
    const {data} = await invoke('get');
    const versions = (data as any).blocks.map((block: any) => block.version);
    expect(versions).toEqual([
      expect.any(String),
      expect.any(String),
      expect.any(String),
    ]);
    expect(new Set(versions).size).toBe(3);
    expect(await read('a')).toBe(versions[1]);
  });

  it('rejects changes to a block that changed since it was read', async () => {
    const {artifactId, content, invoke, read, setCaption} = await setup();
    const version = await read('a');
    setCaption('a', 'Person');
    const before = content();

    for (const [suffix, input] of changes(version)) {
      expect(await invoke(suffix, input)).toMatchObject({
        success: false,
        code: BLOCK_DOCUMENT_VERSION_CONFLICT_CODE,
        data: {artifactId, blockId: 'a', reason: 'changed'},
      });
      expect(content()).toBe(before);
    }
  });

  it('rejects changes to a block that was deleted since it was read', async () => {
    const {content, invoke, read, setContent} = await setup();
    const version = await read('a');
    setContent(content().content.filter((node) => node.attrs?.id !== 'a'));
    const before = content();

    for (const [suffix, input] of changes(version)) {
      expect(await invoke(suffix, input)).toMatchObject({
        success: false,
        code: BLOCK_DOCUMENT_VERSION_CONFLICT_CODE,
        data: {blockId: 'a', reason: 'deleted'},
      });
      expect(content()).toBe(before);
    }
  });

  it('catches an edit that lands while the input is being validated', async () => {
    const {caption, invoke, read, setCaption} = await setup({
      beforeExecute: () => setCaption('a', 'Person'),
    });
    const expectedVersion = await read('a');
    expect(
      await invoke('update-block', {
        blockId: 'a',
        expectedVersion,
        block: chart('a', 'Agent'),
      }),
    ).toMatchObject({code: BLOCK_DOCUMENT_VERSION_CONFLICT_CODE});
    expect(caption('a')).toBe('Person');
  });

  it('ignores edits to other blocks, including how the editor rewrites this one', async () => {
    const {caption, content, editAsPerson, invoke, read} = await setup();
    await invoke('update-block', {
      blockId: 'a',
      block: {...chart('a', 'A'), intent: 'Show the distribution.'},
    });
    const expectedVersion = await read('a');
    const stored = content().content[1];

    editAsPerson((editor) => editor.commands.insertContentAt(1, 'My '));
    // The editor saved chart A in a different form, but did not change it.
    expect(content().content[1]).not.toEqual(stored);

    expect(
      await invoke('update-block', {
        blockId: 'a',
        expectedVersion,
        block: chart('a', 'Agent'),
      }),
    ).toMatchObject({success: true});
    expect(caption('a')).toBe('Agent');
    expect(content().content[0]?.content?.[0]?.text).toBe('My Note');
  });

  it('keeps versions across editor defaults, mark ordering and joined text', async () => {
    const {invoke, read, editAsPerson} = await setup();
    const marks = [
      {type: 'italic'},
      {type: 'bold'},
      {type: 'link', attrs: {href: 'https://example.org'}},
    ];
    const part = {type: 'text', text: 'word', marks};
    const result = await invoke('append-blocks', {
      blocks: [
        {id: 'marked', type: 'paragraph', text: [part, part]},
        {id: 'tasks', type: 'todo', checked: true, text: [part]},
      ],
    });
    const versions = (result.data as any).affectedBlocks.map(
      (block: any) => block.version,
    );
    editAsPerson((editor) => editor.commands.insertContentAt(1, 'My '));
    expect([await read('marked'), await read('tasks')]).toEqual(versions);
  });

  it('does not count a move as a change', async () => {
    const {ids, invoke, read} = await setup();
    const expectedVersion = await read('a');
    await invoke('move-block', {blockId: 'a', expectedVersion, toIndex: 0});
    expect(ids()).toEqual(['a', 'note', 'b']);
    expect(await read('a')).toBe(expectedVersion);
  });

  it('returns the new version, so that a second change needs no read', async () => {
    const {invoke, read} = await setup();
    const first = await invoke('update-block', {
      blockId: 'a',
      expectedVersion: await read('a'),
      block: chart('a', 'First'),
    });
    const expectedVersion = (first.data as any).block.version;
    expect(expectedVersion).toBe(await read('a'));
    expect(
      await invoke('remove-block', {blockId: 'a', expectedVersion}),
    ).toMatchObject({success: true});
  });

  it('does not apply a retried update twice, unless it changed nothing', async () => {
    const {caption, invoke, read} = await setup();
    const expectedVersion = await read('a');
    const same = {blockId: 'a', expectedVersion, block: chart('a', 'A')};
    expect(await invoke('update-block', same)).toMatchObject({success: true});
    expect(await invoke('update-block', same)).toMatchObject({success: true});

    const update = {blockId: 'a', expectedVersion, block: chart('a', 'Agent')};
    expect(await invoke('update-block', update)).toMatchObject({success: true});
    expect(await invoke('update-block', update)).toMatchObject({
      code: BLOCK_DOCUMENT_VERSION_CONFLICT_CODE,
    });
    expect(caption('a')).toBe('Agent');
  });

  it('needs a version only when the host requires it', async () => {
    const optional = await setup();
    for (const [suffix, input] of changes(undefined)) {
      expect(await optional.invoke(suffix, input)).toMatchObject({
        success: true,
      });
    }

    const required = await setup({requireBlockVersions: true});
    const before = required.content();
    for (const [suffix, input] of changes(undefined)) {
      expect(await required.invoke(suffix, input)).toMatchObject({
        success: false,
        error: expect.stringContaining('expectedVersion'),
      });
    }
    expect(required.content()).toBe(before);
  });

  // Pasting a copy above its original gives the copy the original's ID.
  it('protects a pasted copy with the original ID only once their content differs', async () => {
    const {caption, content, ids, invoke, read, setCaption, setContent} =
      await setup();
    const expectedVersion = await read('a');
    const [note, a, b] = content().content;
    setContent(
      normalizeBlockDocumentContent({type: 'doc', content: [a!, note!, a!, b!]})
        .content,
    );
    expect(ids()[0]).toBe('a');
    expect(ids()[2]).not.toBe('a');

    setCaption('a', 'Edited copy');
    const update = {blockId: 'a', expectedVersion, block: chart('a', 'Agent')};
    expect(await invoke('update-block', update)).toMatchObject({
      code: BLOCK_DOCUMENT_VERSION_CONFLICT_CODE,
    });

    // Known limit: the two are indistinguishable while they are identical, so
    // the update reaches the copy instead of the original.
    setCaption('a', 'A');
    expect(await invoke('update-block', update)).toMatchObject({success: true});
    expect(caption('a')).toBe('Agent');
    expect(content().content[2]?.attrs?.caption).toBe('A');
  });
});

describe('blockDocumentNodeVersion', () => {
  const node = (attrs: Record<string, unknown>): BlockDocumentNode => ({
    type: 'blockDocumentChart',
    attrs: {id: 'a', ...attrs},
  });

  it('survives a save and reload', async () => {
    const {artifactId, content} = await setup();
    const reloaded = BlockDocumentsSliceConfig.parse(
      JSON.parse(
        JSON.stringify({
          artifacts: {
            [artifactId]: {id: artifactId, content: content(), updatedAt: 1},
          },
        }),
      ),
    ).artifacts[artifactId]!.content;
    expect(reloaded.content.map(blockDocumentNodeVersion)).toEqual(
      content().content.map(blockDocumentNodeVersion),
    );
  });

  it('does not depend on the order of object keys', () => {
    expect(
      blockDocumentNodeVersion(
        node({config: {x: 1, y: {z: [1, 2], w: null}}, caption: 'A'}),
      ),
    ).toBe(
      blockDocumentNodeVersion(
        node({caption: 'A', config: {y: {w: null, z: [1, 2]}, x: 1}}),
      ),
    );
  });

  it('changes with nested settings, array order, text and formatting', () => {
    const text = (value: string, marks?: {type: string}[]) => ({
      type: 'paragraph',
      attrs: {id: 'a'},
      content: [{type: 'text', text: value, ...(marks ? {marks} : {})}],
    });
    const versions = [
      node({config: {y: [1, 2]}}),
      node({config: {y: [2, 1]}}),
      node({config: {y: [1, 2]}, caption: 'A'}),
      text('A'),
      text('B'),
      text('A', [{type: 'bold'}]),
    ].map(blockDocumentNodeVersion);
    expect(new Set(versions).size).toBe(versions.length);
  });

  it('covers content that commands or the editor cannot model', () => {
    const table = (text: string, type = 'table') => ({
      type,
      attrs: {id: 'a'},
      content: [
        {
          type: 'tableRow',
          content: [
            {
              type: 'tableCell',
              content: [{type: 'paragraph', content: [{type: 'text', text}]}],
            },
          ],
        },
      ],
    });
    for (const type of ['table', 'unknownNode']) {
      expect(blockDocumentNodeVersion(table('A', type))).not.toBe(
        blockDocumentNodeVersion(table('B', type)),
      );
    }
  });
});
