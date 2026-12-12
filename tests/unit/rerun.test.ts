/**
 * Re-running Payo where a run record exists: the answers Update takes from
 * detection, and which skills each mode regenerates or keeps.
 */
import { describe, it, expect } from 'bun:test';
import {
  changedKeys,
  confirmRerunMode,
  initialSkills,
  planRegeneration,
  seedFromRecord,
  skillFileState,
  updatedAnswers,
} from '../../src/cli/rerun';
import { createSession } from '../../src/state/index';
import { RECORD_SCHEMA, sha256, type RunRecord } from '../../src/state/record';

function record(over: Partial<RunRecord> = {}): RunRecord {
  return {
    schema: RECORD_SCHEMA,
    payoVersion: '2.6.0',
    generatedAt: '2026-12-01T10:00:00.000Z',
    mode: 'ai',
    answers: { framework: 'next', orm: 'prisma', testRunner: 'jest' },
    detected: { framework: 'next', orm: 'prisma', testRunner: 'vitest' },
    skills: {
      'data-layer': { file: 'dl.md', sha256: sha256('dl'), inputs: ['orm'] },
      testing: { file: 't.md', sha256: sha256('t'), inputs: ['testRunner'] },
    },
    sharedInputs: ['framework'],
    declinedSkills: ['documentation'],
    ...over,
  };
}

const none = { missing: new Set<string>(), edited: new Set<string>() };

describe('updatedAnswers', () => {
  it('takes a changed fact the user had accepted from detection', () => {
    const out = updatedAnswers(record(), {
      framework: 'next',
      orm: 'drizzle',
      testRunner: 'vitest',
    });
    expect(out.orm).toBe('drizzle');
  });

  it('keeps an answer the user set against detection', () => {
    // testRunner: detected vitest, answered jest. Detection now says mocha.
    const out = updatedAnswers(record(), { framework: 'next', orm: 'prisma', testRunner: 'mocha' });
    expect(out.testRunner).toBe('jest');
  });

  it('adds a newly detected fact and drops one no longer detected', () => {
    const out = updatedAnswers(record(), {
      framework: 'next',
      testRunner: 'vitest',
      logger: 'pino',
    });
    expect(out.logger).toBe('pino');
    expect('orm' in out).toBe(false);
  });

  it('changes nothing when detection is the same', () => {
    expect(updatedAnswers(record(), record().detected)).toEqual(record().answers);
  });
});

describe('changedKeys', () => {
  it('lists added, removed and changed keys', () => {
    expect(changedKeys({ a: 1, b: 2, c: [1] }, { a: 1, b: 3, d: 4, c: [1] })).toEqual(['b', 'd']);
  });
});

describe('seedFromRecord', () => {
  it('marks every recorded answer answered and re-detected hooks win', () => {
    const s = seedFromRecord(createSession(), { framework: 'next' }, { runner: 'husky' }, [
      'testing',
    ]);
    expect(s.answers).toEqual({
      framework: 'next',
      existingHooks: { runner: 'husky' },
      skillSelection: ['testing'],
    });
    expect(s.answered.sort()).toEqual(['existingHooks', 'framework', 'skillSelection']);
    expect(s.generated).toEqual([]);
  });

  it('leaves skill selection unanswered when none is given', () => {
    const s = seedFromRecord(createSession(), { framework: 'next' }, null);
    expect(s.answered).toEqual(['framework']);
  });
});

describe('initialSkills', () => {
  it('preselects recorded and never-offered skills, not declined ones', () => {
    expect(initialSkills(record(), ['data-layer', 'testing', 'documentation', 'auth'])).toEqual([
      'data-layer',
      'testing',
      'auth',
    ]);
  });
});

describe('planRegeneration', () => {
  it('regenerates only the skills whose inputs changed', () => {
    const plan = planRegeneration(record(), ['data-layer', 'testing'], ['orm'], none, '2.6.0');
    expect(plan).toEqual({ regenerate: ['data-layer'], keep: ['testing'], keptEdited: [] });
  });

  it('regenerates every skill when shared context changed', () => {
    const plan = planRegeneration(
      record(),
      ['data-layer', 'testing'],
      ['framework'],
      none,
      '2.6.0',
    );
    expect(plan.regenerate).toEqual(['data-layer', 'testing']);
  });

  it('regenerates new and missing skills', () => {
    const plan = planRegeneration(
      record(),
      ['data-layer', 'testing', 'auth'],
      [],
      { missing: new Set(['testing']), edited: new Set() },
      '2.6.0',
    );
    expect(plan.regenerate).toEqual(['testing', 'auth']);
    expect(plan.keep).toEqual(['data-layer']);
  });

  it('keeps an edited skill even when its inputs changed', () => {
    const plan = planRegeneration(
      record(),
      ['data-layer', 'testing'],
      ['orm'],
      { missing: new Set(), edited: new Set(['data-layer']) },
      '2.6.0',
    );
    expect(plan).toEqual({ regenerate: [], keep: ['testing'], keptEdited: ['data-layer'] });
  });

  it('regenerates unedited skills when a newer Payo is installed', () => {
    const plan = planRegeneration(
      record(),
      ['data-layer', 'testing'],
      [],
      { missing: new Set(), edited: new Set(['testing']) },
      '2.7.0',
    );
    expect(plan).toEqual({ regenerate: ['data-layer'], keep: ['testing'], keptEdited: [] });
  });
});

describe('skillFileState', () => {
  it('splits recorded skills into missing and edited', () => {
    const files: Record<string, string> = { 'dl.md': 'changed' };
    const state = skillFileState(record(), (rel) =>
      rel in files ? sha256(files[rel]) : undefined,
    );
    expect([...state.missing]).toEqual(['testing']);
    expect([...state.edited]).toEqual(['data-layer']);
  });
});

describe('confirmRerunMode', () => {
  it('offers the four modes and returns the pick', async () => {
    let seen: string[] = [];
    const mode = await confirmRerunMode(record(), (opts) => {
      seen = opts.options.map((o) => o.value);
      return Promise.resolve('update');
    });
    expect(seen).toEqual(['update', 'answers', 'skills', 'fresh']);
    expect(mode).toBe('update');
  });
});
