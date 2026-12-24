import { Alert, AlertDescription } from '@shop/ui';
import { useTranslations } from 'next-intl';

/** What other staff see at an administrators' address. The API refuses them anyway. */
export function AdminsOnly({ title }: { title: string }) {
  const t = useTranslations('Shell');
  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-semibold">{title}</h1>
      <Alert>
        <AlertDescription>{t('adminsOnly')}</AlertDescription>
      </Alert>
    </div>
  );
}
