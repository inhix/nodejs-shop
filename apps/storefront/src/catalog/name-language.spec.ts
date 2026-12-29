import { expect, it } from 'vitest';

import { nameLanguage } from './name-language';

it('marks a name as Ukrainian only where it has no translation', () => {
  const partly = { languages: ['uk' as const, 'en' as const] };
  expect(nameLanguage(partly, 'ru')).toBe('uk');
  expect(nameLanguage(partly, 'en')).toBeUndefined();
  expect(nameLanguage(partly, 'uk')).toBeUndefined();
});
