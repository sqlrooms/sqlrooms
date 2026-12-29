import {z} from 'zod';

/**
 * A DuckDB extension that a room needs, e.g. for its queries, cells or charts.
 */
export const DuckDbExtension = z.object({
  /** Extension name, e.g. `spatial` or `h3`. */
  name: z
    .string()
    .regex(/^[A-Za-z0-9_]+$/, 'Invalid DuckDB extension name')
    .describe('DuckDB extension name, e.g. "spatial" or "h3".'),
  /**
   * Label of the repository to install from: `core` (the default),
   * `community`, or one defined by the app. Never a URL: the app decides what
   * each label stands for and which extensions are allowed.
   */
  repository: z
    .string()
    .regex(/^[A-Za-z0-9_-]+$/, 'Invalid DuckDB extension repository label')
    .optional()
    .describe(
      'Repository label, e.g. "community", or one defined by the app. Not a URL. Omit for core extensions.',
    ),
});
export type DuckDbExtension = z.infer<typeof DuckDbExtension>;
