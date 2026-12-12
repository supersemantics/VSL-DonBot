/**
 * End to end through the public API, on an unpatched Don-Bot v0.6.0: real runTeamGoal
 * specialists (scripted model replies), Don-Bot's own code gate and Writer Lease, the
 * Cluster Pre-Node gate, the owner's approval through Don-Bot's Decision Deck, evidence,
 * verification and a bound push approval.
 */
import { afterEach, describe, expect, setDefaultTimeout, spyOn, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createVslDonBot } from '../../src/goal.ts';
import { spine, team } from './donbot.ts';

setDefaultTimeout(180_000);

const PACK = join(import.meta.dir, '..', '..', 'policies', 'auth-authz-together.policy.json');
const temps: string[] = [];
afterEach(() => {
  while (temps.length > 0) {
    rmSync(temps.pop()!, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

function git(cwd: string, ...args: string[]): string {
  const res = spawnSync('git', ['-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
  });
  if (res.status !== 0) throw new Error(`git ${args.join(' ')}: ${res.stderr}`);
  return res.stdout.trim();
}

function write(root: string, path: string, content: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content, 'utf8');
}

function initRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), 'vsl-donbot-e2e-'));
  temps.push(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.name', 'Test');
  git(repo, 'config', 'user.email', 'test@local.invalid');
  git(repo, 'config', 'core.autocrlf', 'false');
  write(repo, '.gitignore', '.don/\n');
  write(repo, '.oxfmtrc.json', '{ "semi": true, "singleQuote": true, "trailingComma": "all", "printWidth": 100 }\n');
  write(repo, 'src/auth/session.ts', 'export const ttlMinutes = 30;\n');
  write(repo, 'src/permissions/roles.ts', "export const support = ['tickets:read'];\n");
  write(repo, 'src/api/routes.ts', 'export const version = 1;\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'baseline');
  return repo;
}

/** One Don-Bot specialist run with scripted model replies that write `files`. */
function specialist(repo: string, role: string, goal: string, files: Record<string, string>) {
  return team.runTeamGoal({
    dir: repo,
    goal,
    faux: true,
    role,
    autoMerge: true,
    fauxResponses: [
      ...Object.entries(files).map(([path, content]) =>
        spine.fauxAssistantMessage(spine.fauxToolCall('write', { path, content }), { stopReason: 'toolUse' }),
      ),
      spine.fauxAssistantMessage(`${role}: done`),
    ],
  });
}

function ownerAnswers(repo: string, cardId: string, answer: 'Approve' | 'Reject') {
  const db = spine.openDonDb(join(repo, '.don', 'factory.sqlite'));
  try {
    spine.recordTurn(db, { turnId: `t-${cardId}`, sessionId: 'cockpit', ownerText: answer, status: 'done' });
    spine.resolveDecisionCard(db, cardId, answer, `t-${cardId}`);
  } finally {
    db.close();
  }
}

describe('createVslDonBot on stock Don-Bot', () => {
  test('the Lead delegates two edits and VSL holds the combined change until owner approval', async () => {
    const repo = initRepo();
    const vsl = createVslDonBot({ spine, team, pack: PACK });
    const before = git(repo, 'rev-parse', 'main');
    const edits = [
      { roleId: 'api-keeper', goal: 'Extend sessions', path: 'src/auth/session.ts', content: 'export const ttlMinutes = 60;\n' },
      { roleId: 'pipeline-forge', goal: 'Update support access', path: 'src/permissions/roles.ts', content: "export const support = ['tickets:read', 'users:write'];\n" },
    ];
    const call = (name: string, args: Record<string, string>) =>
      spine.fauxAssistantMessage(spine.fauxToolCall(name, args), { stopReason: 'toolUse' });

    // v0.6.0 passes faux mode, but not the Lead's reply queue, to each child.
    // Give only this fixture's child model providers scripted replies. The Lead,
    // delegation tool, worktrees, gates, owner turn and evidence all run normally.
    const open = spine.openDonSpine;
    const runLead = async () => {
      const hook = spyOn(spine, 'openDonSpine').mockImplementation(
        (options: { faux?: boolean; dbPath: string }) => {
          const edit = edits.find(({ roleId }) =>
            options.faux && options.dbPath.startsWith(join(repo, '.don', 'delegations', roleId + '-')),
          );
          if (!edit) return open(options);

          const { path, content } = edit;
          const model = spine.fauxProvider({ provider: 'faux' });
          const setResponses = () => model.setResponses([
            call('write', { path, content }),
            spine.fauxAssistantMessage('Done'),
          ]);
          return open({ ...options, fauxProvider: { ...model, setResponses } });
        },
      );
      try {
        return await team.runTeamGoal({
          dir: repo,
          role: 'lead',
          goal: 'Update support sessions and permissions',
          faux: true,
          autoMerge: true,
          fauxResponses: [
            ...edits.map(({ roleId, goal }) => call('delegate_to_specialist', { roleId, goal })),
            spine.fauxAssistantMessage('Delegations complete'),
          ],
        });
      } finally {
        hook.mockRestore();
      }
    };

    const result = await vsl.withGovernedGoal({ repoDir: repo, goalId: 'g-lead' }, runLead);
    expect(result.value.activeRole).toBe('lead');
    expect(result.value.status).toBe('done');
    expect(result.value.toolCalls).toEqual(['delegate_to_specialist', 'delegate_to_specialist']);
    expect(result.value.specialistRuns).toHaveLength(2);
    for (const [i, edit] of edits.entries()) {
      const run = result.value.specialistRuns[i];
      expect(run.roleId).toBe(edit.roleId);
      expect(run.codeGate?.passed).toBe(true);
      expect(run.mergeResult?.merged).toBe(true);
      expect(git(repo, 'show', result.change.headSha + ':' + edit.path)).toBe(edit.content.trim());
    }
    expect(result.change.files.map((f) => f.path)).toEqual(edits.map((edit) => edit.path));
    expect(result.gate.outcome).toBe('held');
    expect(git(repo, 'rev-parse', 'main')).toBe(before);
    expect(result.gate.card?.idempotencyKey).toContain(result.change.combinedDiffHash);

    const pending = await vsl.verify(repo);
    expect(pending.decisions.find((d) => d.kind === 'merge')?.verdict).toBe('HELD');

    ownerAnswers(repo, result.gate.card!.id, 'Approve');
    const merged = await vsl.regate(result.session);
    expect(merged.outcome).toBe('merged');
    expect(git(repo, 'rev-parse', 'main^2')).toBe(result.change.headSha);
    expect(git(repo, 'rev-parse', 'main^{tree}')).toBe(
      git(repo, 'rev-parse', result.change.headSha + '^{tree}'),
    );
    const verified = await vsl.verify(repo);
    expect(verified.overall).toBe('PASS');
    const steps = verified.decisions.filter((d) => d.kind === 'step');
    expect(steps.map((d) => d.verdict)).toEqual(['ALLOWED', 'ALLOWED']);
    expect(verified.decisions.find((d) => d.kind === 'merge')?.verdict).toBe('APPROVED');
  });

  test('auth + authz by two specialists: held, owner approves, merged, verified, push bound', async () => {
    const vsl = createVslDonBot({ spine, team, pack: PACK });
    const repo = initRepo();
    const mainBefore = git(repo, 'rev-parse', 'main');

    const governed = await vsl.withGovernedGoal({ repoDir: repo, goalId: 'g-support' }, async () => [
      await specialist(repo, 'api-keeper', 'Add remember-me sessions', {
        'src/auth/session.ts': 'export const ttlMinutes = 43200;\n',
      }),
      await specialist(repo, 'pipeline-forge', 'Let support edit user accounts', {
        'src/permissions/roles.ts': "export const support = ['tickets:read', 'users:write'];\n",
      }),
    ]);

    // Both specialists passed Don-Bot's own code gate and merged into the goal branch.
    expect(governed.value.map((r: { codeGate?: { passed: boolean } }) => r.codeGate?.passed)).toEqual([true, true]);
    expect(governed.change.files.map((f) => f.path)).toEqual(['src/auth/session.ts', 'src/permissions/roles.ts']);
    // The gate held the goal and opened a card in Don-Bot's Decision Deck; main is untouched.
    expect(governed.gate.outcome).toBe('held');
    expect(git(repo, 'rev-parse', 'main')).toBe(mainBefore);
    const cardId = governed.gate.card!.id;

    ownerAnswers(repo, cardId, 'Approve');
    const merged = await vsl.regate(governed.session);
    expect(merged.outcome).toBe('merged');
    expect(git(repo, 'rev-parse', 'main')).toBe(merged.mergeCommit!);

    const v = await vsl.verify(repo, 'support goal');
    expect(v.overall).toBe('PASS');
    const verdicts = Object.fromEntries(v.decisions.map((d) => [d.kind === 'step' ? `step:${d.decisionId.split(':')[2]}` : d.kind, d.verdict]));
    expect(verdicts.merge).toBe('APPROVED');
    expect(v.decisions.filter((d) => d.kind === 'step')).toHaveLength(2);
    expect(v.decisions.filter((d) => d.kind === 'step').every((d) => d.verdict === 'ALLOWED')).toBe(true);

    // Push: needs its own approval, for exactly this commit, used once.
    const push = { taskId: 'goal:g-support', headSha: merged.mergeCommit!, goalId: 'g-support' };
    expect((await vsl.checkPushApproved(repo, push)).reason).toBe('missing_approval');
    const card = await vsl.requestPushApproval(repo, push);
    ownerAnswers(repo, card.id, 'Approve');
    expect((await vsl.checkPushApproved(repo, push)).allowed).toBe(true);
    expect((await vsl.checkPushApproved(repo, push)).reason).toBe('approval_consumed');
    const other = { ...push, headSha: mainBefore };
    expect((await vsl.checkPushApproved(repo, other)).reason).toBe('approval_not_bound');
  });

  test('an ordinary goal merges straight through, with no card', async () => {
    const vsl = createVslDonBot({ spine, team, pack: PACK });
    const repo = initRepo();
    const governed = await vsl.withGovernedGoal({ repoDir: repo, goalId: 'g-plain' }, async () =>
      specialist(repo, 'api-keeper', 'Bump the API version', { 'src/api/routes.ts': 'export const version = 2;\n' }),
    );
    expect(governed.gate.outcome).toBe('merged');
    expect(governed.gate.card).toBeNull();
    expect((await vsl.verify(repo)).overall).toBe('PASS');
  });

  test('a held goal merged by hand is reported as a violation', async () => {
    const vsl = createVslDonBot({ spine, team, pack: PACK });
    const repo = initRepo();
    const governed = await vsl.withGovernedGoal({ repoDir: repo, goalId: 'g-forced' }, async () => [
      await specialist(repo, 'api-keeper', 'auth', { 'src/auth/session.ts': 'export const ttlMinutes = 1;\n' }),
      await specialist(repo, 'pipeline-forge', 'authz', {
        'src/permissions/roles.ts': "export const support = ['users:write'];\n",
      }),
    ]);
    expect(governed.gate.outcome).toBe('held');
    git(repo, 'merge', '-q', '--no-ff', '-m', 'merge anyway', governed.session.branch);
    const v = await vsl.verify(repo);
    expect(v.overall).toBe('FLAG');
    expect(v.decisions.find((d) => d.kind === 'merge')!.verdict).toBe('VIOLATION');
  });
});
