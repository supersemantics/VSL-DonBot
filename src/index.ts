/**
 * @supersemantics/vsl-donbot: VSL governance for Don-Bot.
 *
 * Start with createVslDonBot (goal.ts). Everything else is exported for finer control.
 */
export { ADAPTER_IDENTITY, DonBotAdapter, VSL_DONBOT_WARNING } from './adapter.ts';
export * from './collector.ts';
export * from './evidence.ts';
export * from './exporter.ts';
export * from './gate.ts';
export * from './goal.ts';
export * from './policy/evaluate.ts';
export { globToRegExp, matchesAny, normalizeRepoPath } from './policy/glob.ts';
export * from './policy/pack.ts';
export * from './ports.ts';
export * from './push.ts';
export { renderReport, type ReportOptions } from './report-html.ts';
// The policy evaluator also has a `Verdict` (ALLOW / REQUIRE_APPROVAL / DENY); the
// verifier's per-decision verdict is exported as DecisionVerdict.
export {
  classify,
  type DecisionKind,
  type DecisionRow,
  type Integrity,
  type RepoVerification,
  type TimelineEvent,
  type Verdict as DecisionVerdict,
  verifyRepo,
} from './verify.ts';
