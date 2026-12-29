import {getSchema} from '@tiptap/core';
import {Table} from '@tiptap/extension-table';
import TableCell from '@tiptap/extension-table-cell';
import TableHeader from '@tiptap/extension-table-header';
import TableRow from '@tiptap/extension-table-row';
import TaskItem from '@tiptap/extension-task-item';
import TaskList from '@tiptap/extension-task-list';
import StarterKit from '@tiptap/starter-kit';
import {
  BlockDocumentBlock,
  blockDocumentBlockToNode,
  blockDocumentNodeToBlock,
  type BlockDocumentNode,
} from '../src/BlockDocumentSliceConfig';
import {
  BlockDocumentBlockIdExtension,
  getBlockNodeExtensionNames,
} from '../src/BlockDocumentEditor/extensions/BlockDocumentBlockIdExtension';
import {summarizeBlockDocumentBlock} from '../src/summarizeBlockDocumentBlock';

const text = (value: string): BlockDocumentNode => ({
  type: 'text',
  text: value,
});
const node = (
  type: string,
  content: BlockDocumentNode[] = [],
  attrs?: Record<string, unknown>,
): BlockDocumentNode => ({type, content, ...(attrs ? {attrs} : {})});
const p = (value: string) => node('paragraph', [text(value)]);
const item = (...content: BlockDocumentNode[]) => node('listItem', content);
const task = (
  value: string,
  checked: boolean,
  ...nested: BlockDocumentNode[]
) => node('taskItem', [p(value), ...nested], {checked});
const id = {id: 'block'};

const identified = node('paragraph', [text('B')], {id: 'child'});
const CASES: [string, BlockDocumentNode, string][] = [
  ['paragraph', node('paragraph', [text('A')], id), 'paragraph'],
  ['heading', node('heading', [text('A')], {...id, level: 2}), 'heading'],
  [
    'small heading',
    node('heading', [text('A')], {...id, level: 5}),
    'unsupported',
  ],
  ['bullet list', node('bulletList', [item(p('A')), item(p('B'))], id), 'list'],
  [
    'nested list',
    node('bulletList', [item(p('A'), node('bulletList', [item(p('B'))]))], id),
    'unsupported',
  ],
  [
    'list item with two paragraphs',
    node('bulletList', [item(p('A'), p('B'))], id),
    'unsupported',
  ],
  [
    'ordered list',
    node('orderedList', [item(p('A'))], {...id, start: 1}),
    'list',
  ],
  [
    'ordered list starting at 3',
    node('orderedList', [item(p('A'))], {...id, start: 3}),
    'unsupported',
  ],
  [
    'Roman numeral list',
    node('orderedList', [item(p('A'))], {...id, type: 'I'}),
    'unsupported',
  ],
  [
    'bullet list with a paragraph ID',
    node('bulletList', [item(p('A')), item(identified)], id),
    'unsupported',
  ],
  [
    'ordered list with a paragraph ID',
    node('orderedList', [item(identified)], id),
    'unsupported',
  ],
  [
    'task list with a paragraph ID',
    node('taskList', [node('taskItem', [identified], {checked: true})], id),
    'unsupported',
  ],
  ['one task', node('taskList', [task('A', true)], id), 'todo'],
  [
    'several tasks',
    node('taskList', [task('A', true), task('B', false)], id),
    'todo',
  ],
  [
    'nested tasks',
    node(
      'taskList',
      [task('A', true, node('taskList', [task('B', false)]))],
      id,
    ),
    'unsupported',
  ],
  [
    'code block',
    node('codeBlock', [text('SELECT 1')], {...id, language: 'sql'}),
    'unsupported',
  ],
  ['blockquote', node('blockquote', [p('A')], id), 'unsupported'],
  [
    'table',
    node(
      'table',
      [
        node('tableRow', [node('tableHeader', [p('A')])]),
        node('tableRow', [node('tableCell', [p('1')])]),
      ],
      id,
    ),
    'unsupported',
  ],
  ['horizontal rule', {type: 'horizontalRule', attrs: id}, 'unsupported'],
];

describe('block document round trip', () => {
  const extensions = [
    StarterKit.configure({link: false}),
    TaskList,
    TaskItem.configure({nested: true}),
    Table,
    TableRow,
    TableHeader,
    TableCell,
  ];
  const schema = getSchema([
    BlockDocumentBlockIdExtension.configure({
      types: getBlockNodeExtensionNames(extensions),
    }),
    ...extensions,
  ]);

  it.each(CASES)('keeps all content of a %s', (_name, source, type) => {
    // Editor JSON carries every attribute the schema defines, not just ours.
    const saved: BlockDocumentNode = schema.nodeFromJSON(source).toJSON();
    expect(saved.attrs?.id).toBe(id.id);

    const block = blockDocumentNodeToBlock(saved)!;
    expect(block.type).toBe(type);
    const written = blockDocumentBlockToNode(BlockDocumentBlock.parse(block));
    expect(written.attrs?.id).toBe('block');
    expect(schema.nodeFromJSON(written).eq(schema.nodeFromJSON(saved))).toBe(
      true,
    );
  });

  it('reads one task as checked and text, and several as items', () => {
    expect(
      blockDocumentNodeToBlock(node('taskList', [task('A', true)], id)),
    ).toEqual({id: 'block', type: 'todo', checked: true, text: [text('A')]});
    expect(
      blockDocumentNodeToBlock(
        node('taskList', [task('A', true), task('B', false)], id),
      ),
    ).toEqual({
      id: 'block',
      type: 'todo',
      items: [
        {checked: true, text: [text('A')]},
        {checked: false, text: [text('B')]},
      ],
    });
  });

  it('accepts exactly one todo form', () => {
    const items = [{checked: true, text: 'A'}];
    const parses = (fields: object) =>
      BlockDocumentBlock.safeParse({id: 'block', type: 'todo', ...fields})
        .success;
    expect(parses({checked: true, text: 'A'})).toBe(true);
    expect(parses({items})).toBe(true);
    expect(parses({checked: false, items})).toBe(false);
    expect(parses({text: 'A'})).toBe(false);
    expect(parses({items: []})).toBe(false);
    expect(parses({})).toBe(false);
  });

  it('still rejects malformed custom blocks and nodes without an ID', () => {
    expect(
      blockDocumentNodeToBlock(node('blockDocumentImage', [], id)),
    ).toBeUndefined();
    expect(blockDocumentNodeToBlock(node('codeBlock'))).toBeUndefined();
  });

  it('summarizes task lists and unsupported blocks', () => {
    const summarize = (source: BlockDocumentNode) =>
      summarizeBlockDocumentBlock(blockDocumentNodeToBlock(source), 0);
    expect(
      summarize(node('taskList', [task('A', true), task('B', false)], id)),
    ).toEqual({blockId: 'block', index: 0, type: 'todo', title: 'A; B'});
    expect(summarize(node('codeBlock', [text('SELECT 1')], id))).toEqual({
      blockId: 'block',
      index: 0,
      type: 'unsupported',
      nodeType: 'codeBlock',
    });
  });
});
