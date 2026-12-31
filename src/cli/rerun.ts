/**
 * Re-running Payo in a project that already has a run record.
 *
 * Instead of the full questionnaire, the user picks what they want:
 *   - Update: keep the answers, take in what detection now sees, show what is out
 *     of date, and regenerate only that.
 *   - Change answers: review and edit the recorded answers, then regenerate the
 *     skills those answers feed.
 *   - Add or remove skills: pick the skill set again; only new skills are
 *     generated.
 *   - Start over: the full questionnaire, as on a first run.
 *
 * The functions here are pure, so each mode's plan is testable without prompts.
 */
import { select } from '@clack/prompts';
import type { Answers } from '../questions/types';
import type { Session } from '../state/index';
import { isEdited, isTemplate, type RunRecord } from '../state/record';
import { changedKeys, knownSkills, namesOldValue } from '../state/drift';
import { guardCancel } from '../questions/runner';
import { compareVersions } from '../doctor/checks';

export type RerunMode = 'update' | 'answers' | 'skills' | 'fresh';

type SelectPrompt = (opts: {
  message: string;
  options: { value: string; label: string; hint?: string }[];
}) => Promise<string | symbol>;

export async function confirmRerunMode(
  record: RunRecord,
  ask: SelectPrompt = select,
): Promise<RerunMode> {
  const when = record.generatedAt.slice(0, 10);
  const value = await ask({
    message: `Payo ${record.payoVersion} set this project up on ${when}. What do you want to do?`,
    options: [
      {
        value: 'update',
        label: 'Update',
        hint: 'keep your answers, regenerate only what changed',
      },
      { value: 'answers', label: 'Change answers', hint: 'review and edit the saved answers' },
      { value: 'skills', label: 'Add or remove skills' },
      { value: 'fresh', label: 'Start over', hint: 'answer every question again' },
    ],
  });
  guardCancel(value);
  return value as RerunMode;
}

/**
 * A session that starts from the recorded answers. Every recorded answer is
 * marked answered, so the questionnaire asks only questions this Payo version
 * added since. `existingHooks` is re-detected, never taken from the record.
 */
export function seedFromRecord(
  base: Session,
  answers: Answers,
  existingHooks: unknown,
  skillSelection?: string[],
): Session {
  const seeded: Answers = { ...answers };
  if (existingHooks) seeded.existingHooks = existingHooks;
  if (skillSelection) seeded.skillSelection = skillSelection;
  return {
    ...base,
    answers: seeded,
    answered: Object.keys(seeded),
    generated: [],
  };
}

/** The skills to preselect: the recorded ones, plus new ones the user never declined. */
export function initialSkills(record: RunRecord, applicable: string[]): string[] {
  const declined = new Set(record.declinedSkills);
  return applicable.filter((id) => id in record.skills || !declined.has(id));
}

/**
 * Update's skill set: the skills the last run generated or tried to, plus the
 * ones that apply now and were never offered. A declined skill is neither.
 */
export function updateSkills(
  record: RunRecord,
  applicable: string[],
): { have: string[]; fresh: string[] } {
  const known = knownSkills(record);
  const failed = new Set(record.failedSkills);
  return {
    have: applicable.filter((id) => id in record.skills || failed.has(id)),
    fresh: applicable.filter((id) => !known.has(id)),
  };
}

export interface RegenPlan {
  /** Recorded skills to write again: out of date, failed last time, or deleted. */
  regenerate: string[];
  /** Skills this project does not have yet. */
  added: string[];
  /** Up to date, or changed by nothing but the user. */
  keep: string[];
  /** Out of date, but the user edited them: their call. */
  editedStale: string[];
}

export interface RegenContext {
  /** The answers this run generates from. */
  answers: Answers;
  /** Prompt hash per applicable skill for those answers (`promptHashes`). */
  hashes: ReadonlyMap<string, string>;
  /** Text of a project file, or undefined when it is gone. */
  read(rel: string): string | undefined;
  installedVersion: string;
  /** The agent CLI can run, so it can replace a template with real guidance. */
  agentAvailable: boolean;
}

/**
 * Which selected skills to write and which to leave.
 *
 * A skill is out of date when the prompt it would be generated from has changed,
 * or when a fact every skill shares has changed and its text still names the old
 * value. A new Payo version alone changes nothing: only skills whose prompt it
 * reworded are out of date. Records from before prompt hashes cannot tell, so a
 * newer Payo refreshes their skills once.
 */
export function planRegeneration(
  record: RunRecord,
  selected: string[],
  ctx: RegenContext,
): RegenPlan {
  const plan: RegenPlan = { regenerate: [], added: [], keep: [], editedStale: [] };
  const changed = changedKeys(record.answers, ctx.answers);
  const failed = new Set(record.failedSkills);
  const newer = compareVersions(ctx.installedVersion, record.payoVersion) > 0;
  for (const id of selected) {
    const entry = record.skills[id];
    if (!entry) {
      (failed.has(id) ? plan.regenerate : plan.added).push(id);
      continue;
    }
    const text = ctx.read(entry.file);
    if (text === undefined) {
      plan.regenerate.push(id);
      continue;
    }
    const promptChanged =
      entry.promptHash === undefined
        ? newer || entry.inputs.some((k) => changed.includes(k))
        : entry.promptHash !== ctx.hashes.get(id);
    const stale =
      entry.stale === true ||
      failed.has(id) ||
      promptChanged ||
      (ctx.agentAvailable && isTemplate(record, id)) ||
      changed.some((k) => namesOldValue(record, ctx.answers, k, text));
    if (!stale) plan.keep.push(id);
    else if (isEdited(entry, text)) plan.editedStale.push(id);
    else plan.regenerate.push(id);
  }
  return plan;
}

/** What the user is shown before anything is written. */
export function previewLines(
  plan: RegenPlan,
  extra: { backups: string[]; leftover: string[] },
): string[] {
  const line = (label: string, ids: string[]): string[] =>
    ids.length > 0 ? [`• ${label}: ${ids.join(', ')}`] : [];
  return [
    ...line('Regenerate', plan.regenerate),
    ...line('Add', plan.added),
    ...line('Keep', plan.keep),
    ...line('Keep your edits, though out of date', plan.editedStale),
    ...line('No longer applies, Payo asks before it deletes', extra.leftover),
    ...line('Save a copy before replacing', extra.backups),
  ];
}
