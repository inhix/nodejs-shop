import { askAssistant } from '../../../assistant/ask-assistant';

/** A question to the helper; its answer is streamed as it is written (#549). */
export function POST(request: Request): Promise<Response> {
  return askAssistant(request);
}
