/**
 * `payo doctor`: report how far the project has drifted from what Payo
 * generated. Static checks first; then, on request, a detailed check by the
 * agent. Read-only: every fix is "run `payo` and pick Update".
 */
import fs from 'fs';
import path from 'path';
import { confirm, isCancel, spinner } from '@clack/prompts';
import { detectStack } from '../detect/index';
import { selectSkills } from '../generator/skills';
import { providerFor } from '../generator/index';
import { isAvailable, runAgent } from '../generator/agent';
import { fileHash, readRecord, type ReadRecordResult } from '../state/record';
import { runChecks, type Finding, type ProjectSnapshot } from './checks';
import { renderJson, renderReport, verdictOf } from './report';
import { buildDetailedPrompt, reportPath, takeReport } from './detailed';
import pkg from '../../package.json';

export interface DoctorOptions {
  json?: boolean;
  /** Ask about the detailed agent check after the report. Off for --json and non-TTY. */
  interactive?: boolean;
  cwd?: string;
  /** Output sink, for tests. */
  print?: (text: string) => void;
}

/** What the project looks like now, for the record it is compared against. */
export function snapshot(result: ReadRecordResult, cwd: string): ProjectSnapshot {
  const detection = detectStack(cwd);
  const applicableSkills =
    result.status === 'ok' ? selectSkills({ ...result.record.answers }).map((s) => s.id) : [];
  return {
    detected: detection.answers,
    hookRunner: detection.hooks?.runner,
    hash: (rel) => fileHash(rel, cwd),
    read: (rel): string | undefined => {
      try {
        return fs.readFileSync(path.resolve(cwd, rel), 'utf-8');
      } catch {
        return undefined;
      }
    },
    applicableSkills,
    payoVersion: pkg.version,
  };
}

export function staticFindings(cwd: string): { result: ReadRecordResult; findings: Finding[] } {
  const result = readRecord(cwd);
  return { result, findings: runChecks(result, snapshot(result, cwd)) };
}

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

  if (!opts.interactive || result.status !== 'ok') return code;
  const provider = providerFor(result.record.answers);
  const runner = provider.agent;
  if (!runner || !isAvailable(runner)) return code;

  const go = await confirm({
    message: `Run a detailed check with ${provider.displayName}? It reads the skills and your code, and can take a few minutes.`,
    initialValue: false,
  });
  if (isCancel(go) || !go) return code;

  const out = reportPath();
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const spin = spinner();
  spin.start(`Checking with ${provider.displayName}`);
  const run = await runAgent(runner, buildDetailedPrompt(result.record, findings, out));
  const report = takeReport(out);
  if (report === undefined) {
    spin.stop(`${provider.displayName} wrote no report.`);
    const why = run.ok ? run.stdout : run.stderr || run.stdout;
    if (why) print(why);
    return code;
  }
  spin.stop('Detailed check finished.');
  print('');
  print(report);
  return code;
}
