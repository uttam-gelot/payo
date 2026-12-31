import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'child_process';
import { createHash } from 'crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import path from 'path';

const installer = path.join(import.meta.dir, '..', '..', 'docs', 'install.sh');
const asset = `payo-${process.platform}-${process.arch}.tar.gz`;

let root: string;
let oldCopy: string;
let binDir: string;

function script(file: string, body: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
}

/** Serve a stand-in payo from disk, laid out like a GitHub release. */
function release(body: string): void {
  const dir = path.join(root, 'served', 'v9.9.9');
  script(path.join(dir, 'payo'), body);
  spawnSync('tar', ['-czf', path.join(dir, asset), '-C', dir, 'payo']);
  const sum = createHash('sha256')
    .update(readFileSync(path.join(dir, asset)))
    .digest('hex');
  writeFileSync(path.join(dir, 'SHA256SUMS'), `${sum}  ${asset}\n`);
}

/** HOME and PATH are replaced so the test never sees a real install. */
function install(): { status: number | null; output: string } {
  const res = spawnSync('sh', [installer], {
    encoding: 'utf8',
    env: {
      HOME: path.join(root, 'home'),
      PATH: '/usr/bin:/bin',
      TMPDIR: root,
      PAYO_VERSION: '9.9.9',
      PAYO_INSTALL_METHOD: 'binary',
      PAYO_RELEASE_BASE: `file://${root}/served`,
    },
  });
  return { status: res.status, output: res.stdout + res.stderr };
}

// The Windows installer is a separate script, and CI runs it on Windows.
describe.skipIf(process.platform === 'win32')('install.sh', () => {
  beforeEach(() => {
    root = realpathSync(mkdtempSync(path.join(tmpdir(), 'payo-install-')));
    binDir = path.join(root, 'home', '.local', 'bin');
    oldCopy = path.join(root, 'home', '.bun', 'bin', 'payo');
    script(oldCopy, 'echo 1.0.0');
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('installs a binary that starts and removes the older copy', () => {
    release('echo 9.9.9');
    const { status, output } = install();
    expect(output).toContain('payo 9.9.9 installed via binary');
    expect(status).toBe(0);
    expect(readdirSync(binDir)).toEqual(['payo']);
    expect(existsSync(oldCopy)).toBe(false);
  });

  it('keeps the older copy when the new binary is killed at launch', () => {
    release('kill -9 $$');
    const { status, output } = install();
    expect(status).toBe(1);
    expect(output).toContain('does not start on this machine');
    expect(output).not.toContain('installed via');
    expect(readdirSync(binDir)).toEqual([]);
    expect(existsSync(oldCopy)).toBe(true);
  });

  it('does not replace a working binary in the same folder', () => {
    script(path.join(binDir, 'payo'), 'echo 1.0.0');
    release('kill -9 $$');
    expect(install().status).toBe(1);
    expect(readdirSync(binDir)).toEqual(['payo']);
    expect(readFileSync(path.join(binDir, 'payo'), 'utf8')).toContain('1.0.0');
  });
});
