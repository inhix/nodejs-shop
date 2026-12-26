import { createHash } from 'node:crypto';

import { Logger } from '@nestjs/common';

import { normalize } from './password.js';
import { isWeakPassword } from './weak-passwords.js';

export const BREACHED_PASSWORD_CHECKER = Symbol('BREACHED_PASSWORD_CHECKER');

/**
 * `unavailable`: the check could not run (HIBP down or slow). Each caller decides: sign-up fails
 * open so an outage never blocks customers; `create-admin` refuses, since an operator can retry
 * (#145).
 */
export type BreachCheck = 'breached' | 'not_breached' | 'unavailable';

/** Checks new passwords against known breaches (ADR 0012, NIST SP 800-63B). */
export interface BreachedPasswordChecker {
  check(password: string): Promise<BreachCheck>;
}

/** docs/vendor/hibp/pwned-passwords.md */
export const HIBP_RANGE_URL = 'https://api.pwnedpasswords.com/range';
/** How long to wait for HIBP before skipping the check. */
export const HIBP_TIMEOUT_MS = 2_000;

/**
 * Have I Been Pwned's range API (k-anonymity): only the first 5 hex characters of the SHA-1
 * leave the server, and the response is padded so its size reveals nothing either.
 */
export class HibpPasswordChecker implements BreachedPasswordChecker {
  private readonly logger = new Logger(HibpPasswordChecker.name);

  constructor(private readonly timeoutMs = HIBP_TIMEOUT_MS) {}

  async check(password: string): Promise<BreachCheck> {
    // The most used passwords need no one else's list, which may be out of reach (#593).
    if (isWeakPassword(password)) return 'breached';
    // SHA-1 here is not how passwords are stored (that is Argon2id, password.ts). It is only
    // used to check whether the password appears in known data breaches on Have I Been Pwned,
    // whose range API is keyed by SHA-1. Only the first 5 characters leave the server, and the
    // hash is never stored or logged. CodeQL flags this line (js/insufficient-password-hash and
    // js/weak-cryptographic-algorithm); those alerts are dismissed as false positives for this
    // reason.
    const digest = createHash('sha1').update(normalize(password)).digest('hex').toUpperCase();
    const prefix = digest.slice(0, 5);
    const suffix = digest.slice(5);
    try {
      const response = await fetch(`${HIBP_RANGE_URL}/${prefix}`, {
        // A generic name: the docs recommend identifying the client, not the shop or a person.
        headers: { 'add-padding': 'true', 'user-agent': 'shop-api' },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!response.ok) throw new Error(`HIBP answered ${String(response.status)}`);
      return breachCount(await response.text(), suffix) > 0 ? 'breached' : 'not_breached';
    } catch (error) {
      this.logger.warn({ err: error }, 'Breached-password check could not run: HIBP unavailable');
      return 'unavailable';
    }
  }
}

/**
 * The count for `suffix` in a range response (`SUFFIX:COUNT` per line). Padding lines have
 * count 0, so they never count as a match.
 */
export function breachCount(body: string, suffix: string): number {
  for (const line of body.split(/\r?\n/)) {
    const [lineSuffix, count] = line.trim().split(':');
    if (lineSuffix?.toUpperCase() === suffix) return Number.parseInt(count ?? '0', 10) || 0;
  }
  return 0;
}
