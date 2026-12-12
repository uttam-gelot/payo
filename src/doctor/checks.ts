/**
 * `payo doctor` static checks.
 *
 * Pure functions: they compare the run record with a snapshot of the project
 * taken now (fresh detection, file hashes, hook config text) and return
 * findings. Nothing here reads the disk or runs the agent, so every check is
 * testable with plain objects.
 *
 * Doctor flags a skill Payo generated that is now missing. It never flags a
 * skill the user added: those are not Payo's to judge.
 */
import type { Answers } from '../questions/types';
import type { ReadRecordResult, RunRecord } from '../state/record';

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

/** What the checks compare the record against, gathered by the caller. */
export interface ProjectSnapshot {
  /** Stack detection answers now. */
  detected: Answers;
  /** The hook runner detection sees now, if any. */
  hookRunner?: string;
  /** sha256 of a project file, undefined when the file is missing. */
  hash: (rel: string) => string | undefined;
  /** Text of a project file, undefined when the file is missing. */
  read: (rel: string) => string | undefined;
  /** Ids of the skills the recorded answers select with today's Payo. */
  applicableSkills: string[];
  /** The installed Payo version. */
  payoVersion: string;
}

const UPDATE = 'Run `payo` and pick Update.';

/** Stable JSON for comparing answer values of any shape. */
function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(normalize(a)) === JSON.stringify(normalize(b));
}

function normalize(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(normalize).sort();
  if (v && typeof v === 'object') {
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, x]) => [k, normalize(x)]),
    );
  }
  return v;
}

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

/** Missing and edited files Payo generated. */
export function checkFiles(record: RunRecord, snap: ProjectSnapshot): Finding[] {
  const out: Finding[] = [];
  for (const [id, entry] of Object.entries(record.skills)) {
    const now = snap.hash(entry.file);
    if (now === undefined) {
      out.push({
        check: 'skill-missing',
        severity: 'error',
        where: entry.file,
        problem: `Payo generated the ${id} skill, and its file is gone.`,
        fix: UPDATE,
        skills: [id],
      });
    } else if (now !== entry.sha256) {
      out.push({
        check: 'skill-edited',
        severity: 'info',
        where: entry.file,
        problem: `The ${id} skill was edited after Payo wrote it.`,
        fix: 'Nothing to do if the edit was on purpose. Update keeps edited skills.',
        skills: [id],
      });
    }
  }
  if (record.agentsMd) {
    const now = snap.hash(record.agentsMd.file);
    if (now === undefined) {
      out.push({
        check: 'agents-missing',
        severity: 'error',
        where: record.agentsMd.file,
        problem: 'Payo generated this file, and it is gone. Tools lose the skills index.',
        fix: UPDATE,
      });
    } else if (now !== record.agentsMd.sha256) {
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

/**
 * Facts detection reports differently from the last run. The baseline is what
 * detection said right after that run, not the answers: an answer the user set
 * against detection on purpose is not drift.
 */
export function checkStack(record: RunRecord, snap: ProjectSnapshot): Finding[] {
  const out: Finding[] = [];
  const keys = new Set([...Object.keys(record.detected), ...Object.keys(snap.detected)]);
  const skillIds = Object.keys(record.skills);
  for (const key of [...keys].sort()) {
    const before = record.detected[key];
    const now = snap.detected[key];
    if (same(before, now)) continue;
    // Detection that now agrees with the answer the user gave is not drift.
    if (same(record.answers[key], now)) continue;
    const affected = record.sharedInputs.includes(key)
      ? skillIds
      : skillIds.filter((id) => record.skills[id].inputs.includes(key));
    const what =
      before === undefined
        ? `Detection now finds ${key} = ${show(now)}. It found nothing at the last run.`
        : now === undefined
          ? `Detection no longer finds ${key} (it was ${show(before)}).`
          : `Detection now finds ${key} = ${show(now)}. It was ${show(before)}.`;
    const written =
      record.answers[key] === undefined
        ? ''
        : ` The skills were written for ${show(record.answers[key])}.`;
    out.push({
      check: 'stack-drift',
      severity: affected.length > 0 ? 'warn' : 'info',
      where: key,
      problem: what + written,
      fix:
        affected.length > 0
          ? `${UPDATE} It regenerates the skills that use ${key}.`
          : 'No generated skill uses this fact. Nothing to do.',
      ...(affected.length > 0 ? { skills: affected } : {}),
    });
  }
  return out;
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
    const marked = text !== undefined && new RegExp(`payo:${escape(c.name)}\\s*$`, 'm').test(text);
    if (!marked) {
      out.push({
        check: 'hook-missing',
        severity: 'warn',
        where: file,
        problem: `Payo's ${c.name} check (${c.run}) is no longer in this file.`,
        fix: `${UPDATE} If you removed it on purpose, pick "leave my hooks alone" when Payo asks.`,
      });
    }
  }
  return out;
}

/** Newer templates, and skills today's Payo would add that were never offered. */
export function checkVersions(record: RunRecord, snap: ProjectSnapshot): Finding[] {
  const out: Finding[] = [];
  if (compareVersions(snap.payoVersion, record.payoVersion) > 0) {
    out.push({
      check: 'payo-newer',
      severity: 'info',
      where: 'payo',
      problem: `Payo ${record.payoVersion} generated these files. Payo ${snap.payoVersion} is installed.`,
      fix: 'Run `payo` and pick Update to use the newer templates. Edited skills are kept.',
    });
  }
  const known = new Set([...Object.keys(record.skills), ...record.declinedSkills]);
  const added = snap.applicableSkills.filter((id) => !known.has(id));
  if (added.length > 0) {
    out.push({
      check: 'skill-new',
      severity: 'info',
      where: '.agents/skills',
      problem: `This Payo can also generate: ${added.join(', ')}.`,
      fix: 'Run `payo` and pick "Add or remove skills" if you want them.',
      skills: added,
    });
  }
  return out;
}

const ORDER: Record<Severity, number> = { error: 0, warn: 1, info: 2 };

/** Every static check, most severe first. */
export function runChecks(result: ReadRecordResult, snap: ProjectSnapshot): Finding[] {
  if (result.status === 'missing') {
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
    ...checkStack(r, snap),
    ...checkHooks(r, snap),
    ...checkVersions(r, snap),
  ].sort((a, b) => ORDER[a.severity] - ORDER[b.severity]);
}
