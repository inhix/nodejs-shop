import 'server-only';
import { assertSameOrigin, CrossOriginRequestError } from '@shop/next-session/same-origin';
import { after } from 'next/server';

import { analyticsOn, sendPage, sendStep } from './umami';
import { visitReportSchema } from './visit';

/** A report is a few hundred characters. */
const MAX_BYTES = 4_000;

/** `POST /api/visits`: a page the visitor opened, or a step that page is (#676). */
export async function takeVisit(request: Request): Promise<Response> {
  // Not set up: as if the address did not exist.
  if (!analyticsOn()) return new Response(null, { status: 404 });
  try {
    assertSameOrigin(request);
  } catch (error) {
    if (error instanceof CrossOriginRequestError) return new Response(null, { status: 403 });
    throw error;
  }
  const length = Number(request.headers.get('content-length') ?? Number.NaN);
  if (!(length <= MAX_BYTES)) return new Response(null, { status: 413 });
  const report = visitReportSchema.safeParse(await request.json().catch(() => undefined));
  if (!report.success) return new Response(null, { status: 400 });
  const { data } = report;
  const visitor = new Headers(request.headers);
  after(() => (data.kind === 'page' ? sendPage(data, visitor) : sendStep(data.step, visitor)));
  return new Response(null, { status: 204 });
}
