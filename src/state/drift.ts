/**
 * What has changed since the run a record describes, and which skills that
 * makes out of date. `payo doctor` and Update both decide with these functions,
 * so doctor never reports a skill that Update would leave alone.
 */
import type { Answers } from '../questions/types';
import type { DetectionResult } from '../detect/types';
import { findQuestion } from '../questions/engine';
import { flow } from '../questions/flow';
import { answerLabel } from '../questions/recommend';
import { skillPromptParts } from '../generator/index';
import { planHooks } from '../generator/hookplan';
import { NATIVE_KEY } from '../generator/native';
import { sha256, type RunRecord } from './record';

function normalize(v: unknown): unknown {
  if (Array.isArray(v)) {
    return v
      .map(normalize)
      .map((x) => [JSON.stringify(x), x] as const)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([, x]) => x);
  }
  if (v && typeof v === 'object') {
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, x]) => [k, normalize(x)]),
    );
  }
  return v;
}

/** Compare two answer values of any shape. The order of a list does not matter. */
export function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(normalize(a)) === JSON.stringify(normalize(b));
}

/** Answer keys whose values differ between two answer sets. */
export function changedKeys(before: Answers, after: Answers): string[] {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys].filter((k) => !sameValue(before[k], after[k])).sort();
}

/**
 * Detection's answers, with the ones it cannot be sure of replaced by what the
 * last run saw. A shallow clone holds one commit and one branch, which says
 * nothing about the project's conventions, so a first run there records nothing.
 */
export function settledDetection(detection: DetectionResult, record?: RunRecord): Answers {
  const out: Answers = { ...detection.answers };
  for (const key of detection.uncertain ?? []) {
    if (record && key in record.detected) out[key] = record.detected[key];
    else delete out[key];
  }
  return out;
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
    if (sameValue(before, now)) continue;
    const accepted = before === undefined || sameValue(record.answers[key], before);
    if (!accepted) continue;
    if (now === undefined) delete out[key];
    else out[key] = now;
  }
  return out;
}

/**
 * Hash of the part of each applicable skill's prompt that only that skill gets.
 * A skill is out of date when this hash changes: the answers it uses changed, or
 * a new Payo asks for something else. Neither the version string nor the other
 * skills are part of it.
 *
 * `existingHooks` is what detection sees now. Payo's own hooks change the hook
 * plan once they are written, so the hash is always taken against the repo as
 * the next run will find it.
 */
export function promptHashes(
  answers: Answers,
  existingHooks: unknown,
  cwd: string = process.cwd(),
): Map<string, string> {
  const base: Answers = { ...answers };
  delete base.skillSelection;
  delete base[NATIVE_KEY];
  delete base.existingHooks;
  if (existingHooks) base.existingHooks = existingHooks;
  const { specific } = skillPromptParts(base, cwd, planHooks(base, cwd));
  return new Map([...specific].map(([id, text]) => [id, sha256(text)]));
}

/** An answer longer than this is prose, not a name a skill would repeat. */
const NAME_WORDS = 4;

/** `all` when the old value is not a name that can be looked up in a skill. */
function oldNames(
  key: string,
  before: unknown,
  after: unknown,
  answers: Answers,
): string[] | 'all' {
  if (before === undefined || before === null || before === '' || before === 'none') return [];
  const kept = new Set(Array.isArray(after) ? after.map(String) : []);
  const values = (Array.isArray(before) ? before : [before]) as unknown[];
  if (values.some((v) => typeof v !== 'string')) return 'all';
  const question = findQuestion(flow, answers, key);
  const names: string[] = [];
  for (const value of values as string[]) {
    if (kept.has(value) || value === 'none') continue;
    if (value.trim().split(/\s+/).length > NAME_WORDS) return 'all';
    names.push(value);
    // "Next.js (App Router)" is written as "Next.js" in prose.
    if (question) names.push(answerLabel(question, value, answers).replace(/\s*\(.*$/, ''));
  }
  return names;
}

/** True when `text` contains `name` as a word, ignoring case and separators. */
export function mentions(text: string, name: string): boolean {
  const parts = name.split(/[\s._-]+/).filter(Boolean);
  if (parts.length === 0) return false;
  const pattern = parts.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\s._-]*');
  return new RegExp(`(?<![A-Za-z0-9])${pattern}(?![A-Za-z0-9])`, 'i').test(text);
}

/**
 * True when a fact every skill is given has changed and this skill's text still
 * names the old value. Most skills never repeat a shared fact, and those stay
 * right when it changes.
 */
export function namesOldValue(
  record: RunRecord,
  after: Answers,
  key: string,
  text: string,
): boolean {
  if (!record.sharedInputs.includes(key)) return false;
  const names = oldNames(key, record.answers[key], after[key], record.answers);
  return names === 'all' || names.some((n) => mentions(text, n));
}

/** What one changed answer does to the skills, for doctor. */
export interface KeyEffect {
  /** Recorded skills that are out of date because of it. */
  stale: string[];
  /** Skills that apply because of it and were never offered. */
  added: string[];
}

export function effectOf(
  record: RunRecord,
  after: Answers,
  key: string,
  existingHooks: unknown,
  read: (rel: string) => string | undefined,
  cwd: string = process.cwd(),
): KeyEffect {
  const only: Answers = { ...record.answers };
  if (after[key] === undefined) delete only[key];
  else only[key] = after[key];
  const before = promptHashes(record.answers, existingHooks, cwd);
  const now = promptHashes(only, existingHooks, cwd);
  const known = knownSkills(record);
  return {
    stale: Object.entries(record.skills)
      .filter(
        ([id, entry]) =>
          before.get(id) !== now.get(id) ||
          namesOldValue(record, only, key, read(entry.file) ?? ''),
      )
      .map(([id]) => id),
    added: [...now.keys()].filter((id) => !before.has(id) && !known.has(id)),
  };
}

/** Skills the last run generated, tried to generate, or was told not to. */
export function knownSkills(record: RunRecord): Set<string> {
  return new Set([
    ...Object.keys(record.skills),
    ...(record.failedSkills ?? []),
    ...record.declinedSkills,
  ]);
}
