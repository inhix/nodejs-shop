import { printWaybills } from '../../../../waybills/print-waybills';

/** Labels or waybills to print, in a tab of their own (#440). */
export function GET(request: Request): Promise<Response> {
  return printWaybills(request);
}
