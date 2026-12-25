import 'server-only';
import { printWaybillsQuerySchema } from '@shop/contracts';
import { redirect } from 'next/navigation';

import { getApiClient } from '../api-client';
import { refusalFrom } from '../orders/api-refusal';
import { rememberPrintFormat } from './print-format';
import { notPrintedHref, printProblemOf } from './print-problem';

/**
 * `GET /api/waybills/print` (#440): the API's PDF for the browser to show and print, or a page that
 * says why there is none. A plain link target, so it works without a script. The names and phones
 * on it must not stay in a cache.
 */
export async function printWaybills(request: Request): Promise<Response> {
  const { searchParams } = new URL(request.url);
  const query = printWaybillsQuerySchema.safeParse({
    format: searchParams.get('format'),
    orderId: searchParams.getAll('orderId'),
  });
  if (!query.success) redirect(notPrintedHref('generic'));

  const client = await getApiClient();
  let file: ArrayBuffer | undefined;
  const refusal = await refusalFrom(async () => {
    const answer = await client.GET('/admin/shipments/print', {
      params: { query: query.data },
      parseAs: 'arrayBuffer',
    });
    file = answer.data;
    return answer;
  });
  if (refusal !== null || file === undefined) redirect(notPrintedHref(printProblemOf(refusal)));

  await rememberPrintFormat(query.data.format);
  return new Response(file, {
    headers: {
      'content-type': 'application/pdf',
      'content-disposition': 'inline; filename="nova-poshta.pdf"',
      'cache-control': 'private, no-store',
    },
  });
}
