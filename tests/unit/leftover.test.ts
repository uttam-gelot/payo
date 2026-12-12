/**
 * Leftover skills: a re-run that deselects a skill offers to delete the copy an
 * earlier run wrote. Only Payo-marked skills may ever be found or removed.
 */
import { describe, it, expect } from 'bun:test';
import { existsSync, lstatSync, mkdirSync, symlinkSync, writeFileSync } from 'fs';
import { join } from 'path';
import { inTempProject } from '../helpers/tmpProject';
import {
  findLeftoverSkills,
  isPayoSkill,
  removeLeftoverSkills,
} from '../../src/generator/leftover';

const PAYO_SKILL =
  '---\nname: x\ndescription: y\nmetadata:\n  generator: payo\n  payo-version: "2.5.5"\n---\n\nbody\n';
const OWN_SKILL = '---\nname: x\ndescription: y\n---\n\nwritten by hand\n';

function skill(dir: string, id: string, text: string): void {
  mkdirSync(join(dir, '.agents/skills', id), { recursive: true });
  writeFileSync(join(dir, '.agents/skills', id, 'SKILL.md'), text);
}

function shim(dir: string, root: string, id: string): void {
  mkdirSync(join(dir, root), { recursive: true });
  symlinkSync(join('..', '..', '.agents/skills', id), join(dir, root, id), 'dir');
}

const exists = (p: string): boolean => {
  try {
    lstatSync(p);
    return true;
  } catch {
    return false;
  }
};

describe('isPayoSkill', () => {
  it('reads the generator marker from the frontmatter only', () => {
    expect(isPayoSkill(PAYO_SKILL)).toBe(true);
    expect(isPayoSkill(OWN_SKILL)).toBe(false);
    expect(isPayoSkill('---\nname: x\n---\n\n  generator: payo\n')).toBe(false);
  });
});

describe('findLeftoverSkills', () => {
  it('lists Payo skills that are not selected, and nothing else', () =>
    inTempProject((dir) => {
      skill(dir, 'testing', PAYO_SKILL);
      skill(dir, 'database', PAYO_SKILL);
      skill(dir, 'deploy', PAYO_SKILL);
      skill(dir, 'my-own', OWN_SKILL);
      expect(findLeftoverSkills(['testing'])).toEqual(['database', 'deploy']);
    }));

  it('is empty when the project has no skills folder', () =>
    inTempProject(() => {
      expect(findLeftoverSkills([])).toEqual([]);
    }));
});

describe('removeLeftoverSkills', () => {
  it('removes the skill and its Payo shims', () =>
    inTempProject((dir) => {
      skill(dir, 'database', PAYO_SKILL);
      shim(dir, '.claude/skills', 'database');
      shim(dir, '.windsurf/skills', 'database');

      expect(removeLeftoverSkills(['database'])).toEqual([
        '.claude/skills/database',
        '.windsurf/skills/database',
        '.agents/skills/database',
      ]);
      expect(exists(join(dir, '.claude/skills/database'))).toBe(false);
      expect(exists(join(dir, '.windsurf/skills/database'))).toBe(false);
      expect(existsSync(join(dir, '.agents/skills/database'))).toBe(false);
    }));

  it('removes a copied shim that carries the Payo marker', () =>
    inTempProject((dir) => {
      skill(dir, 'database', PAYO_SKILL);
      mkdirSync(join(dir, '.claude/skills/database'), { recursive: true });
      writeFileSync(join(dir, '.claude/skills/database/SKILL.md'), PAYO_SKILL);
      removeLeftoverSkills(['database']);
      expect(existsSync(join(dir, '.claude/skills/database'))).toBe(false);
    }));

  it('never removes a skill or shim the developer wrote', () =>
    inTempProject((dir) => {
      skill(dir, 'my-own', OWN_SKILL);
      mkdirSync(join(dir, '.claude/skills/my-own'), { recursive: true });
      writeFileSync(join(dir, '.claude/skills/my-own/SKILL.md'), OWN_SKILL);
      expect(removeLeftoverSkills(['my-own'])).toEqual([]);
      expect(existsSync(join(dir, '.agents/skills/my-own/SKILL.md'))).toBe(true);
      expect(existsSync(join(dir, '.claude/skills/my-own/SKILL.md'))).toBe(true);
    }));
});
