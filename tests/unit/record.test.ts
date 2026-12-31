/**
 * The run record (.agents/payo.json): what it keeps, and how a damaged or
 * missing record is reported instead of thrown.
 */
import { describe, it, expect } from 'bun:test';
import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { inTempProject } from '../helpers/tmpProject';
import {
  buildRecord,
  isEdited,
  isTemplate,
  readRecord,
  recordableAnswers,
  sha256,
  writeRecord,
  RECORD_PATH,
} from '../../src/state/record';
import { normalizeMarkdown } from '../../src/markdown';
import { EMPTY_PLAN, type HookPlan } from '../../src/generator/hookplan';
import { skillInputs } from '../../src/generator/inputs';
import { fullStackAnswers } from '../fixtures';
import pkg from '../../package.json';

function file(dir: string, rel: string, text: string): void {
  mkdirSync(join(dir, rel, '..'), { recursive: true });
  writeFileSync(join(dir, rel), text);
}

const plan: HookPlan = {
  ...EMPTY_PLAN,
  runner: 'lefthook',
  configPath: 'lefthook.yml',
  readOnly: false,
  write: [{ name: 'payo-lint', run: 'bun run lint', stage: 'pre-commit', capability: 'lint' }],
};

describe('recordableAnswers', () => {
  it('drops run-time keys and keeps project facts', () => {
    const kept = recordableAnswers({
      framework: 'next',
      hookPlan: {},
      nativeSupport: {},
      existingHooks: {},
      skillSelection: ['testing'],
    });
    expect(kept).toEqual({ framework: 'next' });
  });
});

describe('buildRecord', () => {
  it('hashes the files written and leaves out a skill whose file is missing', async () => {
    await inTempProject((dir) => {
      file(dir, '.agents/skills/testing/SKILL.md', 'testing body');
      file(dir, 'AGENTS.md', 'entry');
      const record = buildRecord({
        answers: { framework: 'next', skillSelection: ['testing', 'auth'] },
        mode: 'ai',
        detected: { framework: 'next' },
        skillFiles: {
          testing: '.agents/skills/testing/SKILL.md',
          auth: '.agents/skills/auth/SKILL.md',
        },
        inputs: { skills: { testing: ['testRunner'] }, shared: ['framework'] },
        declinedSkills: ['tooling', 'docs'],
        agentsMdPath: 'AGENTS.md',
        hookPlan: plan,
        now: new Date('2026-12-01T10:00:00Z'),
        commit: 'abc123',
      });
      expect(record.payoVersion).toBe(pkg.version);
      expect(record.generatedAt).toBe('2026-12-01T10:00:00.000Z');
      expect(record.commit).toBe('abc123');
      expect(record.answers).toEqual({ framework: 'next' });
      expect(Object.keys(record.skills)).toEqual(['testing']);
      expect(record.skills.testing).toEqual({
        file: '.agents/skills/testing/SKILL.md',
        sha256: sha256('testing body'),
        textSha256: sha256(normalizeMarkdown('testing body')),
        inputs: ['testRunner'],
      });
      expect(record.declinedSkills).toEqual(['docs', 'tooling']);
      expect(record.agentsMd?.sha256).toBe(sha256('entry'));
      expect(record.hooks).toEqual({
        runner: 'lefthook',
        configPath: 'lefthook.yml',
        checks: [{ name: 'payo-lint', run: 'bun run lint', stage: 'pre-commit' }],
      });
    });
  });

  it('records no hooks when Payo wrote no hook config', async () => {
    await inTempProject(() => {
      const record = buildRecord({
        answers: {},
        mode: 'static',
        detected: {},
        skillFiles: {},
        inputs: { skills: {}, shared: [] },
        declinedSkills: [],
        hookPlan: { ...plan, readOnly: true, write: [] },
      });
      expect(record.hooks).toBeUndefined();
    });
  });
});

describe('buildRecord on a re-run', () => {
  const FILE = '.agents/skills/testing/SKILL.md';
  const base = {
    answers: {},
    mode: 'ai' as const,
    detected: {},
    skillFiles: { testing: FILE },
    inputs: { skills: { testing: ['testRunner'] }, shared: [] },
    declinedSkills: [],
  };

  it('keeps the hash of what Payo wrote, so an edit stays an edit', async () => {
    await inTempProject((dir) => {
      file(dir, FILE, 'wrote');
      const first = buildRecord({ ...base, promptHashes: new Map([['testing', 'a']]) });
      file(dir, FILE, 'my edit');
      const second = buildRecord({
        ...base,
        promptHashes: new Map([['testing', 'b']]),
        previous: first,
        kept: new Set(['testing']),
      });
      expect(second.skills.testing.sha256).toBe(sha256('wrote'));
      expect(second.skills.testing.promptHash).toBe('b');
      expect(isEdited(second.skills.testing, 'my edit')).toBe(true);
    });
  });

  it('keeps the old prompt hash of a skill that stays out of date', async () => {
    await inTempProject((dir) => {
      file(dir, FILE, 'wrote');
      const first = buildRecord({ ...base, promptHashes: new Map([['testing', 'a']]) });
      const run = { ...base, promptHashes: new Map([['testing', 'b']]), previous: first };
      const kept = new Set(['testing']);
      const stale = buildRecord({ ...run, kept, stale: new Set(['testing']) });
      expect(stale.skills.testing).toMatchObject({ promptHash: 'a', stale: true });
      const failed = buildRecord({ ...run, kept, failed: ['testing'] });
      expect(failed.skills.testing.promptHash).toBe('a');
      expect(failed.failedSkills).toEqual(['testing']);
    });
  });

  it('tells a template from a skill the agent wrote', async () => {
    await inTempProject((dir) => {
      file(dir, FILE, 'x');
      expect(isTemplate(buildRecord({ ...base, templates: new Set(['testing']) }), 'testing')).toBe(
        true,
      );
      expect(isTemplate(buildRecord(base), 'testing')).toBe(false);
    });
  });
});

describe('readRecord', () => {
  it('reads a record written by 2.6.0', async () => {
    await inTempProject((dir) => {
      const old = {
        schema: 1,
        payoVersion: '2.6.0',
        generatedAt: '2026-12-01T10:00:00.000Z',
        mode: 'ai',
        answers: {},
        detected: {},
        skills: { testing: { file: 't.md', sha256: 'x', inputs: [] } },
        sharedInputs: [],
        declinedSkills: [],
      };
      file(dir, RECORD_PATH, JSON.stringify(old));
      expect(readRecord().status).toBe('ok');
    });
  });

  it('round-trips a written record', async () => {
    await inTempProject(() => {
      const record = buildRecord({
        answers: { framework: 'next' },
        mode: 'static',
        detected: {},
        skillFiles: {},
        inputs: { skills: {}, shared: [] },
        declinedSkills: [],
      });
      writeRecord(record);
      expect(readRecord()).toEqual({ status: 'ok', record });
    });
  });

  it('reports a missing record', async () => {
    await inTempProject(() => {
      expect(readRecord()).toEqual({ status: 'missing' });
    });
  });

  it('reports bad JSON and a schema mismatch as invalid', async () => {
    await inTempProject((dir) => {
      file(dir, RECORD_PATH, '{ nope');
      expect(readRecord().status).toBe('invalid');
      file(dir, RECORD_PATH, JSON.stringify({ schema: 99 }));
      const bad = readRecord();
      expect(bad.status).toBe('invalid');
    });
  });
});

describe('skillInputs', () => {
  it('names the answers each skill depends on, apart from shared context', async () => {
    await inTempProject(() => {
      const inputs = skillInputs(fullStackAnswers('claude'));
      expect(inputs.skills['data-layer']).toContain('orm');
      expect(inputs.skills['testing']).toContain('testTypes');
      expect(inputs.skills['auth']).toContain('rbac');
      expect(inputs.skills['testing']).not.toContain('orm');
      expect(inputs.shared).toContain('framework');
      expect(inputs.shared).not.toContain('orm');
    });
  });

  it('never reports run-time keys as inputs', async () => {
    await inTempProject(() => {
      const answers = { ...fullStackAnswers('claude'), skillSelection: ['testing', 'auth'] };
      const inputs = skillInputs(answers);
      const all = [...inputs.shared, ...Object.values(inputs.skills).flat()];
      expect(all).not.toContain('skillSelection');
    });
  });
});
