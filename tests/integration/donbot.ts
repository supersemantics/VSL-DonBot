/**
 * Loads Don-Bot's real modules from an unpatched v0.6.0 checkout, the way a user passes
 * them to createVslDonBot. DONBOT_DIR overrides the default .donbot/don-bot.
 */
import { join } from 'node:path';
import type { DonBotPorts, SpinePort, TeamPort } from '../../src/ports.ts';
import { DEFAULT_DONBOT_DIR, fetchDonBot } from '../../scripts/fetch-donbot.ts';

export const DONBOT_DIR = fetchDonBot(process.env.DONBOT_DIR ?? DEFAULT_DONBOT_DIR);

// Don-Bot's modules have more exports than the ports describe; tests use some of them
// (worktrees, turns, events) to drive scenarios the way Don-Bot itself would.
// biome-ignore lint: dynamic import of a sibling checkout
export const spine: SpinePort & Record<string, any> = await import(
  join(DONBOT_DIR, 'packages', 'spine', 'src', 'index.ts')
);
export const team: TeamPort & Record<string, any> = await import(
  join(DONBOT_DIR, 'packages', 'team', 'src', 'index.ts')
);
export const ports: DonBotPorts = { spine, team };
