/** Longer values are not paths these apps link to. */
const MAX_LENGTH = 512;
const BASE = 'http://app.invalid';

export interface NextPathOptions {
  /** Pages that would send the user straight back to a form they just completed. */
  readonly formPages: ReadonlySet<string>;
  /** Locale prefixes to drop (`/en/catalog` → `/catalog`): the redirect adds the page's own. */
  readonly locales?: readonly string[];
}

/**
 * Where to go after signing in (#314, decision 3): `?next=` only when it is a path on this site,
 * so the link cannot send a user to another site (an open redirect). Returns the path and query
 * (without a locale prefix), or `null`.
 */
export function safeNextPath(value: unknown, options: NextPathOptions): string | null {
  if (typeof value !== 'string' || value.length > MAX_LENGTH) return null;
  // A path, not a URL or a relative path. `//host` and `/\host` pass this, but URL parsing reads
  // both as another host, which the origin check below refuses.
  if (!value.startsWith('/')) return null;
  // Control characters (tabs and newlines are dropped by URL parsers, hiding `//`).
  if (hasControlCharacter(value)) return null;
  let url: URL;
  try {
    url = new URL(value, BASE);
  } catch {
    return null;
  }
  // Two checks keep the redirect on this site: the origin, and no `//` in the path. Without its
  // locale prefix `/en//host` would be `//host`, another site (#430 P1). No page here has one.
  if (url.origin !== BASE || url.pathname.includes('//')) return null;
  const path = withoutLocalePrefix(url.pathname, options.locales ?? []);
  if (options.formPages.has(path)) return null;
  return `${path}${url.search}`;
}

function withoutLocalePrefix(pathname: string, locales: readonly string[]): string {
  for (const locale of locales) {
    if (pathname === `/${locale}`) return '/';
    if (pathname.startsWith(`/${locale}/`)) return pathname.slice(locale.length + 1);
  }
  return pathname;
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}
