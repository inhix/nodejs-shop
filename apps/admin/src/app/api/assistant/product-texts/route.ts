import { suggestProductText } from '../../../../assistant/ask-assistant';

/** Suggests a text for the product form (#563). */
export function POST(request: Request): Promise<Response> {
  return suggestProductText(request);
}
