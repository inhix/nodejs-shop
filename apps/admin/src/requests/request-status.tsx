import type { SupportRequestSummary } from '@shop/contracts';
import { Badge } from '@shop/ui';
import { useTranslations } from 'next-intl';

/** Whether anybody is on it, and who; filled while it waits for somebody. */
export function RequestStatus({
  request: { status, assignee },
}: {
  request: Pick<SupportRequestSummary, 'status' | 'assignee'>;
}) {
  const t = useTranslations('Requests.status');
  return (
    <Badge variant={status === 'waiting' ? 'secondary' : 'outline'}>
      {assignee === null ? t(status) : t(`${status}By`, { name: assignee.name })}
    </Badge>
  );
}
