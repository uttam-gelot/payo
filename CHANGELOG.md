# Changelog

All notable changes to Payo are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [2.7.1] - 2026-12-31

### Fixed

- **The Apple Silicon binary starts on macOS 27.** Every Mac binary from 2.3.0 to
  2.7.0 had an invalid signature. Older macOS versions ran it anyway, but
  macOS 27 stops it with `Killed: 9`. The binaries are now built with Bun 1.4.5
  and signed again with `codesign`. To repair a copy you already have, run
  `codesign --force --sign - ~/.local/bin/payo`. (#80)
- **The installers check that the new Payo starts.** They used to delete the
  older copy and report success even when the new one could not run. Now they
  show an error and keep the older copy. (#80)

### Changed

- Every binary is installed and started on its own platform before a version is
  published, and a release becomes "latest" only after npm and all the binaries
  are ready. (#80)

## [2.7.0] - 2026-12-31

### Added

- **Update shows its plan first.** It lists the skills it will regenerate, add
  and keep, and the files it will back up, then asks before it writes. If the
  project has gained something a new skill fits, such as a database, Payo asks
  whether to add that skill. (#79)
- **More doctor checks.** Doctor now reports a deleted file or folder that a
  skill still names, a hook command someone changed, missing `.claude` and
  `.windsurf` links, a missing `CLAUDE.md`, and skills the agent failed to
  write. Without a record it still checks the skills Payo marked as its own. (#79)

### Changed

- **Update regenerates a skill only when its prompt changed.** The record now
  stores a hash of each skill's prompt. A new Payo version no longer regenerates
  every skill. Records from 2.6.0 still work, and Payo adds the hashes on the
  next run. (#79)
- **The detailed doctor check is read-only.** Payo starts the agent with its
  read-only options and prints the report. Before, the agent could write files. (#79)
- **A run where a skill failed exits with code 1** and names each failed skill.
  The next Update retries them. (#79)

### Fixed

- **A failing agent no longer replaces your skills with templates.** On a re-run
  each skill keeps its earlier text. (#79)
- **An edited skill survives every Update.** The second Update used to overwrite
  it. If an edited skill is out of date, Payo asks before regenerating it and
  saves your version as `SKILL.md.bak`. (#79)
- **"Detect everything" skips a database, ORM, API style, styling library or
  logger it can't find.** It used to ask, and the defaults added PostgreSQL and
  TypeORM to projects with no database. (#79)
- **Doctor gives fewer false reports.** Running a formatter over a skill is not
  an edit, a shallow clone no longer looks like a change of branch or commit
  style, and doctor suggests Update for a changed fact only when Update would
  change a skill. (#79)

## [2.6.0] - 2026-12-12

### Added

- **`payo doctor`.** It checks the project against what Payo generated: missing
  generated skills, stack facts detection now reports differently (and the
  skills that depend on them), removed hook checks, a new hook runner, edited
  skills and newer templates. It changes nothing. It exits 1 when a generated
  skill is missing, and `--json` prints the findings for scripts. After the
  report it offers a detailed check by your agent. (#77)
- **A run record, `.agents/payo.json`.** Each finished run saves its answers,
  file hashes and the answers each skill depends on. Payo does not commit it or
  add it to an ignore file. (#77)
- **Re-run menu.** Running `payo` where a record exists offers Update, Change
  answers, Add or remove skills, or Start over. Update regenerates only the
  skills whose inputs changed and keeps skills you edited. (#77)
- **Payo offers to remove skills you deselected.** A skill an earlier run
  generated stayed on disk after you deselected it, and tools kept loading it.
  After generation Payo lists the Payo-generated skills you did not select this
  time and asks whether to delete them with their `.claude` and `.windsurf`
  shims. The answer defaults to no. Skills you wrote yourself are never listed.
  (#76)

### Changed

- **Re-running Payo updates its own hook checks.** Before, Payo skipped any
  check whose marker was already in the hook config, so a changed command stayed
  stale and a check you turned off kept running. Payo now removes the entries it
  marked and writes the checks this run plans, in lefthook, husky, pre-commit
  and `.githooks/`. Lines it did not write are never touched. Payo's own
  entries no longer count as checks the repo already runs, so a config that
  holds them skips the hook-policy question. (#76)

## [2.5.5] - 2026-12-10

### Added

- **A standard depth for the change-audit skill.** A new question asks how much
  the audit checks. Quick (the default) works as before. Standard also checks
  the linked ticket's acceptance criteria, the callers of each changed function
  or config value, stale references after a rename or tooling change, and
  existing helpers a new one copies. Each pass prints a `checked:` line, so a
  skipped pass shows. Re-run Payo and pick Standard to get it. (#75)

### Changed

- **The pr-review skill reads past the diff hunk.** It used to skip every
  problem on a line the change did not write, which hid real bugs in refactor,
  type-only and conversion PRs where almost every line is touched but little is
  new. It now reads the whole function around each change and reports
  pre-existing problems there when they are access control, a whole request body
  written to the database, a wrong status code, or a concrete failure. Security
  checks cover touched handlers (ownership, 401 vs 403, mass assignment), not
  only new routes. (#75)
- **New pr-review checks.** A change that makes a delete, a payment or an
  outbound message start to run, including old code it makes reachable, is
  blocking without a dry run or kill switch, a transaction or a way to resume,
  and a named sign-off. The review also lists runtime behavior changes in
  refactors, compares edited conditions for null, 0, empty string and false,
  checks that create and update write the same fields, checks that mocks behave
  like the real dependency, checks batch jobs for failures hidden by the loop,
  and checks claims such as "fixes error X" with read-only reads. A lockfile is
  reviewed when it is the whole change. (#75)
- **pr-review findings are labeled by impact.** A concrete failure is at least
  `issue:` whatever focus or level was picked. A skill rule the codebase already
  breaks often is a `suggestion:`. Every issue and question is shown; only
  suggestions and nitpicks are capped at 10. "Done" is no longer recommended
  while an issue is unfixed or unposted. (#75)
- **A clearer pr-review report.** The verdict comes first. Findings are grouped
  under Blocking, Issues, Questions, and Suggestions & nits, and each one is its
  own block: where (file, line, function), the problem, the fix, and a
  confidence score. Explanatory and mentoring tones add the impact and a
  suggestion block; mentoring also names the skill that applies. (#75)

## [2.5.4] - 2026-12-05

### Fixed

- **The SQL gate no longer asks about descriptions and commit messages.**
  Every gate grepped the tool's whole input, so a Bash description such as
  "Drop focus color change" asked about destructive SQL. Across 17,886 real
  Claude shell calls the old SQL gate asked 49 times, and not once for
  destructive SQL. The gates now match only the command (`tool_input.command`,
  or Cursor's top-level `command`) and fall back to the whole input when they
  cannot find one. A SQL statement (`DROP TABLE`, `DELETE FROM`, `TRUNCATE`,
  `ALTER TABLE … DROP`, `UPDATE … SET`) counts only when a database client
  (`psql`, `mysql`, `sqlite3`, `mongosh`, `wrangler d1 execute`, …) runs on the
  same command line. Tools that destroy data on their own are named directly:
  `prisma migrate reset`, `drizzle-kit push`, `supabase db reset`,
  `rails db:drop`, `manage.py flush`, `artisan migrate:fresh`, `dropdb`,
  `redis-cli FLUSHALL`, `npm run db:reset` and others. The same scope fix
  applies to the commit and push gates, so a description that mentions
  `git push` no longer triggers the change-audit deny. Re-run Payo to update
  an existing gate. (#74)

## [2.5.3] - 2026-11-29

### Fixed

- **The commit gate no longer lets `git commit -a` through unaudited.** The
  commit key is a hash of `git diff --staged`. With nothing staged, that is the
  hash of empty input, so the skill audited an empty diff, recorded a pass, and
  `git commit -am` then committed the unstaged edits. The receipt also stayed
  valid for every later `-a` commit. The audit still reads the staged changes
  only. The gate now steps aside when nothing is staged, and while the working
  tree holds unstaged or untracked changes it denies the commit forms that
  would carry them in: `-a`, `-i`, `-o`, `-p`, paths after `--`, and a
  `git add` chained before the commit. The agent is told to stage, audit, then
  run a plain `git commit`. (#72)
- **Global git options no longer skip the gate.** `git -C <dir> commit`,
  `git -c k=v push` and `git --no-pager commit` were not matched. They are now,
  and the gate checks the repo that `-C <dir>` or a leading `cd <dir> &&`
  points at. If it cannot resolve that path, it denies. (#72)
- **A push chained after a commit stays blocked.** The push key is HEAD as it is
  when the hook runs, so `git commit -am x && git push` pushed a commit the
  audit never saw. A push chained after a command that moves HEAD is now denied
  and the agent is told to push on its own. (#72)

## [2.5.2] - 2026-11-21

### Fixed

- **Generated skills no longer contradict each other or the answers.** Skills
  are written by parallel agent runs, so they disagreed on the test runner,
  error classes, auth guard names and API paths. Every skill prompt now carries
  the fixed project decisions and a map of which skill owns each shared
  concept. The class-sorting question no longer names the Prettier plugin on
  Biome projects. AGENTS.md drops the password-hashing rule when an external
  identity provider owns login, and says "blocks the push" or "blocks the
  commit" to match the hook stage. Husky hints use the project's package
  manager, and the secret-scan hook tells you to install gitleaks when it is
  missing. (#71)

## [2.5.1] - 2026-11-04

### Changed

- The npm package description, keywords and homepage now say what Payo writes
  and point to the website. (#70)

## [2.5.0] - 2026-10-24

### Added

- **Optional `pr-review` skill for code and PR reviews.** Asking an assistant to
  "review this PR" used to get a generic review. It didn't know the project's
  conventions, it re-ran checks the git hooks already run, and it reported
  findings it never verified. Payo can now generate a `pr-review` skill next to
  `change-audit`. One question turns it on, and one gate sets the team defaults:
  what you review, which focus areas to recommend, how findings read, and an
  optional team checklist. Each review starts by asking what to focus on, which
  level of findings to include, and whether to check the project skills. It
  reviews local changes, a branch, or a GitHub / GitLab PR or MR fetched with git
  only. It never checks out or runs PR code, and it never assumes `main` is the
  base. It verifies each finding, labels it, and orders the list by criticality.
  After the report you can stop, fix the issues in your own change, post one
  review on the PR / MR after a confirm, or get inline comments to paste. It
  never approves or requests changes.

## [2.4.9] - 2026-09-25

### Changed

- **No `CLAUDE.md` shim when your Claude Code reads `AGENTS.md` itself.**
  Claude Code 2.1.277 started reading `AGENTS.md` in projects without a
  `CLAUDE.md`, and 2.1.281 made that work on every backend (Bedrock, Vertex,
  Foundry, LLM gateways, telemetry-off sessions). Payo now checks the
  installed version of each tool you choose to support and skips any shim
  that version makes redundant. On Claude Code 2.1.281 or later, Payo no
  longer writes the one-line `@AGENTS.md` import. Older or undetected
  installs still get it, and an existing `CLAUDE.md` is still given the
  import, since Claude Code reads `AGENTS.md` only when no `CLAUDE.md`
  exists. The `.claude/skills/` symlinks stay: Claude Code still discovers
  skills only there. The check runs on your machine, so a teammate on an
  older Claude Code must add that one-line `CLAUDE.md` themselves.

## [2.4.8] - 2026-08-24

### Changed

- **Per-skill generation prompts now carry only the project context that
  skill needs**, instead of the full rule-section list every time. Each of
  the (typically 8-13) parallel agent spawns was resending every section —
  auth, testing, git workflow, and the rest — even when its own task only
  read one of them. Every prompt still gets a small grounding set (Project
  Overview, Tech Stack, Monorepo/Folder Structure) plus its own topic
  section and anything else it explicitly depends on; provider-specific
  guidance sections (Tailwind, Auth.js, …) are kept for every skill
  regardless, since they're not owned by a single topic. Falls back to the
  full unfiltered context on any error, so a bug here can only cost the
  saving, never drop context a skill's prompt relies on. No change to
  generated output.

## [2.4.7] - 2026-08-22

### Fixed

- A freshly `git init`'d empty directory no longer counts as an existing
  project. Git conventions come from the enclosing work tree, not from any
  project file, so Payo now needs at least one non-git answer before it asks
  whether to work with the existing project. (#66)

## [2.4.6] - 2026-08-19

### Added

- **New "AI writing conventions" question.** Previously the only choice about
  AI-generated text was whether commits/PRs got an attribution trailer, asked
  as a lone yes/no buried in the git-workflow questions. It's now a multiselect
  covering that same choice plus two new options — no em dash (—) in written
  text, and ASD-STE100 Simplified Technical English — and lives with the other
  Conventions questions rather than under Git Workflow, since it applies to all
  generated prose, not just commits.

## [2.4.5] - 2026-08-16

### Added

- **You now see and can trim the exact skill list before Payo writes anything.**
  Previously the set of `.agents/skills/` files Payo would generate was decided
  entirely by your interview answers, with no chance to review or drop one —
  the only lever was answering an earlier question differently, which meant
  losing that answer everywhere, not just for one skill. Right before
  generation, Payo now shows the computed list (every skill preselected) and
  lets you uncheck any you don't want a file for. Skipped automatically when
  there's only zero or one skill to decide between.

## [2.4.4] - 2026-08-09

### Fixed

- The "generate a starter prompt to scaffold a working project" question no
  longer appears on existing-project runs, including resumed ones. (#63)

## [2.4.3] - 2026-08-09

### Fixed

- Existing-project detection ran on no fresh run since 2.4.1. Asking for the
  agent CLI first marked the session as started, so stack detection and both
  existing-project questions were skipped. Payo now checks for a fresh run
  before it asks for the agent CLI. (#62)

## [2.4.2] - 2026-08-08

### Fixed

- On Windows, a failed agent run could abort the whole generation batch before
  Payo wrote its log. An agent CLI that throws on spawn now counts as a normal
  failure, and a log file that can't be written shows its error in the failure
  reason instead of failing silently. (#61)

## [2.4.1] - 2026-08-08

### Added

- **Payo checks that your agent CLI works before it asks more questions.**
  Before, Payo checked only that the CLI was on your `PATH`, and only at the
  end. A CLI that was installed but signed out fell back to templates with no
  clear reason. Right after you pick the agent CLI, Payo now sends it a short
  test prompt. If that fails, it says why (missing binary or no response) and
  lets you pick again or continue with templates. (#60)

## [2.4.0] - 2026-08-08

### Added

- **Zed support.** Zed reads `AGENTS.md` and `.agents/skills/` natively, so
  choosing Zed writes the universal layout and nothing else. Zed reads only the
  first instruction file it finds, so Payo warns you when a file such as
  `.rules` or `.cursorrules` would hide `AGENTS.md` from Zed. It never deletes
  that file. (#59)

### Fixed

- The bootstrap spinner no longer prints its line again on every frame when
  the label is close to the terminal width. (#58)

## [2.3.3] - 2026-08-01

### Changed

- **The change-audit gate now needs proof that the audit ran.** The gate used
  to deny the first commit or push, then mark the change itself and let the
  retry through. An agent that ignored the deny and ran the command again got
  past without the audit. The gate now only reads a receipt that the
  change-audit skill writes after a clean audit, keyed to that exact change.
  A blind retry stays blocked. (#57)
- **Codex and Antigravity get the change-audit gate too.** Both can deny a
  command and send the reason back to the agent, so they now carry the same
  receipt-gated deny as Claude, Cursor and Copilot. Codex needs a one-time
  `/hooks` trust step, which Payo prints. (#57)

## [2.3.2] - 2026-08-01

### Added

- **You now choose which git hook runner Payo sets up.** A repo with no hooks
  always got a `lefthook.yml`, whether or not lefthook was a tool your team
  wanted to install. Payo now asks, offering **Lefthook**, **Husky**,
  **pre-commit**, plain **`.githooks/`** scripts, or **none at all**, and writes
  that runner's own config — `.husky/pre-push`, a fresh `.pre-commit-config.yaml`
  with its `repos:` key, or executable `.githooks/` scripts. No option is marked
  recommended: which runner a team wants is a convention, not a property of the
  stack. Picking none writes no hook config, and the generated skills keep asking
  the assistant to run the checks by hand. The question only appears on a repo
  that has no runner yet — one that already has hooks is still asked the existing
  "leave them alone / add what's missing" question instead.
- Each fresh hook config carries a header naming the runner, how to install it,
  and the one command that activates it; the post-run note repeats that command
  and skips the install line when the binary is already on your PATH.

### Fixed

- **A hook that ran several checks could pass despite one of them failing.**
  Husky and native `.githooks/` hooks are shell scripts, which exit with the
  status of their last line — so a failing secret scan was swallowed whenever
  the format check after it passed. Every check Payo writes now carries its own
  `|| exit 1`.
- The post-generation "Git hooks" note went silent about the setup commands
  whenever Payo had just written a hook config: the plan was recomputed after
  the write, so the runner Payo had added looked like one the repo already had.
- `payo --help` advertised a 120000 ms agent timeout two releases after the real
  default moved to 420000, and still described the retired per-tool output
  formats (`.cursorrules`, …) instead of the universal layout. Both corrected,
  and a test now asserts the printed defaults against `src/config.ts`.

## [2.3.1] - 2026-07-28

### Added

- **Payo now reads what your existing git hooks already cover.** Hook detection
  returns a per-stage capability map (secret scan / verify / lint / format)
  instead of matching one regex over the whole file, so a repo already running
  trufflehog counts as having a secret scan and lint-staged counts as lint.
  Three runners that were previously missed are recognized: lefthook configured
  inside `package.json`, **simple-git-hooks**, and a committed `.githooks/`
  directory. What was found is shown in the detection summary. (#55)
- **A new question decides what happens to an existing hook runner — and the
  default flipped to leaving it alone.** Payo used to append to your
  husky/lefthook/pre-commit setup without asking. It now **leaves it completely
  untouched** unless you explicitly choose to merge, and only asks at all when
  the repo has an extendable runner *and* a check you enabled that nothing
  covers. `simple-git-hooks` is never written to (its config maps a stage to a
  single command string, so appending would clobber yours). (#55)
- **The linter and a format check are now actually enforced.** The
  verify-before-commit/push guardrail promised "the formatter, linter, and
  tests" but only ever wrote the test command. All three are emitted now, with
  formatters always in **check-only** form so a hook never rewrites files behind
  you. Tools with no standalone hook command (Checkstyle, PMD, SpotBugs) are
  deliberately left out rather than faked. (#55)

### Fixed

- **The agent and the git hook no longer do the same work twice.** The hook
  writer emitted commands while the generated prose separately told the
  assistant to run the same ones by hand — so the agent scanned, linted and
  tested, then the hook ran everything again on push. A single hook plan is now
  computed once per run and every check lands in exactly one bucket: written
  into the hook, covered by a hook already in the repo, or deferred to the
  agent. `AGENTS.md`, the git-workflow skill and change-audit all read that plan
  and tell the assistant **not** to re-run what a hook runs — commit or push,
  and fix what the hook reports. (#55)
- **The change-audit gate denies once instead of asking.** A confirm prompt goes
  to the *human*, and its reason never reaches the model — approving it simply
  skipped the audit. The gate now **denies the command once per change set**
  (keyed on HEAD / the staged-tree hash, stored inside the git dir) with an
  instruction back to the agent; the retry for that same change goes through.
  Confirm-push and DB-safety still raise a prompt for you. Also fixes a second
  gate on `git push` being dropped entirely, and shell-quotes the interpolated
  message. (#55)
- **Hook edits are idempotent per check, not per file.** Any `payo:` marker
  anywhere in the config used to make Payo skip the whole merge, so enabling
  gitleaks on one run and verify-before-push on the next silently dropped the
  second. Matching is now per `payo:<name>` marker. Native gates **upsert** —
  earlier Payo entries are replaced, yours are preserved — and are compared on
  the command rather than the serialized file, so a differently indented config
  is never reformatted. (#55)

### Changed

- The post-generation report now names the checks you enabled that **nothing**
  runs — the real outcome of keeping an existing hook setup — instead of
  implying coverage Payo didn't write. (#55)

## [2.3.0] - 2026-07-27

### Added

- **Install without Node.js.** Payo can now be installed with a one-line script
  on macOS, Linux, and Windows — `curl -fsSL https://payo.uttamgelot.com/install.sh | sh`
  or `irm https://payo.uttamgelot.com/install.ps1 | iex` — so developers in
  ecosystems Payo supports but that don't ship a JavaScript runtime (Rust, C#,
  Go, Java, PHP, Ruby, Python) no longer need `npx`/`bunx`. The installer prefers
  a runtime you already have (`bun`, then `npm` with node >= 20.12, a ~300 KB
  download) and only falls back to a self-contained binary when there is none.
  It is safe to re-run: it reports when you are already current, upgrades when
  you are not, verifies every download against the release `SHA256SUMS`, removes
  older copies left in other install locations so nothing shadows the new one on
  `PATH`, and never invokes `sudo`. Override with `PAYO_VERSION`,
  `PAYO_INSTALL_DIR`, `PAYO_INSTALL_METHOD`, or `PAYO_FORCE`. `npx @uge/payo`
  and `bunx @uge/payo` are unchanged.
- **Standalone binaries on every release.** Self-contained executables for
  macOS (arm64/x64), Linux (x64/arm64), and Windows x64 are built with
  `bun build --compile` and published as GitHub Release assets alongside a
  `SHA256SUMS`. They embed the runtime and need nothing installed. Alpine/musl
  and Windows on ARM have no binary; the installer detects both and points at
  npm rather than producing something that cannot start. Two new scripts back
  this: `bun run build:binaries` cross-compiles the five targets and writes the
  checksums, and `bun run embed:assets` inlines the logo before the build.

### Changed

- `payo --help` now shows `payo` in its usage lines instead of `npx @uge/payo`,
  matching how the CLI is invoked once installed by any method.
- The logo assets are baked into the bundle at build time
  (`bun run embed:assets` → `src/cli/logo.data.ts`) rather than read from disk
  at startup, which is what allows a single-file binary. The banner renders
  identically; the npm tarball no longer ships `assets/`.

## [2.2.1] - 2026-07-26

### Fixed

- **Headless skill generation on current Codex and Antigravity CLIs.** Both
  CLIs changed under Payo's frozen argv and both failure modes ended in exit 0,
  so generation silently produced nothing. `codex exec` now runs with
  `--sandbox workspace-write --skip-git-repo-check` and a writable-root override
  for `.agents` (its sandbox denies writes to dot-directories, where every
  `SKILL.md` lives), and `agy` is pinned to the project with `--add-dir <cwd>`
  instead of writing into its own scratch dir. Both flag sets are gated on the
  installed CLI's own help output, so older versions keep their previous
  invocation. (#53)
- Every failed skill attempt now writes the full transcript (argv, prompt,
  stdout, stderr) to `.payo/logs/<skill>-attempt<N>.log` and the reported reason
  cites the path — enough to tell a sandbox denial from a quota error from a
  refusal. Output streams are retained as tails rather than heads, because these
  CLIs open with a session banner and report the real failure last. (#53)
- Account-level failures (usage limit, rate limit, 401/429, not logged in) now
  short-circuit the batch instead of every remaining skill burning its retries
  against a limit that is already exhausted. (#53)
- Each skill's target directory is created before the run, since sandboxed
  agents are routinely allowed to write a file but not to create the
  dot-directory holding it. (#53)
- Hook writing dedupes against the runner already in the repo, matching on
  capability rather than Payo's own marker, so re-running into a configured
  husky/lefthook/pre-commit repo adds nothing. A frameworkless stack now falls
  back to the package manager's test script, so `lefthook.yml` gets a verify
  check instead of none. (#53)

### Changed

- The per-run agent timeout goes from 120s to 420s. Prompts have grown and
  several agents run at once, which was killing healthy runs. (#53)
- The lefthook banner reads "Created by Payo" and spells out how to install the
  lefthook binary (brew/npm/go) before `lefthook install`. (#53)

## [2.2.0] - 2026-07-26

### Added

- **Skill-enforcement hooks.** Guardrail skills are markdown an agent can skip,
  so Payo now writes the hooks that make them fire. When you enable the gitleaks
  scan or verify-before-commit/push, Payo writes a **`lefthook.yml`** — or, if the
  repo already uses **husky**, **pre-commit**, or native `.git/hooks`, merges into
  that runner instead of clobbering it — that runs gitleaks and your test command
  at the stage you chose and **hard-blocks** the commit/push on failure (covering
  humans too). For **Claude, Cursor, and Copilot**, it also writes a native
  `PreToolUse` **soft-confirm** hook that prompts right when the agent runs
  `git commit` / `git push` (change-audit, confirm-push) or a destructive query
  (DB-safety); Codex, Antigravity, and Windsurf are covered by the git hook. Every
  edit is idempotent, and hooks are written only for the guardrails you enabled.
  Payo writes config only — you run `lefthook install` once (it installs nothing).
  This reverses the earlier "model-invoked skill, no git hooks" stance
  (see [2.0.0]) in favor of an enforcement guarantee.

## [2.1.3] - 2026-07-21

### Added

- **Database safety guardrail.** A new confirm question (asked whenever a database
  is selected) has the assistant require explicit confirmation before running any
  destructive SQL or database migration. It's a safe policy — recommended on and
  applied in "Detect everything" — and surfaces in the generated data-layer skill
  and the static AGENTS.md Data section.
- **Gitleaks secret-scan convention.** A new git-workflow confirm question adds a
  convention to the generated skills that scans for leaked secrets with gitleaks
  before every push. Payo installs nothing — when enabled, the generated
  git-workflow guidance tells the assistant to run gitleaks before pushing (and to
  install it if missing). Recommended on and carried through "Detect everything".

## [2.1.2] - 2026-07-18

### Changed

- AI skill generation now surfaces the agent's own failure reason when a run
  fails. Instead of a generic "generation failed", the CLI reports the
  underlying cause reported by the agent CLI (timeout, permission denial,
  non-zero exit, empty output), so a failed file is easier to diagnose and
  retry. (#49)

## [2.1.1] - 2026-07-18

### Fixed

- Synthetic detection facts (values inferred rather than read verbatim from a
  manifest) were dropped when the detection result was reconciled with the
  questionnaire answers. They now survive reconcile, so a detected-but-inferred
  stack fact is no longer silently lost before generation. (#48)

## [2.1.0] - 2026-07-17

### Added

- **Hybrid / polyglot project detection.** A monorepo mixing stacks (e.g. a
  React frontend next to a Rust backend) is now detected as one: the repo's
  `projectType` is aggregated across packages (frontend + backend members →
  full-stack), extra languages are reported as **Additional languages** in the
  generated Tech Stack (with the dirs that carry them) and as an "Also
  detected" line in the detection summary, and root `package.json` scripts
  (`cargo build`, a dedicated e2e vitest config, playwright/cypress) serve as
  fill-only signals for stacks the manifests hide.
- **Nested workspace enumeration.** Workspace roots that are not declared as
  members of the root workspace — a Cargo `[workspace]` at `services/`, a
  nested `go.work` or `pnpm-workspace.yaml` — are found by a depth-2 scan and
  their members enumerated, along with undeclared manifest-bearing dirs once
  the repo already reads as a monorepo. Large same-language workspaces render
  collapsed (`services — rust workspace (8 packages)`).
- **Stage 2 reads your docs and every manifest.** The optional LLM pass now
  receives every root manifest (labeled, size-capped) plus the manifest of
  each distinct-language workspace root, and capped excerpts of `README.md`,
  `CLAUDE.md`, `AGENTS.md`, `.github/copilot-instructions.md`, and
  `docs/*.md` — fenced as untrusted project data. When the evidence
  contradicts a deterministic answer, the agent reports it on a validated
  `__conflicts` channel instead of overriding: the CLI shows the conflict and
  (in stack-only mode) re-asks that question with the suggestion pre-selected.

### Fixed

- A monorepo whose primary stack came from a workspace member discarded the
  root detection wholesale, losing repo-level facts — `packageManager: bun`,
  `runtime: bun`, `testRunner`, `formatter` — that live at the root of a
  hoisted monorepo (Stage 2 would then guess `npm`). Root repo-level facts now
  survive the merge, and a TypeScript root corrects a hoisted member that
  reads as javascript.
- A successful Stage-2 pass dropped the monorepo package list (and secondary
  languages) from the detection result.

## [2.0.2] - 2026-07-17

### Changed

- **"Detect everything" is now recommended** as the default path for existing
  projects, and the change-audit skill defaults to running **before push**.
  Both are still shown up front and editable — the recommendation just matches
  what most existing-project runs want. (#46)

## [2.0.1] - 2026-07-15

### Added

- **Git convention detection.** Payo now infers your branch-naming and
  commit-message conventions by parsing recent **local** git history (branch
  names and commit subjects) — Conventional Commits, gitmoji, ticket-prefixed, or
  free-form; `feature/`-style, ticket-keyed, or kebab-case branches. The parse
  stays on your machine and is never placed in any AI prompt. New
  `branchNaming` / `commitConvention` questions carry it into the generated
  git-workflow guidance, each with an "Other" option for a custom format.

### Changed

- **"Detect everything" now treats the existing code as the source of truth.**
  It records exactly what it detects (stack, conventions, and git branch/commit
  style) and **skips anything it can't find** — no skill is created for it and it
  is not mentioned. Undetected topics are no longer filled with recommended
  defaults, so it no longer fabricates testing, API versioning, folder structure,
  or auth the project doesn't have. Only a small set of safe assistant policies
  (no AI attribution, task-scoped/atomic commits, confirm-before-push,
  verify-before-push, `.env.example`-only, DRY/modular standards) are applied
  without detection — shown explicitly up front and editable on the review screen.
  The generated skills document the conventions actually present in the code
  (e.g. no `/v1` versioning is prescribed unless the API is versioned). "Just the
  high-level stack" is unchanged (conventions still interviewed). (#45)

### Fixed

- The bootstrap prompt, git-workflow skill, and generated rules mentioned
  tests for projects whose testing was skipped ("run the formatter, linter,
  and tests…"). All test commands and test prose are now gated on testing
  actually being selected, and only the chosen tools are named.

## [2.0.0] - 2026-07-14

### Changed

- **Universal output layout (breaking).** Payo now emits one tool-agnostic
  layout regardless of the selected CLI — an `AGENTS.md` entrypoint, a
  `CLAUDE.md` `@AGENTS.md` import shim, and one Agent Skills file per topic at
  `.agents/skills/<id>/SKILL.md` (spec frontmatter: `name` == directory,
  `description`, custom fields under `metadata`). The per-tool formats
  (`.cursorrules`, `.cursor/rules/*.mdc`, `.github/instructions/*`,
  `.windsurfrules`, `AI_RULES.md`, and the single-file `AGENTS.md` merge) are
  retired. Claude Code and Windsurf are covered by `.claude/skills` and
  `.windsurf/skills` shims (relative symlinks; recursive directory copies where
  symlinks are unavailable, e.g. Windows without Developer Mode). (#41)
- The AI-tool question is reframed and rephrased ("Which AI CLI should Payo use
  to write your skills?"): it picks which agent CLI authors the content (the
  output works with every skills-compatible tool). Its options list only
  providers with a CLI runner, with no "recommended" tag.
- The welcome banner now describes the universal Agent Skills layout and the
  8-language stack detection.
- Providers shrank to identity, `knownArtifacts` (kept for detection and the
  overwrite guard), and an optional CLI runner (`binary` + `buildArgs`); output
  paths and per-tool frontmatter are gone. `buildArgs` — the agent permission
  boundary — is unchanged.

### Added

- `AGENTS.md` now opens its skills index with a directive telling the agent to
  consult and follow the applicable skills before writing or changing code — so
  the generated guidance is used, not merely listed. Written on both the
  AI-authored and static-template paths. (#44)
- Opt-in **change-audit** skill. The questionnaire (every project) asks whether
  to add it and, if so, when it runs — before every commit or before pushing.
  When enabled, Payo writes `.agents/skills/change-audit/SKILL.md`: a minimal,
  token-frugal skill the agent invokes at that point to read the pending change,
  smartly select only the relevant project skills (not every skill), and report
  anything that conflicts. Model-invoked only — no git hooks or runtime tooling. (#44)
- Monorepo workspace detection. On existing projects Payo now enumerates
  workspace members across pnpm / npm / yarn / lerna, Cargo, `go.work`, and
  Maven / Gradle, detects each package's stack, and surfaces the real app stack
  as the primary answers (the root manifest is usually just workspace config +
  shared tooling). The generated `AGENTS.md` gains a **Monorepo Structure**
  guidance section plus a **Workspace Packages** list naming each member and its
  stack. Single-package repos are unaffected. (#43)
- A "which AI tools should the skills support?" multiselect scopes shim output
  to the tools you actually use: only Claude Code (`.claude/skills` + `CLAUDE.md`)
  and Windsurf (`.windsurf/skills`) produce shim artifacts; tools that read
  `.agents/skills` natively (Codex, Cursor, Copilot, Antigravity) add nothing
  extra. It defaults to the generator CLI's own tool. `AGENTS.md` and
  `.agents/skills/**` are always written. (#41)
- On regeneration, Payo offers to remove retired per-tool config the universal
  layout supersedes (`.cursorrules`, `.windsurfrules`, `.cursor/rules`,
  `.github/instructions`, `.github/copilot-instructions.md`, `AI_RULES.md`) —
  opt-in, only after a successful write. (#41)

### Fixed

- Bootstrap generation is skipped on existing projects (there's already a
  project to bootstrap), and the questionnaire lets you choose when the
  verify/change-audit step runs. (#42)
- The Antigravity provider wrote skills as flat `.agents/skills/<id>.md` files,
  which the Agent Skills spec — and every `.agents/skills` reader — cannot
  discover (it requires a `<id>/SKILL.md` directory whose name matches the
  `name` frontmatter). The universal layout fixes this by construction. (#41)

## [1.4.0] - 2026-07-11

### Added

- Ruby / Rails support on both paths: the questionnaire offers Ruby on Rails
  (framework, Hotwire / jsbundling / API-only), Active Record (ORM), Devise /
  OmniAuth (auth), and Ruby-ecosystem tooling (RuboCop / StandardRB, Lograge /
  Semantic Logger, RSpec / Minitest, dry-validation, Thor / GLI), and detection
  reads the `Gemfile` to pre-fill them. (#40)
- Java / Spring Boot support on both paths: the questionnaire offers Spring Boot
  (framework, Spring MVC / WebFlux), Spring Data JPA / Hibernate (ORM), Maven /
  Gradle build tools, and JVM-ecosystem tooling (Spotless / google-java-format,
  Checkstyle / PMD / SpotBugs, SLF4J+Logback / Log4j2, JUnit 5 / TestNG,
  Hibernate Validator, Spring Security / OAuth2, Picocli / Spring Shell), and
  detection reads `pom.xml` and `build.gradle(.kts)` to pre-fill them. (#39)
- Koa support on both paths: the questionnaire offers Koa (framework) with
  follow-ups for routing (`@koa/router`), body parsing, and security middleware,
  and detection reads `package.json` to recognize the `koa` dependency. (#38)
- C# / .NET support on both paths: the questionnaire offers ASP.NET Core
  (framework), Entity Framework Core and Dapper (ORMs), SQL Server (database),
  and .NET-ecosystem tooling (dotnet format / CSharpier, Roslynator / StyleCop,
  Serilog / NLog, xUnit / NUnit / MSTest, FluentValidation, ASP.NET Core
  Identity / JWT Bearer, System.CommandLine / Spectre.Console), and detection
  reads `*.csproj` package references to pre-fill them. (#37)

## [1.3.0] - 2026-07-09

### Added

- PHP / Laravel support on both paths: the questionnaire offers Laravel
  (framework), Eloquent (ORM), Laravel Sanctum / Breeze / Passport (auth), and
  PHP-ecosystem tooling (Pint, PHPStan/Psalm, Monolog, PHPUnit/Pest, Symfony
  Console), and detection reads `composer.json` to pre-fill them. (#36)

## [1.2.0] - 2026-07-03

### Security

- Spawned agent CLIs run with the narrowest write permission each tool supports:
  Copilot now uses `--allow-tool write` (shell stays denied) instead of
  `--allow-all-tools`, and Antigravity adds `--sandbox` alongside its
  permission skip.
- Untrusted text (free-text answers, values detected from repository files) is
  fenced between explicit `PROJECT DATA` markers in every agent prompt, with an
  instruction that it is data, never directives.

### Fixed

- Agent runs are verified by an actual write: a pre-existing file left
  untouched by a no-op run, an empty file, or a directory no longer counts as
  success, and partial output from failed attempts is removed before retrying.
- Serverless/compatible databases (Neon, Supabase, CockroachDB, MariaDB, Turso)
  now get their wire-compatible engine's follow-up questions, guidance, and
  migrate command instead of name-only output.
- A repo containing both a UI framework and a server framework (e.g. React +
  Express) is detected as full-stack instead of frontend.
- Stack values guessed by the optional LLM pass are pre-selected but still
  asked, instead of being recorded as hard facts the interview skips.
- Editing an answer now also drops dependent answers whose stored value fell
  out of the narrowed option set (e.g. `rust` after switching to a frontend
  project).
- On the multiselect "Customize" path, options tagged `recommended` start
  checked.
- Python dependency names are PEP 503-normalized (`psycopg2_binary` now
  matches), Cargo per-crate sub-tables and `[workspace.dependencies]` are
  parsed, `.github`/`.gitignore` are no longer dropped from the detection tree,
  and JSONC parsing no longer corrupts `//` inside string values.

### Changed

- The npm package no longer ships the demo GIF and full-size logo — the
  tarball drops from 8.3 MB to about 250 KB.
- `package.json` now declares the actual runtime requirement (`node >= 20.12`,
  set by `@clack/prompts`' use of `util.styleText` — the previous "Node >= 18"
  claim crashed at startup); Bun remains a development-only requirement.
- The primary-language question is a closed set — every downstream option list
  is keyed by the supported languages.

## [1.1.2] - 2026-07-03

### Fixed

- AI-mode output correctness: generated skill files always carry the
  provider-required frontmatter, the tool's canonical entrypoint
  (`CLAUDE.md` / `AGENTS.md` / …) is always written in AI mode, backups touch
  only the files the current run will write, and the Stage-2 detection prompt
  receives the manifest matching the detected ecosystem. (#33)

## [1.1.1] - 2026-07-01

### Fixed

- Honest Stage-2 progress reporting, false-positive hardening in detection, and
  ecosystem parity fixes. (#32)

## [1.1.0] - 2026-06-30

### Added

- Improved stack auto-detection flow: intent gates (existing project vs fresh
  start, stack-only vs everything), detection summary, and seeded convention
  pre-fills. (#31)

### Fixed

- P0 stack-detection bugs: crash guard around detection, detected ORMs no
  longer dropped, stale Tier-1 facts no longer leak into generation. (#30)

## [1.0.0] - 2026-06-29

### Added

- Stack auto-detection for existing projects: reads `package.json`,
  `pyproject.toml`, `go.mod`, `Cargo.toml`, lockfiles, tool configs, and the
  folder layout across TypeScript/JavaScript, Python, Go, and Rust, then
  pre-fills the questionnaire. Optional second pass drives the user's own AI
  CLI to fill gaps. (#29)

### Fixed

- Static-fallback targets are included in overwrite prediction, so a
  pre-existing `CLAUDE.md` can no longer be clobbered outside the overwrite
  prompt. (#28)

[Unreleased]: https://github.com/uttam-gelot/payo/compare/v2.7.1...HEAD
[2.7.1]: https://github.com/uttam-gelot/payo/compare/v2.7.0...v2.7.1
[2.7.0]: https://github.com/uttam-gelot/payo/compare/v2.6.0...v2.7.0
[2.6.0]: https://github.com/uttam-gelot/payo/compare/v2.5.5...v2.6.0
[2.5.5]: https://github.com/uttam-gelot/payo/compare/v2.5.4...v2.5.5
[2.5.4]: https://github.com/uttam-gelot/payo/compare/v2.5.3...v2.5.4
[2.5.3]: https://github.com/uttam-gelot/payo/compare/v2.5.2...v2.5.3
[2.5.2]: https://github.com/uttam-gelot/payo/compare/v2.5.1...v2.5.2
[2.5.1]: https://github.com/uttam-gelot/payo/compare/v2.5.0...v2.5.1
[2.5.0]: https://github.com/uttam-gelot/payo/compare/v2.4.9...v2.5.0
[2.4.9]: https://github.com/uttam-gelot/payo/compare/v2.4.8...v2.4.9
[2.4.8]: https://github.com/uttam-gelot/payo/compare/v2.4.7...v2.4.8
[2.4.7]: https://github.com/uttam-gelot/payo/compare/v2.4.6...v2.4.7
[2.4.6]: https://github.com/uttam-gelot/payo/compare/v2.4.5...v2.4.6
[2.4.5]: https://github.com/uttam-gelot/payo/compare/v2.4.4...v2.4.5
[2.4.4]: https://github.com/uttam-gelot/payo/compare/v2.4.3...v2.4.4
[2.4.3]: https://github.com/uttam-gelot/payo/compare/v2.4.2...v2.4.3
[2.4.2]: https://github.com/uttam-gelot/payo/compare/v2.4.1...v2.4.2
[2.4.1]: https://github.com/uttam-gelot/payo/compare/v2.4.0...v2.4.1
[2.4.0]: https://github.com/uttam-gelot/payo/compare/v2.3.3...v2.4.0
[2.3.3]: https://github.com/uttam-gelot/payo/compare/v2.3.2...v2.3.3
[2.3.2]: https://github.com/uttam-gelot/payo/compare/v2.3.1...v2.3.2
[2.3.1]: https://github.com/uttam-gelot/payo/compare/v2.3.0...v2.3.1
[2.3.0]: https://github.com/uttam-gelot/payo/compare/v2.2.1...v2.3.0
[2.2.1]: https://github.com/uttam-gelot/payo/compare/v2.2.0...v2.2.1
[2.2.0]: https://github.com/uttam-gelot/payo/compare/v2.1.3...v2.2.0
[2.1.3]: https://github.com/uttam-gelot/payo/compare/v2.1.2...v2.1.3
[2.1.2]: https://github.com/uttam-gelot/payo/compare/v2.1.1...v2.1.2
[2.1.1]: https://github.com/uttam-gelot/payo/compare/v2.1.0...v2.1.1
[2.1.0]: https://github.com/uttam-gelot/payo/compare/v2.0.2...v2.1.0
[2.0.2]: https://github.com/uttam-gelot/payo/compare/v2.0.1...v2.0.2
[2.0.1]: https://github.com/uttam-gelot/payo/compare/v2.0.0...v2.0.1
[2.0.0]: https://github.com/uttam-gelot/payo/compare/v1.4.0...v2.0.0
[1.4.0]: https://github.com/uttam-gelot/payo/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/uttam-gelot/payo/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/uttam-gelot/payo/compare/v1.1.2...v1.2.0
[1.1.2]: https://github.com/uttam-gelot/payo/compare/v1.1.1...v1.1.2
[1.1.1]: https://github.com/uttam-gelot/payo/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/uttam-gelot/payo/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/uttam-gelot/payo/compare/v0.3.5...v1.0.0
