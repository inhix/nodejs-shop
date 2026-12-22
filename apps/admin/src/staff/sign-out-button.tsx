import { Button } from '@shop/ui';
import { getTranslations } from 'next-intl/server';

import { signOut } from './sign-in-actions';

/** A form posting to the sign-out action: works without JavaScript too. */
export async function SignOutButton() {
  const t = await getTranslations('Shell');
  return (
    <form action={signOut}>
      <Button type="submit" variant="outline" size="sm">
        {t('signOut')}
      </Button>
    </form>
  );
}
