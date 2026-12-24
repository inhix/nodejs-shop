import { Badge } from '@shop/ui';
import { useTranslations } from 'next-intl';

interface AccountStateProps {
  of: 'email' | 'secondFactor';
  on: boolean;
  /** Says what it is about, where no column heading does. */
  named?: boolean;
}

/** Filled when something is missing, so it stands out in a list. */
export function AccountState({ of, on, named = false }: AccountStateProps) {
  const t = useTranslations('Users');
  return (
    <Badge variant={on ? 'outline' : 'secondary'}>
      {t(`${named ? (`${of}Named` as const) : of}.${on ? 'on' : 'off'}`)}
    </Badge>
  );
}
