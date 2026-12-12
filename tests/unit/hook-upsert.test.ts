import { describe, it, expect } from 'bun:test';
import { readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { inTempProject } from '../helpers/tmpProject';
import { emitHooks } from '../../src/generator/hooks';
import { detectHooks } from '../../src/detect/hooks';
import { hasUnaddressedHookWork, planHooks } from '../../src/generator/hookplan';
import { stripLefthook, stripPreCommit, stripShell, hasPayoEntries } from '../../src/hookmarks';
import type { Answers } from '../../src/questions/types';

const NODE: Answers = {
  language: 'typescript',
  packageManager: 'bun',
  testRunner: 'bun-test',
  linter: 'eslint',
  formatter: 'prettier',
  verifyTiming: 'push',
};

const read = (dir: string, rel: string): string => readFileSync(join(dir, rel), 'utf8');
const marked = (text: string, name: string): string[] =>
  text.split('\n').filter((l) => l.includes(`payo:${name}`));

describe('hookmarks — strip Payo entries', () => {
  it('removes a lefthook entry with its key and keeps the developer entries', () => {
    const text = [
      'pre-push:',
      '  parallel: true',
      '  commands:',
      '    mine:',
      '      run: echo mine',
      '    payo-lint:',
      '      run: bunx eslint .  # payo:payo-lint',
      '',
    ].join('\n');
    const out = stripLefthook(text);
    expect(out.text).toBe(
      [
        'pre-push:',
        '  parallel: true',
        '  commands:',
        '    mine:',
        '      run: echo mine',
        '',
      ].join('\n'),
    );
    expect(out.stages).toEqual(['pre-push']);
  });

  it('removes a pre-commit entry and the local repo block it leaves empty', () => {
    const text = [
      'repos:',
      '  - repo: https://github.com/psf/black',
      '    hooks:',
      '      - id: black',
      '  - repo: local',
      '    hooks:',
      '      - id: payo-verify  # payo:payo-verify',
      '        name: payo-verify',
      '        entry: bun test',
      '        stages: [push]',
      '',
    ].join('\n');
    expect(stripPreCommit(text)).toBe(
      [
        'repos:',
        '  - repo: https://github.com/psf/black',
        '    hooks:',
        '      - id: black',
        '',
      ].join('\n'),
    );
  });

  it('removes only marked lines from a shell hook', () => {
    const text = '#!/usr/bin/env sh\nnpx lint-staged\nbun test || exit 1  # payo:payo-verify\n';
    expect(stripShell(text)).toBe('#!/usr/bin/env sh\nnpx lint-staged\n');
    expect(hasPayoEntries(text)).toBe(true);
    expect(hasPayoEntries(stripShell(text))).toBe(false);
  });
});

// Each runner, from a fresh repo: Payo writes its checks, the developer adds a
// line of their own, and the next runs change the answers.
const RUNNERS = [
  {
    hookRunner: 'lefthook',
    file: 'lefthook.yml',
    addOwn: (t: string) =>
      t.replace(
        'pre-push:\n  commands:\n',
        'pre-push:\n  commands:\n    mine:\n      run: echo mine\n',
      ),
    own: '    mine:\n      run: echo mine\n',
  },
  {
    hookRunner: 'husky',
    file: '.husky/pre-push',
    addOwn: (t: string) => t + 'echo mine\n',
    own: 'echo mine\n',
  },
  {
    hookRunner: 'native',
    file: '.githooks/pre-push',
    addOwn: (t: string) => t + 'echo mine\n',
    own: 'echo mine\n',
  },
  {
    hookRunner: 'pre-commit',
    file: '.pre-commit-config.yaml',
    addOwn: (t: string) =>
      t.replace(
        'repos:\n',
        'repos:\n  - repo: https://example.com/mine\n    hooks:\n      - id: mine\n',
      ),
    own: '  - repo: https://example.com/mine\n    hooks:\n      - id: mine\n',
  },
] as const;

describe('emitHooks — a re-run keeps Payo entries current', () => {
  for (const r of RUNNERS) {
    describe(r.hookRunner, () => {
      const first: Answers = { ...NODE, gitleaks: true, hookRunner: r.hookRunner };

      it('replaces a changed command and leaves the developer line alone', () =>
        inTempProject((dir) => {
          emitHooks(first, ['claude']);
          writeFileSync(join(dir, r.file), r.addOwn(read(dir, r.file)));

          const files = emitHooks({ ...first, linter: 'biome' }, ['claude']);
          const text = read(dir, r.file);
          expect(files).toContain(r.file);
          expect(text).toContain(r.own);
          expect(text).toContain('biome lint .');
          expect(text).not.toContain('eslint .');
          expect(marked(text, 'payo-lint').length).toBe(1);
          expect(marked(text, 'payo-secret-scan').length).toBe(1);

          // Same answers again: nothing changes.
          expect(emitHooks({ ...first, linter: 'biome' }, ['claude'])).not.toContain(r.file);
          expect(read(dir, r.file)).toBe(text);
        }));

      it('deletes the checks that are no longer wanted', () =>
        inTempProject((dir) => {
          emitHooks(first, ['claude']);
          writeFileSync(join(dir, r.file), r.addOwn(read(dir, r.file)));

          emitHooks({ ...first, verifyTiming: undefined }, ['claude']);
          const text = read(dir, r.file);
          expect(text).toContain(r.own);
          expect(marked(text, 'payo-secret-scan').length).toBe(1);
          for (const name of ['payo-verify', 'payo-lint', 'payo-format'])
            expect(marked(text, name)).toEqual([]);
        }));

      it('drops its own check once the developer runs that tool themselves', () =>
        inTempProject((dir) => {
          emitHooks(first, ['claude']);
          const withLint =
            r.hookRunner === 'pre-commit'
              ? read(dir, r.file).replace(
                  'repos:\n',
                  'repos:\n  - repo: https://example.com/lint\n    hooks:\n      - id: eslint\n',
                )
              : r.hookRunner === 'lefthook'
                ? read(dir, r.file).replace(
                    'pre-push:\n  commands:\n',
                    'pre-push:\n  commands:\n    my-lint:\n      run: npx eslint src\n',
                  )
                : read(dir, r.file) + 'npx eslint src\n';
          writeFileSync(join(dir, r.file), withLint);

          emitHooks(first, ['claude']);
          const text = read(dir, r.file);
          expect(text).toContain('eslint');
          expect(marked(text, 'payo-lint')).toEqual([]);
          expect(marked(text, 'payo-verify').length).toBe(1);
        }));
    });
  }

  it('moves checks to the stage the answers now name (lefthook)', () =>
    inTempProject((dir) => {
      emitHooks({ ...NODE, hookRunner: 'lefthook' }, ['claude']);
      emitHooks({ ...NODE, hookRunner: 'lefthook', verifyTiming: 'commit' }, ['claude']);
      const text = read(dir, 'lefthook.yml');
      expect(text).toContain('pre-commit:\n  commands:\n    payo-verify:');
      // Nothing of Payo's is left at pre-push, so the empty stage goes too.
      expect(text).not.toContain('pre-push:');
    }));
});

describe('detection ignores Payo entries', () => {
  it('reports no coverage, but a Payo-managed config, after a Payo run', () =>
    inTempProject(() => {
      emitHooks({ ...NODE, gitleaks: true, hookRunner: 'lefthook' }, ['claude']);
      const hooks = detectHooks()!;
      expect(hooks.runner).toBe('lefthook');
      expect(hooks.coverage).toEqual({ 'pre-commit': [], 'pre-push': [] });
      expect(hooks.payoManaged).toBe(true);
    }));

  it('still sees the developer line beside Payo entries', () =>
    inTempProject((dir) => {
      emitHooks({ ...NODE, hookRunner: 'husky' }, ['claude']);
      writeFileSync(
        join(dir, '.husky/pre-push'),
        read(dir, '.husky/pre-push') + 'npx eslint src\n',
      );
      expect(detectHooks()!.coverage['pre-push']).toEqual(['lint']);
    }));

  it('does not ask the hook-policy question for a Payo-managed config', () => {
    const existingHooks = {
      runner: 'lefthook',
      configPath: 'lefthook.yml',
      coverage: { 'pre-commit': [], 'pre-push': [] },
    };
    expect(hasUnaddressedHookWork({ ...NODE, existingHooks })).toBe(true);
    expect(
      hasUnaddressedHookWork({ ...NODE, existingHooks: { ...existingHooks, payoManaged: true } }),
    ).toBe(false);
  });

  it('leaves Payo entries untouched when this run says leave', () =>
    inTempProject((dir) => {
      emitHooks({ ...NODE, hookRunner: 'lefthook' }, ['claude']);
      const before = read(dir, 'lefthook.yml');
      const a = { ...NODE, linter: 'biome', hookPolicy: 'leave' };
      expect(planHooks(a).write).toEqual([]);
      expect(emitHooks(a, ['claude'])).not.toContain('lefthook.yml');
      expect(read(dir, 'lefthook.yml')).toBe(before);
    }));
});
