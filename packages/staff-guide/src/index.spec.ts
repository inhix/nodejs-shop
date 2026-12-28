import { describe, expect, it } from 'vitest';

import { STAFF_GUIDE } from './index.js';
import type { GuideArticle } from './index.js';

describe.each(['uk', 'ru'] as const)('the staff guide in %s', (language) => {
  it('has one address for each topic and question', () => {
    const slugs = STAFF_GUIDE[language].map(({ slug }) => slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    for (const { slug, questions } of STAFF_GUIDE[language]) {
      const ids = questions.map(({ id }) => id);
      expect(new Set(ids).size).toBe(ids.length);
      for (const part of [slug, ...ids]) expect(part).toMatch(/^[a-z]+(-[a-z]+)*$/);
    }
  });

  it('is plain text: no markup, and every quote closed', () => {
    for (const { questions } of STAFF_GUIDE[language]) {
      for (const { question, answer, steps = [], notes = [] } of questions) {
        for (const text of [question, answer, ...steps, ...notes]) {
          expect(text).not.toMatch(/[<>*_`]|\s{2}|^\s|\s$/);
          expect(text.replaceAll(/«[^«»]+»/g, '')).not.toMatch(/[«»]/);
        }
      }
    }
  });
});

describe('the guide in two languages (#729)', () => {
  /** Everything but the words: what is answered, in how many steps, and with how many notes. */
  const shape = (guide: readonly GuideArticle[]) =>
    guide.map(({ slug, page, adminOnly, questions }) => ({
      slug,
      page,
      adminOnly,
      questions: questions.map(({ id, steps, notes }) => [id, steps?.length, notes?.length]),
    }));

  it('says the same in both', () => {
    expect(shape(STAFF_GUIDE.ru)).toEqual(shape(STAFF_GUIDE.uk));
  });

  it('has no Ukrainian left in Russian, but for the example of a Ukrainian colour', () => {
    const texts = STAFF_GUIDE.ru.flatMap(({ title, questions }) => [
      title,
      ...questions.flatMap(({ question, answer, steps = [], notes = [] }) => [
        question,
        answer,
        ...steps,
        ...notes,
      ]),
    ]);
    const ukrainian = texts.filter((text) => /[іїєґ]/i.test(text));
    expect(ukrainian).toEqual([expect.stringContaining('например темно-синій')]);
  });
});
