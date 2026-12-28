import { ADMIN_NAMES, guideFor, STAFF_GUIDE } from '@shop/staff-guide';
import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import ru from '../../messages/ru.json';
import uk from '../../messages/uk.json';
import { sectionsFor } from '../staff/sections';
import { GuideContents } from './guide-contents';
import { GuideTopic } from './guide-topic';

/** Every text the admin can show, as written in its messages. */
function texts(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  return typeof value === 'object' && value !== null ? Object.values(value).flatMap(texts) : [];
}

describe.each([
  { language: 'uk', messages: uk },
  { language: 'ru', messages: ru },
] as const)('the staff guide in $language (#550)', ({ language, messages }) => {
  const guide = STAFF_GUIDE[language];
  const names = ADMIN_NAMES[language];

  it('names only buttons, fields, statuses and pages the admin really has', () => {
    const known = new Set(texts(messages));
    const unknown = guide.flatMap(({ slug, questions }) =>
      questions.flatMap(({ id, question, answer, steps = [], notes = [] }) =>
        [question, answer, ...steps, ...notes]
          .flatMap((text) => [...text.matchAll(/«([^»]+)»/g)].map((match) => match[1] ?? ''))
          .filter((name) => !known.has(name))
          .map((name) => `${slug}#${id}: «${name}»`),
      ),
    );
    expect(unknown).toEqual([]);
  });

  it('has a topic for every page in the sidebar, for those who can open it', () => {
    for (const role of ['staff', 'admin'] as const) {
      const pages = guideFor(role, language).map(({ page }) => page);
      const sections = sectionsFor(role).map(({ href }) => href as string);
      expect(pages).toEqual(expect.arrayContaining(sections.filter((href) => href !== '/help')));
      // And none about a page they cannot open. Security is in the header, not the sidebar.
      expect([...sections, '/security']).toEqual(expect.arrayContaining(pages));
    }
  });

  it('links every question to its answer', () => {
    const props = { locale: language, messages, timeZone: 'Europe/Kyiv' };
    const contents = renderToStaticMarkup(createElement(GuideContents, { guide }));
    for (const article of guide) {
      const topic = renderToStaticMarkup(
        createElement(NextIntlClientProvider, {
          ...props,
          children: createElement(GuideTopic, { article }),
        }),
      );
      for (const { id } of article.questions) {
        expect(contents).toContain(`href="/help/${article.slug}#${id}"`);
        expect(topic).toContain(`id="${id}"`);
      }
    }
  });

  it('gives the helper the names the admin shows', () => {
    const { OrderMoney, OrderActions, OrderWaybill, Waybill } = messages;
    const titles = (all: Record<string, unknown>) =>
      Object.fromEntries(
        Object.entries(all).flatMap(([key, value]) =>
          typeof value === 'object' && value !== null && 'title' in value
            ? [[key, value.title]]
            : [],
        ),
      );
    const { create_shipment, delete_shipment, shipment_checked, shipment_lost, ...rest } =
      names.buttons;
    const { change_delivery, ...actions } = rest;
    expect(names).toMatchObject({
      orderStatus: messages.OrderStatus,
      paymentMethod: messages.Orders.methods,
      paymentStatus: OrderMoney.paymentStatus,
      codWaiting: OrderMoney.codWaiting,
      codNeverPaid: OrderMoney.codNeverPaid,
      transferWaiting: OrderMoney.transferWaiting,
      issuedByHand: OrderMoney.issuedByHand,
      refundStatus: OrderMoney.refundStatus,
      receiptKind: OrderMoney.receiptKind,
      receiptStatus: OrderMoney.receiptStatus,
      waybillStatus: OrderWaybill.status,
      waybillErrors: OrderWaybill.errors,
      problems: titles(messages.OrderProblems),
      attention: titles(messages.Attention.kinds),
      productStatus: messages.ProductStatus,
      fibre: messages.Fabric.fibre,
      pattern: messages.Fabric.pattern,
    });
    for (const [action, name] of Object.entries(actions)) {
      expect(OrderActions).toMatchObject({ [action]: { button: name } });
    }
    expect(change_delivery).toBe(messages.Delivery.button);
    expect([create_shipment, delete_shipment, shipment_checked, shipment_lost]).toEqual([
      Waybill.create.button,
      Waybill.delete.button,
      Waybill.checked.button,
      Waybill.lost.button,
    ]);
  });
});
