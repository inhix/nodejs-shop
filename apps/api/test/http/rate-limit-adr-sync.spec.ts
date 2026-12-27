import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { RATE_LIMITS } from '../../src/http/rate-limit/policies.js';

const ADR = new URL('../../../../docs/adr/0014-rate-limiting.md', import.meta.url);

const WINDOWS_MS: Readonly<Record<string, number>> = {
  minute: 60_000,
  '15 minutes': 15 * 60_000,
  hour: 60 * 60_000,
  day: 24 * 60 * 60_000,
};

/** The "Allowed" column of ADR 0014's limits table, in table order: limit and window. */
function adrLimits(): { limit: number; windowMs: number }[] {
  const markdown = readFileSync(ADR, 'utf8');
  const section = markdown.split('### Limits')[1]?.split('\n### ')[0]?.split('\n\n')[1];
  if (section === undefined) throw new Error('ADR 0014 has no "### Limits" table');
  return section
    .split('\n')
    .filter((line) => line.startsWith('| ') && !line.startsWith('| Limit'))
    .map((line) => {
      const allowed = line.split('|').slice(1, -1).at(-1)?.trim() ?? '';
      const match = /^(\d+) per (.+)$/.exec(allowed);
      const windowMs = WINDOWS_MS[match?.[2] ?? ''];
      if (match === null || windowMs === undefined) throw new Error(`Unread limit: ${allowed}`);
      return { limit: Number(match[1]), windowMs };
    });
}

describe('rate limits and ADR 0014', () => {
  // Tests count up to RATE_LIMITS' own numbers, so only this ties the numbers to the decision.
  it('match the limits table, row by row', () => {
    const { perIp, loginFailuresPerIp, loginFailuresPerAccount, registrationsPerIp } = RATE_LIMITS;
    const policies = [
      perIp,
      loginFailuresPerIp,
      loginFailuresPerAccount,
      RATE_LIMITS.staffLoginFailuresPerAccount,
      RATE_LIMITS.staffGuessingAlertsPerAccount,
      registrationsPerIp,
      RATE_LIMITS.checkoutsPerIp,
      RATE_LIMITS.unconfirmedOrdersPerIp,
      RATE_LIMITS.orderActionsPerIp,
      RATE_LIMITS.discountChecksPerIp,
      RATE_LIMITS.guestCartsPerIp,
      RATE_LIMITS.catalogSearchesPerIp,
      RATE_LIMITS.passwordChangeFailuresPerUser,
      RATE_LIMITS.passwordChangesPerUser,
      RATE_LIMITS.secondFactorFailuresPerUser,
      RATE_LIMITS.verificationEmailsPerUserMinute,
      RATE_LIMITS.verificationEmailsPerUserDay,
      RATE_LIMITS.passwordResetsPerIp,
      RATE_LIMITS.passwordResetsPerEmail,
      RATE_LIMITS.assistantQuestionsPerUser,
      RATE_LIMITS.productTextsPerUser,
      RATE_LIMITS.developerRequestsPerUser,
    ];
    expect(policies.map(({ limit, windowMs }) => ({ limit, windowMs }))).toEqual(adrLimits());
  });
});
