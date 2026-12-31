/**
 * Re-running Payo where a run record exists: the answers Update takes from
 * detection, and which skills each mode regenerates or keeps.
 */
import { describe, it, expect } from 'bun:test';
import {
  confirmRerunMode,
  initialSkills,
  planRegeneration,
  previewLines,
  seedFromRecord,
  updateSkills,
  type RegenContext,
} from '../../src/cli/rerun';
import { changedKeys, mentions, settledDetection, updatedAnswers } from '../../src/state/drift';
import { normalizeMarkdown } from '../../src/markdown';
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

/** The files as Payo wrote them, and nothing else new. */
function ctx(over: Partial<RegenContext> = {}, files: Record<string, string> = {}): RegenContext {
  const disk: Record<string, string | undefined> = { 'dl.md': 'dl', 't.md': 't', ...files };
  return {
    answers: record().answers,
    hashes: new Map(),
    read: (rel) => disk[rel],
    installedVersion: '2.6.0',
    agentAvailable: true,
    ...over,
  };
}

const BOTH = ['data-layer', 'testing'];
const EMPTY = { regenerate: [], added: [], keep: [], editedStale: [] };

/** A record that knows the prompt each skill was generated from. */
function hashed(): RunRecord {
  const r = record();
  r.skills['data-layer'].promptHash = 'dl-1';
  r.skills.testing.promptHash = 't-1';
  return r;
}
const SAME = new Map([
  ['data-layer', 'dl-1'],
  ['testing', 't-1'],
]);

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

describe('settledDetection', () => {
  const uncertain = ['branchNaming', 'commitConvention'];

  it('uses the recorded value for a fact this checkout cannot show', () => {
    const r = record({ detected: { branchNaming: 'type-slash' } });
    const now = {
      answers: { commitConvention: 'freeform', orm: 'prisma' },
      sources: {},
      uncertain,
    };
    expect(settledDetection(now, r)).toEqual({ orm: 'prisma', branchNaming: 'type-slash' });
  });

  it('records nothing for it on a first run', () => {
    const now = { answers: { commitConvention: 'freeform' }, sources: {}, uncertain };
    expect(settledDetection(now)).toEqual({});
  });
});

describe('mentions', () => {
  it('matches a name as a word, whatever its case and separators', () => {
    expect(mentions('Built with Next.js 15.', 'nextjs')).toBe(false);
    expect(mentions('Built with Next.js 15.', 'Next.js')).toBe(true);
    expect(mentions('uses react-router here', 'React Router')).toBe(true);
    expect(mentions('preact only', 'react')).toBe(false);
  });
});

describe('normalizeMarkdown', () => {
  it('ignores what a formatter changes and keeps what a person changes', () => {
    const wrote = '# T\n\n* one\n* two\n\n| a | b |\n|---|---|\n| 1 | 2 |\n';
    const pretty = '# T\n\n- one\n- two\n\n| a   | b   |\n| --- | --- |\n| 1   | 2   |\n';
    expect(normalizeMarkdown(pretty)).toBe(normalizeMarkdown(wrote));
    expect(normalizeMarkdown(pretty.replace('two', 'three'))).not.toBe(normalizeMarkdown(wrote));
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

describe('updateSkills', () => {
  it('separates known skills from ones never offered, and drops declined ones', () => {
    const r = record({ failedSkills: ['security'] });
    expect(updateSkills(r, [...BOTH, 'documentation', 'auth', 'security'])).toEqual({
      have: [...BOTH, 'security'],
      fresh: ['auth'],
    });
  });
});

describe('planRegeneration', () => {
  it('keeps every skill when no prompt changed, even under a newer Payo', () => {
    const plan = planRegeneration(hashed(), BOTH, ctx({ hashes: SAME, installedVersion: '9.0.0' }));
    expect(plan).toEqual({ ...EMPTY, keep: BOTH });
  });

  it('regenerates only the skill whose prompt changed', () => {
    const hashes = new Map([...SAME, ['data-layer', 'dl-2']]);
    expect(planRegeneration(hashed(), BOTH, ctx({ hashes }))).toEqual({
      ...EMPTY,
      regenerate: ['data-layer'],
      keep: ['testing'],
    });
  });

  it('falls back to the recorded inputs without a prompt hash', () => {
    const answers = { ...record().answers, orm: 'drizzle' };
    expect(planRegeneration(record(), BOTH, ctx({ answers }))).toEqual({
      ...EMPTY,
      regenerate: ['data-layer'],
      keep: ['testing'],
    });
  });

  it('refreshes skills without a prompt hash once under a newer Payo', () => {
    const plan = planRegeneration(record(), BOTH, ctx({ installedVersion: '2.7.0' }));
    expect(plan.regenerate).toEqual(BOTH);
  });

  it('regenerates only the skills that name the old value of a shared fact', () => {
    const r = record({ answers: { ...record().answers, framework: 'remix' } });
    const files = { 't.md': 'Test Remix loaders.' };
    r.skills.testing.sha256 = sha256(files['t.md']);
    const plan = planRegeneration(
      r,
      BOTH,
      ctx({ answers: { ...r.answers, framework: 'nextjs' } }, files),
    );
    expect(plan).toEqual({ ...EMPTY, regenerate: ['testing'], keep: ['data-layer'] });
  });

  it('writes deleted and failed skills again and adds new ones', () => {
    const r = record({ failedSkills: ['security'] });
    const read = (rel: string): string | undefined => (rel === 'dl.md' ? 'dl' : undefined);
    expect(planRegeneration(r, [...BOTH, 'auth', 'security'], ctx({ read }))).toEqual({
      ...EMPTY,
      regenerate: ['testing', 'security'],
      added: ['auth'],
      keep: ['data-layer'],
    });
  });

  it('leaves an edited skill that is out of date to the user', () => {
    const answers = { ...record().answers, orm: 'drizzle' };
    const plan = planRegeneration(record(), BOTH, ctx({ answers }, { 'dl.md': 'mine' }));
    expect(plan).toEqual({ ...EMPTY, keep: ['testing'], editedStale: ['data-layer'] });
  });

  it('asks again about an edit kept while out of date', () => {
    const r = hashed();
    r.skills['data-layer'].stale = true;
    const plan = planRegeneration(r, BOTH, ctx({ hashes: SAME }, { 'dl.md': 'mine' }));
    expect(plan.editedStale).toEqual(['data-layer']);
  });

  it('replaces a template only when the agent can run', () => {
    const r = hashed();
    r.skills.testing.template = true;
    const on = planRegeneration(r, BOTH, ctx({ hashes: SAME }));
    expect(on.regenerate).toEqual(['testing']);
    const off = planRegeneration(r, BOTH, ctx({ hashes: SAME, agentAvailable: false }));
    expect(off.keep).toEqual(BOTH);
  });
});

describe('previewLines', () => {
  it('shows a line only for what happens', () => {
    const plan = { ...EMPTY, regenerate: ['auth'], keep: ['testing'] };
    expect(previewLines(plan, { backups: [], leftover: [] })).toEqual([
      '• Regenerate: auth',
      '• Keep: testing',
    ]);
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
