/**
 * Which answers each generated skill depends on.
 *
 * Worked out from the generator itself, not from the agent: each answer is
 * removed in turn, and a skill whose own prompt part changes (or which stops
 * applying) depends on it. The result is exact for the code paths these answers
 * take, and it is what lets `payo doctor` name the skills a changed fact
 * affects.
 *
 * Context every skill gets (the tech stack, the shared facts) is tracked
 * separately as `shared`: a change there touches every skill a little, which is
 * a different message from "this skill is stale".
 */
import type { Answers } from '../questions/types';
import { skillPromptParts } from './index';
import { HOOK_PLAN_KEY, planHooks, type HookPlan } from './hookplan';
import { NATIVE_KEY } from './native';

/**
 * Keys never reported as an input. The hook plan and native-support probe are
 * recomputed on every run, and `existingHooks` is re-detected. `skillSelection`
 * only changes the ownership map every skill shares, so it would mark every
 * skill as depending on it.
 */
export const NON_INPUT_KEYS: ReadonlySet<string> = new Set([
  HOOK_PLAN_KEY,
  NATIVE_KEY,
  'skillSelection',
  'existingHooks',
]);

export interface SkillInputs {
  /** Skill id → sorted answer keys its own prompt part depends on. */
  skills: Record<string, string[]>;
  /** Sorted answer keys the context shared by every skill depends on. */
  shared: string[];
}

export function skillInputs(
  answers: Answers,
  cwd: string = process.cwd(),
  plan: HookPlan = planHooks(answers, cwd),
): SkillInputs {
  const base = skillPromptParts(answers, cwd, plan);
  const skills = new Map<string, string[]>([...base.specific.keys()].map((id) => [id, []]));
  const shared: string[] = [];
  for (const key of Object.keys(answers).sort()) {
    if (NON_INPUT_KEYS.has(key)) continue;
    const without: Answers = { ...answers };
    delete without[key];
    const changed = skillPromptParts(without, cwd, plan);
    if (changed.shared !== base.shared) shared.push(key);
    for (const [id, part] of base.specific) {
      if (changed.specific.get(id) !== part) skills.get(id)!.push(key);
    }
  }
  return { skills: Object.fromEntries(skills), shared };
}
