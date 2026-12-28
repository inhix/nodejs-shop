import { describe, expect, it } from 'vitest';

import { guideFor, topicsOfPage } from './index.js';

const slugs = (role: string, path: string) =>
  topicsOfPage(guideFor(role, 'uk'), path).map(({ slug }) => slug);

describe('the topics of a page', () => {
  it.each([
    ['/', ['start']],
    ['/orders', ['orders', 'money']],
    ['/orders/01a2a75f-61d6-7e85-9624-d03d4c290f38', ['orders', 'money']],
    ['/help/waybills', ['waybills']],
    ['/help', []],
    ['/ordersx', []],
  ])('%s: %j', (path, expected) => {
    expect(slugs('staff', path)).toEqual(expected);
  });

  it("has administrators' topics for them only", () => {
    expect(slugs('admin', '/users')).toEqual(['users']);
    expect(slugs('staff', '/users')).toEqual([]);
  });
});
