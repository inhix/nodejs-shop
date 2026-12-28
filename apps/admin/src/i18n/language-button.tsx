import { Button } from '@shop/ui';
import { getLocale } from 'next-intl/server';

import { chooseLanguage } from './language-actions';
import { STAFF_LANGUAGES } from './languages';

/** Changes to the other language, named in that language. A form, so it works without JavaScript. */
export async function LanguageButton() {
  const other = (await getLocale()) === 'uk' ? 'ru' : 'uk';
  return (
    <form action={chooseLanguage.bind(null, other)}>
      <Button type="submit" variant="ghost" size="sm" lang={other}>
        {STAFF_LANGUAGES[other]}
      </Button>
    </form>
  );
}
