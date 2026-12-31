/**
 * The run record: `.agents/payo.json`.
 *
 * Written at the end of every successful run. It holds what Payo generated and
 * what it was generated from, so `payo doctor` can tell later what has drifted
 * without asking the agent.
 *
 * Payo never commits this file and never adds it to an ignore file. The user
 * decides what to do with it.
 */
import fs from 'fs';
import path from 'path';
import { createHash } from 'crypto';
import { execFileSync } from 'child_process';
import { z } from 'zod';
import type { Answers } from '../questions/types';
import { writeFileAtomic } from '../fsutil';
import { normalizeMarkdown } from '../markdown';
import { HOOK_PLAN_KEY, type HookPlan } from '../generator/hookplan';
import { NATIVE_KEY } from '../generator/native';
import pkg from '../../package.json';

export const RECORD_PATH = '.agents/payo.json';
export const RECORD_SCHEMA = 1;

const FileEntry = z.object({
  file: z.string(),
  /** Hash of the file as Payo last wrote it. A different hash now is an edit. */
  sha256: z.string(),
  /** Hash of the same text without formatting, so a formatter run is not an edit. */
  textSha256: z.string().optional(),
});

export const RecordSchema = z.object({
  schema: z.literal(RECORD_SCHEMA),
  payoVersion: z.string(),
  generatedAt: z.string(),
  /** HEAD when the run finished, if the project is a git repository. */
  commit: z.string().optional(),
  mode: z.enum(['ai', 'static']),
  /** The answers the files were generated from (internal keys removed). */
  answers: z.record(z.string(), z.unknown()),
  /** What stack detection reported right after the run: the drift baseline. */
  detected: z.record(z.string(), z.unknown()),
  skills: z.record(
    z.string(),
    FileEntry.extend({
      /** Answer keys this skill's own prompt depends on. */
      inputs: z.array(z.string()),
      /** Hash of the prompt part only this skill gets (see ./drift). */
      promptHash: z.string().optional(),
      /** Payo wrote it from a template, not the agent. */
      template: z.boolean().optional(),
      /** What it describes changed, and the user kept their own edit. */
      stale: z.boolean().optional(),
    }),
  ),
  /** Skills whose last agent run failed. The next Update tries them again. */
  failedSkills: z.array(z.string()).optional(),
  /** `CLAUDE.md` and the skill links this run wrote for tools that need them. */
  shims: z.array(z.string()).optional(),
  /** Answer keys the context shared by every skill depends on. */
  sharedInputs: z.array(z.string()),
  /** Skills that applied to these answers but the user did not select. */
  declinedSkills: z.array(z.string()),
  agentsMd: FileEntry.optional(),
  hooks: z
    .object({
      runner: z.string(),
      configPath: z.string().optional(),
      checks: z.array(z.object({ name: z.string(), run: z.string(), stage: z.string() })),
    })
    .optional(),
});

export type RunRecord = z.infer<typeof RecordSchema>;

/** Answer keys that are run-time state, not facts about the project. */
const INTERNAL_KEYS: ReadonlySet<string> = new Set([
  HOOK_PLAN_KEY,
  NATIVE_KEY,
  'existingHooks',
  'skillSelection',
]);

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/** Text of a project file, or undefined when it cannot be read. */
export function readText(rel: string, cwd: string = process.cwd()): string | undefined {
  try {
    return fs.readFileSync(path.join(cwd, rel), 'utf-8');
  } catch {
    return undefined;
  }
}

type FileEntryValue = z.infer<typeof FileEntry>;

function fileEntry(file: string, text: string): FileEntryValue {
  return { file, sha256: sha256(text), textSha256: sha256(normalizeMarkdown(text)) };
}

/**
 * True when `text` is no longer what Payo wrote, formatting aside. A record from
 * before `textSha256` can only be compared byte for byte.
 */
export function isEdited(entry: FileEntryValue, text: string): boolean {
  if (sha256(text) === entry.sha256) return false;
  return entry.textSha256 === undefined || sha256(normalizeMarkdown(text)) !== entry.textSha256;
}

/** True when a recorded skill came from a template, so another may replace it. */
export function isTemplate(record: RunRecord, id: string): boolean {
  const entry = record.skills[id];
  if (!entry) return false;
  // Records from before the flag only say how the whole run was written.
  return entry.template ?? (entry.promptHash === undefined && record.mode === 'static');
}

export function headCommit(cwd: string = process.cwd()): string | undefined {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .toString()
      .trim();
  } catch {
    return undefined;
  }
}

/** The answers worth keeping: internal keys removed. */
export function recordableAnswers(answers: Answers): Answers {
  return Object.fromEntries(Object.entries(answers).filter(([k]) => !INTERNAL_KEYS.has(k)));
}

export interface RecordInput {
  answers: Answers;
  mode: 'ai' | 'static';
  detected: Answers;
  /** Skill id → its file path, for the skills this run selected. */
  skillFiles: Record<string, string>;
  inputs: { skills: Record<string, string[]>; shared: string[] };
  /** Skill id → prompt hash, from `promptHashes`. */
  promptHashes?: ReadonlyMap<string, string>;
  /** Skills written from a template. */
  templates?: ReadonlySet<string>;
  /** Skills this run did not write: kept on purpose, or left as they were by a failed run. */
  kept?: ReadonlySet<string>;
  /** The kept skills that are out of date. */
  stale?: ReadonlySet<string>;
  /** Skills whose agent run failed. */
  failed?: readonly string[];
  /** The record this run started from. */
  previous?: RunRecord;
  shims?: string[];
  declinedSkills: string[];
  agentsMdPath?: string;
  hookPlan?: HookPlan;
  now?: Date;
  commit?: string;
}

/**
 * Build the record from what the run produced. A skill whose file is missing
 * (its agent run failed) is left out of `skills`, so doctor reports it as
 * failed rather than as deleted.
 *
 * A skill this run did not write keeps its previous entry. Its hash must stay
 * the hash of what Payo wrote: hashing the file on disk would record the user's
 * edit as Payo's own text, and the next Update would overwrite it.
 */
export function buildRecord(input: RecordInput, cwd: string = process.cwd()): RunRecord {
  const skills: RunRecord['skills'] = {};
  const failed = new Set(input.failed);
  for (const [id, file] of Object.entries(input.skillFiles)) {
    const text = readText(file, cwd);
    if (text === undefined) continue;
    const previous = input.previous?.skills[id];
    const promptHash = input.promptHashes?.get(id);
    const current = {
      inputs: input.inputs.skills[id] ?? [],
      ...(promptHash ? { promptHash } : {}),
    };
    if (input.kept?.has(id)) {
      // Without an entry the file is the user's own, not one Payo wrote.
      if (!previous) continue;
      const { stale: wasStale, ...rest } = previous;
      // Spelled out, because a record without the flag is read through `mode`,
      // and `mode` describes this run from now on.
      const entry = { ...rest, template: isTemplate(input.previous!, id) };
      if (input.stale?.has(id)) skills[id] = { ...entry, stale: true };
      else if (failed.has(id)) skills[id] = { ...entry, ...(wasStale ? { stale: true } : {}) };
      else skills[id] = { ...entry, ...current };
      continue;
    }
    skills[id] = {
      ...fileEntry(file, text),
      ...current,
      ...(input.templates?.has(id) ? { template: true } : {}),
    };
  }
  const agentsText = input.agentsMdPath ? readText(input.agentsMdPath, cwd) : undefined;
  const plan = input.hookPlan;
  return {
    schema: RECORD_SCHEMA,
    payoVersion: pkg.version,
    generatedAt: (input.now ?? new Date()).toISOString(),
    ...(input.commit ? { commit: input.commit } : {}),
    mode: input.mode,
    answers: recordableAnswers(input.answers),
    detected: recordableAnswers(input.detected),
    skills,
    ...(failed.size > 0 ? { failedSkills: [...failed].sort() } : {}),
    ...(input.shims && input.shims.length > 0 ? { shims: [...input.shims].sort() } : {}),
    sharedInputs: input.inputs.shared,
    declinedSkills: [...input.declinedSkills].sort(),
    ...(agentsText !== undefined && input.agentsMdPath
      ? { agentsMd: fileEntry(input.agentsMdPath, agentsText) }
      : {}),
    ...(plan && !plan.readOnly
      ? {
          hooks: {
            runner: plan.runner,
            ...(plan.configPath ? { configPath: plan.configPath } : {}),
            checks: plan.write.map((c) => ({ name: c.name, run: c.run, stage: c.stage })),
          },
        }
      : {}),
  };
}

export function writeRecord(record: RunRecord, cwd: string = process.cwd()): void {
  writeFileAtomic(path.join(cwd, RECORD_PATH), JSON.stringify(record, null, 2) + '\n');
}

export type ReadRecordResult =
  | { status: 'ok'; record: RunRecord }
  | { status: 'missing' }
  | { status: 'invalid'; reason: string };

export function readRecord(cwd: string = process.cwd()): ReadRecordResult {
  const file = path.join(cwd, RECORD_PATH);
  if (!fs.existsSync(file)) return { status: 'missing' };
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf-8'));
  } catch (err) {
    return { status: 'invalid', reason: `not valid JSON (${(err as Error).message})` };
  }
  const parsed = RecordSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      status: 'invalid',
      reason: issue ? `${issue.path.join('.') || 'root'}: ${issue.message}` : 'schema mismatch',
    };
  }
  return { status: 'ok', record: parsed.data };
}
