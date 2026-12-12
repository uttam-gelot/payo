/**
 * Write the run record at the end of a successful run. Kept apart from
 * ./record so the record module itself does not depend on the generator.
 */
import type { Answers } from '../questions/types';
import type { GenerationResult } from '../generator/types';
import { detectStack } from '../detect/index';
import { selectSkills } from '../generator/skills';
import { skillInputs } from '../generator/inputs';
import { planHooks } from '../generator/hookplan';
import { AGENTS_ENTRYPOINT, skillPath } from '../generator/universal';
import { buildRecord, headCommit, writeRecord, RECORD_PATH } from './record';

/**
 * Build and write `.agents/payo.json` for the run that just finished. Returns
 * the path written. `answers` are the answers generation used.
 */
export function saveRunRecord(
  answers: Answers,
  result: GenerationResult,
  cwd: string = process.cwd(),
): string {
  const selected = selectSkills(answers).map((s) => s.id);
  const unfiltered: Answers = { ...answers };
  delete unfiltered.skillSelection;
  const declined = selectSkills(unfiltered)
    .map((s) => s.id)
    .filter((id) => !selected.includes(id));
  const plan = result.hookPlan ?? planHooks(answers, cwd);
  const record = buildRecord(
    {
      answers,
      mode: result.mode,
      detected: detectStack(cwd).answers,
      skillFiles: Object.fromEntries(selected.map((id) => [id, skillPath(id)])),
      inputs: skillInputs(answers, cwd, plan),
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
