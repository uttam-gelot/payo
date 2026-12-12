/**
 * Re-running Payo in a project that already has a run record.
 *
 * Instead of the full questionnaire, the user picks what they want:
 *   - Update: keep the answers, take in what detection now sees, regenerate
 *     only the skills that changed.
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
import type { RunRecord } from '../state/record';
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

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Answers for Update: the recorded answers, plus every fact detection now
 * reports differently, but only where the user had accepted what detection
 * said last time. An answer the user set against detection stays theirs.
 */
export function updatedAnswers(record: RunRecord, detected: Answers): Answers {
  const out: Answers = { ...record.answers };
  const keys = new Set([...Object.keys(record.detected), ...Object.keys(detected)]);
  for (const key of keys) {
    const before = record.detected[key];
    const now = detected[key];
    if (same(before, now)) continue;
    const accepted = before === undefined || same(record.answers[key], before);
    if (!accepted) continue;
    if (now === undefined) delete out[key];
    else out[key] = now;
  }
  return out;
}

/** Answer keys whose values differ between two answer sets. */
export function changedKeys(before: Answers, after: Answers): string[] {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys].filter((k) => !same(before[k], after[k])).sort();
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

export interface SkillFileState {
  /** Recorded skills whose file is gone. */
  missing: ReadonlySet<string>;
  /** Recorded skills whose file differs from what Payo wrote. */
  edited: ReadonlySet<string>;
}

export interface RegenPlan {
  regenerate: string[];
  keep: string[];
  /** Kept only because the user edited them, though their inputs changed. */
  keptEdited: string[];
}

/**
 * Which selected skills to regenerate and which to keep as they are.
 *
 * A skill is regenerated when it is new, its file is gone, an answer it depends
 * on changed, or a newer Payo is installed (newer templates). An edited skill
 * is always kept: the user's edit wins over a refresh they did not ask for.
 */
export function planRegeneration(
  record: RunRecord,
  selected: string[],
  changed: string[],
  files: SkillFileState,
  installedVersion: string,
): RegenPlan {
  const plan: RegenPlan = { regenerate: [], keep: [], keptEdited: [] };
  const newer = compareVersions(installedVersion, record.payoVersion) > 0;
  const sharedChanged = record.sharedInputs.some((k) => changed.includes(k));
  for (const id of selected) {
    const entry = record.skills[id];
    if (!entry || files.missing.has(id)) {
      plan.regenerate.push(id);
      continue;
    }
    const stale = sharedChanged || entry.inputs.some((k) => changed.includes(k));
    if (files.edited.has(id)) {
      if (stale) plan.keptEdited.push(id);
      else plan.keep.push(id);
      continue;
    }
    if (stale || newer) plan.regenerate.push(id);
    else plan.keep.push(id);
  }
  return plan;
}

/** Missing and edited recorded skills, from file hashes now. */
export function skillFileState(
  record: RunRecord,
  hash: (rel: string) => string | undefined,
): SkillFileState {
  const missing = new Set<string>();
  const edited = new Set<string>();
  for (const [id, entry] of Object.entries(record.skills)) {
    const now = hash(entry.file);
    if (now === undefined) missing.add(id);
    else if (now !== entry.sha256) edited.add(id);
  }
  return { missing, edited };
}
