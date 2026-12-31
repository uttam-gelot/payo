/**
 * Generation contracts shared between the rule Builder, the AI providers,
 * and the generator entry point.
 */
import type { AiTool } from '../types/index';
import type { HookPlan } from './hookplan';

/** A single provider-agnostic block of generated guidance. */
export interface RuleSection {
  title: string;
  body: string;
}

/** A file the generator should write, with a path relative to cwd. */
export interface GeneratedArtifact {
  path: string;
  content: string;
}

/**
 * Describes how to drive a provider's installed CLI agent in headless mode.
 * Providers that omit this are static-only. The agent writes files itself;
 * payo only orchestrates the subprocess. The output layout and per-skill
 * frontmatter are universal constants (see generator/universal.ts), so a runner
 * only declares how to invoke its CLI — not where files land.
 */
export interface AgentRunner {
  /** Executable on PATH, e.g. 'claude' | 'codex' | 'cursor-agent'. */
  binary: string;
  /**
   * Headless + write-permission flags for one prompt. `caps` reports which flags
   * the *installed* CLI actually accepts, so a runner can require a flag that
   * newer versions need without breaking older ones that would reject it.
   */
  buildArgs(prompt: string, caps?: AgentCaps): string[];
  /**
   * Flags for a prompt that only reads the project and answers on stdout. The
   * CLI itself must refuse writes, whatever the prompt or the code it reads
   * says. Absent when the tool cannot run that way.
   */
  buildReadOnlyArgs?: (prompt: string, caps?: AgentCaps) => string[];
  /** Argv for the help probe backing `caps` (default `['--help']`). */
  helpArgs?: string[];
  /** Argv for the installed-version probe (default `['--version']`). */
  versionArgs?: string[];
  /** Pass the prompt on stdin instead of as an argv (default false). */
  promptViaStdin?: boolean;
  /** Hard wall-clock cap; defaults to config.agent.timeoutMs(). Guards CLI hang bugs. */
  timeoutMs?: number;
}

/** Flag support of the installed CLI, read from its own help output. */
export interface AgentCaps {
  /** True when `flag` (e.g. '--add-dir') appears in the CLI's help text. */
  supports(flag: string): boolean;
}

/**
 * A piece of the universal layout a tool may read on its own, making the shim
 * Payo would otherwise write for it redundant: the `AGENTS.md` entrypoint (vs.
 * the `CLAUDE.md` import shim) and the `.agents/skills/` tree (vs. a per-tool
 * skills-dir shim).
 */
export type NativeFeature = 'agentsMd' | 'skills';

/**
 * Strategy interface: each AI tool implements this once. The registry maps
 * an AiTool id to its implementation, so dispatch never uses a switch. Output is
 * universal (generator/universal.ts); a provider only declares its identity, the
 * artifacts that detect it in a repo, and how to drive its CLI (if any).
 */
export interface AiProvider {
  id: AiTool;
  displayName: string;
  /** Shown as the `hint` on the AI-tool select prompt. */
  hint?: string;
  /**
   * Files/dirs (project-relative) whose presence signals this tool already has
   * config in the repo. Used to detect the in-use tool and to widen the
   * overwrite guard beyond the selected tool's own targets. Paths shared by
   * more than one provider (e.g. AGENTS.md) can't identify a single tool.
   */
  knownArtifacts: readonly string[];
  /** Optional headless-CLI capability; absent ⇒ static-only. */
  agent?: AgentRunner;
  /**
   * First installed-CLI version that reads each feature natively, so its shim
   * can be skipped. A feature left out is always shimmed. Probed through
   * `agent`, so a provider without one is always shimmed too.
   */
  nativeSince?: Partial<Record<NativeFeature, string>>;
}

/** Progress callbacks so the CLI can report long-running agent work. */
export interface GenerateHooks {
  /** Called once the generation mode is decided. */
  onStart?(mode: 'ai' | 'static', providerName: string, total: number): void;
  /** Called just before each skill's agent run (the blocking step). */
  onSkill?(title: string, index: number, total: number): void;
  /** Called when a skill was reused from a prior run instead of regenerated. */
  onSkillSkip?(title: string): void;
  /** Called when a skill's run failed and another attempt is about to start. `reason` is the agent's stderr/diagnostic. */
  onSkillRetry?(title: string, attempt: number, reason?: string): void;
  /** Called after each skill's agent run completes. On failure, `reason` is the agent's stderr/diagnostic. */
  onSkillResult?(title: string, ok: boolean, reason?: string): void;
}

/**
 * Injected resume port: lets the orchestrator skip skills finished in a prior,
 * interrupted run and record new completions. The generator stays decoupled from
 * the session schema — the CLI backs this with the persisted session.
 */
export interface ResumeStore {
  /** Skill ids confirmed done in a prior run. */
  done: ReadonlySet<string>;
  /** Persist one id as done; called after a confirmed success. */
  mark(skillId: string): void;
}

/** Options for a generate() run in a project Payo already set up. */
export interface GenerateOptions {
  /**
   * Skill ids whose existing file must not be replaced by a template. The file
   * holds text an agent wrote; a template would throw that text away. Only
   * matters when no agent CLI can run.
   */
  protect?: ReadonlySet<string>;
}

/**
 * What happened to one selected skill. With neither `wrote` nor `failed`, the
 * run left the file as it was on purpose.
 */
export interface SkillOutcome {
  id: string;
  title: string;
  /** Project-relative path of its SKILL.md. */
  file: string;
  wrote?: 'agent' | 'template';
  /** The agent did not write it. A template may have filled in for a missing file. */
  failed?: true;
  reason?: string;
}

/** Outcome of a generate() run, reported to the CLI. */
export interface GenerationResult {
  mode: 'ai' | 'static';
  providerName: string;
  /** Static mode: artifact paths written by payo. */
  files: string[];
  /** AI mode: skill titles the agent generated successfully. */
  skills?: string[];
  /** One entry per selected skill. */
  outcomes: SkillOutcome[];
  /** Titles of the skills the agent failed to write. */
  failures?: string[];
  /** Per-failure diagnostic (agent stderr / exit reason) for surfacing to the user. */
  failureDetails?: { title: string; reason?: string }[];
  /**
   * The hook plan this run acted on. Reported rather than recomputed because
   * generation changes what a fresh plan would say: once a config has been
   * written, detection sees a runner where there was none, and the setup hints
   * would no longer know the repo had just been given one.
   */
  hookPlan?: HookPlan;
}
