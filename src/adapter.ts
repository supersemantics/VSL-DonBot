/**
 * DonBotAdapter: vsl-core's VSLAdapter conformance contract, for Don-Bot.
 *
 * A compiled gate is an async callable that throws AutomationDeniedException (or
 * InvariantViolation) and resolves only when the check passes, and it completes
 * strictly before the side effect it guards (F1 pre-commitment). vsl-core's
 * runConformanceSuite checks that mechanically; this adapter must pass it with no
 * failures.
 *
 * Don-Bot has no dedicated hook for arbitrary gates on runTeamGoal (its options take no
 * extra extensions), so the compiled gate is the same framework-agnostic callable the
 * suite expects. Where it is called from in Don-Bot is this package's job:
 * withGovernedGoal (goal.ts) calls the Cluster Pre-Node gate before a goal reaches main.
 */
import {
  AutomationDeniedException,
  type CompiledGate,
  Fallback,
  type Invariant,
  InvariantViolation,
  type PreNode,
  requireBoolean,
  type VSLAdapter,
} from '@supersemantics/vsl-core';

export const ADAPTER_IDENTITY = 'vsl-donbot';
export const VSL_DONBOT_WARNING = 'VSLDonBotWarning';

const DEFAULT_FALLBACK = new Fallback();

export class DonBotAdapter implements VSLAdapter {
  compilePreNode(preNode: PreNode): CompiledGate {
    if (!preNode.fallback.equals(DEFAULT_FALLBACK)) {
      process.emitWarning(
        `PreNode "${preNode.name}" sets a non-default Fallback, but the compiled gate does not consume ` +
          'Fallback: a denial raises once, immediately, with no retry loop. Implement retries around the gate if needed.',
        { type: VSL_DONBOT_WARNING },
      );
    }
    return async (candidateInput: unknown): Promise<void> => {
      const estimate = await preNode.monitor(candidateInput);
      if (!estimate.sufficient(preNode.gammaThreshold)) {
        throw new AutomationDeniedException({
          reason: `Pre-node "${preNode.name}" insufficient Gamma`,
          identityKey: ADAPTER_IDENTITY,
        });
      }
    };
  }

  compileInvariant(invariant: Invariant): CompiledGate {
    return async (candidateInput: unknown): Promise<void> => {
      const holds = requireBoolean(await invariant.rule(candidateInput), `Invariant "${invariant.name}" rule`);
      if (!holds) {
        const terminalStateName = invariant.onViolation !== null ? invariant.onViolation.name : null;
        let reason = `Invariant "${invariant.name}" violated`;
        if (terminalStateName !== null) reason += ` -- entering terminal state "${terminalStateName}"`;
        throw new InvariantViolation({
          reason,
          identityKey: ADAPTER_IDENTITY,
          invariantName: invariant.name,
          terminalStateName,
        });
      }
    };
  }
}
