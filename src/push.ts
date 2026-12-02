/**
 * Bound push approvals, without patching Don-Bot.
 *
 * A push approval is a card in Don-Bot's Decision Deck whose idempotency key names one
 * task and one commit. checkPushApproved() passes only for an approval of that exact
 * commit, resolved Approve by an owner turn that Don-Bot still considers authorised, and
 * not used before; a passing check consumes it. Call it right before you push.
 *
 * (Don-Bot's own assertGitPushAllowed accepts any approved git_push card for a task. This
 * module gives the stricter check without changing Don-Bot; an equivalent opt-in change to
 * assertGitPushAllowed itself is a separate upstream suggestion.)
 */
import type { DecisionCardLike, DonDatabaseLike, SpinePort } from './ports.ts';

export const PUSH_CARD_KIND = 'vsl_push_approval';
export const PUSH_AGENT_ID = 'vsl-push-gate';
const USES_TABLE = 'vsl_push_approval_uses';

export type PushBlockReason =
  | 'missing_approval'
  | 'approval_rejected'
  | 'approval_not_bound'
  | 'approval_not_authorized'
  | 'approval_consumed';

export interface PushCheck {
  readonly allowed: boolean;
  readonly reason: PushBlockReason | null;
  readonly message: string;
  readonly card: DecisionCardLike | null;
}

export function pushApprovalKey(taskId: string, headSha: string): string {
  return `vsl-push:${taskId}:${headSha}`;
}

function assertSha(headSha: string): void {
  if (!/^[0-9a-f]{40}$/.test(headSha)) {
    throw new Error(`headSha must be a full 40-character commit id, got "${headSha}"`);
  }
}

function ensureUsesTable(db: DonDatabaseLike): void {
  db.raw.exec(`CREATE TABLE IF NOT EXISTS ${USES_TABLE} (
    card_id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL,
    head_sha TEXT NOT NULL,
    used_at INTEGER NOT NULL
  )`);
}

export function isPushApprovalConsumed(db: DonDatabaseLike, cardId: string): boolean {
  ensureUsesTable(db);
  return db.raw.prepare(`SELECT 1 FROM ${USES_TABLE} WHERE card_id = ?`).get(cardId) !== undefined;
}

/** Opens (or returns) the Decision Deck card that approves pushing exactly headSha. */
export function requestPushApproval(
  spine: SpinePort,
  db: DonDatabaseLike,
  input: { readonly taskId: string; readonly headSha: string; readonly question?: string },
): DecisionCardLike {
  assertSha(input.headSha);
  return spine.createDecisionCard(db, {
    sourceAgentId: PUSH_AGENT_ID,
    taskId: input.taskId,
    kind: PUSH_CARD_KIND,
    question:
      input.question ??
      `Push commit ${input.headSha} for "${input.taskId}"? This approval covers this commit only and is used once.`,
    options: ['Approve', 'Reject'],
    idempotencyKey: pushApprovalKey(input.taskId, input.headSha),
  });
}

function parseAnswer(answer: string | null): 'approved' | 'rejected' | null {
  const a = (answer ?? '').trim().toLowerCase();
  if (['approve', 'approved', 'yes', 'allow'].includes(a)) return 'approved';
  if (['reject', 'rejected', 'deny', 'denied', 'no'].includes(a)) return 'rejected';
  return null;
}

/**
 * Passes only for an owner-approved card bound to exactly this commit, still authorised
 * and unused. With `consume` (default true) a pass marks the approval as used.
 */
export function checkPushApproved(
  spine: SpinePort,
  db: DonDatabaseLike,
  input: { readonly taskId: string; readonly headSha: string; readonly consume?: boolean },
): PushCheck {
  assertSha(input.headSha);
  const forTask = spine
    .listDecisionCards(db)
    .filter((c) => c.kind === PUSH_CARD_KIND && c.taskId === input.taskId);
  const card = forTask.find((c) => c.idempotencyKey === pushApprovalKey(input.taskId, input.headSha)) ?? null;
  const block = (reason: PushBlockReason, message: string): PushCheck => ({
    allowed: false,
    reason,
    message,
    card,
  });

  if (!card || card.status !== 'resolved') {
    const otherApproved = forTask.some(
      (c) => c.status === 'resolved' && parseAnswer(c.answer) === 'approved',
    );
    return otherApproved
      ? block('approval_not_bound', `There are approvals for "${input.taskId}", but none for commit ${input.headSha}.`)
      : block('missing_approval', `No owner approval for pushing commit ${input.headSha}.`);
  }
  const decision = parseAnswer(card.answer);
  if (decision === 'rejected') return block('approval_rejected', `The owner rejected pushing ${input.headSha}.`);
  if (decision !== 'approved') {
    return block('missing_approval', `Card ${card.id} answer "${card.answer}" is neither Approve nor Reject.`);
  }
  if (!card.ownerQuoteTurnId || !spine.isTurnAuthorized(db, card.ownerQuoteTurnId)) {
    return block(
      'approval_not_authorized',
      `Card ${card.id} has no authorised owner turn (missing, withdrawn, aborted or failed).`,
    );
  }
  if (isPushApprovalConsumed(db, card.id)) {
    return block('approval_consumed', `Approval ${card.id} for ${input.headSha} was already used.`);
  }
  if (input.consume !== false) {
    ensureUsesTable(db);
    db.raw
      .prepare(`INSERT INTO ${USES_TABLE} (card_id, task_id, head_sha, used_at) VALUES (?, ?, ?, ?)`)
      .run(card.id, input.taskId, input.headSha, Date.now());
  }
  return { allowed: true, reason: null, message: 'approved for this exact commit', card };
}
