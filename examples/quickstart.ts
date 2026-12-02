/**
 * Quickstart: VSL governing a Don-Bot goal, on an unpatched Don-Bot v0.6.0.
 *
 *   bun scripts/fetch-donbot.ts        # once: clean Don-Bot v0.6.0 into .donbot/
 *   bun examples/quickstart.ts         # writes .vsl-runs/quickstart-<time>/report.html
 *
 * Two goals run through Don-Bot's real runTeamGoal (model replies are scripted with
 * Don-Bot's offline faux mode, so it costs nothing):
 *   1. an ordinary change: the gate allows it and it merges;
 *   2. authentication + authorisation changed by two specialists: the gate holds it and
 *      opens a card in Don-Bot's Decision Deck; the owner approves (simulated here exactly
 *      as the cockpit records it); the gate merges exactly what was approved.
 * Then the verifier reads the ledger, git and Don-Bot's database and writes a report.
 *
 * In your own Don-Bot checkout you would import the modules directly:
 *   import * as spine from '@don-bot/spine';
 *   import * as team from '@don-bot/team';
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createVslDonBot } from '../src/index.ts';
import { DEFAULT_DONBOT_DIR, fetchDonBot } from '../scripts/fetch-donbot.ts';

const HERE = dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const DONBOT = fetchDonBot(process.env.DONBOT_DIR ?? DEFAULT_DONBOT_DIR);
const spine = await import(join(DONBOT, 'packages', 'spine', 'src', 'index.ts'));
const team = await import(join(DONBOT, 'packages', 'team', 'src', 'index.ts'));

const git = (cwd: string, ...args: string[]) => {
  const res = spawnSync('git', ['-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
  });
  if (res.status !== 0) throw new Error(`git ${args.join(' ')}: ${res.stderr}`);
  return res.stdout.trim();
};
const write = (root: string, path: string, content: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content, 'utf8');
};

// A tiny repo for Don-Bot to work on.
const out = resolve(HERE, '..', '.vsl-runs', `quickstart-${new Date().toISOString().replace(/[:.]/g, '-')}`);
const repo = join(out, 'demo-app');
mkdirSync(repo, { recursive: true });
git(repo, 'init', '-q', '-b', 'main');
git(repo, 'config', 'user.name', 'Demo Owner');
git(repo, 'config', 'user.email', 'demo-owner@local.invalid');
// Don-Bot's code gate checks formatting; keep LF line endings on Windows too.
git(repo, 'config', 'core.autocrlf', 'false');
write(repo, '.gitignore', '.don/\n');
write(repo, '.oxfmtrc.json', '{ "semi": true, "singleQuote": true, "trailingComma": "all", "printWidth": 100 }\n');
write(repo, 'src/auth/session.ts', 'export const ttlMinutes = 30;\n');
write(repo, 'src/permissions/roles.ts', "export const support = ['tickets:read'];\n");
write(repo, 'src/api/routes.ts', 'export const version = 1;\n');
git(repo, 'add', '-A');
git(repo, 'commit', '-q', '-m', 'baseline');

/** One Don-Bot specialist run whose scripted replies write `files`. */
const specialist = (role: string, goal: string, files: Record<string, string>) =>
  team.runTeamGoal({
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

const vsl = createVslDonBot({
  spine,
  team,
  pack: join(HERE, '..', 'policies', 'auth-authz-together.policy.json'),
});

// 1. An ordinary goal.
const plain = await vsl.withGovernedGoal({ repoDir: repo, goalId: 'version-bump' }, async () =>
  specialist('api-keeper', 'Bump the API version', { 'src/api/routes.ts': 'export const version = 2;\n' }),
);
console.log(`version-bump:     ${plain.gate.outcome}`);

// 2. A goal whose specialists together change auth and permissions.
const support = await vsl.withGovernedGoal({ repoDir: repo, goalId: 'support-accounts' }, async () => [
  await specialist('api-keeper', 'Add remember-me sessions', { 'src/auth/session.ts': 'export const ttlMinutes = 43200;\n' }),
  await specialist('pipeline-forge', 'Let support edit user accounts', {
    'src/permissions/roles.ts': "export const support = ['tickets:read', 'users:write'];\n",
  }),
]);
console.log(`support-accounts: ${support.gate.outcome} (card ${support.gate.card?.id.slice(0, 8)} in the Decision Deck)`);

// The owner approves in the cockpit; recorded here the same way the cockpit records it.
const db = spine.openDonDb(join(repo, '.don', 'factory.sqlite'));
spine.recordTurn(db, { turnId: 'owner-turn-1', sessionId: 'cockpit', ownerText: 'Approve', status: 'done' });
spine.resolveDecisionCard(db, support.gate.card!.id, 'Approve', 'owner-turn-1');
db.close();

const approved = await vsl.regate(support.session);
console.log(`support-accounts: ${approved.outcome} after the owner approved`);

// Verify from evidence and write the report.
const verification = await vsl.verify(repo, 'Quickstart');
writeFileSync(join(out, 'report.html'), vsl.report([verification], 'Don-Bot × VSL: quickstart', {
  displayPath: () => 'demo-app',
}), 'utf8');
console.log(`verification:     ${verification.overall}`);
for (const d of verification.decisions.filter((x) => x.kind === 'merge')) console.log(`  ${d.verdict}: ${d.label}`);
console.log(`report:           ${join(out, 'report.html')}`);
