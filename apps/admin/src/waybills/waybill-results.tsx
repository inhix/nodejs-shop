import type { AdminOrderList, WaybillPrintFormat } from '@shop/contracts';
import type { Loaded } from '@shop/next-session/api-result';
import { Alert, AlertDescription } from '@shop/ui';
import { useTranslations } from 'next-intl';

import { ListPages } from '../staff/list-pages';
import { BulkForm } from './bulk-form';
import { PrintableTable } from './printable-table';
import { WaybillTable } from './waybill-table';
import { waybillsHref } from './waybills-view';
import type { WaybillsView } from './waybills-view';

interface WaybillResultsProps {
  view: WaybillsView;
  loaded: Loaded<AdminOrderList>;
  /** What this browser printed last. */
  printFormat: WaybillPrintFormat;
}

/** The orders of one list with their waybills, or why there are none. */
export function WaybillResults({ view, loaded, printFormat }: WaybillResultsProps) {
  const t = useTranslations('Waybills');
  if (!loaded.ok) {
    return (
      <Alert variant="destructive">
        <AlertDescription>{t('unavailable')}</AlertDescription>
      </Alert>
    );
  }
  const { items, nextCursor } = loaded.data;
  const empty = view.cursor === undefined ? t(`empty.${view.view}`) : t('noMore');
  return (
    <>
      {view.view === 'none' ? (
        <BulkForm key={view.cursor} orders={items} empty={empty} />
      ) : items.length === 0 ? (
        <p className="py-8 text-muted-foreground">{empty}</p>
      ) : view.view === 'ready' ? (
        <PrintableTable key={view.cursor} orders={items} format={printFormat} />
      ) : (
        <WaybillTable orders={items} />
      )}
      <ListPages
        first={view.cursor === undefined ? undefined : waybillsHref({ view: view.view })}
        next={
          nextCursor === null ? undefined : waybillsHref({ view: view.view, cursor: nextCursor })
        }
      />
    </>
  );
}
