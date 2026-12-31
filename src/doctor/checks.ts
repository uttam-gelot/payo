/**
 * `payo doctor` static checks.
 *
 * Pure functions: they compare the run record with a snapshot of the project
 * taken now (see ./project) and return findings. Nothing here reads the disk or
 * runs the agent, so every check is testable with plain objects.
 *
 * What makes a skill out of date is decided in ../state/drift, which Update uses
 * too, so a finding never promises an Update that would change nothing.
 *
 * Doctor flags a skill Payo generated that is now missing. It never flags a
 * skill the user added: those are not Payo's to judge.
 */
import type { Answers } from '../questions/types';
import { isEdited, type ReadRecordResult, type RunRecord } from '../state/record';
import {
  changedKeys,
  knownSkills,
  sameValue,
  updatedAnswers,
  type KeyEffect,
} from '../state/drift';

export type Severity = 'error' | 'warn' | 'info';

export interface Finding {
  /** Stable id of the check, for --json consumers and tests. */
  check: string;
  severity: Severity;
  /** What the finding is about: a file path or an answer key. */
  where: string;
  problem: string;
  fix: string;
  /** Skills the finding affects, when it is about a fact they depend on. */
  skills?: string[];
}

/** A generated file that names paths git history shows were deleted. */
export interface RemovedPaths {
  file: string;
  /** The skill the file belongs to; absent for AGENTS.md. */
  skill?: string;
  paths: string[];
}

/** A Payo skill found on disk in a project without a run record. */
export interface FoundSkill {
  id: string;
  file: string;
  /** `payo-version` from its frontmatter. */
  version?: string;
  /** Nothing follows the frontmatter. */
  empty: boolean;
}

/** What the checks compare the record against, gathered by the caller. */
export interface ProjectSnapshot {
  /** Stack detection answers now, without the ones this checkout cannot show. */
  detected: Answers;
  /** The hook runner detection sees now, if any. */
  hookRunner?: string;
  /** Text of a project file, undefined when the file is missing. */
  read: (rel: string) => string | undefined;
  /** Ids of the skills the recorded answers select with today's Payo. */
  applicableSkills: string[];
  /** The installed Payo version. */
  payoVersion: string;
  /** What Update would do about one answer that detection changed. */
  effect: (key: string) => KeyEffect;
  /** Skills whose prompt changed although the recorded answers did not. */
  outdatedSkills: string[];
  /** Recorded shims that are gone and that git does not ignore. */
  missingShims: string[];
  removedPaths: RemovedPaths[];
  /** Filled only when there is no record. */
  foundSkills: FoundSkill[];
}

const UPDATE = 'Run `payo` and pick Update.';

export function show(v: unknown): string {
  if (v === undefined) return 'nothing';
  if (Array.isArray(v)) return v.length === 0 ? 'none' : v.map(String).join(', ');
  if (typeof v === 'string') return v;
  return JSON.stringify(v);
}

/** Compare dotted versions (1.10.0 > 1.9.0). Non-numeric parts compare as 0. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
  const pb = b.split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return Math.sign(d);
  }
  return 0;
}

/** The file a hook check is written to, for each runner. */
export function hookFile(runner: string, configPath: string, stage: string): string {
  return runner === 'husky' || runner === 'native' ? `${configPath}/${stage}` : configPath;
}

function escape(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Missing, failed and edited files Payo generated. */
export function checkFiles(record: RunRecord, snap: ProjectSnapshot): Finding[] {
  const out: Finding[] = [];
  const failed = record.failedSkills ?? [];
  if (failed.length > 0) {
    out.push({
      check: 'skill-failed',
      severity: 'warn',
      where: '.agents/skills',
      problem: 'The agent failed to write these skills in the last run.',
      fix: `${UPDATE} It tries them again.`,
      skills: failed,
    });
  }
  for (const [id, entry] of Object.entries(record.skills)) {
    const now = snap.read(entry.file);
    if (now === undefined) {
      out.push({
        check: 'skill-missing',
        severity: 'error',
        where: entry.file,
        problem: `Payo generated the ${id} skill, and its file is gone.`,
        fix: UPDATE,
        skills: [id],
      });
    } else if (isEdited(entry, now)) {
      out.push({
        check: 'skill-edited',
        severity: 'info',
        where: entry.file,
        problem: entry.stale
          ? `You edited the ${id} skill and kept your version when it went out of date.`
          : `The ${id} skill was edited after Payo wrote it.`,
        fix: entry.stale
          ? 'Nothing to do if you still want your version. Update asks again whether to regenerate it.'
          : 'Nothing to do if the edit was on purpose. Update keeps edited skills.',
        skills: [id],
      });
    }
  }
  if (record.agentsMd) {
    const now = snap.read(record.agentsMd.file);
    if (now === undefined) {
      out.push({
        check: 'agents-missing',
        severity: 'error',
        where: record.agentsMd.file,
        problem: 'Payo generated this file, and it is gone. Tools lose the skills index.',
        fix: UPDATE,
      });
    } else if (isEdited(record.agentsMd, now)) {
      out.push({
        check: 'agents-edited',
        severity: 'info',
        where: record.agentsMd.file,
        problem: 'This file was edited after Payo wrote it.',
        fix: 'Nothing to do if the edit was on purpose. Update backs it up before rewriting it.',
      });
    }
  }
  return out;
}

/** `CLAUDE.md` and skill links that are gone, one finding per place. */
export function checkShims(snap: ProjectSnapshot): Finding[] {
  const roots = new Map<string, string[]>();
  for (const rel of snap.missingShims) {
    const cut = rel.lastIndexOf('/');
    const root = cut < 0 ? rel : rel.slice(0, cut);
    roots.set(root, [...(roots.get(root) ?? []), ...(cut < 0 ? [] : [rel.slice(cut + 1)])]);
  }
  return [...roots].map(([where, skills]) => ({
    check: 'shim-missing',
    severity: 'warn' as const,
    where,
    problem:
      skills.length === 0
        ? 'Payo wrote this file so Claude Code reads AGENTS.md, and it is gone.'
        : 'Payo put a link to each skill here for a tool that reads only this folder. Some are gone.',
    fix: UPDATE,
    ...(skills.length > 0 ? { skills } : {}),
  }));
}

/** Paths a generated file names that were deleted from the project. */
export function checkPaths(snap: ProjectSnapshot): Finding[] {
  return snap.removedPaths.map(({ file, skill, paths }) => ({
    check: 'path-removed',
    severity: 'warn' as const,
    where: file,
    problem: `This file names paths that were deleted from the project: ${paths.join(', ')}.`,
    fix: 'Correct the paths, or delete the file, run `payo` and pick Update to write it again.',
    ...(skill ? { skills: [skill] } : {}),
  }));
}

/**
 * Facts detection reports differently from the last run. The baseline is what
 * detection said right after that run, not the answers: an answer the user set
 * against detection on purpose is not drift.
 */
export function checkStack(record: RunRecord, snap: ProjectSnapshot): Finding[] {
  const out: Finding[] = [];
  const taken = new Set(changedKeys(record.answers, updatedAnswers(record, snap.detected)));
  for (const key of changedKeys(record.detected, snap.detected)) {
    const before = record.detected[key];
    const now = snap.detected[key];
    const answer = record.answers[key];
    // Detection that now agrees with the answer the user gave is not drift.
    if (sameValue(answer, now)) continue;
    const what =
      before === undefined
        ? `Detection now finds ${key} = ${show(now)}. It found nothing at the last run.`
        : now === undefined
          ? `Detection no longer finds ${key} (it was ${show(before)}).`
          : `Detection now finds ${key} = ${show(now)}. It was ${show(before)}.`;
    const written = answer === undefined ? '' : ` The skills were written for ${show(answer)}.`;
    if (!taken.has(key)) {
      out.push({
        check: 'stack-drift',
        severity: 'info',
        where: key,
        problem: what + written,
        fix: 'Update keeps the answer you gave. If it is wrong now, run `payo` and pick Change answers.',
      });
      continue;
    }
    const { stale, added } = snap.effect(key);
    const does = [
      ...(stale.length > 0 ? [`regenerates ${stale.join(', ')}`] : []),
      ...(added.length > 0 ? [`offers ${added.join(', ')}`] : []),
    ];
    const affected = [...stale, ...added];
    out.push({
      check: 'stack-drift',
      severity: affected.length > 0 ? 'warn' : 'info',
      where: key,
      problem: what + written,
      fix:
        affected.length > 0
          ? `${UPDATE} It ${does.join(' and ')}.`
          : 'No skill is out of date because of it. Update takes in the new value.',
      ...(affected.length > 0 ? { skills: affected } : {}),
    });
  }
  return out;
}

const unquote = (s: string): string => s.replace(/^(["'])(.*)\1$/, '$2');

/**
 * The command a hook config runs for the check marked `payo:<name>`, in the form
 * the generator writes for each runner. Undefined when the marker is gone.
 */
function hookCommand(runner: string, text: string, name: string): string | undefined {
  const lines = text.split(/\r?\n/);
  const marker = new RegExp(`\\s*#\\s*payo:${escape(name)}\\s*$`);
  const at = lines.findIndex((l) => marker.test(l));
  if (at < 0) return undefined;
  if (runner === 'pre-commit') {
    for (const line of lines.slice(at + 1)) {
      if (/^\s*-\s/.test(line)) break;
      const entry = /^\s*entry:\s*(.*?)\s*$/.exec(line);
      if (entry) return unquote(entry[1]);
    }
    return '';
  }
  const own = lines[at].replace(marker, '').trim();
  return unquote(own.replace(/^(-\s*)?run:\s*/, '').replace(/\s*\|\|\s*exit 1$/, ''));
}

/** The hook runner changed, or Payo's checks are gone from its config. */
export function checkHooks(record: RunRecord, snap: ProjectSnapshot): Finding[] {
  const hooks = record.hooks;
  if (!hooks || !hooks.configPath) return [];
  if (snap.hookRunner !== hooks.runner) {
    return [
      {
        check: 'hook-runner',
        severity: 'warn',
        where: hooks.configPath,
        problem:
          snap.hookRunner === undefined
            ? `Payo wrote its checks for ${hooks.runner}, and no hook runner is found now.`
            : `Payo wrote its checks for ${hooks.runner}. The repo now uses ${snap.hookRunner}.`,
        fix: `${UPDATE} It writes the checks for the runner the repo uses now.`,
      },
    ];
  }
  const out: Finding[] = [];
  for (const c of hooks.checks) {
    const file = hookFile(hooks.runner, hooks.configPath, c.stage);
    const text = snap.read(file);
    const command = text === undefined ? undefined : hookCommand(hooks.runner, text, c.name);
    if (command === undefined) {
      out.push({
        check: 'hook-missing',
        severity: 'warn',
        where: file,
        problem: `Payo's ${c.name} check (${c.run}) is no longer in this file.`,
        fix: `${UPDATE} It adds the check again. Ignore this if you removed it on purpose.`,
      });
    } else if (command !== c.run) {
      out.push({
        check: 'hook-changed',
        severity: 'warn',
        where: file,
        problem: `Payo's ${c.name} check runs \`${command}\`. Payo wrote \`${c.run}\`.`,
        fix: `${UPDATE} It puts Payo's command back. Ignore this if you changed it on purpose.`,
      });
    }
  }
  return out;
}

/** Skills today's Payo would write differently, and ones it never offered. */
export function checkVersions(record: RunRecord, snap: ProjectSnapshot): Finding[] {
  const out: Finding[] = [];
  if (snap.outdatedSkills.length > 0) {
    const newer = compareVersions(snap.payoVersion, record.payoVersion) > 0;
    out.push(
      newer
        ? {
            check: 'payo-newer',
            severity: 'info',
            where: 'payo',
            problem: `Payo ${record.payoVersion} generated these skills. Payo ${snap.payoVersion} is installed and writes them differently.`,
            fix: `${UPDATE} It asks before it replaces a skill you edited.`,
            skills: snap.outdatedSkills,
          }
        : {
            check: 'skill-outdated',
            severity: 'warn',
            where: '.agents/skills',
            problem: 'The git hooks or scripts these skills describe have changed.',
            fix: UPDATE,
            skills: snap.outdatedSkills,
          },
    );
  }
  const known = knownSkills(record);
  const added = snap.applicableSkills.filter((id) => !known.has(id));
  if (added.length > 0) {
    out.push({
      check: 'skill-new',
      severity: 'info',
      where: '.agents/skills',
      problem: `This Payo can also generate: ${added.join(', ')}.`,
      fix: `${UPDATE} It offers them.`,
      skills: added,
    });
  }
  return out;
}

/** What can be checked from the files alone, when no record describes them. */
export function checkUnrecorded(snap: ProjectSnapshot): Finding[] {
  const found = snap.foundSkills;
  if (found.length === 0) {
    return [
      {
        check: 'no-record',
        severity: 'info',
        where: '.agents/payo.json',
        problem: 'There is no Payo record here, so there is nothing to compare against.',
        fix: 'Run `payo`. It writes the record at the end of the run.',
      },
    ];
  }
  const out: Finding[] = [
    {
      check: 'no-record',
      severity: 'info',
      where: '.agents/payo.json',
      problem: `There are ${found.length} Payo skills here and no Payo record, so doctor checked only the files.`,
      fix: 'Run `payo` to write a record, or commit `.agents/payo.json` if a teammate has it.',
    },
  ];
  for (const s of found.filter((x) => x.empty)) {
    out.push({
      check: 'skill-empty',
      severity: 'warn',
      where: s.file,
      problem: `The ${s.id} skill has no text after its frontmatter.`,
      fix: 'Restore the file from version control, or run `payo` to write it again.',
      skills: [s.id],
    });
  }
  if (snap.read('AGENTS.md') === undefined) {
    out.push({
      check: 'agents-missing',
      severity: 'warn',
      where: 'AGENTS.md',
      problem: 'There is no AGENTS.md. Tools lose the skills index.',
      fix: 'Run `payo`. It writes this file.',
    });
  }
  const older = found.filter((s) => s.version && compareVersions(snap.payoVersion, s.version) > 0);
  if (older.length > 0) {
    const versions = [...new Set(older.map((s) => s.version!))].sort(compareVersions);
    out.push({
      check: 'payo-newer',
      severity: 'info',
      where: 'payo',
      problem: `Payo ${versions.join(', ')} generated these skills. Payo ${snap.payoVersion} is installed.`,
      fix: 'Run `payo` to generate them again. It asks before it replaces files.',
      skills: older.map((s) => s.id),
    });
  }
  return [...out, ...checkPaths(snap)];
}

const ORDER: Record<Severity, number> = { error: 0, warn: 1, info: 2 };

/** Every static check, most severe first. */
export function runChecks(result: ReadRecordResult, snap: ProjectSnapshot): Finding[] {
  const bySeverity = (a: Finding, b: Finding): number => ORDER[a.severity] - ORDER[b.severity];
  if (result.status === 'missing') return checkUnrecorded(snap).sort(bySeverity);
  if (result.status === 'invalid') {
    return [
      {
        check: 'bad-record',
        severity: 'error',
        where: '.agents/payo.json',
        problem: `The record cannot be read: ${result.reason}.`,
        fix: 'Run `payo` to write a new record, or restore the file from version control.',
      },
    ];
  }
  const r = result.record;
  return [
    ...checkFiles(r, snap),
    ...checkShims(snap),
    ...checkPaths(snap),
    ...checkStack(r, snap),
    ...checkHooks(r, snap),
    ...checkVersions(r, snap),
  ].sort(bySeverity);
}
