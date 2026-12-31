/**
 * `payo doctor` static checks: each compares the record with a snapshot of the
 * project now. Doctor flags generated skills that are missing, never skills the
 * user added.
 */
import { describe, it, expect } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { git, initGitRepo } from '../helpers/gitRepo';
import { inTempProject } from '../helpers/tmpProject';
import {
  checkFiles,
  checkHooks,
  checkPaths,
  checkShims,
  checkStack,
  checkVersions,
  compareVersions,
  runChecks,
  type ProjectSnapshot,
} from '../../src/doctor/checks';
import { renderJson, renderReport, verdictOf } from '../../src/doctor/report';
import { runDoctor } from '../../src/doctor/index';
import { buildDetailedPrompt, reportFrom } from '../../src/doctor/detailed';
import { findPayoSkills, findRemovedPaths, namedPaths, snapshot } from '../../src/doctor/project';
import { normalizeMarkdown } from '../../src/markdown';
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
    read: (rel) => files[rel],
    applicableSkills: ['data-layer', 'testing', 'documentation'],
    payoVersion: '2.6.0',
    effect: (key) => ({
      stale: Object.entries(record().skills)
        .filter(([, e]) => e.inputs.includes(key))
        .map(([id]) => id),
      added: [],
    }),
    outdatedSkills: [],
    missingShims: [],
    removedPaths: [],
    foundSkills: [],
    ...over,
  };
}

function put(dir: string, rel: string, text: string): void {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), text);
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

  it('does not call a formatter run an edit', () => {
    const r = record();
    r.skills.testing.sha256 = sha256('* a\n* b\n');
    r.skills.testing.textSha256 = sha256(normalizeMarkdown('* a\n* b\n'));
    const files = { ...CLEAN, '.agents/skills/testing/SKILL.md': '- a\n- b\n' };
    expect(checkFiles(r, snap(files))).toEqual([]);
  });

  it('reports skills the agent failed to write', () => {
    const out = checkFiles(record({ failedSkills: ['auth'] }), snap(CLEAN));
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ check: 'skill-failed', severity: 'warn', skills: ['auth'] });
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

  it('names skills Update would offer because of a new fact', () => {
    const out = checkStack(
      record(),
      snap(CLEAN, {
        detected: { ...record().detected, authApproach: 'clerk' },
        effect: () => ({ stale: [], added: ['auth'] }),
      }),
    );
    expect(out[0]).toMatchObject({ severity: 'warn', where: 'authApproach', skills: ['auth'] });
    expect(out[0].fix).toContain('offers auth');
  });

  it('promises no Update for an answer the user set against detection', () => {
    // Detected prisma, answered drizzle. Detection now says typeorm.
    const r = record({ answers: { ...record().answers, orm: 'drizzle' } });
    const out = checkStack(r, snap(CLEAN, { detected: { ...record().detected, orm: 'typeorm' } }));
    expect(out[0]).toMatchObject({ severity: 'info', where: 'orm' });
    expect(out[0].fix).toContain('Change answers');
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

describe('checkHooks, changed commands', () => {
  const run = 'bunx payo verify';
  const check = { name: 'payo-verify', run, stage: 'pre-push' };
  const cases: [string, string, string, (cmd: string) => string][] = [
    ['lefthook', 'lefthook.yml', 'lefthook.yml', (c) => `      run: ${c}  # payo:payo-verify\n`],
    ['husky', '.husky', '.husky/pre-push', (c) => `${c} || exit 1  # payo:payo-verify\n`],
    [
      'pre-commit',
      '.pre-commit-config.yaml',
      '.pre-commit-config.yaml',
      (c) => `      - id: payo-verify  # payo:payo-verify\n        name: v\n        entry: ${c}\n`,
    ],
  ];
  for (const [runner, configPath, file, text] of cases) {
    it(`${runner}: compares the command with the recorded one`, () => {
      const r = record({ hooks: { runner, configPath, checks: [check] } });
      const at = (cmd: string): ProjectSnapshot =>
        snap({ [file]: text(cmd) }, { hookRunner: runner });
      expect(checkHooks(r, at(run))).toEqual([]);
      const out = checkHooks(r, at('true'));
      expect(out[0]).toMatchObject({ check: 'hook-changed', severity: 'warn', where: file });
    });
  }
});

describe('checkShims', () => {
  it('reports each place once', () => {
    const missingShims = ['CLAUDE.md', '.claude/skills/auth', '.claude/skills/testing'];
    const out = checkShims(snap({}, { missingShims }));
    expect(out.map((f) => [f.where, f.skills])).toEqual([
      ['CLAUDE.md', undefined],
      ['.claude/skills', ['auth', 'testing']],
    ]);
  });
});

describe('checkVersions', () => {
  it('says the hooks changed when the same Payo would write a skill differently', () => {
    const out = checkVersions(record(), snap(CLEAN, { outdatedSkills: ['testing'] }));
    expect(out[0]).toMatchObject({ check: 'skill-outdated', severity: 'warn' });
  });

  it('is quiet about a newer Payo that writes the same skills', () => {
    expect(checkVersions(record(), snap(CLEAN, { payoVersion: '9.0.0' }))).toEqual([]);
  });

  it('notes newer templates and skills never offered, not declined ones', () => {
    const out = checkVersions(
      record(),
      snap(CLEAN, {
        payoVersion: '2.7.0',
        outdatedSkills: ['testing'],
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

describe('paths a skill names', () => {
  it('reads plain paths out of backticks and nothing else', () => {
    const text = [
      'See `src/db/client.ts:12` and `./lib/`.',
      'Not `src/**/*.ts`, `<module>/index.ts`, `npm run x/y`, `https://a.b/c` or src/plain.ts.',
    ].join('\n');
    expect(namedPaths(text)).toEqual(['src/db/client.ts']);
  });

  it('reports only the ones git history shows were deleted', async () => {
    await inTempProject((dir) => {
      initGitRepo(dir);
      put(dir, 'src/old/a.ts', 'a');
      put(dir, 'src/kept.ts', 'k');
      git(dir, 'add', '.');
      git(dir, 'commit', '-q', '-m', 'add');
      rmSync(join(dir, 'src/old'), { recursive: true });
      git(dir, 'commit', '-qam', 'remove');
      put(dir, 's.md', '`src/old/a.ts` `src/old` `src/kept.ts` `src/example.ts`');
      const out = findRemovedPaths([{ file: 's.md', skill: 'testing' }], dir);
      expect(out).toEqual([{ file: 's.md', skill: 'testing', paths: ['src/old/a.ts', 'src/old'] }]);
      expect(checkPaths(snap({}, { removedPaths: out }))[0]).toMatchObject({
        check: 'path-removed',
        severity: 'warn',
        where: 's.md',
      });
    });
  });

  it('finds nothing outside a git repository', async () => {
    await inTempProject((dir) => {
      put(dir, 's.md', '`src/old/a.ts`');
      expect(findRemovedPaths([{ file: 's.md' }], dir)).toEqual([]);
    });
  });
});

describe('snapshot', () => {
  it('skips a missing shim that git ignores', async () => {
    await inTempProject((dir) => {
      initGitRepo(dir);
      put(dir, '.gitignore', '.claude/\n');
      const r = record({ shims: ['CLAUDE.md', '.claude/skills/testing'] });
      expect(snapshot({ status: 'ok', record: r }, dir).missingShims).toEqual(['CLAUDE.md']);
    });
  });
});

describe('a project without a record', () => {
  const skill = (body: string, version = '2.5.0'): string =>
    `---\nname: "x"\ndescription: "d"\nmetadata:\n  generator: payo\n  payo-version: "${version}"\n---\n${body}`;

  it('finds Payo skills with their version, not the ones a person wrote', async () => {
    await inTempProject((dir) => {
      put(dir, '.agents/skills/auth/SKILL.md', skill('\nbody\n'));
      put(dir, '.agents/skills/testing/SKILL.md', skill('\n'));
      put(dir, '.agents/skills/mine/SKILL.md', '---\nname: mine\n---\nbody');
      expect(findPayoSkills(dir)).toEqual([
        { id: 'auth', file: '.agents/skills/auth/SKILL.md', version: '2.5.0', empty: false },
        { id: 'testing', file: '.agents/skills/testing/SKILL.md', version: '2.5.0', empty: true },
      ]);
    });
  });

  it('checks the files it can and exits 0', async () => {
    await inTempProject(async (dir) => {
      put(dir, '.agents/skills/testing/SKILL.md', skill('\n'));
      const out: string[] = [];
      expect(await runDoctor({ cwd: dir, json: true, print: (t) => out.push(t) })).toBe(0);
      const parsed = JSON.parse(out.join('')) as { findings: { check: string }[] };
      expect(parsed.findings.map((f) => f.check).sort()).toEqual([
        'agents-missing',
        'no-record',
        'payo-newer',
        'skill-empty',
      ]);
    });
  });
});

describe('detailed check', () => {
  it('names the files, asks for no writes, and skips known findings', () => {
    const prompt = buildDetailedPrompt(
      ['AGENTS.md', '.agents/skills/testing/SKILL.md'],
      [{ check: 'stack-drift', severity: 'warn', where: 'orm', problem: 'orm changed', fix: 'x' }],
    );
    expect(prompt).toContain('.agents/skills/testing/SKILL.md');
    expect(prompt).toContain('AGENTS.md');
    expect(prompt).toContain('Do not change or create any file');
    expect(prompt).toContain('Do not run shell commands');
    expect(prompt).toContain('orm changed');
  });

  it("takes the report from the agent's answer", () => {
    const transcript = { argv: [], stdout: '\u001b[1m### AGENTS.md\u001b[0m\n', stderr: '' };
    expect(reportFrom({ ok: true, transcript })).toBe('### AGENTS.md');
    expect(reportFrom({ ok: true, transcript: { ...transcript, stdout: ' \n' } })).toBeUndefined();
    expect(reportFrom({ ok: false, transcript })).toBeUndefined();
  });
});
