import {z} from 'zod';
import {DataSource} from './DataSource';
import {DuckDbExtension} from './DuckDbExtension';

export const DEFAULT_ROOM_TITLE = 'Untitled room';

export const BaseRoomConfig = z
  .object({
    title: z.string().default(DEFAULT_ROOM_TITLE).describe('Room title.'),
    description: z.string().nullable().optional().describe('Room description.'),
    dataSources: z
      .array(DataSource)
      .default([])
      .describe('Data sources. Each data source must have a unique tableName.'),
    extensions: z
      .array(DuckDbExtension)
      .optional()
      .describe(
        'DuckDB extensions the room needs. They are loaded into the whole database before data source queries run.',
      ),
  })
  .describe('Room configuration.');

export type BaseRoomConfig = z.infer<typeof BaseRoomConfig>;

export function createDefaultBaseRoomConfig(): BaseRoomConfig {
  return {
    title: DEFAULT_ROOM_TITLE,
    dataSources: [],
  };
}
