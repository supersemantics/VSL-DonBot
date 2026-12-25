# Changelog

What changed in each release, and why. Newest first.

## 0.2.0 (2026-12-25): works with @supersemantics/vsl-core 0.4

**Before:** `DonBotAdapter` read an Invariant rule's answer by truthiness, so a rule that returned the text `"false"` passed. The package required `@supersemantics/vsl-core` `>=0.3.0 <0.4.0`.

**After:** a rule must return `true` or `false`, checked with vsl-core's own `requireBoolean`. Anything else throws a `TypeError`, and the guarded step does not run. The package requires `>=0.4.0 <0.5.0`, the version that agrees with the Python vsl-core 0.6: a gate only covers actions by the same agent, and new ledger entries are written as schema `1.1`. Ledgers written by earlier versions still load and verify.

**Upgrading:** a rule that returns `0`, `1`, `null` or text must return `true` or `false`.

## 0.1.1 (2026-12-03): first release published from GitHub

**Before:** 0.1.0 was published by hand. The workflows used `actions/checkout@v4` and `actions/setup-node@v4`, which run on Node 20, and GitHub has deprecated that.

**After:** releases are published by `.github/workflows/publish.yml` through npm Trusted Publishing when a `vX.Y.Z` tag is pushed. The workflow installs the latest npm, which Trusted Publishing needs. The workflows use `checkout@v7` and `setup-node@v7`, which run on Node 24.

The package code is the same as 0.1.0.

**Why:** to validate the Trusted Publisher connection on npm, so later releases need no token and no manual `npm publish`.

## 0.1.0 (2026-12-03): first version

**Before:** VSL governance for Don-Bot existed only as a proof of concept inside a patched fork of Don-Bot, driven by its own scripts.

**After:** a package that works with **unpatched** Don-Bot v0.6.0. You pass in Don-Bot's own `spine` and `team` modules, because they are not on npm.

What it provides:
- `createVslDonBot().withGovernedGoal()`: runs a goal on a goal branch, records Don-Bot's results as evidence, and lets the Cluster Pre-Node gate decide whether the goal reaches `main`. Approval cards go in Don-Bot's Decision Deck.
- Policy packs.
- Bound push approvals, implemented in the package rather than as a patch to Don-Bot.
- A hash-chained ledger, an exporter that cross-checks git and Don-Bot's database, a verifier and an HTML report.
- `DonBotAdapter`, clean against vsl-core's conformance suite.

Tests:
- 32 unit tests
- 43 integration tests and 3 end-to-end tests, all against an unpatched Don-Bot v0.6.0 checkout

Licensed Apache-2.0, the same as Don-Bot.

Packaging:
- Ships `dist/` (ES modules, type declarations, and source maps that include the sources), `policies/` and `NOTICE`.
- Exports `./policies/*`, so `import.meta.resolve('@supersemantics/vsl-donbot/policies/auth-authz-together.policy.json')` finds the example policy.
- Publishing from a `vX.Y.Z` tag goes through npm Trusted Publishing (`.github/workflows/publish.yml`).
- The packed tarball was smoke-tested in a clean project under Node 24 and Bun 1.4.

**Why:** so a Don-Bot user can adopt goal-level governance and verifiable evidence without forking Don-Bot.
