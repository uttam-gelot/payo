/**
 * Write the run record at the end of a run. Kept apart from ./record so the
 * record module itself does not depend on the generator.
 */
import type { Answers } from '../questions/types';
import type { GenerationResult } from '../generator/types';
import { detectStack } from '../detect/index';
import { selectSkills } from '../generator/skills';
import { skillInputs } from '../generator/inputs';
import { planHooks } from '../generator/hookplan';
import { SHIM_TOOLS } from '../generator/shims';
import { AGENTS_ENTRYPOINT, CLAUDE_SHIM, skillPath } from '../generator/universal';
import { promptHashes, settledDetection } from './drift';
import {
  buildRecord,
  headCommit,
  readRecord,
  recordableAnswers,
  writeRecord,
  RECORD_PATH,
} from './record';

/** The skills a re-run left alone on purpose, and which of those are out of date. */
export interface KeptSkills {
  kept: readonly string[];
  stale: readonly string[];
}

/** Written for a tool that does not read the universal layout by itself. */
function isShim(rel: string): boolean {
  return (
    rel === CLAUDE_SHIM || Object.values(SHIM_TOOLS).some((root) => rel.startsWith(`${root}/`))
  );
}

/**
 * Build and write `.agents/payo.json` for the run that just finished. Returns
 * the path written. `answers` are the answers generation used.
 */
export function saveRunRecord(
  answers: Answers,
  result: GenerationResult,
  cwd: string = process.cwd(),
  rerun: KeptSkills = { kept: [], stale: [] },
): string {
  const selected = selectSkills(answers).map((s) => s.id);
  const unfiltered: Answers = { ...answers };
  delete unfiltered.skillSelection;
  const declined = selectSkills(unfiltered)
    .map((s) => s.id)
    .filter((id) => !selected.includes(id));
  const plan = result.hookPlan ?? planHooks(answers, cwd);
  const found = readRecord(cwd);
  const previous = found.status === 'ok' ? found.record : undefined;
  const detection = detectStack(cwd);
  const failed = result.outcomes.filter((o) => o.failed);
  const record = buildRecord(
    {
      answers,
      mode: result.mode,
      detected: settledDetection(detection, previous),
      skillFiles: Object.fromEntries(selected.map((id) => [id, skillPath(id)])),
      inputs: skillInputs(answers, cwd, plan),
      promptHashes: promptHashes(recordableAnswers(answers), detection.hooks, cwd),
      templates: new Set(result.outcomes.filter((o) => o.wrote === 'template').map((o) => o.id)),
      kept: new Set([...rerun.kept, ...failed.filter((o) => !o.wrote).map((o) => o.id)]),
      stale: new Set(rerun.stale),
      failed: failed.map((o) => o.id),
      previous,
      shims: result.files.filter(isShim),
      declinedSkills: declined,
      agentsMdPath: result.files.includes(AGENTS_ENTRYPOINT) ? AGENTS_ENTRYPOINT : undefined,
      hookPlan: plan,
      commit: headCommit(cwd),
    },
    cwd,
  );
  writeRecord(record, cwd);
  return RECORD_PATH;
}
