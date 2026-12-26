import { NextRequest } from 'next/server';

const HEADER = 'x-page-query';

/**
 * The request with its query in a header, for layouts, which get no `searchParams`: a moved
 * category's redirect keeps the filters of the old link (#626). A value sent from outside is
 * replaced.
 */
export function withPageQuery(request: NextRequest): NextRequest {
  const headers = new Headers(request.headers);
  headers.set(HEADER, request.nextUrl.search);
  return new NextRequest(request, { headers });
}

/** The query of the page being rendered, `?` included; empty without one. */
export function pageQuery(incoming: Pick<Headers, 'get'>): string {
  return incoming.get(HEADER) ?? '';
}
