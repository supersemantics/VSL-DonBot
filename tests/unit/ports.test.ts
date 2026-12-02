import { describe, expect, test } from 'bun:test';
import { createVslDonBot } from '../../src/goal.ts';
import { checkPorts, type DonBotPorts } from '../../src/ports.ts';

const pack = new URL('../../policies/auth-authz-together.policy.json', import.meta.url).pathname.replace(
  /^\/([A-Za-z]:)/,
  '$1',
);

describe('ports', () => {
  test('names every missing Don-Bot function', () => {
    const ports = { spine: { openDonDb() {} }, team: {} } as unknown as DonBotPorts;
    expect(() => checkPorts(ports)).toThrow(
      /spine\.createDecisionCard, spine\.listDecisionCards, spine\.isTurnAuthorized, team\.withWriterLease/,
    );
  });

  test('createVslDonBot refuses incomplete ports before doing anything', () => {
    expect(() =>
      createVslDonBot({ spine: {} as never, team: {} as never, pack }),
    ).toThrow(/vsl-donbot needs these Don-Bot functions/);
  });
});
