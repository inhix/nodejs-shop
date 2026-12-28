import { z } from 'zod';

/** In every description, so nobody takes it for the real thing. */
export const FAKE_TEXT_NOTE = '(Тестовий текст: справжній помічник напише його сам.)';

/** A request for an answer in a fixed shape: `TextAssistant.compose`. */
const compositionSchema = z.looseObject({
  output_config: z.looseObject({
    format: z.looseObject({ schema: z.looseObject({ required: z.array(z.string()) }) }),
  }),
  messages: z.tuple([z.looseObject({ content: z.string() })]),
});

/**
 * The stand-in for Claude writing product texts (#563), for development and tests: it only puts
 * together what it was given. Undefined for any other request.
 */
export function fakeProductText(request: unknown): string | undefined {
  const parsed = compositionSchema.safeParse(request);
  if (!parsed.success) return undefined;
  const task = parsed.data.messages[0].content;
  const [facts = '', current = ''] = task.split(/^Current description: /m);
  const fact = (label: string) => new RegExp(`^${label}: (.+)$`, 'm').exec(facts)?.[1];
  const name = fact('Name') ?? '';
  const into = fact('Into') === 'Russian' ? 'По-русски' : 'In English';
  const known = ['Composition', 'Width', 'Density', 'Pattern', 'Colours', 'Staff want to say']
    .map(fact)
    .filter((value) => value !== undefined);
  const descriptions: Record<string, string> = {
    write: `${[name, ...known].join('. ')}.`,
    improve: current,
    shorten: current.slice(0, Math.ceil(current.length / 2)),
    translate: `${into}: ${current}`,
  };
  const text = {
    name: `${into}: ${name}`,
    description: `${descriptions[fact('Task') ?? ''] ?? ''}\n\n${FAKE_TEXT_NOTE}`,
  };
  const { required } = parsed.data.output_config.format.schema;
  return JSON.stringify(
    Object.fromEntries(Object.entries(text).filter(([key]) => required.includes(key))),
  );
}
