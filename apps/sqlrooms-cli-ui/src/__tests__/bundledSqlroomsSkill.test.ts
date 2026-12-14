import {expect, it} from '@jest/globals';
import {readdirSync, readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {BundledSkillStorage, loadSkillDirectories} from '@sqlrooms/ai';

const skillsDir = fileURLToPath(new URL('../../skills/', import.meta.url));

/** Reads the skill folder into the same map shape Vite's `import.meta.glob` yields. */
function readSkillFiles(): Record<string, string> {
  return Object.fromEntries(
    readdirSync(skillsDir, {recursive: true, encoding: 'utf8'})
      .filter((file) => file.endsWith('.md'))
      .map((file) => [file, readFileSync(skillsDir + file, 'utf8')]),
  );
}

it('loads the external sqlrooms skill folder as a bundled skill', async () => {
  const storage = new BundledSkillStorage(
    {id: 'app:sqlrooms-cli', label: 'SQLRooms CLI skills'},
    loadSkillDirectories(readSkillFiles()),
  );

  const ref = await storage.resolveSkillId('sqlrooms');
  expect(ref).toEqual({rootId: 'app:sqlrooms-cli', id: 'sqlrooms'});
  const skill = await storage.readSkill(ref!);
  const files = skill.extraFiles.map((file) => file.relativePath);

  // Every reference linked from SKILL.md ships with the skill.
  const links = [...skill.instructions.matchAll(/\]\((references\/[^)]+)\)/g)];
  expect(links.length).toBeGreaterThan(0);
  for (const [, link] of links) expect(files).toContain(link);
});
