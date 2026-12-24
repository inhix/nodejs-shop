import type { AdminDiscountCode } from '@shop/contracts';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { WHOLE_ROW } from '../staff/whole-row';
import { DiscountBadge } from './discount-badge';
import { useDiscountWords } from './use-discount-words';

const HEADINGS = ['code', 'off', 'days', 'uses', 'state'] as const;

/** The codes as a table, or as cards where a table does not fit (a phone). */
export function DiscountTable({ codes }: { codes: readonly AdminDiscountCode[] }) {
  const t = useTranslations('Discounts');
  const words = useDiscountWords();
  return (
    <>
      <table className="hidden w-full text-left text-sm lg:table">
        <caption className="sr-only">{t('title')}</caption>
        <thead className="border-b border-foreground text-muted-foreground">
          <tr>
            {HEADINGS.map((heading) => (
              <th
                key={heading}
                scope="col"
                className={`py-2 pr-4 font-medium ${heading === 'uses' ? 'text-right' : ''}`}
              >
                {t(`columns.${heading}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y">
          {codes.map((code) => (
            <tr key={code.id} className={`align-top ${WHOLE_ROW.row}`}>
              <th scope="row" className="max-w-72 py-3 pr-4 font-normal">
                <CodeLink code={code} />
              </th>
              <td className="py-3 pr-4 whitespace-nowrap tabular-nums">
                {words.off(code)}
                <div className="text-muted-foreground">{words.minOrder(code)}</div>
              </td>
              <td className="py-3 pr-4 tabular-nums">{words.days(code)}</td>
              <td className="py-3 pr-4 text-right whitespace-nowrap tabular-nums">
                {words.uses(code)}
              </td>
              <td className="py-3 pr-4">
                <DiscountBadge code={code} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <ul className="flex flex-col divide-y border-y lg:hidden">
        {codes.map((code) => (
          <li key={code.id} className={`flex flex-col gap-1 py-3 text-sm ${WHOLE_ROW.row}`}>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <CodeLink code={code} />
              </div>
              <DiscountBadge code={code} />
            </div>
            <div className="tabular-nums">
              {[words.off(code), words.minOrder(code)]
                .filter((part) => part !== undefined)
                .join(' · ')}
            </div>
            <div className="text-muted-foreground tabular-nums">
              {words.days(code)} · {t('used', { uses: words.uses(code) })}
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

function CodeLink({ code }: { code: AdminDiscountCode }) {
  return (
    <>
      <Link
        href={`/discounts/${code.id}`}
        className={`font-semibold break-all text-primary hover:underline ${WHOLE_ROW.link}`}
      >
        {code.code}
      </Link>
      {code.note !== null && <div className="break-words text-muted-foreground">{code.note}</div>}
    </>
  );
}
