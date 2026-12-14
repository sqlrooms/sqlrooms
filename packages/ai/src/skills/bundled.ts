import {parse as parseYaml} from 'yaml';
import {
  SkillConflictError,
  SkillManifestError,
  SkillNotFoundError,
  SkillRootReadOnlyError,
} from './errors';
import {SkillManifestSchema, type SkillManifest} from './manifest';
import type {
  SkillFile,
  SkillListing,
  SkillRecord,
  SkillRef,
  SkillRoot,
  SkillStorage,
  SkillWriteContent,
} from './storage';

/**
 * A skill shipped inside a package or app bundle.
 */
export type BundledSkillDefinition = {
  manifest: SkillManifest;
  /** Markdown body of `SKILL.md`, without frontmatter. */
  instructions: string;
  /** Files next to `SKILL.md`, such as `references/charts.md`. */
  extraFiles?: SkillFile[];
};

/** Files represented by `manifest`/`instructions`, never by `extraFiles`. */
const RESERVED_SKILL_FILES = new Set(['SKILL.md', 'skill.yaml']);

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

/**
 * Parse a standard Agent Skills `SKILL.md` (YAML frontmatter plus a markdown
 * body), the format Claude Code, Codex, and other external harnesses load.
 *
 * Frontmatter `name` becomes both `manifest.id` and `manifest.name`.
 * `metadata.version` becomes `manifest.version` when it is semver; otherwise
 * the version is `0.0.0`.
 *
 * @throws {SkillManifestError} if the frontmatter is missing or invalid, or
 * the body is empty.
 */
export function parseSkillMarkdown(markdown: string): {
  manifest: SkillManifest;
  instructions: string;
} {
  const match = FRONTMATTER.exec(markdown);
  if (!match) {
    throw new SkillManifestError('SKILL.md is missing YAML frontmatter');
  }
  let frontmatter: unknown;
  try {
    frontmatter = parseYaml(match[1] ?? '');
  } catch (err) {
    throw new SkillManifestError(
      `Failed to parse SKILL.md frontmatter: ${(err as Error).message}`,
    );
  }
  const fields = (frontmatter ?? {}) as {
    name?: unknown;
    description?: unknown;
    metadata?: {version?: unknown};
  };
  // Only accept primitives: YAML can produce objects whose `toString` throws.
  const rawVersion = fields.metadata?.version;
  const version =
    typeof rawVersion === 'string' || typeof rawVersion === 'number'
      ? String(rawVersion)
      : '';
  const result = SkillManifestSchema.safeParse({
    id: fields.name,
    name: fields.name,
    description: fields.description,
    version: SkillManifestSchema.shape.version.safeParse(version).success
      ? version
      : '0.0.0',
  });
  if (!result.success) {
    throw new SkillManifestError('SKILL.md frontmatter failed validation', {
      issues: result.error.issues.map((issue) => ({
        path: issue.path.map(String),
        message: issue.message,
        code: issue.code,
      })),
    });
  }
  const instructions = markdown.slice(match[0].length).trim();
  if (!instructions) {
    throw new SkillManifestError('SKILL.md must not be empty', {
      extras: {id: result.data.id},
    });
  }
  return {manifest: result.data, instructions};
}

/**
 * Turn a map of file paths to text into skill definitions. Every directory
 * holding a `SKILL.md` is one skill; other files under it become `extraFiles`
 * with paths relative to that directory.
 *
 * The map shape matches Vite's
 * `import.meta.glob('./skills/**\/*.md', {query: '?raw', import: 'default', eager: true})`,
 * so apps can bundle the same skill folders that external harnesses install.
 */
export function loadSkillDirectories(
  files: Readonly<Record<string, string>>,
): BundledSkillDefinition[] {
  const entries = Object.entries(files)
    .map(([path, content]) => [path.replace(/\\/g, '/'), content] as const)
    .sort(([a], [b]) => a.localeCompare(b));
  const skillDirs = entries
    .map(([path]) => path)
    .filter((path) => path === 'SKILL.md' || path.endsWith('/SKILL.md'))
    .map((path) => path.slice(0, -'SKILL.md'.length));
  // Match the longest directory first, so a file joins its nearest skill.
  const byDepth = [...skillDirs].sort((a, b) => b.length - a.length);

  const skills = new Map(
    skillDirs.map((dir) => [
      dir,
      {markdown: '', extraFiles: [] as SkillFile[]},
    ]),
  );
  for (const [path, content] of entries) {
    const dir = byDepth.find((d) => path.startsWith(d));
    const skill = dir === undefined ? undefined : skills.get(dir);
    if (dir === undefined || !skill) continue;
    const relativePath = path.slice(dir.length);
    if (relativePath === 'SKILL.md') skill.markdown = content;
    // The manifest comes from SKILL.md frontmatter; `SkillRecord.extraFiles`
    // must never carry a second, possibly conflicting `skill.yaml`.
    else if (!RESERVED_SKILL_FILES.has(relativePath)) {
      skill.extraFiles.push({relativePath, content});
    }
  }

  return [...skills.values()].map(({markdown, extraFiles}) => ({
    ...parseSkillMarkdown(markdown),
    extraFiles,
  }));
}

/**
 * Read-only `SkillStorage` for skills shipped with a package or app bundle.
 * Compose it below user and workspace roots with `CompositeSkillStorage`;
 * `SkillRef.rootId` keeps track of where a resolved skill came from.
 */
export class BundledSkillStorage implements SkillStorage {
  private readonly root: SkillRoot;
  private readonly skills: ReadonlyMap<string, BundledSkillDefinition>;

  /**
   * @throws {SkillConflictError} if two definitions share a manifest id.
   * @throws {SkillManifestError} if `extraFiles` lists `SKILL.md` or
   * `skill.yaml`.
   */
  constructor(
    root: Omit<SkillRoot, 'writable'>,
    skills: ReadonlyArray<BundledSkillDefinition>,
  ) {
    this.root = {...root, writable: false};
    const byId = new Map<string, BundledSkillDefinition>();
    for (const skill of skills) {
      const reserved = skill.extraFiles?.find((file) =>
        RESERVED_SKILL_FILES.has(file.relativePath),
      );
      if (reserved) {
        throw new SkillManifestError(
          `Bundled skill "${skill.manifest.id}" must not list ${reserved.relativePath} in extraFiles`,
          {rootId: root.id, extras: {id: skill.manifest.id}},
        );
      }
      if (byId.has(skill.manifest.id)) {
        throw new SkillConflictError(
          `Duplicate bundled skill "${skill.manifest.id}"`,
          {rootId: root.id, extras: {id: skill.manifest.id}},
        );
      }
      // Copy so callers cannot change a read-only skill (or its id key) later.
      byId.set(skill.manifest.id, structuredClone(skill));
    }
    this.skills = byId;
  }

  async listRoots(): Promise<SkillRoot[]> {
    return [{...this.root}];
  }

  async listSkills(rootId?: string): Promise<SkillListing[]> {
    if (rootId !== undefined && rootId !== this.root.id) return [];
    return [...this.skills.values()].map((skill) => ({
      ref: {rootId: this.root.id, id: skill.manifest.id},
      manifest: {...skill.manifest},
    }));
  }

  async readSkill(ref: SkillRef): Promise<SkillRecord> {
    const skill =
      ref.rootId === this.root.id ? this.skills.get(ref.id) : undefined;
    if (!skill) {
      throw new SkillNotFoundError(
        `Unknown bundled skill "${ref.rootId}/${ref.id}"`,
        {ref},
      );
    }
    return {
      ref: {rootId: this.root.id, id: ref.id},
      manifest: {...skill.manifest},
      instructions: skill.instructions,
      extraFiles: (skill.extraFiles ?? []).map((file) => ({...file})),
    };
  }

  async writeSkill(
    rootId: string,
    id: string,
    _content: SkillWriteContent,
  ): Promise<SkillRef> {
    throw new SkillRootReadOnlyError(
      `Bundled skill root "${rootId}" is read-only`,
      {rootId, extras: {id}},
    );
  }

  async deleteSkill(ref: SkillRef): Promise<void> {
    throw new SkillRootReadOnlyError(
      `Bundled skill root "${ref.rootId}" is read-only`,
      {ref},
    );
  }

  async resolveSkillId(id: string): Promise<SkillRef | null> {
    return this.skills.has(id) ? {rootId: this.root.id, id} : null;
  }
}
