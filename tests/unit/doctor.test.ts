/**
 * `payo doctor` static checks: each compares the record with a snapshot of the
 * project now. Doctor flags generated skills that are missing, never skills the
 * user added.
 */
import { describe, it, expect } from 'bun:test';
import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { inTempProject } from '../helpers/tmpProject';
import {
  checkFiles,
  checkHooks,
  checkStack,
  checkVersions,
  compareVersions,
  runChecks,
  type ProjectSnapshot,
} from '../../src/doctor/checks';
import { renderJson, renderReport, verdictOf } from '../../src/doctor/report';
import { runDoctor } from '../../src/doctor/index';
import { buildDetailedPrompt, takeReport } from '../../src/doctor/detailed';
import { RECORD_SCHEMA, sha256, type RunRecord } from '../../src/state/record';

function record(over: Partial<RunRecord> = {}): RunRecord {
  return {
    schema: RECORD_SCHEMA,
    payoVersion: '2.6.0',
    generatedAt: '2026-12-01T10:00:00.000Z',
    mode: 'ai',
    answers: { framework: 'next', orm: 'prisma', testRunner: 'vitest' },
    detected: { framework: 'next', orm: 'prisma', testRunner: 'vitest' },
    skills: {
      'data-layer': {
        file: '.agents/skills/data-layer/SKILL.md',
        sha256: sha256('dl'),
        inputs: ['orm'],
      },
      testing: {
        file: '.agents/skills/testing/SKILL.md',
        sha256: sha256('t'),
        inputs: ['testRunner'],
      },
    },
    sharedInputs: ['framework'],
    declinedSkills: ['documentation'],
    agentsMd: { file: 'AGENTS.md', sha256: sha256('agents') },
    ...over,
  };
}

function snap(files: Record<string, string>, over: Partial<ProjectSnapshot> = {}): ProjectSnapshot {
  return {
    detected: { framework: 'next', orm: 'prisma', testRunner: 'vitest' },
    hash: (rel) => (rel in files ? sha256(files[rel]) : undefined),
    read: (rel) => files[rel],
    applicableSkills: ['data-layer', 'testing', 'documentation'],
    payoVersion: '2.6.0',
    ...over,
  };
}

const CLEAN = {
  '.agents/skills/data-layer/SKILL.md': 'dl',
  '.agents/skills/testing/SKILL.md': 't',
  'AGENTS.md': 'agents',
};

describe('compareVersions', () => {
  it('compares numerically, part by part', () => {
    expect(compareVersions('2.10.0', '2.9.1')).toBe(1);
    expect(compareVersions('2.5.5', '2.5.5')).toBe(0);
    expect(compareVersions('2.5', '2.5.1')).toBe(-1);
  });
});

describe('checkFiles', () => {
  it('finds nothing when every file matches', () => {
    expect(checkFiles(record(), snap(CLEAN))).toEqual([]);
  });

  it('reports a missing generated skill as an error', () => {
    const { ['.agents/skills/testing/SKILL.md']: _gone, ...rest } = CLEAN;
    void _gone;
    const out = checkFiles(record(), snap(rest));
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      check: 'skill-missing',
      severity: 'error',
      skills: ['testing'],
    });
  });

  it('reports an edited skill and AGENTS.md as notes', () => {
    const out = checkFiles(
      record(),
      snap({ ...CLEAN, '.agents/skills/testing/SKILL.md': 'edited', 'AGENTS.md': 'mine' }),
    );
    expect(out.map((f) => [f.check, f.severity])).toEqual([
      ['skill-edited', 'info'],
      ['agents-edited', 'info'],
    ]);
  });

  it('never flags a skill the user added', () => {
    const out = checkFiles(record(), snap({ ...CLEAN, '.agents/skills/mine/SKILL.md': 'x' }));
    expect(out).toEqual([]);
  });
});

describe('checkStack', () => {
  it('names the skills that use a fact detection now reports differently', () => {
    const out = checkStack(
      record(),
      snap(CLEAN, { detected: { framework: 'next', orm: 'drizzle', testRunner: 'vitest' } }),
    );
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      check: 'stack-drift',
      severity: 'warn',
      where: 'orm',
      skills: ['data-layer'],
    });
    expect(out[0].problem).toContain('drizzle');
    expect(out[0].problem).toContain('prisma');
  });

  it('marks every skill when shared context changed', () => {
    const out = checkStack(
      record(),
      snap(CLEAN, { detected: { framework: 'remix', orm: 'prisma', testRunner: 'vitest' } }),
    );
    expect(out[0].skills).toEqual(['data-layer', 'testing']);
  });

  it('is a note when no generated skill uses the fact', () => {
    const out = checkStack(
      record(),
      snap(CLEAN, { detected: { ...record().detected, logger: 'pino' } }),
    );
    expect(out[0]).toMatchObject({ severity: 'info', where: 'logger' });
    expect(out[0].skills).toBeUndefined();
  });

  it('does not flag an answer the user set against detection', () => {
    // Detection said prisma; the user answered drizzle. Detection still says prisma.
    const r = record({ answers: { ...record().answers, orm: 'drizzle' } });
    expect(checkStack(r, snap(CLEAN))).toEqual([]);
  });

  it('does not flag detection that changed to match the answer', () => {
    const r = record({ answers: { ...record().answers, orm: 'drizzle' } });
    const out = checkStack(r, snap(CLEAN, { detected: { ...record().detected, orm: 'drizzle' } }));
    expect(out).toEqual([]);
  });

  it('ignores array order', () => {
    const r = record({ detected: { ...record().detected, testTypes: ['unit', 'e2e'] } });
    const out = checkStack(
      r,
      snap(CLEAN, { detected: { ...r.detected, testTypes: ['e2e', 'unit'] } }),
    );
    expect(out).toEqual([]);
  });
});

describe('checkHooks', () => {
  const hooks = {
    runner: 'lefthook',
    configPath: 'lefthook.yml',
    checks: [{ name: 'payo-lint', run: 'bun run lint', stage: 'pre-commit' }],
  };
  const yml =
    'pre-commit:\n  commands:\n    payo-lint:\n      run: bun run lint  # payo:payo-lint\n';

  it('finds nothing when the marked check is present', () => {
    expect(
      checkHooks(record({ hooks }), snap({ 'lefthook.yml': yml }, { hookRunner: 'lefthook' })),
    ).toEqual([]);
  });

  it('reports a check removed from the config', () => {
    const out = checkHooks(
      record({ hooks }),
      snap({ 'lefthook.yml': 'pre-commit:\n  commands: {}\n' }, { hookRunner: 'lefthook' }),
    );
    expect(out[0]).toMatchObject({ check: 'hook-missing', where: 'lefthook.yml' });
  });

  it('reports a changed runner instead of per-check misses', () => {
    const out = checkHooks(record({ hooks }), snap({}, { hookRunner: 'husky' }));
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ check: 'hook-runner', severity: 'warn' });
    expect(out[0].problem).toContain('husky');
  });

  it('looks for husky checks in the stage file', () => {
    const h = {
      runner: 'husky',
      configPath: '.husky',
      checks: [{ name: 'payo-lint', run: 'x', stage: 'pre-push' }],
    };
    const files = { '.husky/pre-push': 'x || exit 1  # payo:payo-lint\n' };
    expect(checkHooks(record({ hooks: h }), snap(files, { hookRunner: 'husky' }))).toEqual([]);
  });
});

describe('checkVersions', () => {
  it('notes newer templates and skills never offered, not declined ones', () => {
    const out = checkVersions(
      record(),
      snap(CLEAN, {
        payoVersion: '2.7.0',
        applicableSkills: ['data-layer', 'testing', 'documentation', 'auth'],
      }),
    );
    expect(out.map((f) => f.check)).toEqual(['payo-newer', 'skill-new']);
    expect(out[1].skills).toEqual(['auth']);
  });

  it('is quiet when nothing is new', () => {
    expect(checkVersions(record(), snap(CLEAN))).toEqual([]);
  });
});

describe('runChecks', () => {
  it('reports a missing record as a note', () => {
    const out = runChecks({ status: 'missing' }, snap({}));
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ check: 'no-record', severity: 'info' });
  });

  it('reports an unreadable record as an error', () => {
    const out = runChecks({ status: 'invalid', reason: 'bad' }, snap({}));
    expect(out[0]).toMatchObject({ check: 'bad-record', severity: 'error' });
  });

  it('orders findings by severity', () => {
    const { ['.agents/skills/testing/SKILL.md']: _gone, ...rest } = CLEAN;
    void _gone;
    const out = runChecks(
      { status: 'ok', record: record() },
      snap(
        { ...rest, 'AGENTS.md': 'mine' },
        { detected: { ...record().detected, orm: 'drizzle' } },
      ),
    );
    expect(out.map((f) => f.severity)).toEqual(['error', 'warn', 'info']);
  });
});

describe('report', () => {
  it('leads with the verdict', () => {
    expect(renderReport([])).toContain('No drift found');
    const text = renderReport(checkFiles(record(), snap({})));
    expect(text.split('\n')[0]).toBe('3 problems.');
    expect(text).toContain('Fix:');
  });

  it('emits JSON with the verdict and findings', () => {
    const parsed = JSON.parse(renderJson(checkFiles(record(), snap({})))) as {
      verdict: { ok: boolean; errors: number };
    };
    expect(parsed.verdict).toMatchObject({ ok: false, errors: 3 });
    expect(verdictOf([]).ok).toBe(true);
  });
});

describe('runDoctor', () => {
  it('exits 0 with a note when there is no record', async () => {
    await inTempProject(async (dir) => {
      const out: string[] = [];
      const code = await runDoctor({ cwd: dir, print: (t) => out.push(t) });
      expect(code).toBe(0);
      expect(out.join('\n')).toContain('no Payo record');
    });
  });

  it('exits 1 when a generated skill is missing', async () => {
    await inTempProject(async (dir) => {
      mkdirSync(join(dir, '.agents'), { recursive: true });
      writeFileSync(
        join(dir, '.agents/payo.json'),
        JSON.stringify(record({ detected: {}, answers: {} })),
      );
      const out: string[] = [];
      const code = await runDoctor({ cwd: dir, json: true, print: (t) => out.push(t) });
      expect(code).toBe(1);
      const parsed = JSON.parse(out.join('')) as { findings: { check: string }[] };
      expect(parsed.findings.map((f) => f.check)).toContain('skill-missing');
    });
  });
});

describe('detailed check', () => {
  it('asks the agent to write only the report and skip known findings', () => {
    const prompt = buildDetailedPrompt(
      record(),
      [{ check: 'stack-drift', severity: 'warn', where: 'orm', problem: 'orm changed', fix: 'x' }],
      '/tmp/r.md',
    );
    expect(prompt).toContain('.agents/skills/testing/SKILL.md');
    expect(prompt).toContain('AGENTS.md');
    expect(prompt).toContain('Do not change any file');
    expect(prompt).toContain('orm changed');
    expect(prompt).toContain('/tmp/r.md');
  });

  it('reads the report and removes it with its empty folder', async () => {
    await inTempProject((dir) => {
      const folder = join(dir, '.payo');
      mkdirSync(folder);
      writeFileSync(join(folder, 'doctor-report.md'), '  No problems found.\n');
      expect(takeReport(join(folder, 'doctor-report.md'))).toBe('No problems found.');
      expect(() => takeReport(join(folder, 'doctor-report.md'))).not.toThrow();
      expect(takeReport(join(folder, 'doctor-report.md'))).toBeUndefined();
    });
  });
});
