/**
 * Fetches a clean, unpatched Don-Bot v0.6.0 into .donbot/don-bot and installs it, for the
 * integration tests and the example. Pinned to the release commit, not a moving branch.
 *
 *   bun scripts/fetch-donbot.ts          # clone + bun install (skips if already there)
 *   DONBOT_DIR=/path/to/don-bot bun test tests/integration   # or point at your own checkout
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const DONBOT_REPO = 'https://github.com/aegntic/don-bot.git';
export const DONBOT_TAG = 'v0.6.0';
export const DONBOT_COMMIT = '269e662c7e4953395f840f500d7c46ca603c5ffd';

const HERE = dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
export const DEFAULT_DONBOT_DIR = join(HERE, '..', '.donbot', 'don-bot');

function run(cmd: string, args: string[], cwd?: string): string {
  const res = spawnSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  if (res.status !== 0) {
    throw new Error(`${cmd} ${args.join(' ')} failed:\n${res.stderr || res.stdout}`);
  }
  return res.stdout.trim();
}

export function fetchDonBot(dir = DEFAULT_DONBOT_DIR): string {
  if (!existsSync(join(dir, '.git'))) {
    mkdirSync(dirname(dir), { recursive: true });
    run('git', ['-c', 'core.autocrlf=false', 'clone', '-q', '--branch', DONBOT_TAG, DONBOT_REPO, dir]);
  }
  const head = run('git', ['rev-parse', 'HEAD'], dir);
  if (!head.startsWith(DONBOT_COMMIT.slice(0, 12))) {
    throw new Error(`${dir} is at ${head}, expected Don-Bot ${DONBOT_TAG} (${DONBOT_COMMIT})`);
  }
  if (!existsSync(join(dir, 'node_modules'))) run(process.execPath, ['install'], dir);
  // A newer Bun may rewrite bun.lock while installing; put Don-Bot's own back so the
  // checkout stays exactly as released.
  run('git', ['checkout', '--', 'bun.lock'], dir);
  const dirty = run('git', ['status', '--porcelain'], dir);
  if (dirty) throw new Error(`${dir} has local changes; integration tests need an unpatched Don-Bot:\n${dirty}`);
  return dir;
}

if (import.meta.main) {
  const dir = fetchDonBot(process.env.DONBOT_DIR ?? DEFAULT_DONBOT_DIR);
  console.log(`Don-Bot ${DONBOT_TAG} ready at ${dir}`);
}
