import type { Locale, VariantAttributes } from '@shop/contracts';

import { escapeHtml, greeting, htmlLayout } from './format.js';
import type { RenderedEmail } from './format.js';

export interface BackInStockInput {
  readonly locale: Locale;
  readonly productName: string;
  readonly attributes: VariantAttributes;
  readonly productUrl: string;
  /** Takes the address off every waiting list. */
  readonly stopUrl: string;
}

const TEXT = {
  uk: {
    subject: (name: string) => `Знову в наявності: ${name}`,
    body: 'Ви просили повідомити, коли цей товар з’явиться. Він знову є в наявності:',
    button: 'Перейти до товару',
    hurry: 'Ми не відкладаємо товар, тож його можуть розкупити раніше.',
    once: 'Це одноразовий лист: більше про цей товар ми не писатимемо.',
    stop: 'Якщо ви просили нас повідомити й про інші товари, але передумали, або адресу вказали не ви, видаліть її з усіх таких списків:',
    stopButton: 'Більше не повідомляти',
  },
  en: {
    subject: (name: string) => `Back in stock: ${name}`,
    body: 'You asked us to tell you when this is back. It is in stock again:',
    button: 'See the product',
    hurry: 'We do not hold it for you, so it may sell out again.',
    once: 'This is a one-time email: we will not write about this product again.',
    stop: 'If you are waiting for other products too and changed your mind, or somebody else entered your address, remove it from all these lists:',
    stopButton: 'Stop these emails',
  },
  ru: {
    subject: (name: string) => `Снова в наличии: ${name}`,
    body: 'Вы просили сообщить, когда этот товар появится. Он снова есть в наличии:',
    button: 'Перейти к товару',
    hurry: 'Мы не откладываем товар, поэтому его могут раскупить раньше.',
    once: 'Это разовое письмо: больше об этом товаре мы писать не будем.',
    stop: 'Если вы просили сообщить и о других товарах, но передумали, или адрес указали не вы, удалите его из всех таких списков:',
    stopButton: 'Больше не сообщать',
  },
} as const;

/** "It is back in stock" (`catalog.back_in_stock`), without a name: nobody confirmed the address. */
export function renderBackInStock(input: BackInStockInput): RenderedEmail {
  const { locale, productName, attributes, productUrl, stopUrl } = input;
  const t = TEXT[locale];
  const subject = t.subject(productName);
  const hello = greeting(locale, null);
  const item = [productName, ...Object.values(attributes)].join(', ');
  const text = [hello, '', t.body, item, productUrl, '', t.hurry, '', t.once, t.stop, stopUrl].join(
    '\n',
  );
  const html = htmlLayout(
    locale,
    subject,
    `<p>${escapeHtml(hello)}</p>
<p>${escapeHtml(t.body)}</p>
<p><strong>${escapeHtml(item)}</strong></p>
<p><a href="${escapeHtml(productUrl)}">${escapeHtml(t.button)}</a></p>
<p>${escapeHtml(t.hurry)}</p>
<p style="color: #555;">${escapeHtml(t.once)} ${escapeHtml(t.stop)} <a href="${escapeHtml(stopUrl)}">${escapeHtml(t.stopButton)}</a></p>`,
  );
  return { subject, text, html };
}
