import { sendRequestToDeveloper } from '../../../../assistant/ask-assistant';

/** Sends a request to the developer that an administrator has checked (#549). */
export function POST(request: Request): Promise<Response> {
  return sendRequestToDeveloper(request);
}
