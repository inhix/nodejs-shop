import { COMMON_PASSWORDS } from './common-passwords.js';
import { normalize } from './password.js';

const COMMON: ReadonlySet<string> = new Set(COMMON_PASSWORDS.trim().split(/\s+/));

/**
 * Words somebody guessing at this shop tries first, with a year or a few digits: "Магазин2026".
 * Whole words only, so a passphrase may contain them.
 */
const GUESSED_WORDS: ReadonlySet<string> = new Set([
  ...['магазин', 'магазинтканин', 'тканина', 'тканини', 'адмін', 'адміністратор', 'пароль'],
  ...['україна', 'київ', 'йцукен', 'йцукенгшщз'],
  ...['mahazyn', 'magazin', 'magazyn', 'tkanyna', 'tkanyny', 'tkani', 'parol', 'ukraina', 'kyiv'],
  ...['shop', 'store', 'myshop', 'fabric', 'fabrics', 'fabricshop', 'textile', 'admin'],
  ...['administrator', 'password', 'qwerty', 'ukraine', 'welcome'],
]);

/**
 * Whether a password is one of the most used ones, or a word anyone would guess here with digits and
 * signs around it (#593, OWASP ASVS 6.2). Known without asking anybody, so it also holds while Have
 * I Been Pwned cannot be reached.
 */
export function isWeakPassword(password: string): boolean {
  const lower = normalize(password).toLowerCase();
  return COMMON.has(lower) || GUESSED_WORDS.has(lower.replaceAll(/[^\p{L}]/gu, ''));
}
