import { describe, expect, it } from 'vitest';

import { STAFF_GUIDE } from './index.js';

describe('the staff guide', () => {
  it('has one address for each topic and question', () => {
    const slugs = STAFF_GUIDE.map(({ slug }) => slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    for (const { slug, questions } of STAFF_GUIDE) {
      const ids = questions.map(({ id }) => id);
      expect(new Set(ids).size).toBe(ids.length);
      for (const part of [slug, ...ids]) expect(part).toMatch(/^[a-z]+(-[a-z]+)*$/);
    }
  });

  it('is plain text: no markup, and every quote closed', () => {
    for (const { questions } of STAFF_GUIDE) {
      for (const { question, answer, steps = [], notes = [] } of questions) {
        for (const text of [question, answer, ...steps, ...notes]) {
          expect(text).not.toMatch(/[<>*_`]|\s{2}|^\s|\s$/);
          expect(text.replaceAll(/«[^«»]+»/g, '')).not.toMatch(/[«»]/);
        }
      }
    }
  });
});
