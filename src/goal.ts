/**
 * createVslDonBot: the one-call API for using VSL with Don-Bot.
 *
 *   import * as spine from '@don-bot/spine';
 *   import * as team from '@don-bot/team';
 *   import { createVslDonBot } from '@supersemantics/vsl-donbot';
 *
 *   const vsl = createVslDonBot({ spine, team, pack: 'policies/auth-authz-together.policy.json' });
 *   const { gate } = await vsl.withGovernedGoal({ repoDir, goalId: 'support-accounts' }, async () => {
 *     const result = await team.runTeamGoal({ dir: repoDir, goal: '...', autoMerge: true });
 *     return result; // recorded as evidence when it is a RunTeamGoalResult
 *   });
 *   // gate.outcome: 'merged' | 'held' (a card is in the Decision Deck) | 'denied' | 'conflict'
 *
 * Nothing in Don-Bot is patched. Don-Bot creates specialist worktrees from the checked-out
 * branch and merges them back into it, so running the goal on a goal branch keeps it off
 * main until the Cluster Pre-Node gate decides.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DonBotAdapter } from './adapter.ts';
import {
  type CombinedChange,
  collectGoalChange,
  endGoal,
  type GoalSession,
  resumeGoal,
  startGoal,
} from './collector.ts';
import { EvidenceRecorder, type StepEvidence } from './evidence.ts';
import { type GateResult, gateGoalMerge } from './gate.ts';
import { loadPolicyPack, type PolicyPack } from './policy/pack.ts';
import { checkPorts, type DonBotPorts, type DonDatabaseLike, type SpinePort, type TeamPort } from './ports.ts';
import { checkPushApproved, type PushCheck, requestPushApproval } from './push.ts';
import { renderReport, type ReportOptions } from './report-html.ts';
import { type RepoVerification, verifyRepo } from './verify.ts';

/** The parts of Don-Bot's RunTeamGoalResult that become evidence. */
export interface TeamGoalResultLike {
  readonly taskId: string;
  readonly activeRole: string;
  readonly codeGate?: { readonly passed: boolean; readonly failedStage?: string | null };
  readonly worktreeCommitSha?: string;
  readonly mergeResult?: { readonly merged: boolean; readonly mergeCommit?: string };
  readonly specialistRuns?: readonly {
    readonly roleId: string;
    readonly taskId: string;
    readonly codeGate?: { readonly passed: boolean; readonly failedStage?: string | null };
    readonly worktreeCommitSha?: string;
    readonly mergeResult?: { readonly merged: boolean; readonly mergeCommit?: string };
  }[];
}

export interface GovernedGoalResult<T> {
  readonly session: GoalSession;
  /** What `run` returned. */
  readonly value: T;
  readonly change: CombinedChange;
  readonly gate: GateResult;
}

export interface VslDonBotOptions {
  readonly spine: SpinePort;
  readonly team: TeamPort;
  /** A parsed pack, or a path to a policy JSON file. */
  readonly pack: PolicyPack | string;
  /** Record evidence in <repo>/.don/vsl-ledger.jsonl. Default true. */
  readonly evidence?: boolean;
}

function isTeamGoalResult(value: unknown): value is TeamGoalResultLike {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Record<string, unknown>).taskId === 'string' &&
    typeof (value as Record<string, unknown>).activeRole === 'string'
  );
}

function filesOf(repoDir: string, sha: string | undefined): string[] {
  if (!sha) return [];
  const res = spawnSync('git', ['show', '--pretty=', '--name-only', sha], { cwd: repoDir, encoding: 'utf8' });
  return res.status === 0 ? res.stdout.split(/\r?\n/).filter((l) => l.length > 0) : [];
}

/** Turns a Don-Bot RunTeamGoalResult into step evidence: one step per specialist that ran. */
export function stepsFromTeamGoalResult(
  repoDir: string,
  session: GoalSession,
  result: TeamGoalResultLike,
  stepPrefix = 'step',
): StepEvidence[] {
  const runs =
    result.specialistRuns && result.specialistRuns.length > 0
      ? result.specialistRuns.map((r) => ({ ...r, role: r.roleId }))
      : [{ ...result, role: result.activeRole }];
  return runs.map((r, i) => ({
    goalId: session.goalId,
    stepId: `${stepPrefix}-${r.taskId}${runs.length > 1 ? `-${i + 1}` : ''}`,
    role: r.role,
    taskId: r.taskId,
    branch: session.branch,
    codeGatePassed: r.codeGate ? r.codeGate.passed : null,
    codeGateFailedStage: r.codeGate?.failedStage ?? null,
    merged: r.mergeResult?.merged ?? false,
    mergeCommit: r.mergeResult?.mergeCommit ?? null,
    filesChanged: filesOf(repoDir, r.worktreeCommitSha),
  }));
}

export function createVslDonBot(options: VslDonBotOptions) {
  const ports: DonBotPorts = { spine: options.spine, team: options.team };
  checkPorts(ports);
  const pack = typeof options.pack === 'string' ? loadPolicyPack(options.pack) : options.pack;
  const recordEvidence = options.evidence !== false;
  const adapter = new DonBotAdapter();

  const dbPath = (repoDir: string) => join(resolve(repoDir), '.don', 'factory.sqlite');
  const withDb = async <T>(repoDir: string, fn: (db: DonDatabaseLike) => Promise<T> | T): Promise<T> => {
    mkdirSync(join(resolve(repoDir), '.don'), { recursive: true });
    const db = ports.spine.openDonDb(dbPath(repoDir));
    try {
      return await fn(db);
    } finally {
      db.close();
    }
  };
  const evidenceFor = (repoDir: string) => (recordEvidence ? EvidenceRecorder.open(repoDir, pack) : undefined);

  /** Records Don-Bot run results for a goal (done for you by withGovernedGoal / resumeGoal). */
  async function recordTeamGoalResult(session: GoalSession, result: TeamGoalResultLike, stepPrefix?: string) {
    const evidence = evidenceFor(session.repoDir);
    if (!evidence) return;
    for (const step of stepsFromTeamGoalResult(session.repoDir, session, result, stepPrefix)) {
      await evidence.recordStep(step);
    }
  }

  async function recordValue(session: GoalSession, value: unknown, stepPrefix?: string) {
    const results = Array.isArray(value) ? value : [value];
    for (const r of results) if (isTeamGoalResult(r)) await recordTeamGoalResult(session, r, stepPrefix);
  }

  /** Runs the Cluster Pre-Node gate for a goal: merge, hold (card), deny or conflict. */
  async function gate(session: GoalSession): Promise<GateResult> {
    const evidence = evidenceFor(session.repoDir);
    return withDb(session.repoDir, (db) =>
      gateGoalMerge({ ports, session, pack, db, ...(evidence ? { evidence } : {}) }),
    );
  }

  /**
   * Runs `run` on a fresh goal branch (your runTeamGoal calls go there), records any
   * RunTeamGoalResult it returns, then lets the gate decide whether the goal reaches main.
   */
  async function withGovernedGoal<T>(
    goal: { readonly repoDir: string; readonly goalId: string; readonly baseBranch?: string },
    run: (session: GoalSession) => Promise<T>,
  ): Promise<GovernedGoalResult<T>> {
    const session = await startGoal(ports.team, goal.repoDir, goal.goalId, {
      ...(goal.baseBranch ? { baseBranch: goal.baseBranch } : {}),
    });
    let value: T;
    try {
      value = await run(session);
    } finally {
      await endGoal(ports.team, session);
    }
    await recordValue(session, value);
    const result = await gate(session);
    return { session, value, change: result.change, gate: result };
  }

  /** Adds more work to a goal that has not reached main yet (it will need the gate again). */
  async function resumeGovernedGoal<T>(session: GoalSession, run: (session: GoalSession) => Promise<T>) {
    await resumeGoal(ports.team, session);
    let value: T;
    try {
      value = await run(session);
    } finally {
      await endGoal(ports.team, session);
    }
    await recordValue(session, value, 'late');
    return value;
  }

  return {
    adapter,
    pack,
    ports,
    withGovernedGoal,
    resumeGovernedGoal,
    /** Re-runs the gate, e.g. after the owner answered the card. */
    regate: gate,
    recordTeamGoalResult,
    collect: (session: GoalSession) => collectGoalChange(session),
    /** Opens the card that approves pushing exactly `headSha`. */
    requestPushApproval: (repoDir: string, input: { taskId: string; headSha: string }) =>
      withDb(repoDir, (db) => requestPushApproval(ports.spine, db, input)),
    /** Call right before pushing: passes once, for an owner-approved card bound to `headSha`. */
    checkPushApproved: async (
      repoDir: string,
      input: { taskId: string; headSha: string; goalId?: string },
    ): Promise<PushCheck> => {
      const res = await withDb(repoDir, (db) => checkPushApproved(ports.spine, db, input));
      const evidence = evidenceFor(repoDir);
      if (evidence && res.card) {
        await evidence.recordPushCheck({
          goalId: input.goalId ?? input.taskId,
          headSha: input.headSha,
          cardId: res.card.id,
          allowed: res.allowed,
          blockedReason: res.reason,
        });
      }
      return res;
    },
    /** One verdict per decision, from evidence: ledger + git + Don-Bot's rows. */
    verify: (repoDir: string, label?: string): Promise<RepoVerification> =>
      verifyRepo(ports.spine, repoDir, label),
    report: (repos: readonly RepoVerification[], title?: string, reportOptions?: ReportOptions) =>
      renderReport(repos, title, reportOptions),
  };
}

export type VslDonBot = ReturnType<typeof createVslDonBot>;
