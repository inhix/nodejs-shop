import { REPORT_PERIODS } from '@shop/contracts';
import type { ReportPeriod } from '@shop/contracts';

export const DEFAULT_PERIOD: ReportPeriod = '30';

/** Reads the page's address; a period that is not offered means the usual one. */
export function parsePeriod(
  params: Readonly<Record<string, string | string[] | undefined>>,
): ReportPeriod {
  return REPORT_PERIODS.find((period) => period === params.days) ?? DEFAULT_PERIOD;
}

/** The page's address for a period; `parsePeriod` reads it back. */
export function reportsHref(period: ReportPeriod): string {
  return period === DEFAULT_PERIOD ? '/reports' : `/reports?days=${period}`;
}
