# @supersemantics/vsl-donbot

VSL (VERBA Specification Language) governance for [Don-Bot](https://github.com/aegntic/don-bot): a gate that judges **what a team of agents changes together** before it reaches `main`, approvals bound to **exactly** what was approved, and **hash-chained evidence** that can be checked afterwards.

It works with **unpatched Don-Bot**. Don-Bot creates each specialist's worktree from the branch that is checked out and merges it back into that branch. So running a goal on a goal branch keeps it off `main` until the gate decides, and the gate's approval cards appear in Don-Bot's own **Decision Deck**.

## Why

Don-Bot already checks each agent's work thoroughly: worktrees, the code gate, the Writer Lease, Jev, `don-guard`. What it doesn't do:

- **Judge what agents change together.** Three specialists can each pass the code gate while together they lengthen sessions *and* widen who can edit accounts, a privilege change no one approved.
- **Bind an approval to exactly what was approved.** Commits added afterwards, or a later push, shouldn't ride on it.
- **Prove afterwards what happened.** Don-Bot v0.6.0 has no dedicated merge or code-gate event kinds. The verifier checks git history and compares event rows with earlier exports.

## Use it

```sh
bun add @supersemantics/vsl-donbot   # or: npm install @supersemantics/vsl-donbot
```

Don-Bot's packages are private workspace packages, not on npm, so you **pass them in** from your Don-Bot checkout:

```ts
import { fileURLToPath } from 'node:url';
import * as spine from '@don-bot/spine';
import * as team from '@don-bot/team';
import { createVslDonBot } from '@supersemantics/vsl-donbot';

// The example policy ships with the package; use your own pack's path instead.
const pack = fileURLToPath(import.meta.resolve('@supersemantics/vsl-donbot/policies/auth-authz-together.policy.json'));
const vsl = createVslDonBot({ spine, team, pack });

// Run a goal on its own branch, then let the gate decide whether it reaches main.
const { gate, session } = await vsl.withGovernedGoal({ repoDir, goalId: 'support-accounts' }, async () =>
  team.runTeamGoal({ dir: repoDir, goal: 'Let support staff manage customer accounts', autoMerge: true }),
);

gate.outcome; // 'merged' | 'held' (a card is in the Decision Deck) | 'denied' | 'conflict'

// After the owner answers the card in the cockpit or Telegram:
await vsl.regate(session);

// Before a push: an owner approval for exactly this commit, usable once.
await vsl.requestPushApproval(repoDir, { taskId: 'goal:support-accounts', headSha });
const push = await vsl.checkPushApproved(repoDir, { taskId: 'goal:support-accounts', headSha });

// Afterwards: one verdict per decision, from evidence.
const verification = await vsl.verify(repoDir);
writeFileSync('report.html', vsl.report([verification]));
```

Try it without a model: `bun scripts/fetch-donbot.ts && bun examples/quickstart.ts` runs two goals through Don-Bot's real `runTeamGoal` in its offline faux mode, then writes a report.

## What it does

| Piece | What it does | Uses from Don-Bot |
| --- | --- | --- |
| **Policy packs** (`policies/`, `loadPolicyPack`) | Declared JSON rules, loaded into vsl-core Cluster constructs. A pure evaluator returns ALLOW, REQUIRE_APPROVAL or DENY. Invalid packs are refused. | nothing |
| **Collector** (`startGoal`, `collectGoalChange`) | A goal branch `vsl/goal/<id>`, and a content hash of the goal's combined diff | worktrees and Writer Lease, unchanged |
| **Cluster Pre-Node gate** (`gateGoalMerge`) | Allows the goal (merging the exact commit it hashed), holds it (opening a Decision Deck card keyed to the hash), or denies it. Approvals count only from an authorised owner turn, only for that hash, and only once. | `createDecisionCard`, `listDecisionCards`, `isTurnAuthorized`, `withWriterLease` |
| **Push approvals** (`requestPushApproval`, `checkPushApproved`) | Approval bound to one commit, usable once | Decision Deck, owner turns |
| **Evidence** (`EvidenceRecorder`) | A vsl-core hash-chained ledger (`.don/vsl-ledger.jsonl`) of handovers, Don-Bot code-gate verdicts (recorded, never re-run), holds, approvals and merges | the results of `runTeamGoal` |
| **Exporter + verifier** (`exportEvidence`, `verifyRepo`, `renderReport`) | An independent check against **git** and Don-Bot's `don_events` and cards, fingerprinted. Verdicts: Allowed, Approved, Held, Denied, Superseded, **No VSL decision recorded** (API value `UNGOVERNED`) or **Violation** (ran after a gate said no). | `openDonDb` |
| **`DonBotAdapter`** | vsl-core's `VSLAdapter`; `runConformanceSuite` reports no failures | nothing |

## Not in this version

**A `beforeTool` Pre-Node next to Jev.** Stock `runTeamGoal` takes no extra extensions, so there's no place to add one without changing Don-Bot. A one-line upstream option would make it possible.

## Compatibility

- **Don-Bot:** v0.6.0 (release commit `269e662c`), unpatched.
- **`@supersemantics/vsl-core`:** `>=0.4.0 <0.5.0`.
- **Runtimes:** Bun ≥ 1.4 (Don-Bot's runtime), or Node ≥ 22.19. git is required.
- **On Windows:** keep `core.autocrlf=false` in the governed repo, because Don-Bot's code gate checks formatting.

## Develop

```sh
bun install
bun scripts/fetch-donbot.ts      # clean Don-Bot v0.6.0 into .donbot/ (or set DONBOT_DIR)
bun run typecheck
bun test tests/unit              # conformance, policy, ports
bun test tests/integration       # against unpatched Don-Bot: collector, gate, evidence, exporter, verifier, end to end
bun run build                    # dist/
```

Don-Bot's code gate calls `oxlint` and `oxfmt` by name: put `.donbot/don-bot/node_modules/.bin` on `PATH` for the integration tests.

## Licence

Apache-2.0, the same as Don-Bot. See [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE). Don-Bot is not included in this package; you pass in your own checkout's modules. `@supersemantics/vsl-core` is Apache-2.0 too.
