import type { SendRequest } from '@shop/contracts';

import type { TrackedRequest } from './request-tracker.js';

const KIND = { idea: 'Ідея', problem: 'Проблема' } as const;

/** The approved text, then what goes with it: a short English version, the words from the chat. */
export function trackedRequest(request: SendRequest): TrackedRequest {
  const { kind, title, text, english, original } = request;
  const parts = [
    `**${KIND[kind]}** від адміністратора магазину, через помічника в адмін-панелі.`,
    asText(text),
  ];
  if (english !== undefined) {
    parts.push(
      `### In English\n\n_Written by the helper; the text above is what the administrator approved._\n\n${asText(english)}`,
    );
  }
  if (original !== undefined) parts.push(`### Як про це написали в чаті\n\n${quote(original)}`);
  return { kind, title: withoutReferences(title), body: parts.join('\n\n') };
}

function quote(text: string): string {
  return asText(text)
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');
}

/** People's text stays text: no hidden HTML. */
function asText(text: string): string {
  return withoutReferences(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;');
}

/** An invisible space keeps `@name` from notifying a stranger, and `#12` from linking an issue. */
function withoutReferences(text: string): string {
  return text.replace(/@(?=\w)|#(?=\d)/g, '$&\u200b');
}
