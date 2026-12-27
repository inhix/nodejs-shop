import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Time-based one-time passwords (RFC 6238) as authenticator apps implement them: HMAC-SHA-1,
 * 6 digits, a new code every 30 seconds. SHA-1 is the one every app supports; its collision
 * weakness does not matter for HMAC (RFC 6238, section 1.2).
 */
const STEP_MS = 30_000;
const DIGITS = 6;
/** A code of the step before or after is accepted too: phone clocks drift (RFC 6238, 5.2). */
const DRIFT_STEPS = [0, -1, 1] as const;

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** RFC 4648 base32 without padding: what apps take as a secret, and easy to type. */
export function base32(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let text = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      text += BASE32.charAt((value >>> bits) & 31);
    }
    value &= (1 << bits) - 1;
  }
  return bits > 0 ? text + BASE32.charAt((value << (5 - bits)) & 31) : text;
}

/** The code of one 30-second step (HOTP, RFC 4226 section 5.3). */
export function totpCode(secret: Buffer, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac('sha1', secret).update(counter).digest();
  const offset = digest.readUInt8(digest.length - 1) & 15;
  const number = digest.readUInt32BE(offset) & 0x7fffffff;
  return String(number % 10 ** DIGITS).padStart(DIGITS, '0');
}

export function totpStep(now: Date): number {
  return Math.floor(now.getTime() / STEP_MS);
}

/**
 * The step a code belongs to, or `undefined` when it is wrong or not newer than `usedStep`: a
 * code works once, so one read over a shoulder is useless afterwards (RFC 6238, 5.2).
 */
export function matchingStep(
  secret: Buffer,
  code: string,
  now: Date,
  usedStep: number | null,
): number | undefined {
  if (!/^\d{6}$/.test(code)) return undefined;
  const given = Buffer.from(code);
  const current = totpStep(now);
  return DRIFT_STEPS.map((drift) => current + drift).find(
    (step) =>
      (usedStep === null || step > usedStep) &&
      timingSafeEqual(Buffer.from(totpCode(secret, step)), given),
  );
}

/** The Key URI authenticator apps read from a QR code. */
export function totpUri(secret: Buffer, issuer: string, account: string): string {
  // The format has no colon in a name: it parts the issuer from the account.
  const name = issuer.replaceAll(':', ' ');
  const label = `${encodeURIComponent(name)}:${encodeURIComponent(account)}`;
  // Not URLSearchParams: it writes a space as `+`, which some apps show as is.
  return `otpauth://totp/${label}?secret=${base32(secret)}&issuer=${encodeURIComponent(name)}&algorithm=SHA1&digits=${String(DIGITS)}&period=${String(STEP_MS / 1000)}`;
}
