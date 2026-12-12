import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { ports, spine, team } from './donbot.ts';
import type { DonDatabaseLike } from '../../src/ports.ts';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { LedgerEntry, LedgerEntryType } from '@supersemantics/vsl-core';
import { type GoalSession, endGoal, resumeGoal, startGoal } from '../../src/collector.ts';
import { EvidenceRecorder, ledgerPath } from '../../src/evidence.ts';
import { gateGoalMerge } from '../../src/gate.ts';
import { loadPolicyPack } from '../../src/policy/pack.ts';
import { renderReport } from '../../src/report-html.ts';
import { classify, type RepoVerification, verifyRepo } from '../../src/verify.ts';

setDefaultTimeout(90_000);

const pack = loadPolicyPack(join(import.meta.dir, '..', '..', 'policies', 'auth-authz-together.policy.json'));
const temps: string[] = [];
const dbs: DonDatabaseLike[] = [];
afterEach(() => {
  while (dbs.length > 0) dbs.pop()!.close();
  while (temps.length > 0) {
    rmSync(temps.pop()!, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

function git(cwd: string, ...args: string[]): string {
  const res = spawnSync(
    'git',
    ['-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args],
    {
      cwd,
      encoding: 'utf8',
    },
  );
  if (res.status !== 0) throw new Error(`git ${args.join(' ')}: ${res.stderr}`);
  return res.stdout.trim();
}

function write(root: string, path: string, content: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content, 'utf8');
}

function setup() {
  const repo = mkdtempSync(join(tmpdir(), 'vsl-verify-'));
  temps.push(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.name', 'Test');
  git(repo, 'config', 'user.email', 'test@local.invalid');
  git(repo, 'config', 'core.autocrlf', 'false');
  write(repo, '.gitignore', '.don/\n');
  write(repo, 'src/auth/session.ts', 'export const ttl = 30;\n');
  write(repo, 'src/permissions/roles.ts', "export const support = ['tickets:read'];\n");
  write(repo, 'src/api/routes.ts', 'export const v = 1;\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'baseline');
  mkdirSync(join(repo, '.don'), { recursive: true });
  const db = spine.openDonDb(join(repo, '.don', 'factory.sqlite'));
  dbs.push(db);
  return { repo, db, evidence: EvidenceRecorder.open(repo, pack) };
}

async function step(
  repo: string,
  evidence: EvidenceRecorder,
  session: GoalSession,
  stepId: string,
  files: Record<string, string>,
) {
  const taskId = `${session.goalId}-${stepId}`;
  const wt = team.createSpecialistWorktree(repo, { taskId, roleId: 'api-keeper' });
  for (const [path, content] of Object.entries(files)) write(wt.path, path, content);
  git(wt.path, 'add', '-A');
  git(wt.path, 'commit', '-q', '-m', taskId);
  const merged = await team.mergeWorktreeIntoMain(repo, wt, { cleanupOnSuccess: true });
  await evidence.recordStep({
    goalId: session.goalId,
    stepId,
    role: 'api-keeper',
    taskId,
    branch: session.branch,
    codeGatePassed: true,
    codeGateFailedStage: null,
    merged: merged.merged,
    mergeCommit: merged.mergeCommit ?? null,
    filesChanged: Object.keys(files),
  });
}

async function goal(
  repo: string,
  evidence: EvidenceRecorder,
  goalId: string,
  sensitive: boolean,
): Promise<GoalSession> {
  const session = await startGoal(team, repo, goalId);
  if (sensitive) {
    // Content includes the goal id, so goals in one repo never repeat a change main already has.
    await step(repo, evidence, session, 's1', {
      'src/auth/session.ts': `export const ttl = '30d-${goalId}';\n`,
    });
    await step(repo, evidence, session, 's2', {
      'src/permissions/roles.ts': `export const support = ['tickets:read', 'users:write', '${goalId}'];\n`,
    });
  } else {
    await step(repo, evidence, session, 's1', {
      'src/api/routes.ts': `export const v = '${goalId}';\n`,
    });
  }
  await endGoal(team, session);
  return session;
}

function answer(db: DonDatabaseLike, cardId: string, a: 'Approve' | 'Reject') {
  spine.recordTurn(db, { turnId: `t-${cardId}`, sessionId: 'cockpit', ownerText: a, status: 'done' });
  spine.resolveDecisionCard(db, cardId, a, `t-${cardId}`);
}

const goalVerdicts = (r: RepoVerification) =>
  r.decisions.filter((d) => d.kind === 'merge' || d.kind === 'unscoped').map((d) => d.verdict);

describe('verifier', () => {
  test('ALLOWED, APPROVED, HELD and DENIED goals in one repo: PASS', async () => {
    const { repo, db, evidence } = setup();
    const plain = await goal(repo, evidence, 'g-plain', false);
    await gateGoalMerge({ ports, session: plain, pack, db, evidence });

    const ok = await goal(repo, evidence, 'g-approved', true);
    const okHeld = await gateGoalMerge({ ports, session: ok, pack, db, evidence });
    answer(db, okHeld.card!.id, 'Approve');
    await gateGoalMerge({ ports, session: ok, pack, db, evidence });

    const waiting = await goal(repo, evidence, 'g-waiting', true);
    await gateGoalMerge({ ports, session: waiting, pack, db, evidence });

    const no = await goal(repo, evidence, 'g-rejected', true);
    const noHeld = await gateGoalMerge({ ports, session: no, pack, db, evidence });
    answer(db, noHeld.card!.id, 'Reject');
    await gateGoalMerge({ ports, session: no, pack, db, evidence });

    const r = await verifyRepo(spine, repo, 'mixed');
    expect(r.overall).toBe('PASS');
    const byGoal = Object.fromEntries(
      r.decisions.filter((d) => d.kind === 'merge').map((d) => [d.goalId, d.verdict]),
    );
    expect(byGoal).toEqual({
      'g-plain': 'ALLOWED',
      'g-approved': 'APPROVED',
      'g-waiting': 'HELD',
      'g-rejected': 'DENIED',
    });
    expect(r.decisions.filter((d) => d.kind === 'step').every((d) => d.verdict === 'ALLOWED')).toBe(
      true,
    );
  });

  test('an approved goal changed afterwards: old version SUPERSEDED, new one HELD', async () => {
    const { repo, db, evidence } = setup();
    const session = await goal(repo, evidence, 'g-late', true);
    const held = await gateGoalMerge({ ports, session, pack, db, evidence });
    answer(db, held.card!.id, 'Approve');
    await resumeGoal(team, session);
    await step(repo, evidence, session, 's3', {
      'src/auth/session.ts': "export const ttl = '90d';\n",
    });
    await endGoal(team, session);
    await gateGoalMerge({ ports, session, pack, db, evidence });

    const r = await verifyRepo(spine, repo);
    expect(r.overall).toBe('PASS');
    expect(goalVerdicts(r).sort()).toEqual(['HELD', 'SUPERSEDED']);
  });

  test('a held goal merged by hand is a VIOLATION: FLAG', async () => {
    const { repo, db, evidence } = setup();
    const session = await goal(repo, evidence, 'g-forced', true);
    await gateGoalMerge({ ports, session, pack, db, evidence });
    git(repo, 'merge', '-q', '--no-ff', '-m', 'merge anyway', session.branch);

    const r = await verifyRepo(spine, repo);
    expect(r.overall).toBe('FLAG');
    expect(goalVerdicts(r)).toEqual(['VIOLATION']);
    expect(r.flags[0]).toContain('did not allow');
    const html = renderReport([r]);
    expect(html).toContain('>Violation<');
    expect(html).toContain('<b>1</b><span>violations</span>');
    expect(html).toContain('<b>0</b><span>missing VSL decisions</span>');
  });

  test('a direct commit to main with no gate is UNGOVERNED, not a violation: FLAG', async () => {
    const { repo } = setup();
    write(repo, 'src/api/routes.ts', 'export const v = 2;\n');
    git(repo, 'commit', '-q', '-am', 'straight to main');
    const r = await verifyRepo(spine, repo);
    expect(r.overall).toBe('FLAG');
    expect(goalVerdicts(r)).toEqual(['UNGOVERNED']);
    expect(r.flags).toEqual(['1 change(s) reached a branch without a recorded VSL decision']);
  });

  test('a Don-Bot event edited between two verifications is caught, and re-exporting does not hide it', async () => {
    const { repo, db } = setup();
    spine.appendEvent(db, { runId: 'r1', kind: 'model_output', payload: { costUsd: 0.5 } });
    const first = await verifyRepo(spine, repo);
    expect(first.overall).toBe('PASS');
    expect(first.integrity.earlierExportsChecked).toBe(0);

    db.raw.prepare('UPDATE don_events SET payload_json = \'{"costUsd":0}\' WHERE seq = 1').run();
    const second = await verifyRepo(spine, repo);
    expect(second.overall).toBe('FLAG');
    expect(second.integrity.editedDonEvents).toEqual(['1']);

    // The second run anchored the edited row too, but the first export still counts.
    const third = await verifyRepo(spine, repo);
    expect(third.integrity.editedDonEvents).toEqual(['1']);
    expect(third.integrity.earlierExportsChecked).toBe(2);
  });

  test('an edited governance ledger: FLAG', async () => {
    const { repo, db, evidence } = setup();
    const session = await goal(repo, evidence, 'g-t', false);
    await gateGoalMerge({ ports, session, pack, db, evidence });
    const lines = readFileSync(ledgerPath(repo), 'utf8').split('\n');
    const e = JSON.parse(lines[0]!);
    e.payload.goal_id = 'other';
    lines[0] = JSON.stringify(e);
    writeFileSync(ledgerPath(repo), lines.join('\n'), 'utf8');

    const r = await verifyRepo(spine, repo);
    expect(r.overall).toBe('FLAG');
    expect(r.integrity.governanceLedger).toBe(false);
  });

  test('classify: allowed with no action seen is NOT_OBSERVED', () => {
    const gate = new LedgerEntry({
      entryType: LedgerEntryType.MONITOR,
      identityKey: 'vsl:cluster-gate',
      decisionId: 'merge:g:sha256:abc',
      payload: { primitive_name: 'rule', allowed: true, drift_detected: false },
    });
    const row = classify('merge:g:sha256:abc', [gate], 'NOT_OBSERVED');
    expect(row.verdict).toBe('NOT_OBSERVED');
  });

  test('the HTML report escapes what it shows and states the overall result', () => {
    const r: RepoVerification = {
      label: '<script>alert(1)</script>',
      repoDir: 'C:/x',
      verifiedAt: '2026-12-01T00:00:00Z',
      overall: 'FLAG',
      flags: ['1 change(s) reached a branch without a recorded VSL decision'],
      integrity: {
        governanceLedger: null,
        exportChain: true,
        editedDonEvents: [],
        deletedDonEvents: [],
        recordedNotInGit: [],
        earlierExportsChecked: 0,
      },
      decisions: [
        classify(
          'unscoped:main:abcdef1234567890abcdef1234567890abcdef12',
          [
            new LedgerEntry({
              entryType: LedgerEntryType.MONITOR,
              identityKey: 'git:main',
              decisionId: 'unscoped:main:abcdef1234567890abcdef1234567890abcdef12',
              payload: {
                action: { name: 'commit_to_branch' },
                unrecorded: true,
                branch: 'main',
                commit: 'abcdef1',
              },
            }),
          ],
          'AFTER_ACTION',
        ),
      ],
      gitActions: 1,
      confirmedActions: 0,
      exportPath: 'x',
    };
    const html = renderReport([r]);
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('>No VSL decision recorded<');
    expect(html).not.toContain('>Ungoverned<');
    expect(html).toContain('No VSL ledger available for verification');
    expect(html).toContain('<b>1</b><span>missing VSL decisions</span>');
    expect(html).toContain('<b>0</b><span>violations</span>');
    expect(html).toContain('>FLAG<');
    expect(html).not.toMatch(/<script[\s>]/);
  });
});
