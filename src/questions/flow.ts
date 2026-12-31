/**
 * The questionnaire flow: an ordered list of producers. Core questions are
 * one-question producers; expansion points inject the selected module's
 * follow-up questions. Importing this module registers all tech modules.
 */
import type { Answers, FlowSection, Question } from './types';
import * as opt from './options';
import { getModule, modulesFor } from '../stack/registry';
import { dbFamily, hasModeledDb } from '../stack/predicates';
import { hasUnaddressedHookWork, needsHookRunnerChoice } from '../generator/hookplan';
import '../stack/modules/index'; // side-effect: register modules

/**
 * The module backing the answer at `key`. `database` canonicalizes through
 * `dbFamily` so alias engines (neon/supabase/cockroachdb/mariadb/turso) get
 * their wire-compatible engine's follow-ups instead of a silent no-module miss.
 */
const selectedModule = (key: string, a: Answers): ReturnType<typeof getModule> =>
  getModule(key === 'database' ? dbFamily(a) : a[key]);

/**
 * A recommendable section for whichever tech module is stored at `key`. The
 * gate title comes from the selected module, and its follow-up questions can be
 * skipped in favor of the module's recommended defaults.
 */
const expandSelected = (key: string): FlowSection => ({
  recommendable: true,
  gate: (a): { id: string; title: string } | null => {
    const m = selectedModule(key, a);
    return m ? { id: `${m.id}.__recommended`, title: m.title ?? m.id } : null;
  },
  questions: (a) => selectedModule(key, a)?.questions(a) ?? [],
});

const core: Record<string, Question> = {
  aiTool: {
    id: 'aiTool',
    type: 'select',
    summary: 'Generator CLI',
    message:
      'Which AI CLI is already installed and signed in on this machine? Payo runs it locally to write your skills — no separate API key needed.',
    optionsFrom: opt.aiToolOptions,
    // Closed set: only providers with a CLI runner, no free-text Other.
    allowOther: false,
  },
  supportTools: {
    id: 'supportTools',
    type: 'multiselect',
    summary: 'Supported tools',
    message: 'Which AI tools should the generated skills support?',
    optionsFrom: opt.supportToolOptions,
    // Preselect the generator CLI's own tool; the user adds any others.
    initialFrom: opt.defaultSupportTools,
    required: true,
    allowOther: false,
  },
  projectType: {
    id: 'projectType',
    type: 'select',
    message: 'What type of project is this?',
    options: opt.projectTypeOptions,
    // Closed set: every supported shape is listed, no free-text Other.
    allowOther: false,
  },
  projectDefinition: {
    id: 'projectDefinition',
    type: 'text',
    message: 'Describe your project (a few sentences — the more detail, the better).',
    placeholder: opt.projectDefinitionPlaceholder,
    validate: (input) => {
      if (!input?.trim()) return 'Please provide a short description.';
      return undefined;
    },
  },
  language: {
    id: 'language',
    type: 'select',
    message: 'Primary language?',
    optionsFrom: opt.languageOptions,
    // Closed set: every downstream option list (framework, formatter, linter,
    // test runner…) is keyed by these languages; a free-text language would
    // produce an empty, broken flow.
    allowOther: false,
  },
  framework: {
    id: 'framework',
    type: 'select',
    message: 'Framework?',
    optionsFrom: opt.frameworkOptions,
    // Standalone scripts have no framework; CLI tools get arg-parsing libs.
    when: (a) => a.projectType !== 'script',
  },
  apiArchitecture: {
    id: 'apiArchitecture',
    skipWhenAutoRecommending: true,
    type: 'select',
    message: 'API architecture?',
    options: opt.apiArchitectureOptions,
    when: (a) => opt.hasServer(a),
  },
  styling: {
    id: 'stylingLibrary',
    skipWhenAutoRecommending: true,
    type: 'select',
    message: 'Styling / UI library?',
    options: opt.stylingOptions,
    when: (a) => opt.hasUI(a),
  },
  database: {
    id: 'database',
    skipWhenAutoRecommending: true,
    type: 'select',
    message: 'Database?',
    options: opt.databaseOptions,
    when: (a) => a.projectType !== 'frontend',
  },
  orm: {
    id: 'orm',
    skipWhenAutoRecommending: true,
    type: 'select',
    summary: 'ORM / data access',
    message: 'ORM / data-access layer?',
    optionsFrom: opt.ormOptions,
    when: (a) => hasModeledDb(a),
  },
  dbSafety: {
    id: 'dbSafety',
    type: 'confirm',
    summary: 'Confirm destructive SQL/migrations',
    message: 'Require explicit confirmation before running destructive SQL or database migrations?',
    recommended: true,
    policyDefault: true,
    when: (a) => a.projectType !== 'frontend' && !!a.database && a.database !== 'none',
  },
  structure: {
    id: 'structure',
    type: 'select',
    summary: 'Folder structure',
    message: 'Codebase folder structure?',
    options: opt.structureOptions,
  },
  codingStandards: {
    id: 'codingStandards',
    type: 'multiselect',
    summary: 'Coding standards',
    message: 'Coding standards?',
    options: opt.codingStandardOptions,
    required: true,
    // Safe assistant-behavior policy — applied in detect-everything even when the
    // codebase does not advertise it. See Question.policyDefault.
    policyDefault: true,
  },
  documentation: {
    id: 'documentation',
    type: 'multiselect',
    summary: 'Documentation',
    message: 'Which docs should the assistant maintain?',
    options: opt.documentationOptions,
    required: false,
  },
  formatter: {
    id: 'formatter',
    type: 'select',
    summary: 'Formatter',
    message: 'Code formatter?',
    optionsFrom: opt.formatterOptions,
  },
  linter: {
    id: 'linter',
    type: 'select',
    summary: 'Linter',
    message: 'Code linter?',
    optionsFrom: opt.linterOptions,
  },
  gitWorkflow: {
    id: 'gitWorkflow',
    type: 'select',
    summary: 'Git workflow',
    message: 'Git workflow standards?',
    options: opt.gitWorkflowOptions,
  },
  branchNaming: {
    id: 'branchNaming',
    type: 'select',
    summary: 'Branch naming',
    message: 'Branch-naming convention?',
    options: opt.branchNamingOptions,
  },
  commitConvention: {
    id: 'commitConvention',
    type: 'select',
    summary: 'Commit message convention',
    message: 'Commit-message convention?',
    options: opt.commitConventionOptions,
  },
  aiConventions: {
    id: 'aiConventions',
    type: 'multiselect',
    summary: 'AI writing conventions',
    message: 'Conventions for AI-generated text?',
    options: opt.aiConventionOptions,
    required: false,
    policyDefault: true,
  },
  commitScope: {
    id: 'commitScope',
    type: 'confirm',
    summary: 'Task-scoped commits',
    message: 'Limit each commit to changes for the task at hand, excluding unrelated edits?',
    recommended: true,
    policyDefault: true,
  },
  commitScratchGuard: {
    id: 'commitScratchGuard',
    type: 'confirm',
    summary: 'Confirm scratch files',
    message:
      'Ask before committing scratch files (e.g. .md or .html notes created only for planning, R&D, or local use)?',
    recommended: true,
    policyDefault: true,
  },
  confirmPush: {
    id: 'confirmPush',
    type: 'confirm',
    summary: 'Confirm before push',
    message: 'Ask before pushing to a remote (never push automatically)?',
    recommended: true,
    policyDefault: true,
  },
  gitleaks: {
    id: 'gitleaks',
    type: 'confirm',
    summary: 'Gitleaks secret scan',
    message: 'Add a gitleaks secret-scan convention (scan for leaked secrets before every push)?',
    recommended: true,
    policyDefault: true,
  },
  verifyTiming: {
    id: 'verifyTiming',
    type: 'select',
    summary: 'Verify timing',
    message: 'When should the formatter, linter, and tests run (and pass) in the git workflow?',
    options: opt.verifyTimingOptions,
    allowOther: false,
    policyDefault: true,
  },
  atomicCommits: {
    id: 'atomicCommits',
    type: 'confirm',
    summary: 'Atomic commits',
    message: 'Keep commits small and atomic (one logical change each)?',
    recommended: true,
    policyDefault: true,
  },
  envExampleOnly: {
    id: 'envExampleOnly',
    type: 'confirm',
    summary: 'Use .env.example only',
    message:
      'Forbid the assistant from reading the real .env, requiring it to work from .env.example instead?',
    recommended: true,
    policyDefault: true,
  },
  logger: {
    id: 'logger',
    skipWhenAutoRecommending: true,
    type: 'select',
    summary: 'Logger',
    message: 'Logging library?',
    optionsFrom: opt.loggerOptions,
    // Closed set: the "centralized" choice already covers a bespoke logger.
    allowOther: false,
  },
  testTypes: {
    id: 'testTypes',
    type: 'multiselect',
    summary: 'Test types',
    message: 'Which kinds of tests?',
    optionsFrom: opt.testTypeOptions,
    required: true,
  },
  testRunner: {
    id: 'testRunner',
    type: 'select',
    summary: 'Test runner',
    message: 'Test runner for unit / integration tests?',
    optionsFrom: opt.testRunnerOptions,
    when: (a) =>
      Array.isArray(a.testTypes) &&
      (a.testTypes.includes('unit') || a.testTypes.includes('integration')),
  },
  e2eTool: {
    id: 'e2eTool',
    type: 'select',
    summary: 'E2E tool',
    message: 'End-to-end testing tool?',
    options: opt.e2eToolOptions,
    when: (a) => Array.isArray(a.testTypes) && a.testTypes.includes('e2e'),
  },
  authApproach: {
    id: 'authApproach',
    type: 'select',
    summary: 'Auth approach',
    message: 'Authentication approach?',
    optionsFrom: opt.authApproachOptions,
    // Login/identity is a UI or server concern — not a standalone CLI / script.
    when: (a) => !opt.isStandalone(a),
  },
  authStrategy: {
    id: 'authStrategy',
    type: 'select',
    summary: 'Session strategy',
    message: 'Session strategy?',
    options: opt.authStrategyOptions,
    when: (a) => opt.hasServer(a) && a.authApproach !== 'none',
  },
  rbac: {
    id: 'rbac',
    type: 'confirm',
    summary: 'Role-based access control',
    message: 'Use role-based access control (RBAC)?',
    recommended: false,
    when: (a) => !opt.isStandalone(a) && a.authApproach !== 'none',
  },
  packageManager: {
    id: 'packageManager',
    type: 'select',
    summary: 'Package manager',
    message: 'Package manager?',
    optionsFrom: opt.packageManagerOptions,
    when: (a) =>
      a.language === 'typescript' ||
      a.language === 'javascript' ||
      a.language === 'python' ||
      a.language === 'java',
  },
  runtime: {
    id: 'runtime',
    type: 'select',
    summary: 'Runtime',
    message: 'JavaScript runtime?',
    options: opt.runtimeOptions,
    when: (a) => a.language === 'typescript' || a.language === 'javascript',
  },
  validation: {
    id: 'validation',
    type: 'select',
    summary: 'Validation',
    message: 'Validation library?',
    optionsFrom: opt.validationOptions,
  },
  stateManagement: {
    id: 'stateManagement',
    type: 'select',
    summary: 'State management',
    message: 'State management?',
    optionsFrom: opt.stateManagementOptions,
    when: (a) => opt.hasUI(a),
  },
  hookPolicy: {
    id: 'hookPolicy',
    type: 'select',
    summary: 'Existing git hooks',
    // The runner's name cannot go here (messages are static) — the detection
    // summary printed before the interview names it and lists what it covers.
    message:
      'This repo already runs git hooks. Add the checks they are missing, or leave them untouched?',
    options: opt.hookPolicyOptions,
    allowOther: false,
    policyDefault: true,
    // Only worth asking when there is a runner Payo could extend AND something
    // it does not already cover — otherwise there is nothing to decide.
    when: (a) => hasUnaddressedHookWork(a),
  },
  hookRunner: {
    id: 'hookRunner',
    type: 'select',
    summary: 'Git hook runner',
    message: 'Which git hook runner should Payo set up to run these checks?',
    options: opt.hookRunnerOptions,
    allowOther: false,
    // No recommended option and no policyDefault: the runner is a team
    // convention, so it is always asked rather than assumed.
    // The mirror image of hookPolicy — that question needs an existing runner,
    // this one needs the absence of one, so exactly one of the two ever fires.
    when: (a) => needsHookRunnerChoice(a),
  },
  auditSkill: {
    id: 'auditSkill',
    type: 'confirm',
    summary: 'Change-audit skill',
    message:
      'Add a change-audit skill that reviews your pending changes against these project skills before you commit or push?',
    recommended: false,
  },
  auditTiming: {
    id: 'auditTiming',
    type: 'select',
    summary: 'Audit timing',
    message: 'When should the change-audit run?',
    options: opt.auditTimingOptions,
    allowOther: false,
    when: (a) => a.auditSkill === true,
  },
  auditDepth: {
    id: 'auditDepth',
    type: 'select',
    summary: 'Audit depth',
    message: 'How much should the change-audit check?',
    options: opt.auditDepthOptions,
    allowOther: false,
    when: (a) => a.auditSkill === true,
  },
  reviewSkill: {
    id: 'reviewSkill',
    type: 'confirm',
    summary: 'Code-review skill',
    message: 'Add a code-review skill your assistant uses when you ask it to review a diff or PR?',
    recommended: true,
  },
  reviewTargets: {
    id: 'reviewTargets',
    type: 'multiselect',
    summary: 'Review targets',
    message: 'What will you ask it to review?',
    options: opt.reviewTargetOptions,
    allowOther: false,
    when: (a) => a.reviewSkill === true,
  },
  reviewFocus: {
    id: 'reviewFocus',
    type: 'multiselect',
    summary: 'Review focus',
    message: 'Which focus areas should a review recommend? (you can change them on each review)',
    optionsFrom: opt.reviewFocusOptions,
    allowOther: false,
    when: (a) => a.reviewSkill === true,
  },
  reviewTone: {
    id: 'reviewTone',
    type: 'select',
    summary: 'Finding style',
    message: 'How should review findings be written?',
    options: opt.reviewToneOptions,
    allowOther: false,
    when: (a) => a.reviewSkill === true,
  },
  reviewChecklist: {
    id: 'reviewChecklist',
    type: 'text',
    summary: 'Team review checklist',
    message:
      'Any team rules every review must check? Separate them with ";" (leave empty for none)',
    placeholder: 'e.g. new endpoints need an integration test; no TODO without a ticket',
    // Empty by default: the one answer Payo cannot derive, so a team with rules customizes.
    recommended: '',
    when: (a) => a.reviewSkill === true,
  },
};

/** Wrap stack-defining single questions — asked individually, no recommended gate. */
const single = (...qs: Question[]): FlowSection => ({ questions: () => qs });

export const flow: FlowSection[] = [
  single(core.aiTool),
  single(core.supportTools),
  single(core.projectType),
  single(core.projectDefinition),
  single(core.language),
  single(core.framework),
  expandSelected('framework'),
  single(core.apiArchitecture),
  single(core.styling),
  expandSelected('stylingLibrary'),
  single(core.database),
  expandSelected('database'),
  single(core.orm),
  expandSelected('orm'),
  // Authentication topic group — approach, session strategy, and RBAC.
  // Intentionally ungated by projectType: approach + RBAC apply to client-side
  // auth too (Clerk/Supabase SDKs in a frontend app). Only authStrategy (server
  // sessions) is frontend-gated, on the question itself.
  {
    recommendable: true,
    gate: () => ({ id: 'auth.__recommended', title: 'Authentication' }),
    questions: () => [core.authApproach, core.authStrategy, core.rbac],
  },
  expandSelected('authApproach'),
  // Conventions topic group — one recommended gate covers structure, standards,
  // documentation, and git workflow.
  {
    recommendable: true,
    gate: () => ({ id: 'conventions.__recommended', title: 'Conventions' }),
    questions: () => [
      core.structure,
      core.codingStandards,
      core.documentation,
      core.dbSafety,
      core.gitWorkflow,
      core.branchNaming,
      core.commitConvention,
      core.aiConventions,
      core.commitScope,
      core.commitScratchGuard,
      core.confirmPush,
      core.gitleaks,
      core.verifyTiming,
      core.atomicCommits,
      core.envExampleOnly,
    ],
  },
  // Validation & state-management topic group (state asked only outside backend).
  {
    recommendable: true,
    gate: () => ({ id: 'appconv.__recommended', title: 'Validation & State' }),
    questions: () => [core.validation, core.stateManagement],
  },
  // Tooling topic group — package manager, runtime, formatter + linter.
  {
    recommendable: true,
    gate: () => ({ id: 'tooling.__recommended', title: 'Tooling' }),
    questions: () => [core.packageManager, core.runtime, core.formatter, core.linter],
  },
  // TypeScript compiler config — only surfaces when the language is TypeScript.
  {
    recommendable: true,
    gate: (a) =>
      modulesFor('config', a).length
        ? { id: 'tsconfig.__recommended', title: 'TypeScript Config' }
        : null,
    questions: (a) => modulesFor('config', a).flatMap((m) => m.questions(a)),
  },
  single(core.logger),
  // Testing topic group — kinds, runner, and E2E tool (E2E asked only when selected).
  {
    recommendable: true,
    gate: () => ({ id: 'testing.__recommended', title: 'Testing' }),
    questions: () => [core.testTypes, core.testRunner, core.e2eTool],
  },
  // The git hook layer: whether Payo may extend the repo's existing runner, or
  // — when it has none — which runner to set up. Asked after the tooling and
  // testing groups because what the hooks would run is only known once the
  // formatter, linter and test runner are settled.
  single(core.hookPolicy, core.hookRunner),
  // Opt-in change-audit skill — asked explicitly on every project; the timing
  // and depth follow-ups only surface once opted in.
  single(core.auditSkill, core.auditTiming, core.auditDepth),
  // Opt-in pr-review skill, then one gate over the team's review defaults. The
  // gate is asked even in detect-everything mode: these are preferences the code
  // cannot show, and the user has just opted in.
  single(core.reviewSkill),
  {
    recommendable: true,
    askWhenAutoRecommending: true,
    gate: (a) =>
      a.reviewSkill === true ? { id: 'review.__recommended', title: 'Code Review' } : null,
    questions: () => [core.reviewTargets, core.reviewFocus, core.reviewTone, core.reviewChecklist],
  },
];
