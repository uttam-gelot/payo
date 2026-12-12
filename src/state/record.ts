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
import { HOOK_PLAN_KEY, type HookPlan } from '../generator/hookplan';
import { NATIVE_KEY } from '../generator/native';
import pkg from '../../package.json';

export const RECORD_PATH = '.agents/payo.json';
export const RECORD_SCHEMA = 1;

const FileEntry = z.object({ file: z.string(), sha256: z.string() });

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
    }),
  ),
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

/** sha256 of a project file, or undefined when it cannot be read. */
export function fileHash(rel: string, cwd: string = process.cwd()): string | undefined {
  try {
    return sha256(fs.readFileSync(path.join(cwd, rel), 'utf-8'));
  } catch {
    return undefined;
  }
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
  declinedSkills: string[];
  agentsMdPath?: string;
  hookPlan?: HookPlan;
  now?: Date;
  commit?: string;
}

/**
 * Build the record from what the run produced. A skill whose file is missing
 * (its agent run failed and no template filled in) is left out, so doctor
 * reports it as never generated rather than as deleted.
 */
export function buildRecord(input: RecordInput, cwd: string = process.cwd()): RunRecord {
  const skills: RunRecord['skills'] = {};
  for (const [id, file] of Object.entries(input.skillFiles)) {
    const hash = fileHash(file, cwd);
    if (hash === undefined) continue;
    skills[id] = { file, sha256: hash, inputs: input.inputs.skills[id] ?? [] };
  }
  const agentsHash = input.agentsMdPath ? fileHash(input.agentsMdPath, cwd) : undefined;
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
    sharedInputs: input.inputs.shared,
    declinedSkills: [...input.declinedSkills].sort(),
    ...(agentsHash && input.agentsMdPath
      ? { agentsMd: { file: input.agentsMdPath, sha256: agentsHash } }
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
