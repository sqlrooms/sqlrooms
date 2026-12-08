import {
  BundledSkillStorage,
  loadSkillDirectories,
  parseSkillMarkdown,
} from '../src/skills/bundled';
import {CompositeSkillStorage} from '../src/skills/composite';
import {
  SkillConflictError,
  SkillManifestError,
  SkillNotFoundError,
  SkillRootReadOnlyError,
} from '../src/skills/errors';

const SKILL_MD = `---
name: chart-guide
description: Choose charts from analytical intent.
metadata:
  version: '1.2.0'
---

Read [charts](references/charts.md) first.
`;

const root = {id: 'app:test', label: 'Test skills'};

describe('parseSkillMarkdown', () => {
  it('maps Agent Skills frontmatter to a manifest and strips it from the body', () => {
    expect(parseSkillMarkdown(SKILL_MD)).toEqual({
      manifest: {
        id: 'chart-guide',
        name: 'chart-guide',
        description: 'Choose charts from analytical intent.',
        version: '1.2.0',
      },
      instructions: 'Read [charts](references/charts.md) first.',
    });
  });

  it('defaults non-semver versions to 0.0.0', () => {
    const markdown = SKILL_MD.replace("'1.2.0'", "'7'");
    expect(parseSkillMarkdown(markdown).manifest.version).toBe('0.0.0');
  });

  it('keeps versions with both pre-release and build metadata', () => {
    const markdown = SKILL_MD.replace("'1.2.0'", "'1.2.3-beta.1+build.5'");
    expect(parseSkillMarkdown(markdown).manifest.version).toBe(
      '1.2.3-beta.1+build.5',
    );
  });

  it('defaults non-primitive versions to 0.0.0 instead of throwing', () => {
    const markdown = SKILL_MD.replace(
      "version: '1.2.0'",
      'version: {toString: invalid}',
    );
    expect(parseSkillMarkdown(markdown).manifest.version).toBe('0.0.0');
  });

  it('rejects missing frontmatter, invalid names, and empty bodies', () => {
    expect(() => parseSkillMarkdown('# No frontmatter')).toThrow(
      SkillManifestError,
    );
    expect(() =>
      parseSkillMarkdown(SKILL_MD.replace('chart-guide', 'Chart Guide')),
    ).toThrow(SkillManifestError);
    expect(() =>
      parseSkillMarkdown(SKILL_MD.replace(/\n\nRead[\s\S]*$/, '\n')),
    ).toThrow(SkillManifestError);
  });
});

describe('loadSkillDirectories', () => {
  it('groups files by their nearest SKILL.md directory', () => {
    const skills = loadSkillDirectories({
      './skills/chart-guide/SKILL.md': SKILL_MD,
      './skills/chart-guide/references/charts.md': '# Charts',
      './skills/chart-guide/nested/SKILL.md': SKILL_MD.replace(
        'chart-guide',
        'nested-guide',
      ),
      './skills/chart-guide/nested/notes.md': '# Notes',
      './skills/chart-guide/nested/skill.yaml': 'id: stale-manifest',
      './skills/README.md': 'not part of any skill',
    });

    expect(
      skills.map((skill) => ({
        id: skill.manifest.id,
        files: skill.extraFiles?.map((file) => file.relativePath),
      })),
    ).toEqual([
      {id: 'nested-guide', files: ['notes.md']},
      {id: 'chart-guide', files: ['references/charts.md']},
    ]);
  });
});

describe('BundledSkillStorage', () => {
  const skills = loadSkillDirectories({
    'chart-guide/SKILL.md': SKILL_MD,
    'chart-guide/references/charts.md': '# Charts',
  });

  it('lists and reads skills from a read-only root', async () => {
    const storage = new BundledSkillStorage(root, skills);
    const ref = {rootId: 'app:test', id: 'chart-guide'};

    await expect(storage.listRoots()).resolves.toEqual([
      {...root, writable: false},
    ]);
    await expect(storage.listSkills()).resolves.toEqual([
      {ref, manifest: skills[0]!.manifest},
    ]);
    await expect(storage.listSkills('other')).resolves.toEqual([]);
    await expect(storage.resolveSkillId('chart-guide')).resolves.toEqual(ref);
    await expect(storage.resolveSkillId('missing')).resolves.toBeNull();
    await expect(storage.readSkill(ref)).resolves.toEqual({
      ref,
      manifest: skills[0]!.manifest,
      instructions: skills[0]!.instructions,
      extraFiles: [{relativePath: 'references/charts.md', content: '# Charts'}],
    });
  });

  it('isolates stored skills from caller mutations', async () => {
    const input = structuredClone(skills);
    const storage = new BundledSkillStorage(root, input);
    const ref = {rootId: 'app:test', id: 'chart-guide'};

    input[0]!.manifest.id = 'renamed';
    input[0]!.extraFiles![0]!.content = 'changed input';
    const read = await storage.readSkill(ref);
    read.manifest.description = 'changed output';
    read.extraFiles[0]!.content = 'changed output';
    (await storage.listSkills())[0]!.manifest.name = 'changed listing';

    await expect(storage.listSkills()).resolves.toEqual([
      {ref, manifest: skills[0]!.manifest},
    ]);
    await expect(storage.readSkill(ref)).resolves.toMatchObject({
      manifest: skills[0]!.manifest,
      extraFiles: [{relativePath: 'references/charts.md', content: '# Charts'}],
    });
  });

  it('rejects unknown skills, writes, deletes, and duplicate ids', async () => {
    const storage = new BundledSkillStorage(root, skills);
    const ref = {rootId: 'app:test', id: 'chart-guide'};

    await expect(
      storage.readSkill({rootId: 'other', id: 'chart-guide'}),
    ).rejects.toBeInstanceOf(SkillNotFoundError);
    await expect(
      storage.writeSkill('app:test', 'chart-guide', skills[0]!),
    ).rejects.toBeInstanceOf(SkillRootReadOnlyError);
    await expect(storage.deleteSkill(ref)).rejects.toBeInstanceOf(
      SkillRootReadOnlyError,
    );
    expect(() => new BundledSkillStorage(root, [...skills, ...skills])).toThrow(
      SkillConflictError,
    );
    for (const relativePath of ['skill.yaml', 'SKILL.md']) {
      expect(
        () =>
          new BundledSkillStorage(root, [
            {...skills[0]!, extraFiles: [{relativePath, content: 'stale'}]},
          ]),
      ).toThrow(SkillManifestError);
    }
  });

  it('lets higher-priority roots shadow bundled skills in a composite', async () => {
    const user = new BundledSkillStorage({id: 'user', label: 'User'}, skills);
    const storage = new CompositeSkillStorage([
      user,
      new BundledSkillStorage(root, skills),
    ]);

    await expect(storage.resolveSkillId('chart-guide')).resolves.toEqual({
      rootId: 'user',
      id: 'chart-guide',
    });
  });
});
