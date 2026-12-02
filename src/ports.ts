/**
 * The Don-Bot functions this adapter needs, taken as inputs.
 *
 * Don-Bot's packages (@don-bot/spine, @don-bot/team) are private Bun workspace
 * packages, not published to npm, so this adapter cannot depend on them. Instead the
 * caller passes them in, from the Don-Bot checkout they run:
 *
 *   import * as spine from '@don-bot/spine';
 *   import * as team from '@don-bot/team';
 *   const vsl = createVslDonBot({ spine, team, pack });
 *
 * The types below are structural: they describe only what the adapter calls, and
 * match Don-Bot v0.6.0's exports. Nothing here patches or wraps Don-Bot.
 */

/** A prepared SQL statement, as node:sqlite / Don-Bot's database exposes it. */
export interface SqlStatement {
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
  run(...params: unknown[]): unknown;
}

/** Don-Bot's DonDatabase, reduced to what the adapter uses. */
export interface DonDatabaseLike {
  readonly raw: {
    exec(sql: string): unknown;
    prepare(sql: string): SqlStatement;
  };
  close(): void;
}

/** Don-Bot's DecisionCard. */
export interface DecisionCardLike {
  readonly id: string;
  readonly sourceAgentId: string;
  readonly taskId: string | null;
  readonly kind: string;
  readonly question: string;
  readonly options: readonly string[];
  readonly answer: string | null;
  readonly status: 'pending' | 'resolved';
  readonly ownerQuoteTurnId: string | null;
  readonly idempotencyKey: string | null;
  readonly createdAt: number;
  readonly resolvedAt: number | null;
}

/** The functions the adapter uses from @don-bot/spine. */
export interface SpinePort {
  openDonDb(dbPath: string): DonDatabaseLike;
  createDecisionCard(
    db: DonDatabaseLike,
    input: {
      readonly sourceAgentId: string;
      readonly taskId?: string;
      readonly kind: string;
      readonly question: string;
      readonly options?: readonly string[];
      readonly idempotencyKey?: string;
    },
  ): DecisionCardLike;
  listDecisionCards(db: DonDatabaseLike, status?: 'pending' | 'resolved'): DecisionCardLike[];
  isTurnAuthorized(db: DonDatabaseLike, turnId: string): boolean;
}

/** The functions the adapter uses from @don-bot/team. */
export interface TeamPort {
  withWriterLease<T>(
    repoDir: string,
    options: { readonly holder: string; readonly waitTimeoutMs?: number },
    fn: (lease: unknown) => Promise<T> | T,
  ): Promise<T>;
}

export interface DonBotPorts {
  readonly spine: SpinePort;
  readonly team: TeamPort;
}

/** Fails early, with a clear message, if a required Don-Bot function is missing. */
export function checkPorts(ports: DonBotPorts): void {
  const missing: string[] = [];
  for (const name of ['openDonDb', 'createDecisionCard', 'listDecisionCards', 'isTurnAuthorized'] as const) {
    if (typeof (ports.spine as unknown as Record<string, unknown>)?.[name] !== 'function') {
      missing.push(`spine.${name}`);
    }
  }
  if (typeof (ports.team as unknown as Record<string, unknown>)?.withWriterLease !== 'function') {
    missing.push('team.withWriterLease');
  }
  if (missing.length > 0) {
    throw new TypeError(
      `vsl-donbot needs these Don-Bot functions: ${missing.join(', ')}. ` +
        "Pass Don-Bot's own modules: createVslDonBot({ spine: await import('@don-bot/spine'), team: await import('@don-bot/team'), ... }).",
    );
  }
}
