import { suggest } from '../../../site/suggestions';

/** The search panel's suggestions while typing (#395). */
export function GET(request: Request): Promise<Response> {
  return suggest(request);
}
