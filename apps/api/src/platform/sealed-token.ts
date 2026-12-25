import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const TAG_BYTES = 16;
/** `v2.<keyId>.<iv>.<tag>.<data>`; `v1` (#193) had no key id and is still opened. */
const VERSION = 'v2';
const LEGACY_VERSION = 'v1';

/** A short, public name for a key: the first 8 bytes of its SHA-256, hex. Reveals nothing. */
function keyIdOf(key: Buffer): string {
  return createHash('sha256').update(key).digest('hex').slice(0, 16);
}

/**
 * Keeps a secret token so it can be handed out again, e.g. a guest order's token for a repeated
 * checkout (#182 H3): stored hashed for lookups, and sealed for the repeat. AES-256-GCM with a
 * random IV, from `node:crypto`; `context` is bound in as additional data, so a sealed value
 * copied to another row does not open there.
 *
 * Seals with the current key and names it in the value, so the key can be rotated: values
 * sealed with a previous key still open while that key is configured as previous (#198 L3).
 */
export class TokenSealer {
  private readonly current: { readonly id: string; readonly key: Buffer };
  private readonly byId: ReadonlyMap<string, Buffer>;

  constructor(current: Buffer, previous: readonly Buffer[] = []) {
    for (const key of [current, ...previous]) {
      if (key.length !== 32) throw new Error('A token key has 32 bytes');
    }
    this.current = { id: keyIdOf(current), key: current };
    this.byId = new Map([current, ...previous].map((key) => [keyIdOf(key), key]));
  }

  static fromBase64(current: string, previous?: string): TokenSealer {
    return new TokenSealer(
      Buffer.from(current, 'base64'),
      previous === undefined ? [] : [Buffer.from(previous, 'base64')],
    );
  }

  /** `v2.<keyId>.<iv>.<tag>.<ciphertext>`, base64url parts. */
  seal(token: string, context: string): string {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGORITHM, this.current.key, iv, { authTagLength: TAG_BYTES });
    cipher.setAAD(Buffer.from(context));
    const sealed = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
    return [VERSION, this.current.id, iv, cipher.getAuthTag(), sealed]
      .map((part) => (typeof part === 'string' ? part : part.toString('base64url')))
      .join('.');
  }

  /** False for a value that will not open any more once the previous key is removed. */
  usesCurrentKey(sealed: string): boolean {
    const [version, keyId] = sealed.split('.');
    return version === VERSION && keyId === this.current.id;
  }

  /**
   * The token, or undefined when the value is malformed, tampered with, for another context, or
   * sealed with a key no longer configured.
   */
  open(sealed: string, context: string): string | undefined {
    const parts = sealed.split('.');
    if (parts[0] === VERSION && parts.length === 5) {
      const [, keyId, iv, tag, data] = parts;
      const key = this.byId.get(keyId ?? '');
      return key === undefined ? undefined : decrypt(key, iv, tag, data, context);
    }
    if (parts[0] === LEGACY_VERSION && parts.length === 4) {
      const [, iv, tag, data] = parts;
      for (const key of this.byId.values()) {
        const token = decrypt(key, iv, tag, data, context);
        if (token !== undefined) return token;
      }
    }
    return undefined;
  }
}

function decrypt(
  key: Buffer,
  iv: string | undefined,
  tag: string | undefined,
  data: string | undefined,
  context: string,
): string | undefined {
  if (iv === undefined || tag === undefined || data === undefined) return undefined;
  try {
    const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(iv, 'base64url'), {
      authTagLength: TAG_BYTES,
    });
    decipher.setAAD(Buffer.from(context));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(data, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    return undefined;
  }
}
