import { STAFF_GUIDE } from '@shop/staff-guide';
import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import messages from '../../messages/uk.json';
import { sectionsFor } from '../staff/sections';
import { guideFor } from './guide';
import { GuideContents } from './guide-contents';
import { GuideTopic } from './guide-topic';

/** Every text the admin can show, as written in its messages. */
function texts(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  return typeof value === 'object' && value !== null ? Object.values(value).flatMap(texts) : [];
}

describe('the staff guide (#550)', () => {
  it('names only buttons, fields, statuses and pages the admin really has', () => {
    const known = new Set(texts(messages));
    const unknown = STAFF_GUIDE.flatMap(({ slug, questions }) =>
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
      const pages = guideFor(role).map(({ page }) => page);
      const sections = sectionsFor(role).map(({ href }) => href as string);
      expect(pages).toEqual(expect.arrayContaining(sections.filter((href) => href !== '/help')));
      // And none about a page they cannot open. Security is in the header, not the sidebar.
      expect([...sections, '/security']).toEqual(expect.arrayContaining(pages));
    }
  });

  it('links every question to its answer', () => {
    const props = { locale: 'uk' as const, messages, timeZone: 'Europe/Kyiv' };
    const contents = renderToStaticMarkup(createElement(GuideContents, { guide: STAFF_GUIDE }));
    for (const article of STAFF_GUIDE) {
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
});
