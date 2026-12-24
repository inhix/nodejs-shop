import { cn } from '@shop/ui';

import { WHOLE_ROW } from '../staff/whole-row';

/** A phone number that dials on a phone, also in a row that opens something else. */
export function PhoneLink({ phone }: { phone: string }) {
  return (
    <a
      href={`tel:${phone}`}
      className={cn(
        'whitespace-nowrap text-muted-foreground tabular-nums underline underline-offset-4 hover:text-foreground',
        WHOLE_ROW.above,
      )}
    >
      {phone}
    </a>
  );
}
