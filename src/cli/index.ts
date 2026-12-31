import { outro, note, log, spinner } from '@clack/prompts';
import {
  loadSession,
  createSession,
  clearSession,
  recordAnswer,
  recordGenerated,
  recordRerun,
  seedDetected,
  forgetAnswer,
  cleanupWorkspace,
  type Session,
} from '../state/index';
import {
  confirmResume,
  confirmBootstrapPrompt,
  confirmContinueWithoutAgent,
  confirmOverwrite,
  confirmLegacyCleanup,
  confirmLeftoverSkills,
  confirmStartMode,
  confirmDetectionDepth,
  confirmNewSkills,
  confirmSkillSelection,
  confirmUpdate,
  selectEditedToRegenerate,
  summarizeDetection,
  runQuestion,
} from '../questions/runner';
import { findLegacyArtifacts, removeLegacyArtifacts } from '../generator/legacy';
import { findLeftoverSkills, isPayoShim, removeLeftoverSkills } from '../generator/leftover';
import { selectSkills } from '../generator/skills';
import { zedShadowWarnings } from '../generator/zed';
import { detectStack } from '../detect/index';
import { scanExistingAiConfigs, detectAiTool } from '../detect/aiconfig';
import { llmDetect, willLlmDetectRun, type LlmDetection } from '../detect/llm';
import { splitByTier } from '../detect/tiers';
import { runFlow, reviewAndEdit, findQuestion, reconcile } from '../questions/engine';
import { flow } from '../questions/flow';
import {
  generate,
  generateBootstrap,
  existingTargets,
  predictedExisting,
  predictTargets,
  backupFiles,
  copyToBackup,
  providerFor,
} from '../generator/index';
import { checkAgentReady, isAvailable } from '../generator/agent';
import { getProvider } from '../providers/index';
import { hookSetupHints } from '../generator/hooks';
import { planHooks } from '../generator/hookplan';
import { NATIVE_KEY, detectNative } from '../generator/native';
import type { ResumeStore, SkillOutcome } from '../generator/types';
import { printBanner } from './banner';
import { trackChanges } from './changes';
import {
  confirmRerunMode,
  seedFromRecord,
  initialSkills,
  planRegeneration,
  previewLines,
  updateSkills,
  type RerunMode,
} from './rerun';
import {
  isEdited,
  isTemplate,
  readRecord,
  readText,
  recordableAnswers,
  RECORD_PATH,
  type RunRecord,
} from '../state/record';
import { changedKeys, promptHashes, settledDetection, updatedAnswers } from '../state/drift';
import { saveRunRecord } from '../state/save';
import { show } from '../doctor/checks';
import {
  AGENTS_ENTRYPOINT,
  CLAUDE_SHIM,
  claudeImportsEntrypoint,
  skillPath,
} from '../generator/universal';
import pkg from '../../package.json';
import fs from 'fs';

/**
 * Clack's spinner erases the previous frame by re-wrapping the bare message, but
 * renders it with a 3-column symbol prefix and up to 3 animated dots. When that
 * extra width pushes the frame past the terminal edge while the bare message
 * still fits, it moves the cursor up 0 rows, erases only the last physical row
 * and leaves the first one on screen — once per tick, so the line stacks up for
 * the whole run. Clamp the label so a frame is never wider than one row.
 */
export function spinnerLabel(text: string, columns = process.stdout.columns ?? 80): string {
  const max = columns - 8; // symbol prefix + "..." + slack
  if (max < 8 || text.length <= max) return text;
  return `${text.slice(0, max - 1)}…`;
}

/**
 * Ask the aiTool question and confirm the chosen CLI actually works — not just
 * that its binary is on PATH, but that it runs headlessly and responds — before
 * any further question is asked. On a failed check the user can continue anyway
 * (generation falls back to static templates for anything that CLI would have
 * written) or re-pick, looping until one succeeds or the risk is accepted.
 * A no-op if aiTool is already answered (resumed session).
 */
async function selectAiTool(session: Session): Promise<Session> {
  if (session.answered.includes('aiTool')) return session;
  const aiToolQ = findQuestion(flow, session.answers, 'aiTool');
  if (!aiToolQ) return session;

  // Seed the detected tool so the prompt pre-selects it; the user's pick wins.
  const detectedAiTool = detectAiTool(process.cwd());
  if (detectedAiTool) session = seedDetected(session, { aiTool: detectedAiTool });

  for (;;) {
    const value = (await runQuestion(aiToolQ, session.answers)) as string;
    const provider = getProvider(value);
    const runner = provider?.agent;
    if (!provider || !runner) return recordAnswer(session, 'aiTool', value);

    const s = spinner();
    s.start(spinnerLabel(`Checking that ${provider.displayName} responds`));
    const check = await checkAgentReady(runner);
    s.stop(
      check.ok ? `${provider.displayName} is ready` : `${provider.displayName} did not respond`,
    );
    if (check.ok) return recordAnswer(session, 'aiTool', value);

    note(
      check.reason === 'not-found'
        ? `\`${runner.binary}\` was not found on your PATH. Install it and sign in, or pick a different tool.`
        : `\`${runner.binary}\` didn't respond${check.detail ? ` (${check.detail})` : ''}. Make sure it's installed and signed in.`,
      'Agent check failed',
    );

    if (await confirmContinueWithoutAgent(provider.displayName)) {
      return recordAnswer(session, 'aiTool', value);
    }
    // Re-ask with this attempted pick still highlighted, in case the user just
    // needs to install/sign in and retry rather than pick something else.
    session = seedDetected(session, { aiTool: value });
  }
}

/**
 * Ask aiTool (with its readiness check) and report whether the session was
 * fresh *before* that happened. `selectAiTool` answers aiTool via
 * `recordAnswer`, which returns a new session rather than mutating in place —
 * a caller that instead reads freshness off the *returned* session would see
 * 'aiTool' already in `answered` and wrongly conclude the session was never
 * fresh. That was the #60 regression: existing-project detection was gated on
 * exactly that reassigned value and so never ran again. Exported so the
 * ordering can be unit-tested directly, without driving the real prompts.
 */
export async function selectAiToolTracked(
  session: Session,
  deps: { selectAiTool?: (s: Session) => Promise<Session> } = {},
): Promise<{ session: Session; isFreshSession: boolean }> {
  const isFreshSession = session.answered.length === 0;
  const select = deps.selectAiTool ?? selectAiTool;
  return { session: await select(session), isFreshSession };
}

export function shouldOfferBootstrapPrompt(
  session: Session,
  startedFromExisting: boolean,
): boolean {
  return !startedFromExisting && session.answers.startedFromExisting !== true;
}

/** Injectable seams for {@link runExistingProjectGate} — everything impure the gate calls. */
export interface ExistingProjectGateDeps {
  detectStack?: typeof detectStack;
  scanExistingAiConfigs?: typeof scanExistingAiConfigs;
  confirmStartMode?: () => Promise<'fresh' | 'existing'>;
  confirmDetectionDepth?: () => Promise<'everything' | 'partial'>;
  willLlmDetectRun?: typeof willLlmDetectRun;
  llmDetect?: typeof llmDetect;
}

/**
 * The existing-project detection gate (Gate 1 + Gate 2): on a fresh session
 * whose cwd looks like an existing project, ask whether to detect it, and if
 * so run Stage-1/Stage-2 detection and fold the results into the session. A
 * no-op — returning `session` untouched — on a resumed session or a truly
 * empty directory, which is exactly the branch #60 broke (a stale freshness
 * read made this whole gate skip on every run). Extracted out of `run()` and
 * injectable so the "does the existing-project branch actually run" contract
 * can be unit-tested without mocking any module or driving real prompts.
 */
export async function runExistingProjectGate(
  session: Session,
  isFreshSession: boolean,
  cwd: string,
  deps: ExistingProjectGateDeps = {},
): Promise<{ session: Session; startedFromExisting: boolean; autoRecommendGates: boolean }> {
  let startedFromExisting = false;
  let autoRecommendGates = false;
  if (!isFreshSession) return { session, startedFromExisting, autoRecommendGates };

  const detectStackFn = deps.detectStack ?? detectStack;
  const scanExistingAiConfigsFn = deps.scanExistingAiConfigs ?? scanExistingAiConfigs;
  const confirmStartModeFn = deps.confirmStartMode ?? confirmStartMode;
  const confirmDetectionDepthFn = deps.confirmDetectionDepth ?? confirmDetectionDepth;
  const willLlmDetectRunFn = deps.willLlmDetectRun ?? willLlmDetectRun;
  const llmDetectFn = deps.llmDetect ?? llmDetect;

  const detected = detectStackFn(cwd);
  // The existing git-hook runner and what it already covers. Recorded before
  // the start-mode gate on purpose: a repo's hooks must be respected whether
  // the user is continuing the project or starting fresh inside it. Drives the
  // hookPolicy question and, through the hook plan, what the generated
  // guidance may claim is already automated.
  if (detected.hooks) session = recordAnswer(session, 'existingHooks', detected.hooks);
  // Git conventions alone (branchNaming/commitConvention) aren't "existing
  // project" evidence — an empty dir freshly `git init`'d still reports them,
  // since git-ness comes from the enclosing work tree, not any project file.
  // Only a manifest/config/lockfile/LLM-sourced answer should trip this gate.
  const hasNonGitAnswer = Object.keys(detected.answers).some(
    (id) => detected.sources[id] !== 'git',
  );
  if (!hasNonGitAnswer) {
    return { session, startedFromExisting, autoRecommendGates };
  }

  // The repo may already hold AI config — possibly for a different tool than
  // the user is about to pick. Surface it, but generically: which tool it
  // looks like is an implementation detail the user does not need named here.
  const existingAiConfigs = scanExistingAiConfigsFn(cwd);
  if (existingAiConfigs.length > 0) {
    note(existingAiConfigs.map((f) => `• ${f}`).join('\n'), 'Existing AI config detected');
  }

  // aiTool is already answered by `selectAiTool` above; runFlow's per-question
  // skip (session.answered) means it won't be asked again here.

  // Gate 1 — work with the existing project, or start fresh?
  if ((await confirmStartModeFn()) !== 'existing') {
    // Gate 1 "fresh" → seed nothing; normal flow (aiTool already answered).
    return { session, startedFromExisting, autoRecommendGates };
  }
  startedFromExisting = true;
  session = recordAnswer(session, 'startedFromExisting', true);
  // Gate 2 — detect everything (auto-fill + review) or just the stack?
  const depth = await confirmDetectionDepthFn();
  autoRecommendGates = depth === 'everything';

  // Be explicit about what "detect everything" does, so the user knows what
  // to expect: code is the source of truth, undetected topics are skipped,
  // and a few safe assistant policies are applied (and editable at review).
  if (autoRecommendGates) {
    note(
      [
        'Payo will use your code, folder structure, and git history as the source of truth.',
        'Anything it cannot find is skipped — no skill is created for it and it is not mentioned.',
        '',
        'These safe assistant policies are applied (edit any at the review screen):',
        '• No AI attribution in commits/PRs',
        '• Task-scoped, small atomic commits',
        '• Ask before pushing to a remote',
        '• Run formatter/linter/tests before pushing',
        '• Work from .env.example (never read the real .env)',
        '• DRY, modular, separation-of-concerns coding standards',
      ].join('\n'),
      'Detect everything',
    );
  }

  // Stage 2 — LLM pass over the chosen agent (additive; static-only fallback).
  const aiTool = typeof session.answers.aiTool === 'string' ? session.answers.aiTool : undefined;
  let result: LlmDetection = detected;
  // Only spin when the pass will actually run — otherwise the spinner lies
  // ("Analysis complete") on the common no-agent / nothing-to-fill path.
  if (willLlmDetectRunFn(detected, aiTool, depth)) {
    const s = spinner();
    s.start(spinnerLabel(`Analyzing your project with ${aiTool}`));
    try {
      result = await llmDetectFn(detected, aiTool, depth, cwd);
    } finally {
      // Report what the pass actually produced, not a blanket "complete".
      // Stage 2 tags each id it fills with source 'llm'; on any silent
      // fallback (no result file, timeout, all off-vocab) that count is 0,
      // so the message never claims a detection that did not happen.
      const added = Object.values(result.sources).filter((src) => src === 'llm').length;
      s.stop(
        added > 0
          ? `Analysis complete — ${added} more detail${added === 1 ? '' : 's'} detected`
          : 'Analysis complete — no extra details found',
      );
    }
  }

  summarizeDetection(result);

  // Apply by tier and depth.
  // - "everything": the user confirms once at the review screen, so every
  //   detected fact (both tiers, LLM guesses included) is recordAnswer'd —
  //   skipped inline, pre-filled and editable at review. runFlow then
  //   auto-fills the remaining convention/preference gates (see below).
  // - "partial": deterministic Tier-1 facts are recorded (skipped); Stage-2
  //   LLM fills are seeded instead (pre-selected but still asked, giving the
  //   least-trustworthy source an explicit confirmation); Tier-2 conventions
  //   are left entirely to the interview.
  const { tier1, tier2 } = splitByTier(result.answers as Record<string, unknown>);
  const applyRecorded = (entries: Record<string, unknown>): void => {
    for (const [id, value] of Object.entries(entries)) {
      session = recordAnswer(session, id, value);
    }
  };
  const applySeeded = (entries: Record<string, unknown>): void => {
    for (const [id, value] of Object.entries(entries)) {
      session =
        result.sources[id] === 'llm'
          ? seedDetected(session, { [id]: value })
          : recordAnswer(session, id, value);
    }
  };
  if (depth === 'everything') {
    applyRecorded(tier1);
    applyRecorded(tier2);
  } else {
    applySeeded(tier1);
    // Git conventions are inferred deterministically from local history; seed
    // them so the interview pre-selects the detected value (still asked in
    // partial mode, where the rest of Tier-2 is left entirely to the user).
    for (const [id, value] of Object.entries(tier2)) {
      if (result.sources[id] === 'git') session = seedDetected(session, { [id]: value });
    }
  }

  // Carry per-package stacks (monorepo) to the generator as derived data.
  // Not a Question, so it never surfaces as an editable review line.
  if (result.packages && result.packages.length > 0) {
    session = recordAnswer(session, 'monorepoPackages', result.packages);
  }
  // Same for the extra languages of a hybrid repo (React app + Rust
  // backend): the interview covers the primary stack only, but the
  // generated docs must not pretend the other stacks don't exist.
  if (result.secondary && result.secondary.length > 0) {
    session = recordAnswer(session, 'secondaryLanguages', result.secondary);
  }

  // Stage-2 conflicts: the agent found evidence contradicting a Stage-1
  // answer. Never silently overridden — in partial mode the answer is
  // demoted from recorded to seeded (the interview re-asks it with the
  // suggestion pre-selected); in "everything" mode the Stage-1 value
  // stays and the note points the user at the review screen.
  const conflicts = 'conflicts' in result ? (result.conflicts ?? []) : [];
  if (conflicts.length > 0) {
    note(
      conflicts
        .map(
          (c) =>
            `• ${c.id}: detected "${String(result.answers[c.id])}", project evidence suggests "${c.suggested}"${c.evidence ? ` — ${c.evidence}` : ''}`,
        )
        .join('\n'),
      'Detection conflicts — confirm at review',
    );
    if (depth !== 'everything') {
      for (const c of conflicts) {
        session = forgetAnswer(session, c.id);
        session = seedDetected(session, { [c.id]: c.suggested });
      }
    }
  }

  // Detectors seed facts independent of project shape (e.g. a styling lib
  // on a backend project). Drop any recorded answer whose question is
  // unreachable under the detected answers, so orphaned facts don't leak
  // into generation or show a phantom line in the review screen. Seeded
  // Tier-2 hints live in `answers` only (not `answered`) and are untouched.
  session = reconcile(flow, session);

  return { session, startedFromExisting, autoRecommendGates };
}

/**
 * Files a re-run is about to replace that hold text Payo did not write, so a
 * copy has to be saved first. `fresh` are skills about to be written that the
 * record has no entry for: a file already at such a path is not Payo's to lose.
 */
function filesToBackUp(
  record: RunRecord,
  answers: Record<string, unknown>,
  fresh: string[],
): { copy: string[]; move: string[] } {
  const copy: string[] = [];
  const agents = readText(AGENTS_ENTRYPOINT);
  if (agents !== undefined && (!record.agentsMd || isEdited(record.agentsMd, agents))) {
    copy.push(AGENTS_ENTRYPOINT);
  }
  const targets = predictTargets(answers);
  if (targets.includes(CLAUDE_SHIM) && fs.existsSync(CLAUDE_SHIM) && !claudeImportsEntrypoint()) {
    copy.push(CLAUDE_SHIM);
  }
  const move: string[] = [];
  for (const id of fresh) {
    if (fs.existsSync(skillPath(id))) copy.push(skillPath(id));
    for (const rel of targets) {
      if (rel.endsWith(`/${id}`) && fs.existsSync(rel) && !isPayoShim(rel, id)) move.push(rel);
    }
  }
  return { copy, move };
}

/** What is on disk now for a skill whose agent run failed. */
function failureLine(o: SkillOutcome): string {
  const left =
    o.wrote === 'template'
      ? 'a template stands in for it'
      : fs.existsSync(o.file)
        ? 'its earlier file is unchanged'
        : 'no file was written';
  return `✗ ${o.title}: ${left}${o.reason ? `\n  ${o.reason}` : ''}`;
}

/** Runs the questionnaire and generation. Resolves to the process exit code. */
export async function run(): Promise<number> {
  printBanner();

  // --- Resume / Restart ---
  let session: Session;
  const existing = loadSession();
  if (existing && existing.answered.length > 0) {
    const resume = await confirmResume(existing.answered.length);
    if (resume) {
      session = existing;
      note(`Resuming — ${session.answered.length} question(s) already answered.`, 'Resuming');
    } else {
      clearSession();
      session = createSession();
    }
  } else {
    session = existing ?? createSession();
  }

  // --- Re-run in a project Payo already set up ---
  // A run record means the questions were answered before: offer to update
  // from it instead of asking everything again. Not on resume, which has its
  // own answers.
  let rerun: Exclude<RerunMode, 'fresh'> | undefined;
  let record: RunRecord | undefined;
  if (session.rerun) {
    // An interrupted re-run carries on as one, so edits it kept stay recorded
    // as edits. Without its record it can only finish as an ordinary run.
    const found = readRecord();
    if (found.status === 'ok') {
      record = found.record;
      rerun = session.rerun.mode;
    }
  } else if (session.answered.length === 0) {
    const found = readRecord();
    if (found.status === 'ok') {
      const mode = await confirmRerunMode(found.record);
      if (mode !== 'fresh') {
        rerun = mode;
        record = found.record;
        const before = record.answers;
        const detection = detectStack(process.cwd());
        const answers =
          mode === 'update' ? updatedAnswers(record, settledDetection(detection, record)) : before;
        const moved = changedKeys(before, answers);
        if (moved.length > 0) {
          note(
            moved.map((k) => `• ${k}: ${show(before[k])} → ${show(answers[k])}`).join('\n'),
            'Changed in your project since the last run',
          );
        }
        session = recordRerun(seedFromRecord(session, answers, detection.hooks), {
          mode,
          kept: [],
          stale: [],
          planned: false,
        });
      }
    }
  }
  // The user already agreed to the plan; only generation is left to finish.
  const planned = record !== undefined && session.rerun?.planned === true;

  // aiTool is always the first question, checked for real readiness (PATH +
  // a headless hello smoke test) before anything else is asked.
  const selected = await selectAiToolTracked(session);
  session = selected.session;
  const isFreshSession = selected.isFreshSession;

  // --- Auto-detect existing stack (fresh sessions only; resume keeps answers) ---
  const gate = await runExistingProjectGate(session, isFreshSession, process.cwd());
  session = gate.session;
  // Whether the user chose to work with an already-existing project (Gate 1).
  // Bootstrap-prompt generation only makes sense when scaffolding a new project,
  // so it is suppressed on this path.
  const startedFromExisting = gate.startedFromExisting;
  // Set when the user picks "detect everything": the questionnaire then auto-fills
  // every convention/preference gate with recommended defaults instead of asking,
  // deferring all confirmation to the review screen.
  const autoRecommendGates =
    gate.autoRecommendGates || (rerun === 'update' && record?.answers.detectEverything === true);

  // --- Dynamic questionnaire ---
  session = await runFlow(flow, session, { autoRecommendGates });

  // --- Review answers before generating (with inline edit) ---
  // Update and "Add or remove skills" keep the saved answers as they are.
  if (rerun !== 'update' && rerun !== 'skills' && !planned) {
    session = await reviewAndEdit(flow, session);
  }

  // Mark the detect-everything path so the generator treats the existing code as
  // the source of truth — documenting the conventions actually present instead of
  // prescribing defaults. Recorded after the last reconcile (in reviewAndEdit) so
  // it survives to generation; not a Question, so it never showed in the review.
  if (autoRecommendGates) session = recordAnswer(session, 'detectEverything', true);

  // --- Skill selection ---
  // Shown before the overwrite guard on purpose: the guard predicts targets
  // from `selectSkills(answers)`, so a skill deselected here must already be
  // out of that set or the guard would warn about a file this run will now
  // never write. Guarded by `answered` so a resumed run doesn't re-ask.
  if (!session.answered.includes('skillSelection') && record && rerun === 'update') {
    // Update keeps the skill set, and offers what the project has grown into.
    const specs = selectSkills(session.answers);
    const { have, fresh } = updateSkills(
      record,
      specs.map((s) => s.id),
    );
    const titles = specs.filter((s) => fresh.includes(s.id)).map((s) => s.title);
    const add = fresh.length > 0 && (await confirmNewSkills(titles));
    session = recordAnswer(session, 'skillSelection', add ? [...have, ...fresh] : have);
  }
  if (!session.answered.includes('skillSelection')) {
    const specs = selectSkills(session.answers);
    const initial = record
      ? initialSkills(
          record,
          specs.map((s) => s.id),
        )
      : undefined;
    const chosen = await confirmSkillSelection(specs, undefined, initial);
    session = recordAnswer(session, 'skillSelection', chosen);
    if (chosen.length === 0) {
      note(
        'No skills selected — payo will still write AGENTS.md (and the CLAUDE.md shim, if chosen) with no skill files.',
        'Skill selection',
      );
    }
  }

  // --- Generate provider artifact(s) ---
  // Resume: skip skills a prior interrupted run already finished. The working
  // dir is removed once we reach the end of run(), so only a killed run (which
  // exits before cleanup) carries progress over.
  const resumeCount = session.generated.length - (session.rerun?.kept.length ?? 0);

  // Probe the supported tools' installed versions once, so the overwrite guard
  // and the write below agree on which shims are redundant (e.g. no CLAUDE.md
  // once Claude Code reads AGENTS.md natively).
  const tools = session.answers.supportTools;
  const answers = {
    ...session.answers,
    [NATIVE_KEY]: detectNative(
      Array.isArray(tools) ? tools.filter((t): t is string => typeof t === 'string') : [],
    ),
  };

  // --- Re-run: keep what has not changed ---
  // Skills kept here are marked done, so generation skips them the way it
  // skips skills an interrupted run already finished.
  const chosen = selectSkills(answers).map((s) => s.id);
  if (record && rerun && !planned) {
    const now = recordableAnswers(session.answers);
    const runner = providerFor(session.answers).agent;
    const plan = planRegeneration(record, chosen, {
      answers: now,
      hashes: promptHashes(now, session.answers.existingHooks),
      read: (rel) => readText(rel),
      installedVersion: pkg.version,
      agentAvailable: runner !== undefined && isAvailable(runner),
    });
    if (plan.editedStale.length > 0) {
      const again = await selectEditedToRegenerate(plan.editedStale);
      plan.regenerate.push(...again);
      plan.editedStale = plan.editedStale.filter((id) => !again.includes(id));
    }
    const known = record.skills;
    const write = [...plan.regenerate, ...plan.added];
    const own = filesToBackUp(
      record,
      answers,
      write.filter((id) => !(id in known)),
    );
    const edited = plan.regenerate.filter((id) => {
      const text = id in known ? readText(known[id].file) : undefined;
      return text !== undefined && isEdited(known[id], text);
    });
    const copy = [...own.copy, ...edited.map((id) => known[id].file)];
    const leftover = findLeftoverSkills(chosen);
    const lines = previewLines(plan, { backups: [...copy, ...own.move], leftover });
    if (lines.length > 0) note(lines.join('\n'), 'Skills');
    if (rerun === 'update' && (write.length > 0 || copy.length > 0 || own.move.length > 0)) {
      if (!(await confirmUpdate())) {
        clearSession();
        outro('Nothing changed.');
        return 0;
      }
    }
    const backups = [...copyToBackup(copy), ...backupFiles(own.move)];
    if (backups.length > 0) {
      note(backups.map((b) => `• ${b}`).join('\n'), 'Saved a copy of your version');
    }
    const kept = [...plan.keep, ...plan.editedStale];
    for (const id of kept) session = recordGenerated(session, id);
    session = recordRerun(session, {
      mode: rerun,
      kept,
      stale: plan.editedStale,
      planned: true,
    });
  }

  // --- Overwrite guard ---
  // Checked before any generation work starts, so no agent call is wasted on a
  // run the user then abandons. Skipped on resume: those files exist because
  // payo's own interrupted run wrote them.
  // Skipped on re-run too: the files are the ones the record says Payo wrote,
  // and edited skills are kept above.
  if (resumeCount === 0 && !record) {
    const existing = existingTargets(answers);
    if (existing.length > 0) {
      const choice = await confirmOverwrite(existing);
      if (choice === 'skip') {
        // Keep the .payo/ session so a re-run resumes with these answers.
        outro('Skipped — existing files left untouched. Run again to revisit.');
        return 0;
      }
      if (choice === 'backup') {
        // Back up only the files THIS run will overwrite. Other tools' configs
        // (in `existing` but not our own targets) are left in place — moving them
        // would silently disable a tool this run does not replace.
        const own = predictedExisting(answers);
        const others = existing.filter((f) => !own.includes(f));
        const backups = backupFiles(own);
        if (backups.length > 0) {
          note(backups.map((b) => `• ${b}`).join('\n'), 'Existing files renamed');
        }
        if (others.length > 0) {
          note(others.map((f) => `• ${f}`).join('\n'), "Left untouched (other tools' configs)");
        }
      }
    }
  }

  const resume: ResumeStore = {
    done: new Set(session.generated),
    mark: (id) => {
      session = recordGenerated(session, id);
    },
  };
  const changedFiles = trackChanges(predictTargets(answers));
  const pending = chosen.filter((id) => !resume.done.has(id)).length;
  const result = await generate(
    answers,
    {
      onStart: (mode, providerName, total) => {
        if (record && pending === 0) return;
        if (mode !== 'ai') {
          log.info(
            `Writing ${record ? pending : total} file(s) from templates via ${providerName}…`,
          );
        } else if (resumeCount > 0) {
          log.info(
            `Resuming with ${providerName} — ${resumeCount} skill(s) already done; generating the rest in parallel…`,
          );
        } else {
          log.info(
            `Using ${providerName} to generate ${pending} doc(s) in parallel. Each runs the AI tool and may take a minute…`,
          );
        }
      },
      onSkill: (title, index, total) => log.step(`(${index}/${total}) Generating ${title}…`),
      // The plan the user just agreed to already listed the skills a re-run keeps.
      onSkillSkip: (title) => {
        if (!record) log.info(`${title} already generated — skipping.`);
      },
      onSkillRetry: (title, attempt, reason) =>
        log.warn(`${title} failed (attempt ${attempt})${reason ? `: ${reason}` : ''}; retrying…`),
      onSkillResult: (title, ok, reason) => {
        if (!ok) log.warn(`${title} failed${reason ? `: ${reason}` : ''}`);
      },
    },
    resume,
    // A template must never replace guidance an agent wrote.
    record ? { protect: new Set(chosen.filter((id) => !isTemplate(record, id))) } : {},
  );
  const failed = result.outcomes.filter((o) => o.failed);
  const written = changedFiles(result.files);
  if (written.length > 0) {
    note(
      written.map((f) => `• ${f}`).join('\n'),
      `Generated via ${result.providerName} (${result.mode === 'ai' ? 'AI' : 'static'}) in ${process.cwd()}`,
    );
  } else if (failed.length === 0) {
    log.success(
      pending > 0
        ? `Regenerated ${pending} skill(s). The text came out the same, so no file changed.`
        : 'Every generated file is already up to date.',
    );
  }
  if (failed.length > 0) {
    note(failed.map(failureLine).join('\n'), 'Failed');
  }

  // What the hook layer still needs from the user: the one-time commands to
  // activate anything written, and an honest note about any check the user's
  // "leave my hooks alone" choice means nothing will run.
  // The plan the run acted on, not a fresh one: a config Payo just wrote would
  // now be detected as a pre-existing runner, hiding the activation commands.
  const plan = result.hookPlan ?? planHooks(session.answers);
  const hookHints = hookSetupHints(result.files, session.answers, plan);
  if (hookHints.length > 0) {
    note(hookHints.map((h) => `• ${h}`).join('\n'), 'Git hooks');
  }

  // Offer to remove retired per-tool config the universal layout supersedes.
  // Only after a successful write, so we never delete the old files before the
  // replacement exists. Default off — the user opts into deletion.
  const legacy = failed.length === 0 ? findLegacyArtifacts() : [];
  if (legacy.length > 0 && (await confirmLegacyCleanup(legacy))) {
    const removed = removeLegacyArtifacts(legacy);
    if (removed.length > 0) {
      note(removed.map((f) => `• ${f}`).join('\n'), 'Removed legacy config');
    }
  }

  // Offer to remove skills an earlier run generated that this run did not
  // select; tools would keep loading them otherwise. Only Payo-marked skills
  // are listed, and nothing is deleted unless the user says yes.
  const leftover = findLeftoverSkills(chosen);
  if (leftover.length > 0 && (await confirmLeftoverSkills(leftover))) {
    const removed = removeLeftoverSkills(leftover);
    if (removed.length > 0) {
      note(removed.map((f) => `• ${f}`).join('\n'), 'Removed skills no longer selected');
    }
  }

  // Zed reads only the FIRST instruction file it finds, and AGENTS.md is 7th of
  // nine — so a higher-priority file shadows everything Payo just generated.
  // Deliberately after the cleanup above: three of the six shadowing files are
  // legacy artifacts, and warning about a file Payo has just deleted is noise.
  const supportTools = session.answers.supportTools;
  const zedWarnings = zedShadowWarnings(
    Array.isArray(supportTools)
      ? supportTools.filter((t): t is string => typeof t === 'string')
      : undefined,
  );
  if (zedWarnings.length > 0) {
    note(zedWarnings.map((w) => `• ${w}`).join('\n'), 'Zed');
  }

  // Record what this run generated, for `payo doctor` and the next re-run.
  // A failure here must not fail a run whose files are already written.
  const firstRecord = !fs.existsSync(RECORD_PATH);
  try {
    saveRunRecord(answers, result, process.cwd(), session.rerun);
    if (firstRecord) {
      note(
        `It records what Payo generated, so \`payo doctor\` can check for drift later and a re-run can update only what changed. Commit it, ignore it or delete it: your choice.`,
        `Saved ${RECORD_PATH}`,
      );
    }
  } catch (err) {
    log.warn(`Could not write ${RECORD_PATH}: ${(err as Error).message}`);
  }

  // Generation finished: remove the session. After a failure the logs the
  // messages above point at stay in the working dir (.payo/).
  if (failed.length === 0) cleanupWorkspace();
  else clearSession();

  // Offer a paste-ready prompt to scaffold a working project from the new skills.
  // The provider's CLI agent writes it when installed; otherwise a deterministic
  // template is used as the floor.
  if (
    !record &&
    shouldOfferBootstrapPrompt(session, startedFromExisting) &&
    (await confirmBootstrapPrompt())
  ) {
    // The agent run blocks; show a spinner while it generates (AI path only).
    let spin: ReturnType<typeof spinner> | undefined;
    const bootstrap = await generateBootstrap(session.answers, result.files, (name) => {
      spin = spinner();
      spin.start(spinnerLabel(`Generating bootstrap prompt with ${name}`));
    });
    spin?.stop(
      bootstrap.mode === 'ai'
        ? `Generated bootstrap prompt with ${result.providerName}.`
        : 'AI generation unavailable — wrote a deterministic prompt instead.',
    );
    note(
      `Saved to ${bootstrap.path}\nPaste its contents into any LLM to scaffold the project.`,
      'Bootstrap prompt',
    );
  }

  if (failed.length > 0) {
    outro(
      `${failed.length} of ${chosen.length} skills failed. Run \`payo\` again and pick Update to retry them.`,
    );
    return 1;
  }
  outro(written.length > 0 || pending > 0 ? '✅ Config generated!' : '✅ Nothing to update.');
  return 0;
}
