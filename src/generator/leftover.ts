/**
 * Skills an earlier Payo run generated that this run did not select.
 *
 * A re-run writes only the skills selected now. A skill from an earlier run that
 * is no longer selected would stay in `.agents/skills/`, and every tool would
 * keep loading it. After generation the CLI offers to delete these, with their
 * discovery shims. Only a SKILL.md whose frontmatter says `generator: payo`
 * counts: a skill the developer wrote never comes up.
 */
import fs from 'fs';
import path from 'path';
import { resolveContained } from './paths';
import { SKILLS_ROOT } from './universal';
import { SHIM_TOOLS } from './shims';

/** True when the SKILL.md text carries Payo's `generator: payo` frontmatter marker. */
export function isPayoSkill(text: string): boolean {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  return m !== null && /^\s+generator:\s*["']?payo["']?\s*$/m.test(m[1]);
}

const readIfFile = (abs: string): string => {
  try {
    return fs.readFileSync(abs, 'utf8');
  } catch {
    return '';
  }
};

/**
 * Ids of Payo-generated skills under `.agents/skills/` that are not in
 * `selectedIds`, sorted.
 */
export function findLeftoverSkills(selectedIds: string[]): string[] {
  const root = resolveContained(SKILLS_ROOT);
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const selected = new Set(selectedIds);
  return entries
    .filter((e) => e.isDirectory() && !selected.has(e.name))
    .map((e) => e.name)
    .filter((id) => isPayoSkill(readIfFile(path.join(root, id, 'SKILL.md'))))
    .sort();
}

/** True when something exists at `abs`, a dangling symlink included. */
function present(abs: string): boolean {
  try {
    fs.lstatSync(abs);
    return true;
  } catch {
    return false;
  }
}

/**
 * True when the shim at `abs` belongs to Payo: a symlink into `.agents/skills/`,
 * or a copied directory whose SKILL.md carries the Payo marker.
 */
export function isPayoShim(abs: string, id: string): boolean {
  const st = fs.lstatSync(abs);
  if (st.isSymbolicLink()) {
    return path.normalize(fs.readlinkSync(abs)) === path.join('..', '..', SKILLS_ROOT, id);
  }
  return st.isDirectory() && isPayoSkill(readIfFile(path.join(abs, 'SKILL.md')));
}

/**
 * Delete each leftover skill and its Payo shims. Shims go first, so a symlink
 * is still recognised before its target disappears. Returns the paths removed.
 */
export function removeLeftoverSkills(ids: string[]): string[] {
  const removed: string[] = [];
  for (const id of ids) {
    for (const root of Object.values(SHIM_TOOLS)) {
      const rel = `${root}/${id}`;
      const abs = resolveContained(rel);
      if (!present(abs) || !isPayoShim(abs, id)) continue;
      fs.rmSync(abs, { recursive: true, force: true });
      removed.push(rel);
    }
    const rel = `${SKILLS_ROOT}/${id}`;
    const abs = resolveContained(rel);
    if (!isPayoSkill(readIfFile(path.join(abs, 'SKILL.md')))) continue;
    fs.rmSync(abs, { recursive: true, force: true });
    removed.push(rel);
  }
  return removed;
}
