/**
 * Which files a run really changed. Generation rewrites some files with the same
 * content (skill links, for one), and listing those as generated would hide the
 * few that matter.
 */
import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';

/** Identity of whatever is at `rel`: a link by its target, a file by its content. */
function identity(rel: string, cwd: string): string | undefined {
  const abs = path.resolve(cwd, rel);
  try {
    const st = fs.lstatSync(abs);
    if (st.isSymbolicLink()) return `link:${fs.readlinkSync(abs)}`;
    if (st.isDirectory()) return 'dir';
    return createHash('sha256').update(fs.readFileSync(abs)).digest('hex');
  } catch {
    return undefined;
  }
}

/** Remember the files in `rels` as they are now, to compare after a run. */
export function trackChanges(
  rels: string[],
  cwd: string = process.cwd(),
): (written: string[]) => string[] {
  const before = new Map(rels.map((rel) => [rel, identity(rel, cwd)]));
  // A path nobody predicted comes from the hook writer, which reports only
  // files it changed.
  return (written) =>
    written.filter((rel) => !before.has(rel) || before.get(rel) !== identity(rel, cwd));
}
