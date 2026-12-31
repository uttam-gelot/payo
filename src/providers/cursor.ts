import type { AiProvider } from '../generator/types';

export const cursorProvider: AiProvider = {
  id: 'cursor',
  displayName: 'Cursor',
  knownArtifacts: ['.cursorrules', '.cursor/rules'],
  agent: {
    binary: 'cursor-agent',
    // --output-format text keeps stdout clean; --force allows file writes.
    // cursor-agent has no flag-level tool allowlist (only user/project config
    // files, which payo must not mutate), so --force stays; the fenced prompt
    // and post-run output validation are the injection mitigations here.
    buildArgs: (p) => ['-p', p, '--force', '--output-format', 'text'],
    // Without --force, print mode proposes edits and does not apply them. Ask
    // mode is read-only as well, where the installed version has it.
    buildReadOnlyArgs: (p, caps) => [
      '-p',
      p,
      ...(caps?.supports('--mode') ? ['--mode', 'ask'] : []),
      ...(caps?.supports('--trust') ? ['--trust'] : []),
      '--output-format',
      'text',
    ],
  },
};
