/**
 * Payo's own entries in a git-hook config.
 *
 * Every check Payo writes carries a `# payo:<name>` comment. Detection reads
 * configs without those entries, so Payo's earlier output never counts as the
 * developer's own coverage. The generator removes them before it writes the
 * current checks, so a re-run replaces a changed command and deletes a check
 * that is no longer wanted. Lines without the marker are never touched.
 *
 * Line-oriented on purpose: no YAML parser, and the developer's formatting and
 * comments survive byte for byte.
 */

/** Marker prefix in every Payo-written hook entry. */
export const PAYO_MARK = 'payo:';

/** A line that carries a Payo marker comment, e.g. `run: bun test  # payo:payo-verify`. */
const MARKED = /#\s*payo:[\w-]+\s*$/;

/** True when `text` holds at least one Payo-marked entry. */
export function hasPayoEntries(text: string): boolean {
  return text.split('\n').some((l) => MARKED.test(l));
}

const indentOf = (l: string): number => l.length - l.trimStart().length;
const isBlank = (l: string): boolean => l.trim() === '';

/** Index of the nearest line above `i` with a smaller indent, or -1. */
function parentOf(lines: string[], i: number): number {
  const ind = indentOf(lines[i]);
  for (let j = i - 1; j >= 0; j--) {
    if (!isBlank(lines[j]) && indentOf(lines[j]) < ind) return j;
  }
  return -1;
}

/** Exclusive end of the block that starts at `start`: the following lines indented deeper. */
function blockEnd(lines: string[], start: number): number {
  const ind = indentOf(lines[start]);
  let j = start + 1;
  while (j < lines.length && !isBlank(lines[j]) && indentOf(lines[j]) > ind) j++;
  return j;
}

/** True when `idx` still has a line below it, indented deeper, that is not dropped. */
function hasChildren(lines: string[], drop: boolean[], idx: number): boolean {
  const ind = indentOf(lines[idx]);
  for (let j = idx + 1; j < lines.length; j++) {
    if (drop[j] || isBlank(lines[j])) continue;
    return indentOf(lines[j]) > ind;
  }
  return false;
}

const keep = (lines: string[], drop: boolean[]): string =>
  lines.filter((_, i) => !drop[i]).join('\n');

/**
 * A `lefthook.yml` without Payo's entries. A marked `run:` line takes its parent
 * key (`payo-verify:`) and any sibling fields with it. `stages` names the
 * top-level stages that lost an entry, for `pruneLefthook`.
 */
export function stripLefthook(text: string): { text: string; stages: string[] } {
  const lines = text.split('\n');
  const drop = lines.map(() => false);
  const stages = new Set<string>();
  for (let i = 0; i < lines.length; i++) {
    if (drop[i] || !MARKED.test(lines[i])) continue;
    let start = i;
    if (/^\s*run:/.test(lines[i])) {
      const p = parentOf(lines, i);
      if (p >= 0 && indentOf(lines[p]) > 0) start = p;
    }
    // Never drop a top-level key: that is the developer's stage, not an entry.
    if (indentOf(lines[start]) === 0) {
      drop[i] = true;
      continue;
    }
    for (let k = start; k < blockEnd(lines, start); k++) drop[k] = true;
    for (let p = parentOf(lines, start); p >= 0; p = parentOf(lines, p)) {
      if (indentOf(lines[p]) === 0) {
        stages.add(lines[p].replace(/:\s*$/, ''));
        break;
      }
    }
  }
  return { text: keep(lines, drop), stages: [...stages] };
}

/**
 * Drop a `commands:` map left empty under one of `stages`, then the stage key
 * itself when nothing remains under it. Run after the current checks are
 * written, so a stage that gets its checks back keeps its place in the file.
 */
export function pruneLefthook(text: string, stages: string[]): string {
  if (stages.length === 0) return text;
  const lines = text.split('\n');
  const drop = lines.map(() => false);
  for (const stage of stages) {
    const s = lines.findIndex((l) => l.replace(/\s+$/, '') === `${stage}:`);
    if (s === -1) continue;
    for (let i = s + 1; i < lines.length && (isBlank(lines[i]) || indentOf(lines[i]) > 0); i++) {
      if (/^\s+commands:\s*$/.test(lines[i]) && !hasChildren(lines, drop, i)) drop[i] = true;
    }
    if (!hasChildren(lines, drop, s)) drop[s] = true;
  }
  return keep(lines, drop);
}

/** A shell hook script without Payo's marked lines. */
export function stripShell(text: string): string {
  return text
    .split('\n')
    .filter((l) => !MARKED.test(l))
    .join('\n');
}

/**
 * A `.pre-commit-config.yaml` without Payo's entries. A marked `- id:` line
 * takes its whole entry with it, and a `- repo: local` block left with no hooks
 * goes too.
 */
export function stripPreCommit(text: string): string {
  const lines = text.split('\n');
  const drop = lines.map(() => false);
  const hooksKeys = new Set<number>();
  for (let i = 0; i < lines.length; i++) {
    if (drop[i] || !MARKED.test(lines[i]) || !/^\s*-\s+id:/.test(lines[i])) continue;
    for (let k = i; k < blockEnd(lines, i); k++) drop[k] = true;
    const p = parentOf(lines, i);
    if (p >= 0) hooksKeys.add(p);
  }
  for (const h of hooksKeys) {
    if (!/^\s*hooks:\s*$/.test(lines[h]) || hasChildren(lines, drop, h)) continue;
    drop[h] = true;
    const repo = parentOf(lines, h);
    if (
      repo >= 0 &&
      /^\s*-\s+repo:\s*local\s*$/.test(lines[repo]) &&
      !hasChildren(lines, drop, repo)
    )
      drop[repo] = true;
  }
  return keep(lines, drop);
}
