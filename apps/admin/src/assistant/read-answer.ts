import { assistantEventSchema } from '@shop/contracts';
import type { AssistantEnd } from '@shop/contracts';

/**
 * Reads a streamed answer, giving `onText` each piece as it arrives. Returns how it ended:
 * `unavailable` when the connection broke before the API said.
 */
export async function readAnswer(
  body: ReadableStream<Uint8Array>,
  onText: (piece: string) => void,
): Promise<AssistantEnd> {
  const reader = body.pipeThrough(new TextDecoderStream() as TransformStream<Uint8Array, string>);
  let rest = '';
  // Not `for await`: Safari cannot loop over a stream.
  const chunks = reader.getReader();
  for (;;) {
    const { done, value } = await chunks.read();
    if (done) return 'unavailable';
    const lines = (rest + value).split('\n');
    rest = lines.pop() ?? '';
    for (const line of lines) {
      const event = assistantEventSchema.parse(JSON.parse(line));
      if (event.type === 'end') return event.reason;
      onText(event.text);
    }
  }
}
