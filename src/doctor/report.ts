/**
 * Rendering for `payo doctor`: the verdict first, then one block per finding.
 */
import type { Finding, Severity } from './checks';

const ICON: Record<Severity, string> = { error: '✗', warn: '!', info: '·' };

export interface Verdict {
  ok: boolean;
  errors: number;
  warnings: number;
  notes: number;
}

export function verdictOf(findings: Finding[]): Verdict {
  const count = (s: Severity): number => findings.filter((f) => f.severity === s).length;
  const errors = count('error');
  return { ok: errors === 0, errors, warnings: count('warn'), notes: count('info') };
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

export function verdictLine(v: Verdict): string {
  if (v.errors + v.warnings + v.notes === 0)
    return 'No drift found. The generated files match the record.';
  const parts: string[] = [];
  if (v.errors) parts.push(plural(v.errors, 'problem'));
  if (v.warnings) parts.push(plural(v.warnings, 'warning'));
  if (v.notes) parts.push(plural(v.notes, 'note'));
  return parts.join(', ') + '.';
}

export function renderFinding(f: Finding): string {
  const lines = [`${ICON[f.severity]} ${f.where}`, `  Problem: ${f.problem}`];
  // A finding about one skill's own file already names it in `where`.
  const self = f.skills?.length === 1 && f.where.includes(`/${f.skills[0]}/`);
  if (f.skills && f.skills.length > 0 && !self) lines.push(`  Skills:  ${f.skills.join(', ')}`);
  lines.push(`  Fix:     ${f.fix}`);
  return lines.join('\n');
}

export function renderReport(findings: Finding[]): string {
  const head = verdictLine(verdictOf(findings));
  if (findings.length === 0) return head;
  return [head, '', ...findings.map(renderFinding).join('\n\n').split('\n')].join('\n');
}

export function renderJson(findings: Finding[]): string {
  return JSON.stringify({ verdict: verdictOf(findings), findings }, null, 2);
}
