/**
 * Skill-enforcement hooks. Payo's generated guardrail skills are markdown the
 * agent may ignore, so this module emits executable hooks that fire regardless:
 *
 *  - a MECHANICAL git hook (gitleaks / tests) that HARD-BLOCKS on failure —
 *    tool-agnostic, covers humans too. Written for whichever runner the user
 *    picked on a repo that has none; merged into the existing runner when one is
 *    already present, so the developer's setup is respected, never clobbered.
 *  - a NATIVE pre-tool gate per supported tool (Claude / Cursor / Copilot / Codex
 *    / Antigravity) on `git commit` / `git push` and destructive queries. It runs
 *    no model; it either raises the tool's confirm prompt for the HUMAN
 *    (confirm-push, DB-safety) or denies the command until the change-audit skill
 *    records a pass for that exact change, forcing the AGENT to run it first
 *    (change-audit). Windsurf's hook is block-only (no reason reaches the agent),
 *    so it — like tools with no hook at all — is covered by the mechanical floor.
 *
 * Every Payo-written entry carries a `payo:` marker. A re-run removes its own
 * marked entries and writes the current checks in their place, so a changed
 * command is updated, a dropped check is deleted, and running Payo twice with
 * the same answers changes nothing. Unmarked lines are never touched.
 */
import fs from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';
import type { Answers } from '../questions/types';
import { writeArtifact, resolveContained } from './paths';
import { writeFileAtomic } from '../fsutil';
import { probeCommand } from './agent';
import {
  planHooks,
  auditKeyCommand,
  AUDIT_RECEIPT,
  type HookPlan,
  type PlannedCheck,
} from './hookplan';
import type { HookRunner } from '../detect/hooks';
import { pmAddDev, pmExec } from '../stack/commands';
import {
  PAYO_MARK as MARK,
  stripLefthook,
  pruneLefthook,
  stripShell,
  stripPreCommit,
} from '../hookmarks';

/**
 * A mechanical check: a command that hard-blocks the given git stage on failure.
 * Which checks exist and whether the repo's own runner already covers them is
 * decided by `planHooks`; this module only writes what the plan hands it.
 */
type Check = PlannedCheck;

// ---------------------------------------------------------------------------
// Mechanical layer — the chosen runner (greenfield) or merge into the existing one
// ---------------------------------------------------------------------------

/**
 * The header written at the top of a config Payo creates from scratch — what
 * the runner is, how to install it, and how to wire it into the repo. Only ever
 * written on a fresh file: a config the developer already has keeps its own top.
 * `#` comments, which every target format (YAML and sh) reads the same way.
 */
const SETUP_BANNER: Partial<Record<HookRunner, string>> = {
  lefthook:
    '# Created by Payo — git hooks that enforce the generated guardrail skills.\n' +
    '#\n' +
    '# Requires the lefthook binary. Install it once with any of:\n' +
    '#   brew install lefthook            # macOS / Linux (Homebrew)\n' +
    '#   npm  install -D lefthook         # Node projects\n' +
    '#   go   install github.com/evilmartians/lefthook@latest\n' +
    '# Then wire it into this repo:\n' +
    '#   lefthook install\n' +
    '# Docs: https://github.com/evilmartians/lefthook\n',
  'pre-commit':
    '# Created by Payo — git hooks that enforce the generated guardrail skills.\n' +
    '#\n' +
    '# Requires the pre-commit framework. Install it once with any of:\n' +
    '#   brew install pre-commit          # macOS / Linux (Homebrew)\n' +
    '#   pip  install pre-commit          # Python projects\n' +
    '# Then wire it into this repo:\n' +
    '#   pre-commit install\n' +
    '#   pre-commit install --hook-type pre-push\n' +
    '# Docs: https://pre-commit.com\n',
  native:
    '# Created by Payo — git hooks that enforce the generated guardrail skills.\n' +
    '#\n' +
    '# Plain git hooks, no dependency. Point git at this directory once:\n' +
    '#   git config core.hooksPath .githooks\n',
};

/**
 * The banner for a fresh config. husky is an npm package, so its install and
 * wire-up lines use the project's own package manager (`bun add -d husky`,
 * `bunx husky`): a Bun repo must not be told to run npm.
 */
function setupBanner(runner: HookRunner, a: Answers): string {
  if (runner !== 'husky') return SETUP_BANNER[runner] ?? '';
  return (
    '# Created by Payo — git hooks that enforce the generated guardrail skills.\n' +
    '#\n' +
    '# Requires husky. Install it once with:\n' +
    `#   ${pmAddDev(a, 'husky')}\n` +
    '# Then wire it into this repo:\n' +
    `#   ${pmExec(a, 'husky')}\n` +
    '# Docs: https://typicode.github.io/husky\n'
  );
}

/** Render a fresh `lefthook.yml` for the given checks. */
function renderLefthook(checks: Check[]): string {
  const byStage = (stage: Check['stage']): Check[] => checks.filter((c) => c.stage === stage);
  const block = (stage: Check['stage']): string => {
    const items = byStage(stage);
    if (items.length === 0) return '';
    const lines = items
      .map((c) => `    ${c.name}:\n      run: ${c.run}  # ${MARK}${c.name}`)
      .join('\n');
    return `${stage}:\n  commands:\n${lines}\n`;
  };
  return (
    SETUP_BANNER.lefthook +
    '\n' +
    [block('pre-commit'), block('pre-push')].filter(Boolean).join('\n')
  );
}

/**
 * Write Payo's commands into an existing `lefthook.yml` text under each stage's
 * `commands:` map (adding the stage block when absent). Payo's earlier entries
 * are removed first, so the result holds exactly `checks`, and a stage or
 * `commands:` map that only held Payo entries goes when it ends up empty.
 * Line-oriented so it does not need a YAML parser.
 */
export function mergeLefthook(text: string, checks: Check[]): string {
  const stripped = stripLefthook(text);
  let out = stripped.text;
  if (checks.length > 0 && !out.endsWith('\n') && out !== '') out += '\n';
  const stages: Check['stage'][] = ['pre-commit', 'pre-push'];
  for (const stage of stages) {
    const items = checks.filter((c) => c.stage === stage);
    if (items.length === 0) continue;
    const entries = items
      .map((c) => `    ${c.name}:\n      run: ${c.run}  # ${MARK}${c.name}`)
      .join('\n');
    const lines = out.split('\n');
    const stageIdx = lines.findIndex((l) => l.replace(/\s+$/, '') === `${stage}:`);
    if (stageIdx === -1) {
      out += `${stage}:\n  commands:\n${entries}\n`;
      continue;
    }
    // Find (or create) the `commands:` line belonging to this stage.
    let cmdIdx = -1;
    for (let i = stageIdx + 1; i < lines.length; i++) {
      if (/^\S/.test(lines[i])) break; // next top-level key — stage ended
      if (/^\s+commands:\s*$/.test(lines[i])) {
        cmdIdx = i;
        break;
      }
    }
    if (cmdIdx === -1) {
      lines.splice(stageIdx + 1, 0, '  commands:', entries);
    } else {
      lines.splice(cmdIdx + 1, 0, entries);
    }
    out = lines.join('\n');
  }
  out = pruneLefthook(out, stripped.stages);
  if (out === text) return text;
  return out.endsWith('\n') || out === '' ? out : out + '\n';
}

/**
 * Append a marked command line to a shell-script hook (husky / native).
 * `runner` names whose banner a brand-new file gets; omit it to write the bare
 * shebang, which is what merging into a developer's existing setup wants.
 *
 * Every command carries its own `|| exit 1`. A shell script exits with the
 * status of its LAST line, so four bare commands would let a failing secret
 * scan through as long as the format check that followed it passed. Guarding
 * per line rather than with a `set -e` at the top is what makes this safe to
 * append to a script the developer wrote — their existing lines keep their
 * existing semantics.
 */
function appendShellHook(absPath: string, checks: Check[], banner?: string): boolean {
  const current = fs.existsSync(absPath) ? fs.readFileSync(absPath, 'utf8') : '';
  if (!current && checks.length === 0) return false;
  // Payo's earlier lines go first, so the file ends up with exactly `checks`.
  const existing = stripShell(current);
  const lines = checks.map((c) => `${c.run} || exit 1  # ${MARK}${c.name}\n`).join('');
  const header = current ? '' : `#!/usr/bin/env sh\n${banner ?? ''}`;
  const sep = existing && lines && !existing.endsWith('\n') ? '\n' : '';
  const body = `${header}${existing}${sep}${lines}`;
  if (body === current) return false;
  writeFileAtomic(absPath, body);
  try {
    fs.chmodSync(absPath, 0o755);
  } catch {
    /* best-effort executable bit */
  }
  return true;
}

/**
 * Append a marked `repo: local` entry to a `.pre-commit-config.yaml`, creating
 * the file (banner and `repos:` key included) when the repo has none yet.
 * Payo's earlier entries are removed first, so the file ends up with exactly
 * `checks`.
 */
function appendPreCommit(absPath: string, checks: Check[], fresh: boolean): boolean {
  if (fresh && checks.length === 0) return false;
  const current = fresh ? '' : fs.readFileSync(absPath, 'utf8');
  const existing = stripPreCommit(current);
  if (checks.length === 0) {
    if (existing === current) return false;
    writeFileAtomic(absPath, existing);
    return true;
  }
  const hooks = checks
    .map(
      (c) =>
        `      - id: ${c.name}  # ${MARK}${c.name}\n` +
        `        name: ${c.name}\n` +
        `        entry: ${c.run}\n` +
        `        language: system\n` +
        `        pass_filenames: false\n` +
        `        stages: [${c.stage === 'pre-commit' ? 'commit' : 'push'}]`,
    )
    .join('\n');
  const entry = `  - repo: local\n    hooks:\n${hooks}\n`;
  const head = fresh ? `${SETUP_BANNER['pre-commit']}\nrepos:\n` : existing;
  const body = head.endsWith('\n') ? head + entry : head + '\n' + entry;
  if (body === current) return false;
  writeFileAtomic(absPath, body);
  return true;
}

/**
 * Write the plan's checks into the repo's hook config. Greenfield → a fresh
 * config for the runner the user picked. Existing runner → append into it,
 * never rewriting a line the developer wrote. Both directions share one branch
 * per runner: the only difference is that a fresh file also gets the runner's
 * install banner. Whether anything is written at all was already decided by
 * `planHooks`, which is what respects both the user's "leave my hooks alone"
 * choice and their "no runner at all" choice. Returns the paths touched.
 */
function emitMechanical(plan: HookPlan, a: Answers): string[] {
  const checks = plan.write;
  // A config that already holds Payo entries is still visited with no checks to
  // write, so the entries no longer planned are removed.
  if (checks.length === 0 && !plan.managed) return [];

  switch (plan.runner) {
    case 'lefthook': {
      const rel = plan.configPath!;
      if (plan.greenfield) {
        writeArtifact({ path: rel, content: renderLefthook(checks) });
        return [rel];
      }
      const abs = resolveContained(rel);
      const current = fs.readFileSync(abs, 'utf8');
      const merged = mergeLefthook(current, checks);
      if (merged === current) return [];
      writeFileAtomic(abs, merged);
      return [rel];
    }
    case 'husky':
    case 'native': {
      const base = plan.configPath!;
      const touched: string[] = [];
      for (const stage of ['pre-commit', 'pre-push'] as const) {
        const rel = path.join(base, stage);
        const staged = checks.filter((c) => c.stage === stage);
        if (staged.length === 0 && !plan.managed) continue;
        // A native hooksPath may point outside cwd; keep writes contained to the
        // project unless it is explicitly absolute.
        const abs = path.isAbsolute(base) ? path.join(base, stage) : resolveContained(rel);
        if (
          appendShellHook(abs, staged, plan.greenfield ? setupBanner(plan.runner, a) : undefined)
        ) {
          touched.push(rel);
        }
      }
      return touched;
    }
    case 'pre-commit': {
      const rel = plan.configPath!;
      const abs = resolveContained(rel);
      // A greenfield pre-commit repo has no config file to read yet.
      return appendPreCommit(abs, checks, plan.greenfield) ? [rel] : [];
    }
    case 'simple-git-hooks':
      // planHooks never routes writes here — its config maps a stage to ONE
      // command string, so adding a check means rewriting the user's own line.
      return [];
  }
}

// ---------------------------------------------------------------------------
// Native pre-tool gate — Claude / Cursor / Copilot / Codex / Antigravity
// ---------------------------------------------------------------------------

/**
 * A gate on a pending command.
 *
 * `ask` raises the tool's own permission prompt: the message goes to the HUMAN,
 * who answers yes or no. That is right for "confirm you meant this".
 *
 * `deny` blocks the call and feeds the message back to the AGENT, which is the
 * only decision that can make the agent DO something first. `ask` cannot: the
 * human approves the prompt, the command runs, and the requested work never
 * happens — which is exactly how the change-audit gate used to be skipped.
 */
interface Gate {
  match: 'commit' | 'push' | 'sql';
  decision: 'deny' | 'ask';
  message: string;
}

/** The gates implied by the answers, keyed to the git action / query they guard. */
function gates(a: Answers): Gate[] {
  const g: Gate[] = [];
  if (a.auditSkill === true) {
    const push = a.auditTiming !== 'commit';
    const act = push ? 'push' : 'commit';
    g.push({
      match: push ? 'push' : 'commit',
      decision: 'deny',
      message:
        `Run the change-audit skill on this change before ${push ? 'pushing' : 'committing'}. ` +
        `It records a pass only when the audit finds no conflict, and this ${act} stays blocked ` +
        `until then — re-running the ${act} without it will keep failing. It reads the diff only; ` +
        'it does not run tests, linters or formatters.',
    });
  }
  if (a.confirmPush === true) {
    g.push({
      match: 'push',
      decision: 'ask',
      message: 'Confirm you intend to push to the remote.',
    });
  }
  if (a.dbSafety === true) {
    g.push({
      match: 'sql',
      decision: 'ask',
      message:
        'Review this command before running it — it looks like destructive SQL or a migration.',
    });
  }
  return g;
}

/**
 * `git`, then any global options, then the subcommand: `git commit`,
 * `git -C repo commit`, `git -c k=v push`, `git --no-pager commit`. An option may
 * take one value: a bare word or a quoted path. Matching only `git[[:space:]]+commit`
 * let any global option walk past the gate, and agents use `-C` all the time,
 * especially across worktrees.
 */
const GIT_SUBCOMMAND =
  'git([[:space:]]+-[^[:space:]]+' +
  // An option value: a quoted path (JSON-escaped `\"…\"` or `'…'`), or one bare word.
  `([[:space:]]+(\\\\?"[^"]*"|'[^']*'|[^-[:space:]][^[:space:]]*))?)*[[:space:]]+`;

const MATCH_PATTERN: Record<'push' | 'commit', string> = {
  push: `${GIT_SUBCOMMAND}push`,
  commit: `${GIT_SUBCOMMAND}commit`,
};

/**
 * Shell that sets `CMD` to the command the tool is about to run, still
 * JSON-escaped (`\"`, `\n`) as the patterns expect. Claude and Codex nest it in
 * `tool_input.command`, Cursor puts `command` at the top level; the last
 * unescaped `"command"` key is the one. The rest of the input (the Bash
 * `description`, the cwd, the transcript path) is not the command: matching it
 * asked about SQL for a description that began "Drop focus color…". When no
 * `command` string is found (a shape the gate does not know), `CMD` is the whole
 * input, so an unknown shape is still checked, never skipped.
 */
const EXTRACT_COMMAND =
  `CMD=$(printf '%s' "$IN" | sed -nE ${shSingleQuote('s/.*"command"[[:space:]]*:[[:space:]]*"(([^"\\\\]|\\\\.)*)".*/\\1/p')} | head -n 1)\n` +
  '[ -n "$CMD" ] || CMD=$IN';

/**
 * A word start inside the JSON-escaped command: line start, a character that
 * cannot be part of a name, or an escaped newline (`\n`) between the lines of a
 * multi-line command or heredoc.
 */
const WORD_START = '(^|[^[:alnum:]_.-]|\\\\n)';

/** Commands that destroy or rewrite a database on their own. */
const DB_DESTRUCTIVE_TOOL =
  `${WORD_START}(` +
  [
    'prisma[[:space:]]+(migrate[[:space:]]+(reset|deploy)|db[[:space:]]+push)',
    'drizzle-kit[[:space:]]+(push|drop)',
    'supabase[[:space:]]+db[[:space:]]+(reset|push)',
    '(rails|rake)[[:space:]]+db:(drop|reset|schema:load)',
    'manage\\.py[[:space:]]+flush',
    'artisan[[:space:]]+(migrate:(fresh|reset)|db:wipe)',
    'typeorm[[:space:]]+schema:drop',
    'flyway[[:space:]]+clean',
    'dropdb',
    'redis-cli[[:space:]].*flush(all|db)',
    '(run|bun|pnpm|yarn)[[:space:]]+db:(reset|drop|push|wipe|fresh)',
  ].join('|') +
  ')';

/** A database client that would run the statements on the same command line. */
const DB_CLIENT =
  `${WORD_START}(psql|mysql|mariadb|sqlite3|sqlcmd|mongosh|clickhouse-client|duckdb)([[:space:]]|$)` +
  '|wrangler[[:space:]]+d1[[:space:]]+execute';

/** Destructive statements: SQL, and the mongosh equivalents. */
const DESTRUCTIVE_STATEMENT =
  '(^|[^[:alnum:]_]|\\\\n)(DROP[[:space:]]+(TABLE|DATABASE|SCHEMA|INDEX|VIEW|COLUMN)|TRUNCATE[[:space:]]|' +
  'DELETE[[:space:]]+FROM|ALTER[[:space:]]+TABLE[[:space:]].*DROP[[:space:]]|' +
  'UPDATE[[:space:]]+[^[:space:]]+[[:space:]]+SET[[:space:]])' +
  '|\\.(dropDatabase|drop|deleteMany)\\(';

/** `grep` of the extracted command, case-insensitive. */
function cmdMatches(pattern: string): string {
  return `printf '%s' "$CMD" | grep -qiE ${shSingleQuote(pattern)}`;
}

/**
 * The shell condition for a gate. A SQL keyword alone proves nothing: it shows
 * up in commit messages, grep patterns and source written through a heredoc. It
 * counts only when a database client runs on the same command line, or when the
 * command is a tool that destroys data by itself (`prisma migrate reset`).
 */
function gateCondition(match: Gate['match']): string {
  if (match !== 'sql') return cmdMatches(MATCH_PATTERN[match]);
  return `{ ${cmdMatches(DB_DESTRUCTIVE_TOOL)} || { ${cmdMatches(DB_CLIENT)} && ${cmdMatches(DESTRUCTIVE_STATEMENT)}; }; }`;
}

/**
 * Commands that move HEAD. The push key is HEAD as it is when the hook runs, so
 * `git commit -am x && git push` would push a commit the receipt never saw. A
 * push chained after one of these is denied outright, whatever the receipt says.
 */
const MOVES_HEAD = `${GIT_SUBCOMMAND}(commit|merge|rebase|cherry-pick|am|pull|reset|revert|switch|checkout)`;

/**
 * Commit forms that can commit more than the staged changes, which are all the
 * change-audit skill reads. `-a`, `-i`, `-o`, `-p` (alone or in a cluster such as
 * `-am`), their long names, and paths after `--` pull working-tree content into
 * the commit; a `git add` (or any index change) chained before the commit stages
 * it after the hook has run. Checked only while the working tree holds unstaged
 * or untracked changes: on a clean tree every form commits exactly the index.
 * The flags are matched case-sensitively, so `-A`/`-C` options never count.
 */
const PAST_INDEX_FLAGS =
  `${GIT_SUBCOMMAND}commit[^;&|]*[[:space:]]` +
  // A short-flag cluster holding a/i/o/p before any value-taking flag (m F C c t):
  // `-a`, `-am`, `-qam`, but not `-ma` (message "a").
  `(-[^-[:space:]mFCct"'\\\\]*[aiop]|--(all|include|only|patch|interactive)?([[:space:]=]|$|"|\\\\))`;
const PAST_INDEX_CHAIN = `${GIT_SUBCOMMAND}(add|stage|rm|mv|restore|reset|stash|apply|update-index).*${GIT_SUBCOMMAND}commit`;

/** An unquoted path token as it appears inside the hook's JSON input. */
const PATH_TOKEN = '([^[:space:]";&|\\\\]+)';

/**
 * Shell that moves the gate into the repository the command will act on, so
 * the key and the receipt come from that repo and not from wherever the hook
 * happens to run. Honours a `cd <dir> &&` (or `;`) before the git command and a
 * `-C <dir>` on it, in that order, as git would. A path it cannot read (quoted,
 * or a directory that does not exist) sets `U`, and the gate then denies: a
 * fingerprint of the wrong repo is worse than none.
 */
function enterTargetRepo(): string {
  // A command boundary in the JSON input: start, a non-word character, or a
  // JSON-escaped newline (`\n`) between the lines of a multi-line command.
  const start = '(^|[^[:alnum:]_./-]|\\\\n)';
  const sep = '[[:space:]]*(&&|;|\\\\n)';
  // `#` delimits the sed expressions: the patterns use `/` and `|` themselves.
  const cdDir = `s#.*${start}cd[[:space:]]+${PATH_TOKEN}${sep}.*git.*#\\2#p`;
  const gitC = `s#.*git[[:space:]][^;&|]*-C[[:space:]]+${PATH_TOKEN}.*#\\1#p`;
  const quoted = `${start}cd[[:space:]]+(\\\\"|')|git[[:space:]][^;&|]*-C[[:space:]]+(\\\\"|')`;
  return [
    `  U=; printf '%s' "$CMD" | grep -qE ${shSingleQuote(quoted)} && U=1`,
    `  for P in "$(printf '%s' "$CMD" | sed -nE ${shSingleQuote(cdDir)} | head -n 1)" "$(printf '%s' "$CMD" | sed -nE ${shSingleQuote(gitC)} | head -n 1)"; do`,
    '    [ -n "$P" ] || continue',
    '    case $P in "~"*) P="$HOME${P#"~"}";; esac',
    '    cd "$P" 2>/dev/null || U=1',
    '  done',
  ].join('\n');
}

/** Safe single-quoted sh literal (handles an apostrophe inside a message). */
function shSingleQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** Print `message` through one of the tool's decision templates, then stop. */
function emitDecision(message: string, template: string): string {
  return `MSG=${shSingleQuote(message)}; printf '${template}' "$MSG"; exit 0`;
}

/**
 * Deny a commit that could carry unstaged work past the staged-only audit (see
 * `PAST_INDEX_FLAGS`). Quoted strings are dropped first, so a message such as
 * `-m "drop -a"` is not read as a flag.
 */
function commitPastIndex(template: string): string[] {
  const message =
    'This commit can include changes that are not staged, and the change-audit skill checks ' +
    'staged changes only. Stage what you want to commit with git add, run the change-audit ' +
    'skill, then run git commit as its own command, without -a, -i, -o, -p or paths.';
  const stripQuoted = `s/\\\\"[^"]*\\\\"//g; s/'[^']*'//g`;
  return [
    '  if git rev-parse --git-dir >/dev/null 2>&1 && { ! git diff --quiet 2>/dev/null || [ -n "$(git ls-files -o --exclude-standard 2>/dev/null | head -n 1)" ]; }; then',
    `    S=$(printf '%s' "$CMD" | sed -E ${shSingleQuote(stripQuoted)})`,
    `    if printf '%s' "$S" | grep -qE ${shSingleQuote(PAST_INDEX_FLAGS)} || printf '%s' "$CMD" | grep -qiE ${shSingleQuote(PAST_INDEX_CHAIN)}; then`,
    `      ${emitDecision(message, template)}`,
    '    fi',
    '  fi',
  ];
}

/**
 * The deny branch: block the command until the change-audit skill has recorded a
 * pass for THIS change. The gate only READS the receipt (`auditKeyCommand` +
 * `AUDIT_RECEIPT`, shared with the skill) — it never writes it. That is the whole
 * fix: a hook that stamps its own gate is opened by a blind retry, so an agent
 * that ignores the deny and re-runs the command walks through without ever
 * auditing. Here the receipt exists only if the skill wrote it, and only for the
 * exact change it signed off, so a blind retry — or a retry while a conflict is
 * unresolved — stays blocked.
 *
 * The gate steps aside when there is nothing to audit: the key cannot be read
 * (not a repo, no commits yet for a push), or nothing is staged for a commit.
 * Without that, an empty index hashed to a constant, an audit of the empty diff
 * recorded it, and every later `git commit -a` walked through.
 */
function denyBranch(gate: Gate, template: string): string {
  const timing = gate.match === 'commit' ? 'commit' : 'push';
  const unresolved =
    `Payo's change-audit gate cannot tell which repository this ${timing} runs in. ` +
    'Run it with an unquoted path (cd <dir> && git ..., or git -C <dir> ...) to an existing directory.';
  const chained =
    'Run git push as its own command. Chained after a command that moves HEAD (commit, merge, ' +
    'rebase, pull, reset ...), the gate cannot tell which commits will be pushed. Commit first, ' +
    'run the change-audit skill, then push.';
  return [
    `if ${gateCondition(gate.match)}; then`,
    enterTargetRepo(),
    `  if [ -n "$U" ]; then ${emitDecision(unresolved, template)}; fi`,
    ...(timing === 'push'
      ? [
          `  if ${cmdMatches(`${MOVES_HEAD}.*${MATCH_PATTERN.push}`)}; then ${emitDecision(chained, template)}; fi`,
        ]
      : []),
    ...(timing === 'commit' ? commitPastIndex(template) : []),
    `  K=$(${auditKeyCommand(timing)}); R=${AUDIT_RECEIPT}`,
    // Nothing staged: nothing for the audit to read, and the forms that could
    // commit unstaged work were already denied above.
    ...(timing === 'commit' ? ['  git diff --cached --quiet 2>/dev/null && K='] : []),
    `  if [ -n "$K" ] && [ "$(cat "$R" 2>/dev/null)" != "$K" ]; then`,
    `    ${emitDecision(gate.message, template)}`,
    '  fi',
    'fi',
  ].join('\n');
}

/**
 * The ask chain: one self-contained block per gate, first match wins. Each block
 * prints its tool's `ask` decision and `exit 0`; a non-match falls THROUGH to the
 * next block (and ultimately to the allow-default), rather than the old combined
 * `if/elif/else exit 0` that swallowed the fall-through. Falling through is what
 * lets `spec.allowDefault` emit an explicit allow for tools that require a
 * decision on every call (Antigravity). Ordering (push → commit → sql) is set by
 * the caller, so the more specific message still wins.
 */
function askBranches(asks: Gate[], template: string): string {
  return asks
    .map((g) => `if ${gateCondition(g.match)}; then ` + `${emitDecision(g.message, template)}; fi`)
    .join('\n');
}

/**
 * The POSIX-sh gate: read the tool's stdin (the pending command, in whatever
 * JSON shape) and decide. The deny gate runs first and returns immediately; on
 * the retry it falls through to the ask chain, so a repo with both change-audit
 * and confirm-push still gets its confirm prompt. Order among asks is push →
 * commit → sql, so the more specific message wins. `spec.allowDefault`, when set,
 * emits an explicit allow on the final fall-through — some tools (Antigravity)
 * treat "no output" as an error and deny everything, so they need a decision on
 * every call. The leading marker comment is what a re-run recognises as ours.
 */
function gateCommand(relevant: Gate[], spec: AskTool): string {
  const deny = relevant.find((g) => g.decision === 'deny');
  const asks = relevant.filter((g) => g.decision === 'ask');
  return [
    `# ${GATE_MARK}`,
    'IN=$(cat)',
    EXTRACT_COMMAND,
    ...(deny ? [denyBranch(deny, spec.denyTemplate)] : []),
    ...(asks.length > 0 ? [askBranches(asks, spec.askTemplate)] : []),
    ...(spec.allowDefault ? [`printf '%s' '${spec.allowDefault}'`] : []),
    'exit 0',
  ].join('\n');
}

/** The marker that identifies a Payo-written gate entry inside a tool config. */
const GATE_MARK = `${MARK}skill-gate`;

/** True when a parsed config entry is a gate Payo wrote on an earlier run. */
function isPayoGate(entry: unknown): boolean {
  return JSON.stringify(entry ?? null).includes(GATE_MARK);
}

/** A `PreToolUse` array entry wrapping our sh command (Claude / Codex shape). */
function preToolUseEntry(command: string, matcher: string): unknown {
  return { matcher, hooks: [{ type: 'command', command }] };
}

/** Fresh Claude/Codex-shaped config carrying only our gate. */
function wrapPreToolUse(command: string, matcher: string): unknown {
  return { hooks: { PreToolUse: [preToolUseEntry(command, matcher)] } };
}

/**
 * Upsert our gate into a Claude/Codex-shaped config: keep the developer's other
 * `PreToolUse` entries, drop any gate a previous Payo run left behind, then add
 * the current one. Shared by both tools since their config shape is identical.
 */
function mergePreToolUse(existing: unknown, command: string, matcher: string): unknown {
  const cfg = (existing && typeof existing === 'object' ? { ...existing } : {}) as Record<
    string,
    unknown
  >;
  const hooks = (cfg.hooks && typeof cfg.hooks === 'object' ? { ...cfg.hooks } : {}) as Record<
    string,
    unknown
  >;
  const pre = Array.isArray(hooks.PreToolUse)
    ? (hooks.PreToolUse as unknown[]).filter((e) => !isPayoGate(e))
    : [];
  pre.push(preToolUseEntry(command, matcher));
  hooks.PreToolUse = pre;
  cfg.hooks = hooks;
  return cfg;
}

/** The Antigravity `PreToolUse` block for our gate (its matcher is `run_command`). */
function antigravityGate(command: string): unknown {
  return { PreToolUse: [{ matcher: 'run_command', hooks: [{ type: 'command', command }] }] };
}

/** Per-tool native `ask` config: where it lives and how to shape it. */
interface AskTool {
  /** Config file path, project-relative. */
  configPath: string;
  /** printf template emitting this tool's `ask` decision, `%s` = message to the human. */
  askTemplate: string;
  /** printf template emitting this tool's `deny` decision, `%s` = message to the agent. */
  denyTemplate: string;
  /**
   * Literal decision printed on the final fall-through, for tools that require a
   * decision on every call (Antigravity: "no output" is treated as an error and
   * denies everything). Omit for tools where silence means allow (Claude, Codex,
   * Cursor, Copilot).
   */
  allowDefault?: string;
  /**
   * One-time step the user must take before this tool will run the gate, surfaced
   * by `hookSetupHints` when the gate file is written (e.g. Codex requires
   * trusting non-managed hooks). Omit for tools that activate on write.
   */
  activationHint?: string;
  /** Wrap the sh command into this tool's config object. */
  wrap(command: string): unknown;
  /**
   * Upsert our entry into an existing parsed config: drop any gate a previous
   * Payo run left behind, then add the current one. Replacing rather than
   * skipping is what lets a stale gate heal itself when the shape changes.
   */
  merge(existing: unknown, command: string): unknown;
}

// Claude Code and Codex CLI share one PreToolUse contract (hookSpecificOutput +
// permissionDecision), so the decision templates are defined once here.
const PRETOOLUSE_TEMPLATE = (decision: 'ask' | 'deny'): string =>
  `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"${decision}","permissionDecisionReason":"%s"}}`;

const ASK_TOOLS: Record<string, AskTool> = {
  // Claude and Codex differ only by config path and Codex's trust step.
  claude: {
    configPath: '.claude/settings.json',
    askTemplate: PRETOOLUSE_TEMPLATE('ask'),
    denyTemplate: PRETOOLUSE_TEMPLATE('deny'),
    wrap: (command) => wrapPreToolUse(command, 'Bash'),
    merge: (existing, command) => mergePreToolUse(existing, command, 'Bash'),
  },
  codex: {
    configPath: '.codex/hooks.json',
    askTemplate: PRETOOLUSE_TEMPLATE('ask'),
    denyTemplate: PRETOOLUSE_TEMPLATE('deny'),
    // Codex ships hooks on but runs a non-managed hook only after /hooks review.
    activationHint: 'Trust the Codex change-audit hook so it runs:  run /hooks inside Codex',
    wrap: (command) => wrapPreToolUse(command, 'Bash'),
    merge: (existing, command) => mergePreToolUse(existing, command, 'Bash'),
  },
  // Antigravity keys its hooks.json by a unique hook NAME (not a flat array), uses
  // the `run_command` matcher, and a `{decision, reason}` contract. It also treats
  // "no output" as an error, hence the explicit allow-default.
  antigravity: {
    configPath: '.agents/hooks.json',
    askTemplate: '{"decision":"ask","reason":"%s"}',
    denyTemplate: '{"decision":"deny","reason":"%s"}',
    allowDefault: '{"decision":"allow"}',
    wrap: (command) => ({ [GATE_MARK]: antigravityGate(command) }),
    merge: (existing, command) => {
      const cfg = (existing && typeof existing === 'object' ? { ...existing } : {}) as Record<
        string,
        unknown
      >;
      // Drop any prior Payo gate (keyed name may have changed) then set ours.
      for (const k of Object.keys(cfg)) if (isPayoGate(cfg[k])) delete cfg[k];
      cfg[GATE_MARK] = antigravityGate(command);
      return cfg;
    },
  },
  cursor: {
    configPath: '.cursor/hooks.json',
    askTemplate: '{"permission":"ask","user_message":"%s"}',
    // `agent_message` is the field Cursor feeds back into the agent's loop.
    denyTemplate: '{"permission":"deny","agent_message":"%s"}',
    wrap: (command) => ({ hooks: { beforeShellExecution: [{ command, failClosed: true }] } }),
    merge: (existing, command) => {
      const cfg = (existing && typeof existing === 'object' ? { ...existing } : {}) as Record<
        string,
        unknown
      >;
      const hooks = (cfg.hooks && typeof cfg.hooks === 'object' ? { ...cfg.hooks } : {}) as Record<
        string,
        unknown
      >;
      const arr = Array.isArray(hooks.beforeShellExecution)
        ? (hooks.beforeShellExecution as unknown[]).filter((e) => !isPayoGate(e))
        : [];
      arr.push({ command, failClosed: true });
      hooks.beforeShellExecution = arr;
      cfg.hooks = hooks;
      return cfg;
    },
  },
  copilot: {
    configPath: '.github/hooks/payo-pretool.json',
    askTemplate: '{"permissionDecision":"ask","permissionDecisionReason":"%s"}',
    denyTemplate: '{"permissionDecision":"deny","permissionDecisionReason":"%s"}',
    wrap: (command) => ({ event: 'preToolUse', command }),
    // Copilot reads one hook per file, so a fresh file is always our own.
    merge: (_existing, command) => ({ event: 'preToolUse', command }),
  },
};

/**
 * Emit the soft-`ask` native hook for each supported tool that has one. A config
 * already carrying the exact current gate is left alone (idempotent); one
 * carrying an older Payo gate has it replaced in place, so a stale gate from a
 * previous Payo version heals instead of persisting forever. Returns paths touched.
 */
function emitNativeAsk(a: Answers, tools: string[] | undefined): string[] {
  const relevant = gates(a);
  if (relevant.length === 0) return [];
  // Undefined ⇒ older session / programmatic caller: cover every soft-ask tool.
  const selected = tools ?? Object.keys(ASK_TOOLS);
  // Deterministic order so the printed message prefers push, then commit, then
  // sql. Every gate is kept: a repo with both change-audit and confirm-push has
  // two gates on `git push` — the deny fires first, and its retry reaches the ask.
  const order: Gate['match'][] = ['push', 'commit', 'sql'];
  const ordered = order.flatMap((m) => relevant.filter((g) => g.match === m));

  const touched: string[] = [];
  for (const tool of selected) {
    const spec = ASK_TOOLS[tool];
    if (!spec) continue; // no pre-tool gate (windsurf is block-only; other/generic)
    const command = gateCommand(ordered, spec);
    const abs = resolveContained(spec.configPath);
    if (fs.existsSync(abs)) {
      const raw = fs.readFileSync(abs, 'utf8');
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        continue; // don't corrupt an unparseable config
      }
      // Compare the command itself, not the serialized file: re-formatting a
      // config the user indents differently would be a spurious edit.
      if (JSON.stringify(parsed).includes(JSON.stringify(command))) continue; // already current
      writeFileAtomic(abs, JSON.stringify(spec.merge(parsed, command), null, 2) + '\n');
    } else {
      writeArtifact({
        path: spec.configPath,
        content: JSON.stringify(spec.wrap(command), null, 2) + '\n',
      });
    }
    touched.push(spec.configPath);
  }
  return touched;
}

/**
 * Emit every skill-enforcement hook implied by the answers: the mechanical git
 * floor plus the per-tool soft-`ask` gates. `tools` is the set the user chose to
 * support (falls back to the selected AI tool). `plan` is the hook plan the
 * generator already computed — passing it keeps the written hooks identical to
 * what the generated guidance claims is automated; omitting it recomputes the
 * same plan. Returns the project-relative paths written, for the CLI report.
 */
export function emitHooks(
  a: Answers,
  tools?: string[],
  cwd: string = process.cwd(),
  plan: HookPlan = planHooks(a, cwd),
): string[] {
  return [...new Set([...emitMechanical(plan, a), ...emitNativeAsk(a, tools)])];
}

/** True when `bin` resolves on PATH. */
function onPath(bin: string): boolean {
  try {
    return spawnSync(probeCommand(), [bin]).status === 0;
  } catch {
    return false;
  }
}

/** Human wording for a check class, for the post-generation report. */
const CHECK_LABEL: Record<PlannedCheck['capability'], string> = {
  'secret-scan': 'secret scanning',
  verify: 'the tests',
  lint: 'the linter',
  format: 'the format check',
};

/**
 * The one-time commands that turn a config Payo just created into hooks git
 * actually runs. Payo writes config and never installs anything, so the binary
 * or package each runner needs is the user's to add — and is only mentioned when
 * it is not already on PATH. A runner that was merged into is already active and
 * gets nothing here.
 */
const ACTIVATION_HINTS: Partial<Record<HookRunner, (plan: HookPlan, a: Answers) => string[]>> = {
  lefthook: () => [
    ...(onPath('lefthook')
      ? []
      : ['Install lefthook:  brew install lefthook   (or: npm i -D lefthook)']),
    'Enable the git hooks:  lefthook install',
  ],
  husky: (_plan, a) => [
    `Install husky:  ${pmAddDev(a, 'husky')}`,
    // Deliberately `husky`, not `husky init` — init scaffolds its own
    // pre-commit script, which would sit on top of the one just written.
    `Enable the git hooks:  ${pmExec(a, 'husky')}`,
  ],
  'pre-commit': (plan) => [
    ...(onPath('pre-commit')
      ? []
      : ['Install pre-commit:  brew install pre-commit   (or: pip install pre-commit)']),
    'Enable the git hooks:  pre-commit install',
    // pre-commit wires one stage per invocation; pre-push is opt-in.
    ...(plan.write.some((c) => c.stage === 'pre-push')
      ? ['Enable the pre-push hooks:  pre-commit install --hook-type pre-push']
      : []),
  ],
  native: (plan) => [`Point git at the hooks:  git config core.hooksPath ${plan.configPath}`],
};

/**
 * What the user still has to do for the hooks to mean anything — surfaced by the
 * CLI after generation. A config Payo created needs its runner installed and
 * wired to `.git/hooks`; a runner that was merged into is already active, and
 * one that was left alone needs nothing at all. A binary is flagged only when a
 * check that needs it was actually written. Deferred checks get a line of their
 * own: nothing runs them, and the user should know that before trusting the
 * setup. Empty when there is nothing to do.
 */
export function hookSetupHints(files: string[], a: Answers, plan?: HookPlan): string[] {
  const hints: string[] = [];
  if (plan) {
    if (plan.greenfield && plan.write.length > 0) {
      hints.push(...(ACTIVATION_HINTS[plan.runner]?.(plan, a) ?? []));
    }
  } else if (files.includes('lefthook.yml')) {
    // No plan (older callers): the written file is the only evidence available.
    if (!onPath('lefthook')) {
      hints.push('Install lefthook:  brew install lefthook   (or: npm i -D lefthook)');
    }
    hints.push('Enable the git hooks:  lefthook install');
  }
  const wroteSecretScan = plan
    ? plan.write.some((c) => c.capability === 'secret-scan')
    : a.gitleaks === true && files.length > 0;
  if (wroteSecretScan && !onPath('gitleaks')) {
    hints.push('Install gitleaks (the secret-scan hook needs it):  brew install gitleaks');
  }
  // A native gate that needs a one-time activation step (e.g. Codex hook trust)
  // is inert until the user takes it — surface that when its file was written.
  for (const spec of Object.values(ASK_TOOLS)) {
    if (spec.activationHint && files.includes(spec.configPath)) hints.push(spec.activationHint);
  }
  if (plan && plan.deferred.length > 0) {
    const what = [...new Set(plan.deferred.map((c) => CHECK_LABEL[c.capability]))].join(', ');
    hints.push(
      plan.configPath
        ? `Left ${plan.configPath} untouched — no hook runs ${what}. The generated skills ask the assistant to run them instead.`
        : `No hook runner was added — nothing runs ${what}. The generated skills ask the assistant to run them instead.`,
    );
  }
  return hints;
}
