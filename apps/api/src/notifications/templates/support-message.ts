import type { Locale } from '@shop/contracts';

import { escapeHtml, formatKyivTime, htmlLayout } from './format.js';
import type { RenderedEmail } from './format.js';

const LANGUAGE: Readonly<Record<Locale, string>> = {
  uk: 'українська',
  en: 'англійська',
  ru: 'російська',
};

export interface SupportMessageEmail {
  readonly name: string;
  readonly email: string;
  readonly message: string;
  readonly orderNumber: number | null;
  readonly locale: Locale;
  readonly sentAt: string;
}

/** A customer's message for the shop's support address (#695), in Ukrainian. */
export function renderSupportMessage(
  { name, email, message, orderNumber, locale, sentAt }: SupportMessageEmail,
  shopName: string,
): RenderedEmail {
  const subject = `[${shopName}] Повідомлення з сайту: ${name}`;
  const facts: (readonly [string, string])[] = [
    ["Ім'я", name],
    ['Пошта', email],
    ...(orderNumber === null
      ? []
      : ([['Замовлення', `№${String(orderNumber)} (номер вписав покупець)`]] as const)),
    ['Мова сайту', LANGUAGE[locale]],
    ['Час', `${formatKyivTime(sentAt, 'uk')} (Київ)`],
  ];
  const hint = `Щоб відповісти, просто дайте відповідь на цей лист: вона піде на ${email}. Перш ніж розповідати щось про замовлення, переконайтеся, що пише саме той, хто його зробив.`;
  const text = [...facts.map(([label, value]) => `${label}: ${value}`), '', message, '', hint].join(
    '\n',
  );
  const rows = facts
    .map(
      ([label, value]) =>
        `<tr><td style="padding: 4px 12px 4px 0; color: #555;">${escapeHtml(label)}</td><td style="padding: 4px 0;">${escapeHtml(value)}</td></tr>`,
    )
    .join('\n');
  const html = htmlLayout(
    'uk',
    subject,
    `<table style="border-collapse: collapse;">
${rows}
</table>
<p style="white-space: pre-wrap; border-left: 3px solid #ccc; padding-left: 12px;">${escapeHtml(message)}</p>
<p style="color: #555;">${escapeHtml(hint)}</p>`,
  );
  return { subject, text, html };
}
