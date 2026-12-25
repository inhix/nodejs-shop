import type { Measure } from '@shop/contracts';
import { useTranslations } from 'next-intl';

import { Link } from '../i18n/navigation';

/** The shop's three promises and where each is explained (#353, decision 1). */
const SHOP_FACTS = [
  ['delivery', '/delivery-payment'],
  ['payment', '/delivery-payment'],
  ['returns', '/returns'],
] as const;

/**
 * The facts as a plain list under an ink rule, for the product page (#361, decision 5). The home
 * page's hero has its own, about buying fabric. Fabric cut to length comes back only when it is
 * faulty or the wrong one (#432 Q6), so it does not promise 14 days.
 */
export function ShopFactsList({ measure }: { measure: Measure }) {
  const t = useTranslations('Home');
  return (
    <ul aria-label={t('factsLabel')} className="border-t border-foreground">
      {SHOP_FACTS.map(([name, href]) => {
        const fact = name === 'returns' && measure === 'length' ? 'returnsCut' : name;
        return (
          <li
            key={name}
            // Below 1024 px (a narrow column, or a phone) every fact stacks the same way, never
            // some on one row and some on two (#383).
            className="flex items-baseline justify-between gap-4 border-b py-3 max-lg:flex-col max-lg:gap-0.5"
          >
            <Link
              href={href}
              className="text-[0.9375rem] font-semibold underline-offset-4 hover:underline"
            >
              {t(`facts.${fact}.title`)}
            </Link>
            <span className="text-sm text-muted-foreground">{t(`facts.${fact}.text`)}</span>
          </li>
        );
      })}
    </ul>
  );
}
