/**
 * `payo doctor`: report how far the project has drifted from what Payo
 * generated. Static checks first; then, on request, a detailed check by the
 * agent. Doctor changes nothing: each finding names the fix.
 */
import { confirm, isCancel, spinner } from '@clack/prompts';
import { detectAiTool } from '../detect/aiconfig';
import { providerFor } from '../generator/index';
import { isAvailable } from '../generator/agent';
import type { AiProvider } from '../generator/types';
import { SKILLS_ROOT } from '../generator/universal';
import { getProvider, listProviders } from '../providers/index';
import { readRecord, type ReadRecordResult } from '../state/record';
import { runChecks, type Finding } from './checks';
import { generatedFiles, snapshot } from './project';
import { renderJson, renderReport, verdictOf } from './report';
import { readOnlyRunner, runDetailedCheck } from './detailed';

export interface DoctorOptions {
  json?: boolean;
  /** Ask about the detailed agent check after the report. Off for --json and non-TTY. */
  interactive?: boolean;
  cwd?: string;
  /** Output sink, for tests. */
  print?: (text: string) => void;
}

/**
 * Who runs the detailed check: the tool that generated the files, or without a
 * record the one the repo looks set up for, then any installed one. The user
 * sees the name and confirms.
 */
function checkerFor(result: ReadRecordResult, cwd: string): AiProvider | undefined {
  const usable = (p: AiProvider | undefined): p is AiProvider => {
    const runner = p && readOnlyRunner(p);
    return runner !== undefined && isAvailable(runner);
  };
  const candidates =
    result.status === 'ok'
      ? [providerFor(result.record.answers)]
      : [getProvider(detectAiTool(cwd)), ...listProviders()];
  return candidates.find(usable);
}

export function staticFindings(cwd: string): { result: ReadRecordResult; findings: Finding[] } {
  const result = readRecord(cwd);
  return { result, findings: runChecks(result, snapshot(result, cwd)) };
}

const hasPayoSkill = (files: string[]): boolean => files.some((f) => f.startsWith(SKILLS_ROOT));

/** Run doctor and return the process exit code: 1 when any finding is an error. */
export async function runDoctor(opts: DoctorOptions = {}): Promise<number> {
  const cwd = opts.cwd ?? process.cwd();
  const print = opts.print ?? ((t: string): void => console.log(t));
  const { result, findings } = staticFindings(cwd);
  const code = verdictOf(findings).ok ? 0 : 1;

  if (opts.json) {
    print(renderJson(findings));
    return code;
  }
  print(renderReport(findings));

  if (!opts.interactive || result.status === 'invalid') return code;
  const files = generatedFiles(result, cwd).map((f) => f.file);
  // Without a record, an AGENTS.md alone may have nothing to do with Payo.
  if (files.length === 0 || (result.status === 'missing' && !hasPayoSkill(files))) return code;
  const provider = checkerFor(result, cwd);
  const runner = provider && readOnlyRunner(provider);
  if (!provider || !runner) return code;

  const go = await confirm({
    message: `Run a detailed check with ${provider.displayName}? It reads the skills and your code, and can take a few minutes.`,
    initialValue: false,
  });
  if (isCancel(go) || !go) return code;

  const spin = spinner();
  spin.start(`Checking with ${provider.displayName}`);
  const { report, why } = await runDetailedCheck(runner, files, findings);
  if (report === undefined) {
    spin.stop(`${provider.displayName} gave no report.`);
    if (why) print(why);
    return code;
  }
  spin.stop('Detailed check finished.');
  print('');
  print(report);
  return code;
}
