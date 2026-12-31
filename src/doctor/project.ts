/**
 * Gathers what `payo doctor` compares the run record against. Everything here
 * reads: the disk, the manifests, and git history. A git command that fails or
 * takes too long yields no finding rather than a wrong one.
 */
import fs from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';
import { detectStack } from '../detect/index';
import { selectSkills } from '../generator/skills';
import { isPayoSkill } from '../generator/leftover';
import { AGENTS_ENTRYPOINT, SKILLS_ROOT, skillPath } from '../generator/universal';
import { effectOf, promptHashes, settledDetection, updatedAnswers } from '../state/drift';
import { readText, type ReadRecordResult, type RunRecord } from '../state/record';
import {
  compareVersions,
  type FoundSkill,
  type ProjectSnapshot,
  type RemovedPaths,
} from './checks';
import pkg from '../../package.json';

const GIT_TIMEOUT_MS = 5_000;

/** Stdout of a git command, or undefined when it did not exit with one of `ok`. */
function git(cwd: string, args: string[], ok: number[] = [0]): string | undefined {
  try {
    const res = spawnSync('git', args, {
      cwd,
      encoding: 'utf-8',
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: 16 * 1024 * 1024,
    });
    return res.status !== null && ok.includes(res.status) ? res.stdout : undefined;
  } catch {
    return undefined;
  }
}

/** True when something is at `rel`, a link with a missing target included. */
function present(rel: string, cwd: string): boolean {
  try {
    fs.lstatSync(path.join(cwd, rel));
    return true;
  } catch {
    return false;
  }
}

/**
 * Paths a Markdown text names in backticks: they hold a slash and only the
 * characters of a plain path, so globs, placeholders, commands and URLs are out.
 */
export function namedPaths(text: string): string[] {
  const out = new Set<string>();
  for (const [, token] of text.matchAll(/`([^`\n]+)`/g)) {
    const rel = token
      .replace(/^\.\//, '')
      .replace(/:\d+(?:-\d+)?$/, '')
      .replace(/\/$/, '');
    if (!rel.includes('/') || !/^[\w.@()[\]+-]+(?:\/[\w.@()[\]+-]+)+$/.test(rel)) continue;
    if (rel.split('/').includes('..')) continue;
    out.add(rel);
  }
  return [...out];
}

/** For each file, the paths it names that git history shows were deleted. */
export function findRemovedPaths(
  files: { file: string; skill?: string }[],
  cwd: string,
): RemovedPaths[] {
  const named = files.map((f) => ({
    ...f,
    paths: namedPaths(readText(f.file, cwd) ?? '').filter((rel) => !present(rel, cwd)),
  }));
  const gone = [...new Set(named.flatMap((n) => n.paths))];
  if (gone.length === 0) return [];
  const log = git(cwd, [
    '--literal-pathspecs',
    'log',
    '--diff-filter=D',
    '--name-only',
    '--no-renames',
    '--relative',
    '--format=',
    '-z',
    '--',
    ...gone,
  ]);
  if (!log) return [];
  const deleted = log.split(/[\0\n]/).filter(Boolean);
  const removed = new Set(
    gone.filter((rel) => deleted.some((d) => d === rel || d.startsWith(`${rel}/`))),
  );
  return named
    .map(({ file, skill, paths }) => ({
      file,
      ...(skill ? { skill } : {}),
      paths: paths.filter((rel) => removed.has(rel)),
    }))
    .filter((r) => r.paths.length > 0);
}

/**
 * Recorded shims that are gone. One that git ignores is expected to be missing
 * in a fresh clone, so it is not reported.
 */
function findMissingShims(record: RunRecord, cwd: string): string[] {
  const missing = (record.shims ?? []).filter((rel) => !present(rel, cwd));
  if (missing.length === 0) return [];
  // Exit 1 means none of the paths is ignored.
  const ignored = new Set(
    (git(cwd, ['check-ignore', '--', ...missing], [0, 1]) ?? '').split(/\r?\n/),
  );
  return missing.filter((rel) => !ignored.has(rel));
}

/** Payo's skills on disk, for a project without a record. */
export function findPayoSkills(cwd: string): FoundSkill[] {
  let ids: string[];
  try {
    ids = fs.readdirSync(path.join(cwd, SKILLS_ROOT)).sort();
  } catch {
    return [];
  }
  const out: FoundSkill[] = [];
  for (const id of ids) {
    const text = readText(skillPath(id), cwd);
    if (text === undefined || !isPayoSkill(text)) continue;
    const end = text.indexOf('\n---', 3) + 4;
    const version = /^\s+payo-version:\s*["']?([\w.-]+)["']?\s*$/m.exec(text.slice(0, end))?.[1];
    out.push({
      id,
      file: skillPath(id),
      ...(version ? { version } : {}),
      empty: text.slice(end).trim() === '',
    });
  }
  return out;
}

/** The generated files doctor reads: AGENTS.md, then each skill. */
export function generatedFiles(
  result: ReadRecordResult,
  cwd: string,
): { file: string; skill?: string }[] {
  const skills =
    result.status === 'ok'
      ? Object.entries(result.record.skills).map(([skill, s]) => ({ file: s.file, skill }))
      : findPayoSkills(cwd).map((s) => ({ file: s.file, skill: s.id }));
  const agents = result.status === 'ok' ? result.record.agentsMd?.file : AGENTS_ENTRYPOINT;
  return [...(agents ? [{ file: agents }] : []), ...skills].filter(
    (f) => readText(f.file, cwd) !== undefined,
  );
}

/** Skills whose prompt differs from the recorded one with the same answers. */
function outdatedSkills(record: RunRecord, hooks: unknown, cwd: string): string[] {
  const now = promptHashes(record.answers, hooks, cwd);
  const newer = compareVersions(pkg.version, record.payoVersion) > 0;
  return Object.entries(record.skills)
    .filter(([id, entry]) => {
      if (entry.stale || !now.has(id)) return false;
      return entry.promptHash === undefined ? newer : entry.promptHash !== now.get(id);
    })
    .map(([id]) => id);
}

/** What the project looks like now, for the record it is compared against. */
export function snapshot(result: ReadRecordResult, cwd: string): ProjectSnapshot {
  const read = (rel: string): string | undefined => readText(rel, cwd);
  const base: ProjectSnapshot = {
    read,
    payoVersion: pkg.version,
    detected: {},
    applicableSkills: [],
    effect: () => ({ stale: [], added: [] }),
    outdatedSkills: [],
    missingShims: [],
    removedPaths: [],
    foundSkills: [],
  };
  if (result.status === 'invalid') return base;
  const removedPaths = findRemovedPaths(generatedFiles(result, cwd), cwd);
  if (result.status === 'missing') {
    return { ...base, removedPaths, foundSkills: findPayoSkills(cwd) };
  }
  const { record } = result;
  const detection = detectStack(cwd);
  const detected = settledDetection(detection, record);
  const after = updatedAnswers(record, detected);
  return {
    ...base,
    detected,
    hookRunner: detection.hooks?.runner,
    applicableSkills: selectSkills({ ...record.answers }).map((s) => s.id),
    effect: (key) => effectOf(record, after, key, detection.hooks, read, cwd),
    outdatedSkills: outdatedSkills(record, detection.hooks, cwd),
    missingShims: findMissingShims(record, cwd),
    removedPaths,
  };
}
