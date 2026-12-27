import { takeVisit } from '../../../analytics/take-visit';

/** The browser's word that a page was opened (#676). */
export function POST(request: Request): Promise<Response> {
  return takeVisit(request);
}
