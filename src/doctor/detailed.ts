/**
 * The opt-in detailed check: the user's agent reads the generated skills and
 * the code, and reports where a skill no longer matches the project. Static
 * checks see facts Payo recorded; this sees what the skills actually say.
 *
 * Read-only for the project: the agent writes one report file inside Payo's
 * working directory, which is printed and then removed.
 */
import fs from 'fs';
import path from 'path';
import type { RunRecord } from '../state/record';
import type { Finding } from './checks';
import { config } from '../config';

export const REPORT_NAME = 'doctor-report.md';

export function reportPath(): string {
  return path.join(config.payo.dir(), REPORT_NAME);
}

export function buildDetailedPrompt(
  record: RunRecord,
  findings: Finding[],
  outPath: string,
): string {
  const skills = Object.values(record.skills).map((s) => `- ${s.file}`);
  if (record.agentsMd) skills.unshift(`- ${record.agentsMd.file}`);
  const known =
    findings.length === 0
      ? 'The static checks found nothing.'
      : findings.map((f) => `- ${f.where}: ${f.problem}`).join('\n');
  return [
    'You are checking whether the AI guidance files in this repository still match the code.',
    '',
    'Files to check:',
    ...skills,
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
    '- Do not change any file in the repository.',
    `- Write your report to ${outPath} and to no other file.`,
    '- Report only problems you confirmed in the code. Cite the file and line for each.',
    '- Use this format for each problem:',
    '',
    '  ### <guidance file>',
    '  - Problem: <what the guidance says, and what the code does instead>',
    '  - Evidence: <file:line>',
    '  - Fix: <the change to make to the guidance>',
    '',
    `- If you find nothing, write exactly "No problems found." to ${outPath}.`,
  ].join('\n');
}

/** Read the agent's report and remove it, along with the working dir if it is now empty. */
export function takeReport(file: string = reportPath()): string | undefined {
  let text: string | undefined;
  try {
    text = fs.readFileSync(file, 'utf-8').trim();
  } catch {
    return undefined;
  }
  fs.rmSync(file, { force: true });
  const dir = path.dirname(file);
  try {
    if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
  } catch {
    // The directory is not ours to worry about if it cannot be read.
  }
  return text;
}
