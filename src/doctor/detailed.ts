/**
 * The opt-in detailed check: the user's agent reads the generated skills and
 * the code, and reports where a skill no longer matches the project. Static
 * checks see facts Payo recorded; this sees what the skills actually say.
 *
 * The agent gets no way to write: each provider runs it with read-only flags,
 * and its answer on stdout is the report.
 */
import { stripVTControlCharacters } from 'util';
import type { AiProvider } from '../generator/types';
import { runAgent, type AgentResult } from '../generator/agent';
import type { Finding } from './checks';

/** The provider's agent set up to read only, or undefined when it has no such mode. */
export function readOnlyRunner(provider: AiProvider): AiProvider['agent'] {
  const agent = provider.agent;
  if (!agent?.buildReadOnlyArgs) return undefined;
  return { ...agent, buildArgs: agent.buildReadOnlyArgs };
}

export function buildDetailedPrompt(files: string[], findings: Finding[]): string {
  const known =
    findings.length === 0
      ? 'The static checks found nothing.'
      : findings.map((f) => `- ${f.where}: ${f.problem}`).join('\n');
  return [
    'You are checking whether the AI guidance files in this repository still match the code.',
    '',
    'Files to check:',
    ...files.map((f) => `- ${f}`),
    '',
    'For each file, read it, then read the code it describes. Look for guidance that is now wrong:',
    '- commands, scripts or tools that no longer exist or have changed',
    '- paths, folders or modules that moved or were removed',
    '- libraries or frameworks the code no longer uses, or new ones the guidance does not mention',
    '- conventions the guidance states that the code consistently does differently',
    '',
    'Static checks already reported these, so do not repeat them:',
    known,
    '',
    'Rules:',
    '- Do not change or create any file. You have read access only.',
    'Use only your tools for reading, listing and searching files. Do not run shell commands. They are blocked, and trying one ends the check without a report.',
    '- Your final answer is the report. Write nothing before or after it.',
    '- Report only problems you confirmed in the code. Cite the file and line for each.',
    '- Use this format for each problem:',
    '',
    '  ### <guidance file>',
    '  - Problem: <what the guidance says, and what the code does instead>',
    '  - Evidence: <file:line>',
    '  - Fix: <the change to make to the guidance>',
    '',
    '- If you find nothing, answer exactly "No problems found."',
  ].join('\n');
}

/** The report in the agent's answer, or undefined when the run gave none. */
export function reportFrom(run: AgentResult): string | undefined {
  if (!run.ok) return undefined;
  return stripVTControlCharacters(run.transcript?.stdout ?? '').trim() || undefined;
}

/** Run the check. `why` says what went wrong when there is no report. */
export async function runDetailedCheck(
  runner: NonNullable<AiProvider['agent']>,
  files: string[],
  findings: Finding[],
): Promise<{ report?: string; why?: string }> {
  const run = await runAgent(runner, buildDetailedPrompt(files, findings));
  const report = reportFrom(run);
  if (report) return { report };
  return { why: [run.stderr, run.stdout].filter(Boolean).join(': ') };
}
