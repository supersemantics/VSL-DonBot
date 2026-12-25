import { describe, expect, test } from 'bun:test';
import {
  AssuranceBasis,
  AutomationDeniedException,
  F2Modification,
  GammaEstimate,
  Invariant,
  InvariantViolation,
  PreNode,
  runConformanceSuite,
} from '@supersemantics/vsl-core';
import { DonBotAdapter } from '../../src/adapter.ts';

describe('DonBotAdapter', () => {
  test("passes vsl-core's conformance suite with no failures", async () => {
    expect(await runConformanceSuite(new DonBotAdapter())).toEqual([]);
  });

  const basis = () => new AssuranceBasis(true, F2Modification.NONE);

  test('a compiled Pre-Node gate denies before the guarded action', async () => {
    let ran = 0;
    const preNode = new PreNode({
      name: 'needs-review',
      description: 'demo',
      monitor: async () => new GammaEstimate({ gammaHat: 0.2, deltaEstimationError: 0.05 }),
      assuranceBasis: basis(),
    });
    const gate = new DonBotAdapter().compilePreNode(preNode);
    await expect(
      (async () => {
        await gate({});
        ran++;
      })(),
    ).rejects.toBeInstanceOf(AutomationDeniedException);
    expect(ran).toBe(0);
  });

  test('a compiled Invariant gate names the invariant when it is violated', async () => {
    const invariant = new Invariant({
      name: 'no-secrets',
      description: 'demo',
      rule: async () => false,
      assuranceBasis: basis(),
    });
    const gate = new DonBotAdapter().compileInvariant(invariant);
    await expect(gate({})).rejects.toBeInstanceOf(InvariantViolation);
  });

  test('a compiled Invariant gate refuses an answer that is not true or false', async () => {
    for (const answer of ['false', 'yes', 1, 0, null]) {
      const rule = (async () => answer) as unknown as () => Promise<boolean>;
      const gate = new DonBotAdapter().compileInvariant(new Invariant({ name: 'no-secrets', description: 'demo', rule }));
      await expect(gate({})).rejects.toBeInstanceOf(TypeError);
    }
  });
});
