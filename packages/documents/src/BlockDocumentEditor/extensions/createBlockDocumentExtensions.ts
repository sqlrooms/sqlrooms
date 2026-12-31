import Link from '@tiptap/extension-link';
import {Table} from '@tiptap/extension-table';
import TableCell from '@tiptap/extension-table-cell';
import TableHeader from '@tiptap/extension-table-header';
import TableRow from '@tiptap/extension-table-row';
import TaskItem from '@tiptap/extension-task-item';
import TaskList from '@tiptap/extension-task-list';
import StarterKit from '@tiptap/starter-kit';
import {BlockDocumentUndoRedo} from '../blockDocumentHistory';
import {
  BlockDocumentBlockIdExtension,
  getBlockNodeExtensionNames,
} from './BlockDocumentBlockIdExtension';
import {BlockDocumentChartImageNode} from './BlockDocumentChartImageNode';
import {BlockDocumentChartNode} from './BlockDocumentChartNode';
import {BlockDocumentImageNode} from './BlockDocumentImageNode';
import {BlockDocumentStatefulBlockNode} from './BlockDocumentStatefulBlockNode';
import {
  BLOCK_DOCUMENT_TITLE_NODE_NAME,
  BlockDocumentTitleNode,
} from './BlockDocumentTitleNode';

/**
 * The extensions that define the block document schema. The editor saves blocks
 * in this schema's form, and block versions are computed from the same form.
 */
export function createBlockDocumentExtensions() {
  const documentExtensions = [
    StarterKit.configure({link: false, undoRedo: false}),
    BlockDocumentUndoRedo,
    BlockDocumentTitleNode,
    Link.configure({openOnClick: false}),
    TaskList,
    TaskItem.configure({nested: true}),
    Table.configure({resizable: true}),
    TableRow,
    TableHeader,
    TableCell,
    BlockDocumentImageNode,
    BlockDocumentChartImageNode,
    BlockDocumentChartNode,
    BlockDocumentStatefulBlockNode,
  ];
  return [
    BlockDocumentBlockIdExtension.configure({
      types: getBlockNodeExtensionNames(documentExtensions).filter(
        (name) => name !== BLOCK_DOCUMENT_TITLE_NODE_NAME,
      ),
    }),
    ...documentExtensions,
  ];
}
