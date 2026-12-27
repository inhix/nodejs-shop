// `pnpm analytics:setup`: makes the shop's site in Umami and the report "Кроки до замовлення", and
// prints the site's ID (docs/runbooks/analytics.md). Safe to repeat: what is there stays as it is.
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const STEP_NAMES = new URL('../apps/storefront/src/analytics/step-names.json', import.meta.url);
const REPORT_NAME = 'Кроки до замовлення';
/** How long after one step the next still counts: people think a purchase over for some days. */
const DAYS_BETWEEN_STEPS = 7;

/**
 * @param {{ url: string, user: string, password: string, name: string, domain: string }} settings
 * @returns {Promise<{ siteId: string, madeSite: boolean, madeReport: boolean }>}
 */
export async function setUpAnalytics({ url, user, password, name, domain }) {
  const base = url.replace(/\/+$/, '');
  /**
   * @param {string} path
   * @param {{ token?: string, body?: unknown }} [options]
   * @returns {Promise<unknown>}
   */
  const ask = async (path, { token, body } = {}) => {
    const response = await fetch(`${base}/api${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token && { authorization: `Bearer ${token}` }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(15_000),
    });
    if (response.status === 401 && token === undefined) {
      throw new Error('Umami refused the sign-in: check UMAMI_USER and UMAMI_PASSWORD.');
    }
    if (!response.ok) throw new Error(`Umami answered ${String(response.status)} to ${path}.`);
    return response.json();
  };

  const login = await ask('/auth/login', { body: { username: user, password } });
  const { token } = /** @type {{ token?: string }} */ (login);
  if (typeof token !== 'string') {
    throw new Error(
      'Umami asks for a second factor: use an account without one, or do it by hand.',
    );
  }
  const sites = /** @type {{ data: { id: string, domain: string }[] }} */ (
    await ask('/websites?pageSize=100', { token })
  );
  const found = sites.data.find((each) => each.domain === domain);
  const site =
    found ??
    /** @type {{ id: string }} */ (await ask('/websites', { token, body: { name, domain } }));

  const reports = /** @type {{ data: { name: string }[] }} */ (
    await ask(`/websites/${site.id}/funnels?pageSize=100`, { token })
  );
  const hasReport = reports.data.some((report) => report.name === REPORT_NAME);
  if (!hasReport) {
    /** @type {unknown} */
    const names = JSON.parse(await readFile(STEP_NAMES, 'utf8'));
    const steps = Object.values(/** @type {Record<string, string>} */ (names));
    await ask(`/websites/${site.id}/funnels`, {
      token,
      body: {
        name: REPORT_NAME,
        parameters: {
          window: DAYS_BETWEEN_STEPS * 24 * 60,
          steps: steps.map((value) => ({ type: 'event', value })),
        },
      },
    });
  }
  return { siteId: site.id, madeSite: found === undefined, madeReport: !hasReport };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { env } = process;
  try {
    const { siteId, madeSite, madeReport } = await setUpAnalytics({
      url: env.UMAMI_URL ?? 'http://127.0.0.1:3013',
      user: env.UMAMI_USER ?? 'admin',
      // What a new Umami has; change it there, then give yours here.
      password: env.UMAMI_PASSWORD ?? 'umami',
      name: env.UMAMI_SITE_NAME ?? 'Магазин',
      domain: env.UMAMI_SITE_DOMAIN ?? 'localhost',
    });
    console.log(
      `Site: ${madeSite ? 'made' : 'was there'}. Report: ${madeReport ? 'made' : 'was there'}.`,
    );
    console.log(`ANALYTICS_SITE_ID=${siteId}`);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.error(reason === 'fetch failed' ? 'Umami does not answer: check UMAMI_URL.' : reason);
    process.exitCode = 1;
  }
}
