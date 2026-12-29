import type { EditedPage, PageVersionDetail, PageVersionList } from '@shop/contracts';
import { LOCALES } from '@shop/contracts';
import { useLocale, useTranslations } from 'next-intl';
import Link from 'next/link';

import { useOrderTime } from '../orders/use-order-time';
import { StaffRichText } from '../staff/rich-text/staff-rich-text';
import { fieldsOf } from './page-fields';
import { RestoreForm } from './restore-form';

interface PageHistoryProps {
  page: EditedPage;
  versions: PageVersionList['items'];
  /** The version the address asks for, open. */
  open: PageVersionDetail | undefined;
  /** The version just brought back, kept in the links: without it the form would start anew. */
  restored: string | undefined;
}

/** Every saved version, to read and to bring back (#734). */
export function PageHistory({ page, versions, open, restored }: PageHistoryProps) {
  const t = useTranslations('Pages.history');
  const time = useOrderTime();
  const [current] = versions;
  const hrefOf = (version?: number) => {
    const query = new URLSearchParams({
      ...(restored !== undefined && { restored }),
      ...(version !== undefined && { version: String(version) }),
    }).toString();
    return `/pages/${page}${query === '' ? '' : `?${query}`}`;
  };
  return (
    <section aria-labelledby="history" className="flex max-w-3xl flex-col gap-3">
      <h2 id="history" className="text-lg font-semibold">
        {t('title')}
      </h2>
      {current === undefined ? (
        <p className="text-sm text-muted-foreground">{t('none')}</p>
      ) : (
        <ul className="flex flex-col divide-y border-y">
          {versions.map(({ version, createdAt, authorName }) => (
            <li key={version} className="flex flex-col gap-3 py-3">
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <span className="wrap-anywhere">
                  {authorName === null
                    ? t('first')
                    : t('version', { time: time(createdAt), author: authorName })}
                </span>
                {version === current.version ? (
                  <span className="text-sm text-muted-foreground">{t('current')}</span>
                ) : (
                  <Link
                    href={open?.version === version ? hrefOf() : hrefOf(version)}
                    scroll={false}
                    className="text-sm underline underline-offset-4"
                  >
                    {open?.version === version ? t('close') : t('open')}
                  </Link>
                )}
              </div>
              {open?.version === version && version !== current.version && (
                <>
                  <Texts page={page} texts={open.texts} />
                  <RestoreForm page={page} version={current.version} restore={version} />
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Texts({ page, texts }: { page: EditedPage; texts: PageVersionDetail['texts'] }) {
  const locale = useLocale();
  const t = useTranslations();
  const fields = fieldsOf(page);
  return (
    <div className="flex flex-col gap-4 border-l-2 pl-4">
      {LOCALES.map((language) => {
        const inLanguage = texts.filter((text) => text.language === language);
        return (
          inLanguage.length > 0 && (
            <details key={language} open={language === 'uk'}>
              <summary className="cursor-pointer py-1 font-medium">
                {t(`Languages.${language}`)}
              </summary>
              <dl lang={language} className="flex flex-col gap-2 pt-2 text-sm">
                {inLanguage.map(({ field, text }) => {
                  const name = fields.find(({ path }) => path === field)?.name;
                  return (
                    <div key={field}>
                      {name !== undefined && (
                        <dt lang={locale} className="text-muted-foreground">
                          {t(`Pages.fields.${name}`)}
                        </dt>
                      )}
                      <dd className="wrap-anywhere">
                        {name === 'text' ? <StaffRichText text={text} heading={3} /> : text}
                      </dd>
                    </div>
                  );
                })}
              </dl>
            </details>
          )
        );
      })}
    </div>
  );
}
