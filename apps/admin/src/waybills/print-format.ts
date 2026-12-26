import 'server-only';
import { WAYBILL_PRINT_FORMATS, waybillPrintFormatSchema } from '@shop/contracts';
import type { WaybillPrintFormat } from '@shop/contracts';
import { cookies } from 'next/headers';

const COOKIE = '__Host-waybill-print';

/** What this browser printed last, so staff choose their printer once; A4 labels before that. */
export async function lastPrintFormat(): Promise<WaybillPrintFormat> {
  const saved = waybillPrintFormatSchema.safeParse((await cookies()).get(COOKIE)?.value);
  return saved.success ? saved.data : WAYBILL_PRINT_FORMATS[0];
}

export async function rememberPrintFormat(format: WaybillPrintFormat): Promise<void> {
  (await cookies()).set(COOKIE, format, {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: '/',
    maxAge: 365 * 24 * 60 * 60,
  });
}
